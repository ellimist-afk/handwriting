import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorState, StateField, Transaction, type Range } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { blockEmbedField, type BlockEmbedHost, type HeldBlocks } from "./BlockEmbedExtension";
import { blockInsertPoint } from "./BlockPlace";
import { BLOCK, MARKED, NOTE_ID, blockPage, drawn, noteLanguage, obsidianBlock, obsidianImageEmbeds } from "./blockEmbedDrawRig.test.util";

vi.mock("obsidian", async (importOriginal) => {
	const { StateField } = await import("@codemirror/state");
	const field = <T>(value: T) => StateField.define<T>({ create: () => value, update: (v) => v });
	return { ...(await importOriginal<object>()), editorInfoField: field({ file: { path: "note.md" } }), editorLivePreviewField: field(true) };
});
const { editorInfoField, editorLivePreviewField } = await import("obsidian");

const PAGE = `${NOTE_ID}.block1`;

interface NoteOptions {
	obsidian?: (d: string) => Range<Decoration>[];
	live?: boolean;
}

function note(doc: string, from: number | null, opts: NoteOptions = {}): { state: EditorState; field: StateField<HeldBlocks> } {
	const obsidian = opts.obsidian ?? (() => []);
	const host = {
		noteFor: () => "note.md",
		resolveSvg: (l: string) => l,
		places: {
			read: () => ({ places: from === null ? [] : [{ pageId: PAGE, from }], twice: [], unplaced: [] }),
			watch: () => () => {},
			set() {},
			move() {},
			takeOut() {},
			picture: () => null,
			ownPicture: async () => null,
			remove: async () => false,
		},
	} as unknown as BlockEmbedHost;
	const own = StateField.define<DecorationSet>({
		create: (s) => Decoration.set(obsidian(s.doc.toString()), true),
		update: (_set, tr) => Decoration.set(obsidian(tr.state.doc.toString()), true),
		provide: (f) => EditorView.decorations.from(f),
	});
	const field = blockEmbedField(host, { peek: (path) => MARKED[path] ?? null, pageOf: (id) => blockPage(id) });
	const live = opts.live === false ? (editorLivePreviewField as unknown as StateField<boolean>).init(() => false) : editorLivePreviewField;
	const state = EditorState.create({ doc, extensions: [history(), editorInfoField, live, noteLanguage(), own, field] });
	return { state, field };
}

const placeOf = (s: EditorState, f: StateField<HeldBlocks>): number => s.field(f).placed[0]!.from;
const lineOf = (s: EditorState, pos: number): string => s.doc.lineAt(pos).text;
const drawnAt = (s: EditorState, f: StateField<HeldBlocks>): number[] => {
	const out: number[] = [];
	s.field(f).blocks.between(0, s.doc.length, (from, to) => void (from === to && out.push(from)));
	return out;
};
const isDrawn = (s: EditorState): boolean => drawn(s).some((d) => d.startsWith("the block"));

const backspace = (s: EditorState, at: number) => s.update({ changes: { from: at - 1, to: at }, selection: { anchor: at - 1 }, userEvent: "delete.backward" }).state;
const forwardDelete = (s: EditorState, at: number) => s.update({ changes: { from: at, to: at + 1 }, selection: { anchor: at }, userEvent: "delete.forward" }).state;
const typed = (s: EditorState, at: number, text: string) => s.update({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input.type" }).state;
const step = (s: EditorState, command: typeof undo): EditorState => {
	let out = s;
	command({ state: s, dispatch: (tr) => void (out = tr.state) });
	return out;
};

const topBlock = (name: string, d: string, holds: (line: string) => boolean): Range<Decoration>[] => {
	let end = -1;
	let at = 0;
	for (const l of d.split("\n")) {
		if (!holds(l)) break;
		end = at + l.length;
		at += l.length + 1;
	}
	return end === -1 ? [] : [obsidianBlock(name, 0, end)];
};

const TABLE = "| a | b |\n| - | - |\n| 1 | 2 |";
const tableDeco = (d: string) => topBlock("Obsidian's table", d, (l) => l.startsWith("|"));

const CALLOUT = "> [!note] Title\n> body";
const calloutDeco = (d: string) => topBlock("Obsidian's callout", d, (l) => l !== "" && !l.startsWith("#"));

const MATH = "$$\nx^2\n$$";
const mathDeco = (d: string): Range<Decoration>[] => {
	const out: Range<Decoration>[] = [];
	for (let open = d.indexOf("$$"); open !== -1; ) {
		const close = d.indexOf("$$", open + 2);
		if (close === -1) break;
		out.push(obsidianBlock("Obsidian's math", open, close + 2));
		open = d.indexOf("$$", close + 2);
	}
	return out;
};

describe("F1: the blank line under a block with no embed line is taken out", () => {
	for (const [name, above] of [
		["a paragraph", "Para one"],
		["a heading", "## Heading"],
		["a table", TABLE],
	] as const) {
		const doc = `${above}\n\nAfter\n`;
		const blank = above.length + 1;

		it(`control (${name}): Delete on the blank line keeps the block under ${name}`, () => {
			const { state, field } = note(doc, blank);
			expect(lineOf(state, placeOf(state, field))).toBe("");
			const next = forwardDelete(state, blank);
			expect(next.doc.toString()).toBe(`${above}\nAfter\n`);
			expect(lineOf(next, placeOf(next, field))).toBe("After");
		});

		it(`(${name}): Backspace on the blank line, the same text after, keeps the block after the last line of ${name}`, () => {
			const { state, field } = note(doc, blank);
			const next = backspace(state, blank);
			expect(next.doc.toString()).toBe(`${above}\nAfter\n`);
			expect(lineOf(next, placeOf(next, field))).toBe("After");
		});

		it(`(${name}): Undo of that Backspace gives back the block's exact place`, () => {
			const { state, field } = note(doc, blank);
			const back = step(backspace(state, blank), undo);
			expect(back.doc.toString()).toBe(doc);
			expect(placeOf(back, field)).toBe(blank);
		});
	}

	it("Redo of that Backspace puts the block after the paragraph again", () => {
		const { state, field } = note("Para one\n\nAfter\n", 9);
		const again = step(step(backspace(state, 9), undo), redo);
		expect(again.doc.toString()).toBe("Para one\nAfter\n");
		expect(lineOf(again, placeOf(again, field))).toBe("After");
	});

	it("one Undo of a Backspace and the typing joined to it gives back the exact place", () => {
		const doc = "Para one\n\nAfter\n";
		const { state, field } = note(doc, 9);
		const back = step(typed(backspace(state, 9), 8, "!"), undo);
		expect(back.doc.toString()).toBe(doc);
		expect(placeOf(back, field)).toBe(9);
	});

	it("a Backspace that joins the line under the block to the line over it keeps the block under that text, and Undo gives back the exact place", () => {
		const doc = "Para one\nAfter\nEnd\n";
		const { state, field } = note(doc, 9);
		const next = backspace(state, 9);
		expect(next.doc.toString()).toBe("Para oneAfter\nEnd\n");
		expect(lineOf(next, placeOf(next, field))).toBe("End");
		const back = step(next, undo);
		expect(back.doc.toString()).toBe(doc);
		expect(placeOf(back, field)).toBe(9);
	});
});

describe("F2: a block with no embed line whose place is in a table, a callout or a math block Live Preview draws", () => {
	it("control: the block under the table (its place on the blank line) is drawn", () => {
		const { state } = note(`${TABLE}\n\nAfter\n`, TABLE.length + 1, { obsidian: tableDeco });
		expect(isDrawn(state)).toBe(true);
	});

	it("after Backspace on that blank line, the block is drawn after the table", () => {
		const { state, field } = note(`${TABLE}\n\nAfter\n`, TABLE.length + 1, { obsidian: tableDeco });
		const next = backspace(state, TABLE.length + 1);
		expect(lineOf(next, placeOf(next, field))).toBe("After");
		expect(isDrawn(next)).toBe(true);
	});

	it("a Backspace that joins a row to the table puts the block on the line after the table", () => {
		const { state, field } = note(`${TABLE}\n\n| 3 | 4 |\nAfter\n`, TABLE.length + 1, { obsidian: tableDeco });
		const next = backspace(state, TABLE.length + 1);
		expect(next.doc.toString()).toBe(`${TABLE}\n| 3 | 4 |\nAfter\n`);
		expect(lineOf(next, placeOf(next, field))).toBe("After");
		expect(isDrawn(next)).toBe(true);
	});

	it("control: the block under the callout is drawn", () => {
		const { state } = note(`${CALLOUT}\n\nAfter\n`, CALLOUT.length + 1, { obsidian: calloutDeco });
		expect(isDrawn(state)).toBe(true);
	});

	it("typing '> more' on the line under the block (the callout grows by one line) puts the block on the line after the callout, drawn", () => {
		const { state, field } = note(`${CALLOUT}\n\n\nAfter\n`, CALLOUT.length + 1, { obsidian: calloutDeco });
		const next = typed(state, CALLOUT.length + 1, "> more");
		expect(next.doc.toString()).toBe(`${CALLOUT}\n> more\n\nAfter\n`);
		expect(placeOf(next, field)).toBe(`${CALLOUT}\n> more\n`.length);
		expect(isDrawn(next)).toBe(true);
	});

	it("Undo of that typing gives back the block's exact place", () => {
		const doc = `${CALLOUT}\n\n\nAfter\n`;
		const { state, field } = note(doc, CALLOUT.length + 1, { obsidian: calloutDeco });
		const back = step(typed(state, CALLOUT.length + 1, "> more"), undo);
		expect(back.doc.toString()).toBe(doc);
		expect(placeOf(back, field)).toBe(CALLOUT.length + 1);
	});

	it("after Backspace on the blank line under the callout, the next line joins the callout and the block is drawn after both", () => {
		const doc = `${CALLOUT}\n\nAfter\n\nEnd\n`;
		const { state, field } = note(doc, CALLOUT.length + 1, { obsidian: calloutDeco });
		const next = backspace(state, CALLOUT.length + 1);
		expect(next.doc.toString()).toBe(`${CALLOUT}\nAfter\n\nEnd\n`);
		expect(placeOf(next, field)).toBe(`${CALLOUT}\nAfter\n`.length);
		expect(isDrawn(next)).toBe(true);
		const back = step(next, undo);
		expect(back.doc.toString()).toBe(doc);
		expect(placeOf(back, field)).toBe(CALLOUT.length + 1);
	});

	it("a heading right under the callout ends it: the block stays between them, drawn", () => {
		const { state, field } = note(`${CALLOUT}\n\n## Next\n`, CALLOUT.length + 1, { obsidian: calloutDeco });
		const next = backspace(state, CALLOUT.length + 1);
		expect(lineOf(next, placeOf(next, field))).toBe("## Next");
		expect(isDrawn(next)).toBe(true);
	});

	it("control: the block under the math block is drawn", () => {
		const { state } = note(`${MATH}\n\nAfter\n`, MATH.length + 1, { obsidian: mathDeco });
		expect(isDrawn(state)).toBe(true);
	});

	it("after Backspace on the blank line under the math block, the block is drawn after it", () => {
		const { state, field } = note(`${MATH}\n\nAfter\n`, MATH.length + 1, { obsidian: mathDeco });
		const next = backspace(state, MATH.length + 1);
		expect(lineOf(next, placeOf(next, field))).toBe("After");
		expect(isDrawn(next)).toBe(true);
	});

	it("a new block asked for on a blank line inside a math block goes after it", () => {
		const doc = "$$\nx\n\ny\n$$\nAfter\n";
		expect(blockInsertPoint(doc, "$$\nx\n".length)).toBe(doc.indexOf("After"));
	});
});

describe("a place saved inside a table, a callout or a math block", () => {
	const inTable = TABLE.indexOf("| 1 | 2 |");

	it("is drawn in Live Preview on the line after the table", () => {
		const { state, field } = note(`${TABLE}\nAfter\n`, inTable, { obsidian: tableDeco });
		expect(isDrawn(state)).toBe(true);
		expect(drawnAt(state, field)).toEqual([TABLE.length + 1]);
	});

	it("is drawn in Live Preview after the callout, a plain line right under its quote lines counted in", () => {
		const { state, field } = note(`${CALLOUT}\nAfter\n\nEnd\n`, CALLOUT.indexOf("> body"), { obsidian: calloutDeco });
		expect(isDrawn(state)).toBe(true);
		expect(drawnAt(state, field)).toEqual([`${CALLOUT}\nAfter\n`.length]);
	});

	it("is drawn in Live Preview after the math block", () => {
		const { state, field } = note(`${MATH}\nAfter\n`, MATH.indexOf("x^2"), { obsidian: mathDeco });
		expect(isDrawn(state)).toBe(true);
		expect(drawnAt(state, field)).toEqual([MATH.length + 1]);
	});

	it("is drawn after the table when the table ends the note", () => {
		const { state, field } = note(TABLE, inTable, { obsidian: tableDeco });
		expect(isDrawn(state)).toBe(true);
		expect(drawnAt(state, field)).toEqual([TABLE.length]);
	});

	for (const [name, doc, first, at, last] of [
		["a table with no outer pipes", "Top\n\na | b\n--- | ---\n1 | 2\nAfter\n", "a | b", "1 | 2", "1 | 2"],
		["a table right under a heading", `## Head\n${TABLE}\nAfter\n`, "| a |", "| 1 |", "| 1 | 2 |"],
		["a callout in a list item", "- item\n  > [!tip]- T\n  > body\n- next\n", "  > [!tip]", "  > body", "  > body"],
		["a math block opened after words", "Then $$\nx\n\ny\n$$\nAfter\n", "$$", "y", "y\n$$"],
		["a math block in a quote", "> $$\n> x\n> $$\nAfter\n", "$$", "> x", "> x\n> $$"],
		["the second of two math blocks", "$$\na\n$$\nMid\n$$\nb\n$$\nAfter\n", "$$\nb", "b\n", "b\n$$"],
	] as const) {
		it(`is drawn on the line after ${name}`, () => {
			const end = doc.indexOf(last) + last.length;
			const { state, field } = note(doc, doc.indexOf(at), { obsidian: () => [obsidianBlock("Obsidian's block", doc.indexOf(first), end)] });
			expect(isDrawn(state)).toBe(true);
			expect(drawnAt(state, field)).toEqual([end + 1]);
			expect(placeOf(state, field)).toBe(doc.indexOf(at));
		});
	}

	it("control: keeps its saved place while the text elsewhere is edited", () => {
		const doc = `${TABLE}\nAfter\n`;
		const { state, field } = note(doc, inTable, { obsidian: tableDeco });
		expect(placeOf(state, field)).toBe(inTable);
		const next = typed(state, doc.length - 1, " more");
		expect(placeOf(next, field)).toBe(inTable);
	});

	it("control: keeps its saved place while a math block is typed far above", () => {
		const top = "Top\n";
		const below = `\n\nMid\n\n${TABLE}\nAfter\n`;
		const { state, field } = note(top + below, (top + below).indexOf("| 1 | 2 |"));
		let now = state;
		let typedSoFar = "";
		for (const key of "$$\ny\n$$") {
			now = typed(now, top.length + typedSoFar.length, key);
			typedSoFar += key;
			const doc = top + typedSoFar + below;
			expect(now.doc.toString()).toBe(doc);
			expect(placeOf(now, field), `after ${JSON.stringify(typedSoFar)}`).toBe(doc.indexOf("| 1 | 2 |"));
			expect(drawnAt(now, field)).toEqual([doc.indexOf("After")]);
		}
	});

	it("control: Source mode draws it at its place, as before", () => {
		const { state, field } = note(`${TABLE}\nAfter\n`, inTable, { live: false });
		expect(drawnAt(state, field)).toEqual([inTable]);
	});
});

describe("control: text Live Preview draws line by line keeps a block between its lines", () => {
	for (const [name, doc, at] of [
		["a plain quote", "> one\n> two\n> three\n", "> two"],
		["a table right under a paragraph, which is text there", `Para\n${TABLE}\nAfter\n`, "| 1 | 2 |"],
		["a math mark that is never closed", "$$\nx\nAfter\n", "After"],
		["math marks in inline code", "Use `$$` here\nmid\nand `$$` there\n", "mid"],
		["math on one line", "$$ x $$\nmid\n$$ y $$\n", "mid"],
	] as const) {
		it(name, () => {
			const { state, field } = note(doc, doc.indexOf(at));
			expect(drawnAt(state, field)).toEqual([doc.indexOf(at)]);
			const next = typed(state, doc.length, "more");
			expect(placeOf(next, field)).toBe(doc.indexOf(at));
		});
	}
});

describe("a dollar pair that is no math, above a block with a math block below it", () => {
	for (const [name, head] of [
		["a fence in a list, 4 spaces in", "1. run\n\n    ```bash\n    kill $$\n    ```\n"],
		["a fence in a list, a tab in", "- run\n\n\t```bash\n\techo $$\n\t```\n"],
		["a fence in a list in a list, 8 spaces in", "1. run\n    - a\n        ```bash\n        kill $$\n        ```\n"],
		["a fence in a plain quote", "> ```bash\n> echo $$\n> ```\n"],
		["indented code", "Top\n\n    echo $$\n"],
		["a wikilink", "See [[a $$ b]]\n"],
		["a link's address", "[a](http://x.y/$$)\n"],
		["a link's text", "See [a $$ b](http://x.y)\n"],
		["a bare address", "Go to http://x.y/$$ now\n"],
		["html in a line", "a <u>x $$ y</u> b\n"],
		["an html comment over more than one line", "<!--\n$$\n-->\n"],
		["code that is not closed in its line", "a ` $$ b\n"],
		["control: a fence in a list, 3 spaces in", "1. run\n\n   ```bash\n   kill $$\n   ```\n"],
		["control: a fence in a callout", "> [!note] T\n> ```bash\n> echo $$\n> ```\n"],
		["control: none", "Top\n"],
	] as const) {
		const doc = `${head}\nPara\n\nMid\n\n${MATH}\nAfter\n`;
		const blank = doc.indexOf("Para\n") + "Para\n".length;
		const math = doc.indexOf(MATH, blank);
		const obsidian = () => [obsidianBlock("Obsidian's math", math, math + MATH.length)];

		it(`${name}: a saved block is drawn on its own line`, () => {
			const { state, field } = note(doc, blank, { obsidian });
			expect(drawnAt(state, field)).toEqual([blank]);
			expect(isDrawn(state)).toBe(true);
		});

		it(`${name}: a new block goes on the blank line it was asked for on`, () => {
			expect(blockInsertPoint(doc, blank)).toBe(blank);
		});

		it(`${name}: a block saved in the math block is drawn on the line after it`, () => {
			const { state, field } = note(doc, math + "$$\n".length, { obsidian });
			expect(drawnAt(state, field)).toEqual([math + MATH.length + 1]);
			expect(isDrawn(state)).toBe(true);
		});
	}
});

describe("a change kept out of the undo history after a cut above a block", () => {
	const cut = (s: EditorState, from: number, to: number) => s.update({ changes: { from, to }, userEvent: "delete.cut", annotations: isolateHistory.of("full") }).state;
	const unrecorded = (s: EditorState, at: number, text: string) => s.update({ changes: { from: at, insert: text }, annotations: Transaction.addToHistory.of(false) }).state;

	it("goes in, and Undo of the cut gives back the block's exact place", () => {
		const doc = "Top\nOne long line of text.\n";
		const { state, field } = note(doc, doc.length);
		const now = unrecorded(cut(state, "Top\n".length, doc.length), 0, "New ");
		expect(now.doc.toString()).toBe("New Top\n");
		const back = step(now, undo);
		expect(back.doc.toString()).toBe(`New ${doc}`);
		expect(placeOf(back, field)).toBe(`New ${doc}`.length);
	});

	it("goes in when the block was held off its own line, and Undo of the cut gives back that line too", () => {
		const { state, field } = note(`Top\n\nPara\n\n${MATH}\n`, "Top\n\nPara\n".length);
		const held = typed(state, "Top\n".length, "$$");
		const doc = `Top\n$$\nPara\n\n${MATH}\n`;
		expect(held.doc.toString()).toBe(doc);
		expect(placeOf(held, field)).toBe(doc.indexOf("x^2"));
		const now = unrecorded(cut(held, "Top\n".length, doc.length), 0, "New ");
		expect(now.doc.toString()).toBe("New Top\n");
		const back = step(now, undo);
		expect(back.doc.toString()).toBe(`New ${doc}`);
		expect(placeOf(back, field)).toBe(`New ${doc}`.indexOf("x^2"));
		const freed = back.update({ changes: { from: "New Top\n".length, to: "New Top\n$$".length } }).state;
		expect(placeOf(freed, field)).toBe("New Top\n\nPara\n".length);
	});
});

describe("Obsidian's table editor writes a whole table again as one change", () => {
	const PADDED = "| a   | b   |\n| --- | --- |\n| 1   | 2   |";
	const WIDER = "| a   | b   |     |\n| --- | --- | --- |\n| 1   | 2   |     |";
	const rewrite = (s: EditorState, old: string, next: string) => {
		const from = s.doc.toString().indexOf(old);
		return s.update({ changes: { from, to: from + old.length, insert: next }, annotations: isolateHistory.of("full") }).state;
	};
	const after = (doc: string) => doc.indexOf("\nAfter") + 1;

	it("control: a block on the blank line under the table stays there", () => {
		const doc = `Top\n\n${TABLE}\n\nAfter\n`;
		const { state, field } = note(doc, doc.indexOf("\n\nAfter") + 1);
		const next = rewrite(state, TABLE, WIDER);
		expect(placeOf(next, field)).toBe(next.doc.toString().indexOf("\n\nAfter") + 1);
	});

	it("a block whose own line became a row stays after the table when a column is added, and Undo gives back the exact place", () => {
		const doc = `Top\n\n${TABLE}\n\nAfter\n`;
		const { state, field } = note(doc, doc.indexOf("\n\nAfter") + 1);
		const grown = `${TABLE}\n| 3 | 4 |`;
		const typedRow = typed(state, doc.indexOf("\n\nAfter") + 1, "| 3 | 4 |");
		expect(placeOf(typedRow, field)).toBe(after(typedRow.doc.toString()));
		const next = rewrite(typedRow, grown, `${WIDER}\n| 3   | 4   |     |`);
		expect(placeOf(next, field)).toBe(after(next.doc.toString()));
		const back = step(next, undo);
		expect(back.doc.toString()).toBe(typedRow.doc.toString());
		expect(placeOf(back, field)).toBe(placeOf(typedRow, field));
	});

	for (const [name, top, old, next, row, rowAfter] of [
		["a column is added", "Top\n\n", TABLE, WIDER, "| 1 | 2 |", "| 1   | 2   |     |"],
		["a cell is clicked and the columns are padded", "Top\n\n", TABLE, PADDED, "| 1 | 2 |", "| 1   | 2   |"],
		["a row is added above", "Top\n\n", PADDED, PADDED.replace("\n| 1", "\n|     |     |\n| 1"), "| 1   | 2   |", "| 1   | 2   |"],
		["a table with no outer pipes gets them", "Top\n\n", "a | b\n--- | ---\n1 | 2", PADDED, "1 | 2", "| 1   | 2   |"],
		["the table is the first thing in the note", "", TABLE, WIDER, "| 1 | 2 |", "| 1   | 2   |     |"],
	] as const) {
		it(`a block saved in a table keeps its row and is drawn after the table when ${name}`, () => {
			const doc = `${top}${old}\nAfter\n`;
			const { state, field } = note(doc, doc.indexOf(row));
			const now = rewrite(state, old, next);
			const text = now.doc.toString();
			expect(placeOf(now, field)).toBe(text.indexOf(rowAfter));
			expect(drawnAt(now, field)).toEqual([after(text)]);
			expect(placeOf(step(now, undo), field)).toBe(doc.indexOf(row));
		});
	}

	it("a block saved in a table that is the whole note keeps its row", () => {
		const { state, field } = note(TABLE, TABLE.indexOf("| 1 | 2 |"));
		const now = rewrite(state, TABLE, WIDER);
		expect(placeOf(now, field)).toBe(WIDER.indexOf("| 1   |"));
		expect(drawnAt(now, field)).toEqual([WIDER.length]);
	});

	it("a block saved at a row that is taken out is drawn after the table", () => {
		const doc = `Top\n\n${PADDED}\nAfter\n`;
		const { state, field } = note(doc, doc.indexOf("| 1   |"));
		const now = rewrite(state, PADDED, "| a   | b   |\n| --- | --- |");
		expect(drawnAt(now, field)).toEqual([after(now.doc.toString())]);
	});
});

describe("the whole note is replaced in one change", () => {
	it("Undo gives back the block's exact place", () => {
		const { state, field } = note("\n\n", 2);
		const back = step(state.update({ changes: { from: 0, to: 2, insert: "\n" } }).state, undo);
		expect(back.doc.toString()).toBe("\n\n");
		expect(placeOf(back, field)).toBe(2);
	});
});

describe("a line far above the block opens a math block or a code fence while it is typed", () => {
	for (const [name, mark, inside, below] of [
		["a math block, with one below the block", "$$", "y", "$$\nx\n$$\n"],
		["a math block, with none below the block", "$$", "y", "End\n"],
		["a code fence, with one below the block", "```", "code", "```\nx\n```\n"],
		["a code fence, with none below the block", "```", "code", "End\n"],
	] as const) {
		it(`${name}: once it is closed the block is under the same line as before`, () => {
			const { state, field } = note(`Top\n\n\nPara\n\n${below}`, "Top\n\n\nPara\n".length, { obsidian: mark === "$$" ? mathDeco : undefined });
			let now = state;
			let at = "Top\n".length;
			for (const key of `${mark}\n${inside}\n${mark}`) {
				now = typed(now, at++, key);
				expect(isDrawn(now), `drawn after the key ${JSON.stringify(key)}`).toBe(true);
			}
			const above = `Top\n${mark}\n${inside}\n${mark}\n\nPara\n`;
			expect(now.doc.toString()).toBe(`${above}\n${below}`);
			expect(placeOf(now, field)).toBe(above.length);
		});
	}
});

describe("control: a block with an embed line", () => {
	const EMBED = `![[${BLOCK}]]`;
	const doc = `${TABLE}\n\n${EMBED}\n\nAfter\n`;
	const deco = (d: string) => [...tableDeco(d), ...obsidianImageEmbeds(d)];
	const caretAway = (s: EditorState): EditorState => s.update({ selection: { anchor: 0 } }).state;

	it("keeps its line and is drawn the same after Backspace on the blank line under it, and after Undo", () => {
		const { state, field } = note(doc, null, { obsidian: deco });
		expect(drawn(state)).toContain(`the block ${EMBED}`);
		const next = backspace(state, doc.indexOf(EMBED) + EMBED.length + 1);
		expect(next.doc.toString()).toBe(`${TABLE}\n\n${EMBED}\nAfter\n`);
		expect(drawn(caretAway(next))).toContain(`the block ${EMBED}`);
		expect(next.field(field).placed).toEqual([]);
		const back = step(next, undo);
		expect(back.doc.toString()).toBe(doc);
		expect(drawn(caretAway(back))).toEqual(drawn(state));
	});

	it("keeps its line and is drawn the same after Backspace on the blank line over it, under a table", () => {
		const { state } = note(doc, null, { obsidian: deco });
		const next = backspace(state, TABLE.length + 1);
		expect(next.doc.toString()).toBe(`${TABLE}\n${EMBED}\n\nAfter\n`);
		expect(drawn(caretAway(next))).toContain(`the block ${EMBED}`);
	});
});
