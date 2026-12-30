import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState, StateField, Transaction, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlockPlaceRunner, PLACE_SAVE_REST_MS, blockEmbedField, type BlockEmbedHost, type HeldBlocks } from "./BlockEmbedExtension";
import { MARKED, NOTE_ID, blockPage, heldText, noteLanguage } from "./blockEmbedDrawRig.test.util";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});
const { editorInfoField, editorLivePreviewField } = await import("obsidian");

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

type Change = { from: number; to: number; insert: string };
const partOnly = (old: string, now: string): Change => {
	const most = Math.min(old.length, now.length);
	let a = 0, z = 0;
	while (a < most && old[a] === now[a]) a++;
	while (z < most - a && old[old.length - 1 - z] === now[now.length - 1 - z]) z++;
	return { from: a, to: old.length - z, insert: now.slice(a, now.length - z) };
};
const ROADS: [string, (old: string, now: string) => Change][] = [
	["the whole text in one change", (old, now) => ({ from: 0, to: old.length, insert: now })],
	["one change over the part that differs", partOnly],
];

function open(doc: string, ...places: number[]) {
	const saves: number[][] = [];
	const ids = places.map((_from, n) => `${NOTE_ID}.block${n + 1}`);
	const host = {
		noteFor: () => "note.md",
		resolveSvg: (l: string) => l,
		places: {
			read: () => ({ places: places.map((from, n) => ({ pageId: ids[n]!, from })), twice: [], unplaced: [] }),
			watch: () => () => {},
			set() {},
			move: (_note: string, at: ReadonlyMap<string, number>) => void saves.push(ids.map((id) => at.get(id)!)),
			takeOut() {},
			picture: () => null,
			ownPicture: async () => null,
			remove: async () => false,
		},
	} as unknown as BlockEmbedHost;
	const field: StateField<HeldBlocks> = blockEmbedField(host, { peek: (path) => MARKED[path] ?? null, pageOf: (id) => blockPage(id) });
	const view = {
		state: EditorState.create({ doc, extensions: [history(), editorInfoField, editorLivePreviewField, noteLanguage(), field] }),
		dispatch(spec: TransactionSpec) {
			const tr = view.state.update(spec);
			view.state = tr.state;
			runner.update(cm, [tr]);
		},
	};
	const cm = view as unknown as EditorView;
	const runner = new BlockPlaceRunner(cm, host, field);
	const placeOf = (n: number): number => view.state.field(field).placed.find((p) => p.pageId === ids[n])!.from;
	return {
		view,
		field,
		saves,
		text: () => view.state.doc.toString(),
		places: () => ids.map((_id, n) => placeOf(n)),
		beside: (n = 0): [string, string] => {
			const [over, under] = [view.state.doc.sliceString(0, placeOf(n)), view.state.doc.sliceString(placeOf(n))].map((t) => t.split("\n").filter((l) => l.trim() !== ""));
			return [over!.at(-1) ?? "", under![0] ?? ""];
		},
		drawn: (): string[] => {
			const out: string[] = [];
			view.state.field(field).blocks.between(0, view.state.doc.length, (_f, _t, d) => void out.push((d.spec as { widget: { pageId: string } }).widget.pageId.slice(NOTE_ID.length + 1)));
			return out;
		},
		write: (now: string, road: (old: string, now: string) => Change, spec: TransactionSpec = {}) => view.dispatch({ userEvent: "set", ...spec, changes: road(view.state.doc.toString(), now) }),
	};
}

const lines = (...l: string[]): string => l.join("\n\n") + "\n";
const OLD = lines("First words.", "Second words.", "Third words.", "Fourth words.", "Fifth words.");
const under = (text: string, line: string): number => text.indexOf(`${line}\n`) + line.length + 1;
const typed = (text: string, ...words: [string, string][]): string => words.reduce((t, [was, now]) => t.replace(was, now), text);
const ENDS: [string, string][] = [["First words.", "First words typed."], ["Fifth words.", "Fifth words typed."]];

describe.each(ROADS)("written from outside at a place over the block and at one under it, %s", (_name, road) => {
	it.each<[string, string, [string, string]]>([
		["a word at the top and one at the end", typed(OLD, ...ENDS), ["Third words.", "Fourth words."]],
		["a new paragraph at the top and a word at the end", typed(OLD, ["First", "New words.\n\nFirst"], ENDS[1]!), ["Third words.", "Fourth words."]],
		["a paragraph at the top taken out and a word at the end", typed(OLD, ["First words.\n\n", ""], ENDS[1]!), ["Third words.", "Fourth words."]],
		["the words under the block typed in too", typed(OLD, ...ENDS, ["Fourth words.", "Fourth words, longer."]), ["Third words.", "Fourth words, longer."]],
		["the words over the block typed in too", typed(OLD, ...ENDS, ["Third words.", "Third words, longer."]), ["Third words, longer.", "Fourth words."]],
		["the words on both sides typed in too", typed(OLD, ...ENDS, ["Third words.", "Third words, longer."], ["Fourth words.", "Fourth words, longer."]), ["Third words, longer.", "Fourth words, longer."]],
		["the words on both sides typed in and a new paragraph under those", typed(OLD, ...ENDS, ["Third words.", "Third words, longer."], ["Fourth words.", "Fourth words, longer.\n\nNew paragraph."]), ["Third words, longer.", "Fourth words, longer."]],
		["the paragraph under the block taken out", typed(OLD, ...ENDS, ["Fourth words.\n\n", ""]), ["Third words.", "Fifth words typed."]],
		["the paragraph over the block taken out", typed(OLD, ...ENDS, ["Third words.\n\n", ""]), ["Second words.", "Fourth words."]],
		["both of them taken out", typed(OLD, ...ENDS, ["Third words.\n\nFourth words.\n\n", ""]), ["Second words.", "Fifth words typed."]],
		["the blank line under the block taken out", typed(OLD, ...ENDS, ["Third words.\n\n", "Third words.\n"]), ["Third words.", "Fourth words."]],
		["a paragraph moved from under the block to over it", typed(OLD, ["Fifth words.\n", ""], ["First", "Fifth words.\n\nFirst"]), ["Third words.", "Fourth words."]],
		["CRLF line ends in the new text", typed(OLD, ...ENDS).replace(/\n/g, "\r\n"), ["Third words.", "Fourth words."]],
	])("%s: it stays at its own words, and that place is saved after a second", (_what, now, want) => {
		const e = open(OLD, under(OLD, "Third words."));
		expect(e.beside(), "premise").toEqual(["Third words.", "Fourth words."]);
		e.write(now, road);
		expect(e.beside()).toEqual(want);
		vi.advanceTimersByTime(PLACE_SAVE_REST_MS - 1);
		expect(e.saves, "before the second is over").toEqual([]);
		vi.advanceTimersByTime(1);
		expect(e.saves).toEqual([e.places()]);
		const text = e.text(), [from] = e.places();
		expect(from === 0 || text[from! - 1] === "\n", "at a line start").toBe(true);
	});

	it("right over its words, with no blank line between: it stays right over them", () => {
		const e = open(OLD, OLD.indexOf("Third"));
		e.write(typed(OLD, ["First", "New words.\n\nFirst"], ENDS[1]!), road);
		expect(e.text().slice(e.places()[0]).startsWith("Third words."), "right over them").toBe(true);
	});

	it("beside a line that stands in the note twice: it goes by the next line that stands there once", () => {
		const old = lines("First words.", "Same.", "Middle words.", "Same.", "More words.", "Fifth words.");
		for (const [place, want] of [[old.indexOf("Same."), ["First words typed.", "Same."]], [old.lastIndexOf("Same."), ["Middle words.", "Same."]]] as [number, string[]][]) {
			const e = open(old, place);
			e.write(typed(old, ...ENDS), road);
			expect(e.beside()).toEqual(want);
		}
	});

	it.each([
		["a table", "| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |", "| 3 | 4 |"],
		["a callout", "> [!note] Title\n> one\n> two", "> two"],
		["a math block", "$$\nx^2\ny^2\n$$", "y^2"],
	])("three blocks, one saved in %s: each keeps its line, and they are drawn in the same order", (_what, held, row) => {
		const old = lines("First words.", "Second words.", held, "Fourth words.", "Fifth words.");
		const e = open(old, under(old, "Second words."), old.indexOf(row), under(old, "Fourth words."));
		expect(e.drawn(), "premise").toEqual(["block1", "block2", "block3"]);
		e.write(typed(old, ["First", "New words.\n\nMore new words.\n\nFirst"], ENDS[1]!), road);
		const text = e.text();
		expect(e.places()).toEqual([under(text, "Second words."), text.indexOf(row), under(text, "Fourth words.")]);
		expect(e.drawn()).toEqual(["block1", "block2", "block3"]);
	});

	it("saved in a table that is written again wider, with a new paragraph over it and a word under it: it keeps its row", () => {
		const old = lines("First words.", "| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |", "Fifth words.");
		const e = open(old, old.indexOf("| 1 | 2 |"));
		e.write(lines("New words.", "First words.", "| a   | b   |     |\n| --- | --- | --- |\n| 1   | 2   |     |\n| 3   | 4   |     |", "Fifth words typed."), road);
		expect(e.places()).toEqual([e.text().indexOf("| 1   |")]);
	});

	it("the line over the block written nearly anew and the paragraph under it taken out: it stays under that line", () => {
		const old = lines("Top words.", "Note ink draft line list plan done open pen.", "The ink the call.", "Mail draft early pen.");
		const e = open(old, under(old, "open pen."));
		e.write(typed(old, ["line list plan done open pen.", "linet home call, a long way home again."], ["The ink the call.\n\n", ""], ["early", "wornearly"]), road);
		expect(e.beside()).toEqual(["Note ink draft linet home call, a long way home again.", "Mail draft wornearly pen."]);
	});

	it("over a rule line, both paragraphs over it taken out and a list put in under it: it stays over the rule", () => {
		const old = `Top words.\n\nMiddle.\n\nCall blue idea.\n\n---\n\n${lines("- list line\n- book idea", "Note test call.")}`;
		const e = open(old, under(old, "Call blue idea."));
		e.write(typed(old, ["Top words.", "Top words typed."], ["Middle.\n\nCall blue idea.\n\n", ""], ["- list line", "- book home\n- first late\n\n- list line"], ["Note test", "Note test typed"]), road);
		expect(e.beside()).toEqual(["Top words typed.", "---"]);
	});

	it("under a line the new text has a second time further down: it goes by the next line that stands there once", () => {
		const old = lines("First words.", "Same.", "Middle words.", "Fifth words.");
		const e = open(old, under(old, "Same."));
		e.write(typed(old, ENDS[0]!, ["Fifth words.", "Same.\n\nFifth words typed."]), road);
		expect(e.beside()).toEqual(["Same.", "Middle words."]);
		expect(e.places()).toEqual([under(e.text(), "Same.")]);
	});

	it.each<[string, TransactionSpec]>([
		["no mark at all", { userEvent: undefined }],
		["a mark nobody knows", { userEvent: "loaded.from.disk" }],
		["kept out of the undo steps", { userEvent: undefined, annotations: Transaction.addToHistory.of(false) }],
	])("the change comes with %s: it stays at its own words all the same", (_what, spec) => {
		const e = open(OLD, under(OLD, "Third words."));
		e.write(typed(OLD, ...ENDS), road, spec);
		expect(e.beside()).toEqual(["Third words.", "Fourth words."]);
	});

	it("two blocks between a typed first row and a typed last row, plain rows: both stay, in order, and are saved there after one second and after three", () => {
		const old = Array.from({ length: 12 }, (_l, n) => `Row ${n + 1} has some words.`).join("\n") + "\n";
		const starts = (text: string): number[] => ["Row 5 ", "Row 8 "].map((row) => text.indexOf(row));
		const e = open(old, ...starts(old));
		e.write(typed(old, ["Row 1 has", "Row 1x has"], ["Row 12 has", "Row 12x has"]), road);
		const want = starts(e.text());
		expect([e.places(), e.drawn()]).toEqual([want, ["block1", "block2"]]);
		vi.advanceTimersByTime(1000);
		expect(e.saves.at(-1)).toEqual(want);
		vi.advanceTimersByTime(2000);
		expect([e.saves.at(-1), e.places()]).toEqual([want, want]);
	});

	it.each<[string, number[]]>([
		["right over the block and right under it", [3, 4]],
		["further over it and further under it", [1, 6]],
		["at four rows", [1, 3, 4, 6]],
		["at every row", [1, 2, 3, 4, 5, 6]],
	])("boxes ticked %s: it stays between its rows", (_what, rows) => {
		for (const gap of ["", "\n"]) {
			const box = (n: number, mark: string): string => `- [${mark}] Task ${n}\n`, all = (marks: (n: number) => string): string => [1, 2, 3].map((n) => box(n, marks(n))).join("") + gap + [4, 5, 6].map((n) => box(n, marks(n))).join("");
			const old = `Top\n\n${all(() => " ")}\nEnd\n`, e = open(old, under(old, "- [ ] Task 3"));
			e.write(`Top\n\n${all((n) => (rows.includes(n) ? "x" : " "))}\nEnd\n`, road);
			expect(e.places()).toEqual([under(old, "- [ ] Task 3")]);
		}
	});

	it("Replace all, every row hit and most of them more than once: each of two blocks stays between its rows", () => {
		for (const gap of ["\n", "\n\n"]) {
			const old = Array.from({ length: 9 }, (_r, n) => `The word ${n} is a word${n % 3 === 0 ? ", and one word more" : ""}.`).join(gap) + "\n";
			const starts = (text: string): number[] => [3, 6].map((n) => text.split(gap).slice(0, n).join(gap).length + 1);
			const e = open(old, ...starts(old)), now = old.replaceAll("word", "long sentence");
			e.write(now, road);
			expect(e.places()).toEqual(starts(now));
		}
	});

	it("not mended, as before: a new line right over the block's own, written elsewhere as Enter at the end of the row over it, goes under the block", () => {
		const old = "Row 1\nRow 2\nRow 3\n", e = open(old, old.indexOf("Row 2"));
		e.write("Row 1\n\nRow 2\nRow 3\n", road);
		expect(e.places()).toEqual([old.indexOf("Row 2")]);
	});

	it("two blocks at one place stay there, in the order they stood in", () => {
		const at = under(OLD, "Third words.");
		const e = open(OLD, at, at);
		e.write(typed(OLD, ["First", "New words.\n\nFirst"], ENDS[1]!), road);
		expect(e.places()).toEqual([under(e.text(), "Third words."), under(e.text(), "Third words.")]);
		expect(e.drawn()).toEqual(["block1", "block2"]);
	});

	it.each([
		["with a line break at its end", OLD],
		["with none", OLD.slice(0, -1)],
	])("at the end of the text, %s: it stays at the end", (_what, old) => {
		const e = open(old, old.length);
		e.write(typed(old, ...ENDS) + "\n\nLast words.", road);
		if (old === OLD) expect(e.places()).toEqual([e.text().length]);
		expect(e.beside()[0], "under the words it was under, or at the end").toMatch(/^(Fifth words typed|Last words)\.$/);
	});

	it("the words it is under become the last line of the text: it goes to the end", () => {
		const e = open(OLD, under(OLD, "Third words."));
		e.write("New words.\n\nFirst words.\n\nSecond words.\n\nThird words.", road);
		expect(e.places()).toEqual([e.text().length]);
	});

	it("beside a code fence and the frontmatter: it never goes in", () => {
		const old = `---\ntags: a\n---\n${lines("First words.", "```js\ncode\n```", "Third words.", "Fifth words.")}`;
		const e = open(old, under(old, "```"));
		e.write(typed(old, ["tags: a", "tags: a\nmore: b"], ["code\n", "code\nmore\n"], ENDS[1]!), road);
		expect(e.beside()).toEqual(["```", "Third words."]);
	});

	it("Undo of the change gives back the exact place, and Redo the place beside its words", () => {
		const was = under(OLD, "Third words."), e = open(OLD, was);
		e.write(typed(OLD, ["First", "New words.\n\nFirst"], ENDS[1]!), road, { annotations: isolateHistory.of("full") });
		const at = e.places();
		expect(undo(e.view as unknown as EditorView)).toBe(true);
		expect([e.text(), e.places()]).toEqual([OLD, [was]]);
		expect(redo(e.view as unknown as EditorView)).toBe(true);
		expect(e.places()).toEqual(at);
		expect(e.beside()).toEqual(["Third words.", "Fourth words."]);
	});

	it("control: an embed line of a block keeps its line", () => {
		const old = typed(OLD, ["Third words.", "![[note.block1.svg]]"]), e = open(old);
		e.write(typed(old, ["First", "New words.\n\nFirst"], ENDS[1]!), road);
		expect(heldText(e.view.state, e.field)).toEqual(["![[note.block1.svg]]"]);
	});
});

describe("control: a person's own change over a selection that holds the block", () => {
	const from = OLD.indexOf("words.", OLD.indexOf("Second")), to = OLD.indexOf("words.", OLD.indexOf("Fourth"));

	it.each<[string, string, string]>([
		["one letter is typed over it", "input.type", "x"],
		["other words are pasted over it", "input.paste", "one\n\ntwo\n\nthree "],
		["the same words and more are pasted over it", "input.paste", `new.\n\nMore.\n\n${OLD.slice(OLD.indexOf("Third"), to)}`],
		["words are dropped on it", "move.drop", "one\n\ntwo "],
		["it is cut", "delete.cut", ""],
	])("%s: the block stands under the line the change begins in, and Undo gives back its exact place", (_what, userEvent, insert) => {
		const was = under(OLD, "Third words."), e = open(OLD, was);
		e.view.dispatch({ changes: { from, to, insert }, userEvent });
		expect(e.places()).toEqual([e.text().indexOf("\n", from) + 1]);
		expect(undo(e.view as unknown as EditorView)).toBe(true);
		expect([e.text(), e.places()]).toEqual([OLD, [was]]);
	});

	it("the whole note is pasted over itself with a word more at its top and its end: the block stands under the first of them", () => {
		const e = open(OLD, under(OLD, "Third words."));
		e.view.dispatch({ changes: { from: 0, to: OLD.length, insert: typed(OLD, ...ENDS) }, userEvent: "input.paste" });
		expect(e.places()).toEqual([e.text().indexOf("\n") + 1]);
	});
});
