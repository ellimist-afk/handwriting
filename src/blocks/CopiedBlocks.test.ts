import { editorInfoField } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inlineInk } from "../inline/InkOverlay";
import { emptyPage, serializePage } from "../model/PageData";
import { slidesSidecarId } from "../slides/SlidesInkSurface";
import {
	A, B, BODY, ID, addNote, blockIdsIn, blockPage, endSessions, idOf, inkFiles, listOf, page, placesOf, start, startOfLine, stroke, strokesOf, vaultWith, withId,
	type NoteWith, type Session, type Shown, type Vault,
} from "./copiedBlocksRig.test.util";

const shown = vi.hoisted((): { file: unknown; notices: string[] } => ({ file: null, notices: [] }));
vi.mock("obsidian", async (original) => {
	const { StateField } = await import("@codemirror/state");
	class Notice {
		constructor(message: string) {
			shown.notices.push(message);
		}
	}
	return {
		...(await original<object>()),
		Notice,
		editorInfoField: StateField.define({ create: () => ({ file: shown.file }), update: (v) => v }),
		editorLivePreviewField: StateField.define({ create: () => true, update: (v) => v }),
	};
});
const pane = shown as Shown;

afterEach(() => {
	endSessions();
	shown.notices.length = 0;
	shown.file = null;
});

const REPAIRED = 'Handwriting: "Original 1" was a copy of another Handwriting note. It now has its own ink identity and an independent copy of the ink.';
const WHOLE = [
	{ block: "own.block1", line: "Second paragraph." },
	{ block: "own.block2", line: "Third paragraph." },
	{ block: "own.block3", line: "end" },
];
const INK = [["ink1"], ["ink2"], ["ink3"]];

function originalOf(v: Vault, path = A, id = ID): Map<string, string> {
	const own = [...v.files].filter(([f]) => f.startsWith(`.handwriting/${id}.`) || (f.startsWith(`${path.slice(0, -3)}.`) && f.endsWith(".svg")));
	return new Map([...own, [path, v.texts.get(path)!]]);
}
const touchesOf = (s: Session, path = A, id = ID): string[] =>
	s.trace.filter((l) => /^(write|rename|remove|process|create|modify) /.test(l) && (l.includes(`/${id}.`) || l.includes(` ${path.slice(0, -3)}.block`) || l === `process ${path}`));

async function expectWhole(s: Session, path: string, before: Map<string, string> | null, blocks = WHOLE, ink = INK): Promise<string> {
	const id = idOf(s.v, path);
	expect(id, "the copy has a page id of its own").not.toBe(ID);
	expect.soft(listOf(s.v, path), "the copy's ink file lists its own blocks at their lines").toEqual(blocks);
	expect.soft(blocks.map((b) => strokesOf(s.v, b.block.replace("own", id))), "each block has a page of its own with its ink").toEqual(ink);
	expect.soft(await s.draws(path), "an editor on the copy draws them at their lines").toEqual(blocks);
	expect.soft((await s.reading(path)).sort(), "Reading view draws their pictures").toEqual(blocks.map((b) => b.block).sort());
	expect.soft(await s.recover(), "Ink recovery lists nothing").toEqual([]);
	if (before) expect.soft(originalOf(s.v), "the original's text, pages and pictures").toEqual(before);
	return id;
}

describe("the ways a copy is made", () => {
	it("in the file explorer, not opened: repaired at the grace's end with its blocks", async () => {
		const v = await vaultWith(pane), s = start(v, pane), before = originalOf(v);
		s.put(B, v.texts.get(A)!);
		await s.settle();
		expect(touchesOf(s), "nothing of the original was written").toEqual([]);
		await expectWhole(s, B, before);
		expect(shown.notices, "the message, letter for letter").toEqual([REPAIRED]);
	});

	it("with Make a copy, which opens it at once: the open editor gets the blocks with no hand on it", async () => {
		const v = await vaultWith(pane), s = start(v, pane), before = originalOf(v);
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle();
		expect.soft(copy.blocks(), "the editor that was open all along").toEqual(WHOLE);
		copy.close();
		await expectWhole(s, B, before);
		expect(touchesOf(s), "nothing of the original was written").toEqual([]);
	});

	it("while Obsidian was closed: repaired at the start", async () => {
		const v = await vaultWith(pane), before = originalOf(v);
		v.texts.set(B, v.texts.get(A)!);
		const s = start(v, pane);
		await s.settle();
		await expectWhole(s, B, before);
	});

	it("a copy of the copy: three notes, each with blocks of its own", async () => {
		const v = await vaultWith(pane), s = start(v, pane), before = originalOf(v);
		s.put(B, v.texts.get(A)!);
		await s.settle();
		const first = originalOf(v, B, idOf(v, B));
		s.put("Original 2.md", v.texts.get(B)!);
		await s.settle();
		await expectWhole(s, "Original 2.md", before);
		expect(originalOf(v, B, idOf(v, B)), "the first copy").toEqual(first);
		expect(blockIdsIn(v)).toHaveLength(9);
	});

	it("the original deleted at once, before the copy is looked at: the copy goes on as that note, with its blocks", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		s.put(B, v.texts.get(A)!);
		await s.settle(1000);
		await s.trash(A);
		await s.settle();
		expect(await s.draws(B)).toEqual(WHOLE);
		expect(WHOLE.map((b) => strokesOf(v, b.block.replace("own", idOf(v, B))))).toEqual(INK);
	});

	it.each(Array.from({ length: 30 }, (_, i) => i + 1))("the original deleted while the repair is at its file step %i: the copy has its blocks or nothing is lost", async (n) => {
		const v = await vaultWith(pane), s = start(v, pane);
		let steps = 0, gone: Promise<void> | undefined;
		s.step = () => {
			if (++steps === n) gone = s.trash(A);
		};
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle();
		await gone;
		await s.settle(30000);
		copy.close();
		expect(await s.draws(B)).toEqual(WHOLE);
		expect(WHOLE.map((b) => strokesOf(v, b.block.replace("own", idOf(v, B))))).toEqual(INK);
	});

	it("the copy renamed while it is repaired: whole under its new name", async () => {
		const v = await vaultWith(pane), s = start(v, pane), before = originalOf(v);
		let steps = 0;
		s.step = () => {
			if (++steps === 8) s.rename(B, "Renamed.md");
		};
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle();
		copy.close();
		await expectWhole(s, "Renamed.md", before);
	});

	it("the original rewritten by a sync, its properties broken for a moment, as the copy is heard: both notes have the blocks, none twice", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		const text = v.texts.get(A)!;
		s.put(A, text.replace("\n---\nFirst", "\ntags: [x\n---\nFirst"));
		await s.settle(100);
		s.put(B, text);
		const copy = s.openPane(B);
		await s.settle(100);
		s.put(A, text);
		await s.settle(30000);
		copy.close();
		const own = idOf(v, A), other = idOf(v, B);
		expect(own).not.toBe(other);
		for (const path of [A, B]) {
			expect.soft(await s.draws(path), path).toEqual(WHOLE);
			expect.soft(WHOLE.map((b) => strokesOf(v, b.block.replace("own", idOf(v, path)))), path).toEqual(INK);
		}
	});
});

describe("the two notes are apart", () => {
	it("a stroke and an erase in a block of one note never show in the other", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		s.put(B, v.texts.get(A)!);
		await s.settle();
		const id = idOf(v, B), copy = s.openPane(B), first = s.openPane(A);
		await s.settle();
		const original = originalOf(v);
		s.inBlock(B, `${id}.block1`, (list) => [...list, stroke("in-the-copy")]);
		await s.settle();
		expect(strokesOf(v, `${id}.block1`)).toEqual(["ink1", "in-the-copy"]);
		expect(originalOf(v), "the original after a stroke in the copy").toEqual(original);
		const own = originalOf(v, B, id);
		s.inBlock(A, `${ID}.block2`, () => []);
		s.inBlock(A, `${ID}.block1`, (list) => [...list, stroke("in-the-original")]);
		await s.settle();
		expect(strokesOf(v, `${ID}.block2`)).toEqual([]);
		expect(strokesOf(v, `${ID}.block1`)).toEqual(["ink1", "in-the-original"]);
		expect(originalOf(v, B, id), "the copy after both in the original").toEqual(own);
		copy.close();
		first.close();
	});

	it("a stroke in the original's block that waits for its save as the copy is repaired: in both notes, and saved under its own page", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		const first = s.openPane(A);
		await s.settle();
		s.put(B, v.texts.get(A)!);
		await s.settle(21);
		s.inBlock(A, `${ID}.block1`, (list) => [...list, stroke("just-now")]);
		expect(s.p.store.hasQueuedWrite(`${ID}.block1`), "premise: the stroke is in memory only").toBe(true);
		const copy = s.openPane(B);
		await s.settle();
		copy.close();
		first.close();
		expect(strokesOf(v, `${ID}.block1`), "the original").toEqual(["ink1", "just-now"]);
		await expectWhole(s, B, null, WHOLE, [["ink1", "just-now"], ["ink2"], ["ink3"]]);
	});

	it("an erase in the original's block before the copy is repaired: gone in the copy too, which has the block as it is at that moment", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		const first = s.openPane(A);
		await s.settle();
		s.put(B, v.texts.get(A)!);
		s.inBlock(A, `${ID}.block1`, () => []);
		await s.settle();
		first.close();
		expect(strokesOf(v, `${ID}.block1`), "the original").toEqual([]);
		await expectWhole(s, B, null, WHOLE, [[], ["ink2"], ["ink3"]]);
	});

	it("that save refused: the copy is locked and says so, the stroke goes on waiting for the original, and the next opening makes the copy whole", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		const first = s.openPane(A);
		await s.settle();
		s.put(B, v.texts.get(A)!);
		await s.settle(21);
		s.inBlock(A, `${ID}.block1`, (list) => [...list, stroke("just-now")]);
		let refuse = true;
		s.step = (op, path) => {
			if (refuse && op === "write" && path.includes(`${ID}.block1`)) throw new Error("EBUSY");
		};
		const copy = s.openPane(B);
		await s.settle(400);
		expect(inlineInk.isDuplicateLocked(B), "the copy is locked").toBe(true);
		expect(shown.notices.filter((n) => /carry the same handwriting-page-id/.test(n)), "and says so").toHaveLength(1);
		expect(copy.blocks(), "it draws no block that would look empty and saved").toEqual([]);
		refuse = false;
		copy.close();
		await s.settle();
		s.openPane(B).close();
		await s.settle();
		first.close();
		expect(strokesOf(v, `${ID}.block1`)).toEqual(["ink1", "just-now"]);
		await expectWhole(s, B, null, WHOLE, [["ink1", "just-now"], ["ink2"], ["ink3"]]);
	});

	it("the original's own note page with a stroke that waits is not written by the repair", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		const first = s.openPane(A);
		await s.settle();
		s.put(B, v.texts.get(A)!);
		await s.settle(21);
		const ask = vi.spyOn(s.p.store, "flushPage");
		inlineInk.commitGesture(A, [stroke("loose-too", 200)]);
		const copy = s.openPane(B);
		await s.settle(200);
		expect(idOf(v, B), "premise: the repair has ended").not.toBe(ID);
		expect(ask.mock.calls.map(([id]) => id), "no save of the note's own page was asked for").not.toContain(ID);
		await s.settle();
		copy.close();
		first.close();
		expect(strokesOf(v, ID)).toEqual(["loose", "loose-too"]);
	});
});

describe("a daily note from a template", () => {
	const D = "2026-12-24.md";
	const TEMPLATES: [string, Required<Pick<NoteWith, "body" | "over">>, string, string[]][] = [
		["a date over the block", { body: "# {{date}}\n\nToday\n\nTasks\n", over: ["Tasks"] }, "# Thursday 24 December 2026\n\nToday\n\nTasks\n", ["Tasks"]],
		["a title over and under the block", { body: "# {{title}}\n\nToday\n\n{{title}} ends\n", over: ["Today"] }, "# 2026-12-24\n\nToday\n\n2026-12-24 ends\n", ["Today"]],
		["the block over a line that is a field", { body: "Head\n\n{{date}}\n\nTail\n", over: ["{{date}}"] }, "Head\n\n24 December 2026\n\nTail\n", ["24 December 2026"]],
		["two blocks with a field between", { body: "# {{date}}\n\nMorning\n\n{{time}}\n\nEvening\n", over: ["Morning", "Evening"] }, "# 24 December\n\nMorning\n\n09:15 and some more\n\nEvening\n", ["Morning", "Evening"]],
		["a block at the note's end", { body: "# {{date}}\n\nToday\n", over: ["end"] }, "# Thursday 24 December 2026\n\nToday\n", ["end"]],
		["a block at the end of a text with no last line break", { body: "# {{date}}\n\nToday {{time}}", over: ["end"] }, "# Thursday 24 December 2026\n\nToday 09:15", ["end"]],
		["a line that stands twice", { body: "# {{date}}\n\n- [ ]\n\n- [ ]\n\nNotes\n", over: ["Notes"] }, "# 24 December 2026\n\n- [ ]\n\n- [ ]\n\nNotes\n", ["Notes"]],
		["Windows line ends in the template", { body: "# {{date}}\r\n\r\nToday\r\n\r\nTasks\r\n", over: ["Tasks", "end"] }, "# Thursday 24 December 2026\n\nToday\n\nTasks\n", ["Tasks", "end"]],
		["Windows line ends in the daily note", { body: "# {{date}}\n\nToday\n\nTasks\n", over: ["Tasks", "end"] }, "# Thursday 24 December 2026\r\n\r\nToday\r\n\r\nTasks\r\n", ["Tasks", "end"]],
		["fields filled in with more lines, over the block", { body: "{{weather}}\n\nToday\n\nTasks\n", over: ["Tasks"] }, "Sun\nWind\nRain\n\nToday\n\nTasks\n", ["Tasks"]],
		["fields filled in with more lines, right over the block and under it", { body: "{{weather}}\n\nTasks\n\n{{time}}\n", over: ["Tasks"] }, "Sun\nWind\nRain\n\nTasks\n\n09:15\n10:30\n", ["Tasks"]],
		["the block over a field, under a line that stayed, all fields filled in with more lines", { body: "{{weather}}\n\nHead\n\n{{date}}\n", over: ["{{date}}"] }, "Sun\nWind\nRain\n\nHead\n\n24 December\nand more\n", ["24 December"]],
		["a block at the end, text put under all of the template's", { body: "# Today\n\nTasks\n", over: ["Tasks", "end"] }, "# Today\n\nTasks\nMy own text.\n", ["Tasks", "My own text."]],
		["the same, the template with no last line break", { body: "# Today\n\nTasks", over: ["Tasks", "end"] }, "# Today\n\nTasks\nMy own text.\n", ["Tasks", "My own text."]],
		["the same, a field over the last line", { body: "# {{date}}\n\nTasks\n", over: ["end"] }, "# 24 December 2026\n\nTasks\nMy own text.\n", ["My own text."]],
		["the same, what is put under it ends with the template's last line", { body: "# Today\n\n- [ ]\n", over: ["- [ ]", "end"] }, "# Today\n\n- [ ]\nMy own text.\n\n- [ ]\n", ["- [ ]", "My own text."]],
		["a block at the end, the last line a field", { body: "# Today\n\nTasks {{time}}\n", over: ["end"] }, "# Today\n\nTasks 09:15 and some more\n", ["end"]],
		["a block at the end of a template with empty lines only", { body: "\n\n", over: ["end"] }, "\n\nMy own text.\n", ["end"]],
	];

	it.each(TEMPLATES)("%s, opened as it is made: the blocks stand over the same lines", async (_what, note, text, lines) => {
		const v = await vaultWith(pane, note), s = start(v, pane), before = originalOf(v);
		s.put(D, withId(text));
		const daily = s.openPane(D);
		await s.settle();
		const blocks = lines.map((line, i) => ({ block: `own.block${i + 1}`, line }));
		expect.soft(daily.blocks(), "the editor open all along").toEqual(blocks);
		daily.close();
		await expectWhole(s, D, before, blocks, INK.slice(0, lines.length));
	});

	it.each(TEMPLATES)("%s, not opened", async (_what, note, text, lines) => {
		const v = await vaultWith(pane, note), s = start(v, pane), before = originalOf(v);
		s.put(D, withId(text));
		await s.settle();
		await expectWhole(s, D, before, lines.map((line, i) => ({ block: `own.block${i + 1}`, line })), INK.slice(0, lines.length));
	});

	it("a place that no line tells keeps its offset, and never goes past a line that stands twice", async () => {
		const v = await vaultWith(pane, { body: "Head\n\n- [ ]\n\n- [ ]\n\n{{date}}\n", over: ["{{date}}"] }), s = start(v, pane);
		const from = (JSON.parse(v.files.get(page(ID))!) as { blockPlaces: { from: number }[] }).blockPlaces[0]!.from;
		s.put(D, withId("Head\n\n- [ ]\n\n- [ ]\n\n24 December\nand a line more\n"));
		await s.settle();
		const list = (JSON.parse(v.files.get(page(idOf(v, D)))!) as { blockPlaces: { from: number }[] }).blockPlaces;
		expect(list.map((e) => e.from)).toEqual([from]);
	});

	const REPEATED: [string, string, number, string, number | "offset"][] = [
		["a field over the block grown by lines, the same line three times from the block on", "{{weather}}\n\n- [ ]\n- [ ]\n- [ ]\n", 2, "Sun\nWind\nRain\n\n- [ ]\n- [ ]\n- [ ]\n", 4],
		["the same, the block over the last of the three", "{{weather}}\n\n- [ ]\n- [ ]\n- [ ]\n", 4, "Sun\nWind\nRain\n\n- [ ]\n- [ ]\n- [ ]\n", 6],
		["the same, the daily note with no line break at its end", "{{weather}}\n\n- [ ]\n- [ ]\n- [ ]\n", 3, "Sun\nWind\nRain\n\n- [ ]\n- [ ]\n- [ ]", 5],
		["the text under the block changed too", "{{weather}}\n\n- [ ]\n- [ ]\n\n{{time}}\n", 2, "Sun\nWind\nRain\n\n- [ ]\n- [ ]\n\n09:15\n", "offset"],
		["only empty lines under the block", "{{weather}}\n\n- [ ]\n- [ ]\n\n\n", 4, "Sun\nWind\nRain\n\n- [ ]\n- [ ]\n\n\n", "offset"],
		["one short line ends both texts by chance, nothing over the block changed", "Head\n\n- [ ]\n\n- [ ]\n", 4, "Head\n\n- [ ]\n\n- [ ]\n\nMore\n\n- [ ]\n", 4],
		["one short line ends both texts by chance, the text over the block changed", "{{weather}}\n\n- [ ]\n\n- [ ]\n", 4, "Sun\nWind\n\n- [ ]\n\n- [ ]\n\nMore\n\n- [ ]\n", "offset"],
		["the text under the block stands in the note as the end of a longer line", "# {{date}}\n\nrun\n\nrun\n", 2, "# 24 December\n\nrun\n\nmade a run\n\nrun\n", "offset"],
	];

	it.each(REPEATED)("no line of its own near the block, %s", async (_what, body, over, text, line) => {
		const v = await vaultWith(pane, { body, over: [over] }), s = start(v, pane);
		s.put(D, withId(text));
		await s.settle();
		expect(placesOf(v, D)).toEqual([{ block: "own.block1", from: line === "offset" ? startOfLine(withId(body), over) : startOfLine(withId(text), line) }]);
		expect(strokesOf(v, `${idOf(v, D)}.block1`)).toEqual(["ink1"]);
	});
});

describe("the open copy", () => {
	it("a line typed on top of the copy while it waits: the next save of the copy names its own blocks, at their lines", async () => {
		const v = await vaultWith(pane), s = start(v, pane), before = originalOf(v);
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		copy.type("First", "Typed on top.\n\n");
		await s.settle();
		inlineInk.commitGesture(B, [stroke("in-the-copy", 200)]);
		await s.settle();
		expect.soft(copy.blocks()).toEqual(WHOLE);
		copy.close();
		const id = await expectWhole(s, B, before);
		expect(strokesOf(v, id), "the stroke is in the copy's page").toEqual(["loose", "in-the-copy"]);
	});

	it("a line typed at the end of the copy while it waits: the block that stood under the last line stands over the typed one", async () => {
		const v = await vaultWith(pane), s = start(v, pane), before = originalOf(v);
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		copy.type("end", "Typed at the end.\n");
		await s.settle();
		const blocks = [...WHOLE.slice(0, 2), { block: "own.block3", line: "Typed at the end." }];
		expect.soft(copy.blocks()).toEqual(blocks);
		copy.close();
		await expectWhole(s, B, before, blocks);
	});

	it("its first read held till after the repair: the next save names its own blocks", async () => {
		const v = await vaultWith(pane), s = start(v, pane), before = originalOf(v);
		let go = (): void => {};
		const held = new Promise<void>((run) => (go = run));
		let reads = 0;
		s.step = (op, path) => (op === "read" && path === page(ID) && ++reads === 1 ? held : undefined);
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle(3000);
		go();
		await s.settle();
		inlineInk.commitGesture(B, [stroke("in-the-copy", 200)]);
		await s.settle();
		copy.close();
		const id = await expectWhole(s, B, before);
		expect(strokesOf(v, id)).toContain("in-the-copy");
	});

	it("drawn on while its id line is refused, linked at the next try: its own blocks once each, with the stroke", async () => {
		const v = await vaultWith(pane), s = start(v, pane), before = originalOf(v);
		let refuse = 1;
		s.step = (op) => (op === "process" && refuse-- > 0 ? new Promise<void>((_, stop) => void setTimeout(() => stop(new Error("EBUSY")), 500)) : undefined);
		s.put(B, v.texts.get(A)!);
		await s.settle(21);
		const copy = s.openPane(B);
		await s.settle(100);
		inlineInk.commitGesture(B, [stroke("in-the-copy", 200)]);
		await s.settle(4000);
		expect(inlineInk.isDuplicateLocked(B), "premise: locked").toBe(true);
		copy.close();
		await s.settle();
		s.openPane(B).close();
		await s.settle();
		inlineInk.commitGesture(B, [stroke("after", 220)]);
		await s.settle();
		const id = await expectWhole(s, B, before);
		expect(strokesOf(v, id)).toEqual(["loose", "in-the-copy", "after"]);
	});

	it("drawn on before Obsidian knows the copy, its id line refused: once it has its own id its blocks stand at their lines", async () => {
		const v = await vaultWith(pane), s = start(v, pane), before = originalOf(v);
		let refuse = true;
		s.step = (op, path) => {
			if (refuse && op === "process" && path === B) throw new Error("EBUSY");
		};
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle(5);
		inlineInk.commitGesture(B, [stroke("in-the-copy", 200)]);
		await s.settle(3000);
		refuse = false;
		copy.close();
		s.openPane(B).close();
		await s.settle();
		expect(strokesOf(v, await expectWhole(s, B, before))).toContain("in-the-copy");
	});

	it.each([200, 1500])("Obsidian shows the new id %i ms late: the editor left open gets the blocks and their pictures are written, with no hand on it", async (lag) => {
		const v = await vaultWith(pane), s = start(v, pane, { lag }), before = originalOf(v);
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle();
		expect.soft(copy.blocks()).toEqual(WHOLE);
		const pictures = [1, 2, 3].map((n) => `Original 1.block${n}.svg`);
		expect.soft([...v.files.keys()].filter((f) => f.startsWith("Original 1.")).sort(), "the copy's pictures beside it").toEqual(pictures);
		copy.close();
		await expectWhole(s, B, before);
	});

	it("Obsidian shows the new id before the repair has ended", async () => {
		const v = await vaultWith(pane), s = start(v, pane, { lag: -1 }), before = originalOf(v);
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle();
		expect.soft(copy.blocks()).toEqual(WHOLE);
		copy.close();
		await expectWhole(s, B, before);
	});

	it("an entry of the copy's own that is not one of the original's stays", async () => {
		const v = await vaultWith(pane), s = start(v, pane), foreign = { pageId: "elsewhere.block4", from: 3 };
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle(5);
		void inlineInk.setBlockPlaces(B, (list) => [...list, foreign]);
		await s.settle();
		inlineInk.commitGesture(B, [stroke("in-the-copy", 200)]);
		await s.settle();
		copy.close();
		const raw = JSON.parse(v.files.get(page(idOf(v, B)))!) as { blockPlaces: { pageId: string }[] };
		const id = idOf(v, B);
		expect(raw.blockPlaces.map((e) => e.pageId)).toEqual([`${id}.block1`, `${id}.block2`, `${id}.block3`, "elsewhere.block4"]);
	});
});

describe("the open original", () => {
	it("typed on, its places not saved yet: the copy's blocks stand over the lines of the text it was copied with", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		const first = s.openPane(A);
		await s.settle();
		first.type("First", "Typed on top of the original.\n\n");
		first.save();
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle();
		copy.close();
		first.close();
		await expectWhole(s, B, null);
	});

	it("typed on and not saved at all: the copy has the older text, and its blocks at their lines there", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		const first = s.openPane(A);
		await s.settle();
		first.type("First", "Typed on top of the original.\n\n");
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle();
		copy.close();
		first.close();
		await expectWhole(s, B, null);
	});

	it("typed on and not saved, with a piece of it in an editor opened before: the blocks still go by the editor of the whole note", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		const piece = s.openPane(A, editorInfoField.init(() => ({ file: s.file(A), subpath: "#First" }) as never), false);
		const first = s.openPane(A);
		await s.settle();
		expect(piece.blocks(), "premise: the piece draws none").toEqual([]);
		first.type("First", "Typed on top of the original.\n\n");
		first.save();
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle(200);
		expect(idOf(v, B), "premise: the repair has ended").not.toBe(ID);
		expect(listOf(v, B), "the list as the repair wrote it").toEqual(WHOLE);
		await s.settle();
		copy.close();
		piece.close();
		first.close();
		await expectWhole(s, B, null);
	});

	it("a block inside a folded section: in the copy it stands over its line", async () => {
		const v = await vaultWith(pane, { body: "# One\n\nHidden words\n\nMore hidden words\n\n# Two\n\nShown\n", over: ["More hidden", "Shown"] }), s = start(v, pane), before = originalOf(v);
		const first = s.openPane(A);
		await s.settle();
		first.fold("# One", "More hidden words");
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle();
		copy.close();
		first.close();
		await expectWhole(s, B, before, [{ block: "own.block1", line: "More hidden words" }, { block: "own.block2", line: "Shown" }], INK.slice(0, 2));
	});

	it("a block with no place in the list, drawn at the original's end: the copy has it there too", async () => {
		const v = await vaultWith(pane, { over: ["Second"] });
		v.files.set(page(`${ID}.block2`), blockPage(`${ID}.block2`, ["ink2"]));
		const s = start(v, pane), first = s.openPane(A);
		await s.settle();
		expect(first.blocks().map((b) => b.block), "premise: the original draws both").toEqual(["own.block1", "own.block2"]);
		s.put(B, v.texts.get(A)!);
		await s.settle();
		first.close();
		const id = idOf(v, B);
		expect((await s.draws(B)).map((b) => b.block)).toEqual(["own.block1", "own.block2"]);
		expect([1, 2].map((n) => strokesOf(v, `${id}.block${n}`))).toEqual([["ink1"], ["ink2"]]);
	});

	it("its only block has no place in the list, so the list names none: the copy has it, at its end", async () => {
		const v = await vaultWith(pane, { over: [] });
		v.files.set(page(`${ID}.block1`), blockPage(`${ID}.block1`, ["ink1"]));
		const s = start(v, pane), first = s.openPane(A);
		await s.settle();
		expect(first.blocks().map((b) => b.block), "premise: the original draws it").toEqual(["own.block1"]);
		s.put(B, v.texts.get(A)!);
		await s.settle();
		first.close();
		expect((await s.draws(B)).map((b) => b.block)).toEqual(["own.block1"]);
		expect(strokesOf(v, `${idOf(v, B)}.block1`)).toEqual(["ink1"]);
	});
});

describe("what the list names", () => {
	it("a place an undo took out, a block listed twice, another note's entry and one this build cannot read: each as in the original", async () => {
		const more = [{ pageId: `${ID}.block4`, from: withId(BODY).indexOf("Third"), out: true }, { pageId: `${ID}.block1`, from: 0 }, { pageId: "elsewhere.block1", from: 3 }, { later: "a build to come" }];
		const v = await vaultWith(pane, { more }), s = start(v, pane);
		v.files.set(page(`${ID}.block4`), blockPage(`${ID}.block4`, []));
		s.put(B, v.texts.get(A)!);
		await s.settle();
		const id = idOf(v, B);
		const lists = [ID, id].map((x) => (JSON.parse(v.files.get(page(x))!) as { blockPlaces: unknown[] }).blockPlaces);
		expect(JSON.stringify(lists[1])).toBe(JSON.stringify(lists[0]).split(`"${ID}.block`).join(`"${id}.block`));
		expect(strokesOf(v, `${id}.block4`), "the page of the place taken out").toEqual([]);
	});

	it("a page whose embed line was taken out of the text is no block of the copy", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		v.files.set(page(`${ID}.block9`), blockPage(`${ID}.block9`, ["old"], { unknownTop: {} }));
		s.put(B, v.texts.get(A)!);
		await s.settle();
		expect(blockIdsIn(v).filter((x) => x.startsWith(idOf(v, B)))).toEqual([1, 2, 3].map((n) => `${idOf(v, B)}.block${n}`));
	});

	const PASSED: [string, (v: Vault, file: string) => void][] = [
		["is not on this device yet", (v, file) => v.files.delete(file)],
		["is damaged", (v, file) => v.files.set(file, v.files.get(file)!.slice(0, 80))],
		["is from a newer version", (v, file) => v.files.set(file, v.files.get(file)!.replace(/"schemaVersion": ?\d+/, '"schemaVersion":999'))],
	];
	it.each(PASSED)("a block page that %s: the copy is repaired, with no lock, the block's place turned and the others whole", async (_what, change) => {
		const v = await vaultWith(pane), file = page(`${ID}.block2`), was = v.files.get(file);
		change(v, file);
		expect(v.files.get(file), "premise: the file is changed").not.toBe(was);
		const s = start(v, pane), before = originalOf(v);
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle();
		copy.close();
		const id = idOf(v, B);
		expect(id).not.toBe(ID);
		expect(inlineInk.isDuplicateLocked(B)).toBe(false);
		expect(listOf(v, B)).toEqual(WHOLE);
		expect([1, 2, 3].map((n) => strokesOf(v, `${id}.block${n}`))).toEqual([["ink1"], null, ["ink3"]]);
		expect(originalOf(v)).toEqual(before);
	});

	it("a block page whose read fails: locked with a message, and whole at the next opening", async () => {
		const v = await vaultWith(pane), s = start(v, pane), before = originalOf(v);
		let refuse = true;
		s.step = (op, path) => {
			if (refuse && op === "read" && path === page(`${ID}.block2`)) throw new Error("EBUSY");
		};
		s.put(B, v.texts.get(A)!);
		const copy = s.openPane(B);
		await s.settle(3000);
		expect(inlineInk.isDuplicateLocked(B)).toBe(true);
		expect(shown.notices).not.toEqual([]);
		expect(inkFiles(v).filter((f) => !f.includes(ID)), "nothing was written").toEqual([]);
		refuse = false;
		copy.close();
		s.openPane(B).close();
		await s.settle();
		await expectWhole(s, B, before);
	});

	it("the note's Slides ink goes with it", async () => {
		const v = await vaultWith(pane), deck = slidesSidecarId(ID);
		v.files.set(page(deck), serializePage({ ...emptyPage(deck), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 }, slides: [{ index: 0, hash: "1a2b3c4d" }], strokes: [stroke("on-the-deck")] }));
		const s = start(v, pane), before = originalOf(v);
		s.put(B, v.texts.get(A)!);
		await s.settle();
		const id = await expectWhole(s, B, before);
		expect(strokesOf(v, slidesSidecarId(id))).toEqual(["on-the-deck"]);
	});
});

describe("a copy of a note with no block, and a note that is no copy", () => {
	const CALLS: Record<string, string[]> = {
		"not opened": [
			"exists .handwriting/<old>.json",
			"exists handwriting/<old>.json",
			"exists .handwriting/<old>.json",
			"exists .handwriting/<new>.json",
			"read .handwriting/<old>.json",
			"exists .handwriting",
			"write .handwriting/<new>.json.tmp",
			"rename .handwriting/<new>.json.tmp -> .handwriting/<new>.json",
			"stat .handwriting/<new>.json",
			"exists .handwriting/<old>.slides.json",
			"exists handwriting/<old>.slides.json",
			"exists .handwriting/<old>.slides.json",
			"process Original 1.md",
		],
		"opened at once": [
			"exists .handwriting/<old>.json",
			"exists handwriting/<old>.json",
			"exists .handwriting/<old>.json",
			"exists .handwriting/<new>.json",
			"read .handwriting/<old>.json",
			"exists .handwriting",
			"write .handwriting/<new>.json.tmp",
			"rename .handwriting/<new>.json.tmp -> .handwriting/<new>.json",
			"stat .handwriting/<new>.json",
			"exists .handwriting/<old>.slides.json",
			"exists handwriting/<old>.slides.json",
			"exists .handwriting/<old>.slides.json",
			"process Original 1.md",
			"exists .handwriting/<new>.json",
			"exists .handwriting/<new>.json",
			"stat .handwriting/<new>.json",
			"read .handwriting/<new>.json",
			"list .handwriting",
			"exists .handwriting/<new>+save-local.json.tmp",
			"exists .handwriting/<new>.json.tmp",
			"exists .handwriting/<new>.json.flush",
			"stat .handwriting/<new>.json.flush",
			"list .handwriting",
			"list handwriting",
		],
		"no copy at all": [
			"exists .handwriting/<old>.json",
			"exists handwriting/<old>.json",
			"exists .handwriting/<old>.json",
			"stat .handwriting/<old>.json",
			"read .handwriting/<old>.json",
			"list .handwriting",
			"exists .handwriting/<old>+save-local.json.tmp",
			"exists .handwriting/<old>.json.tmp",
			"exists .handwriting/<old>.json.flush",
			"stat .handwriting/<old>.json.flush",
			"list .handwriting",
			"stat Original.block1.svg",
			"stat Original.block2.svg",
			"stat Original.block3.svg",
			"exists .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block2.json",
			"exists .handwriting/<old>.block3.json",
			"list handwriting",
			"exists handwriting/<old>.block1.json",
			"exists handwriting/<old>.block2.json",
			"exists handwriting/<old>.block3.json",
			"read Original.block1.svg",
			"read Original.block2.svg",
			"read Original.block3.svg",
			"exists .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block2.json",
			"exists .handwriting/<old>.block3.json",
			"exists handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block2.json",
			"exists .handwriting/<old>.block3.json",
			"stat .handwriting/<old>.block1.json",
			"stat .handwriting/<old>.block2.json",
			"stat .handwriting/<old>.block3.json",
			"read .handwriting/<old>.block1.json",
			"read .handwriting/<old>.block1.json",
			"read .handwriting/<old>.block2.json",
			"read .handwriting/<old>.block3.json",
			"exists .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block2.json",
			"exists .handwriting/<old>.block3.json",
			"exists .handwriting/<old>.block2.json",
			"stat .handwriting/<old>.block1.json",
			"stat .handwriting/<old>.block2.json",
			"stat .handwriting/<old>.block3.json",
			"exists .handwriting/<old>.block1+save-local.json.tmp",
			"exists .handwriting/<old>.block2+save-local.json.tmp",
			"exists .handwriting/<old>.block3+save-local.json.tmp",
			"read .handwriting/<old>.block2.json",
			"read .handwriting/<old>.block1.json",
			"read .handwriting/<old>.block2.json",
			"read .handwriting/<old>.block3.json",
			"exists .handwriting/<old>.block1.json.tmp",
			"exists .handwriting/<old>.block2.json.tmp",
			"exists .handwriting/<old>.block3.json.tmp",
			"exists .handwriting/<old>.block3.json",
			"exists .handwriting/<old>.block1+save-local.json.tmp",
			"exists .handwriting/<old>.block2+save-local.json.tmp",
			"exists .handwriting/<old>.block3+save-local.json.tmp",
			"exists .handwriting/<old>.block1.json.flush",
			"exists .handwriting/<old>.block2.json.flush",
			"exists .handwriting/<old>.block3.json.flush",
			"read .handwriting/<old>.block3.json",
			"exists .handwriting/<old>.block1.json.tmp",
			"exists .handwriting/<old>.block2.json.tmp",
			"exists .handwriting/<old>.block3.json.tmp",
			"stat .handwriting/<old>.block1.json.flush",
			"stat .handwriting/<old>.block2.json.flush",
			"stat .handwriting/<old>.block3.json.flush",
			"exists .handwriting/<old>.block1.json.flush",
			"exists .handwriting/<old>.block2.json.flush",
			"exists .handwriting/<old>.block3.json.flush",
			"stat .handwriting/<old>.block1.json.flush",
			"stat .handwriting/<old>.block2.json.flush",
			"stat .handwriting/<old>.block3.json.flush",
			"exists Original.block2.svg",
			"stat Original.block2.svg",
			"read Original.block2.svg",
			"exists Original.block3.svg",
			"stat Original.block3.svg",
			"read Original.block3.svg",
			"exists Original.block1.svg",
			"stat Original.block1.svg",
			"read Original.block1.svg",
			"stat Original.block1.svg",
			"stat Original.block2.svg",
			"stat Original.block3.svg",
			"exists .handwriting/<old>.json",
			"exists .handwriting",
			"exists .handwriting/<old>+save-local.json.tmp",
			"exists .handwriting/<old>.json.tmp",
			"write .handwriting/<old>+save-local.json.tmp",
			"exists .handwriting/<old>.json",
			"stat .handwriting/<old>.json",
			"exists .handwriting/<old>.conflict-1.json",
			"rename .handwriting/<old>.json -> .handwriting/<old>.conflict-1.json",
			"read .handwriting/<old>.conflict-1.json",
			"exists .handwriting/<old>.json",
			"rename .handwriting/<old>+save-local.json.tmp -> .handwriting/<old>.json",
			"read .handwriting/<old>.json",
			"read .handwriting/<old>.conflict-1.json",
			"remove .handwriting/<old>.conflict-1.json",
			"stat .handwriting/<old>.json",
			"exists .handwriting/<old>.block1.json",
			"exists .handwriting",
			"exists .handwriting/<old>.block1+save-local.json.tmp",
			"exists .handwriting/<old>.block1.json.tmp",
			"write .handwriting/<old>.block1+save-local.json.tmp",
			"exists .handwriting/<old>.block1.json",
			"stat .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block1.conflict-1005.json",
			"rename .handwriting/<old>.block1.json -> .handwriting/<old>.block1.conflict-1005.json",
			"read .handwriting/<old>.block1.conflict-1005.json",
			"exists .handwriting/<old>.block1.json",
			"rename .handwriting/<old>.block1+save-local.json.tmp -> .handwriting/<old>.block1.json",
			"read .handwriting/<old>.block1.json",
			"read .handwriting/<old>.block1.conflict-1005.json",
			"remove .handwriting/<old>.block1.conflict-1005.json",
			"stat .handwriting/<old>.block1.json",
			"exists Original.block1.svg",
			"stat Original.block1.svg",
			"read .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block1.json",
			"read .handwriting/<old>.block1.json",
			"read Original.block1.svg",
			"modify Original.block1.svg",
			"list .handwriting",
			"stat Original.block1.svg",
			"list handwriting",
			"read Original.block1.svg",
			"stat Original.block1.svg",
			"exists .handwriting/<old>.block2.json",
			"read .handwriting/<old>.block2.json",
			"exists .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block3.json",
			"exists .handwriting/<old>.block1.json",
			"read .handwriting/<old>.block3.json",
			"stat .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block1.json",
			"read .handwriting/<old>.block1.json",
			"read .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.block1+save-local.json.tmp",
			"exists .handwriting/<old>.block1.json.tmp",
			"exists .handwriting/<old>.block1.json.flush",
			"stat .handwriting/<old>.block1.json.flush",
			"exists Original.block1.svg",
			"stat Original.block1.svg",
			"list .handwriting",
			"list handwriting",
			"exists .handwriting/<old>.block2.json",
			"read .handwriting/<old>.block2.json",
			"exists .handwriting/<old>.block3.json",
			"read .handwriting/<old>.block3.json",
			"exists .handwriting/<old>.block1.json",
			"read .handwriting/<old>.block1.json",
			"exists .handwriting/<old>.json",
			"exists .handwriting",
			"exists .handwriting/<old>+save-local.json.tmp",
			"exists .handwriting/<old>.json.tmp",
			"write .handwriting/<old>+save-local.json.tmp",
			"exists .handwriting/<old>.json",
			"stat .handwriting/<old>.json",
			"exists .handwriting/<old>.conflict-1008.json",
			"rename .handwriting/<old>.json -> .handwriting/<old>.conflict-1008.json",
			"read .handwriting/<old>.conflict-1008.json",
			"exists .handwriting/<old>.json",
			"rename .handwriting/<old>+save-local.json.tmp -> .handwriting/<old>.json",
			"read .handwriting/<old>.json",
			"read .handwriting/<old>.conflict-1008.json",
			"remove .handwriting/<old>.conflict-1008.json",
			"stat .handwriting/<old>.json",
		],
	};
	it.each(["not opened", "opened at once"])("a copy without blocks, the same calls on the disk in the same order, and the same bytes: %s", async (how) => {
		const v = await vaultWith(pane, { over: [] }), s = start(v, pane), was = v.files.get(page(ID))!;
		await s.settle();
		s.trace.length = 0;
		s.put(B, v.texts.get(A)!);
		const copy = how === "opened at once" ? s.openPane(B) : null;
		await s.settle();
		copy?.close();
		const id = idOf(v, B);
		expect(v.files.get(page(id))).toBe(was.split(ID).join(id));
		expect(shown.notices).toEqual([REPAIRED]);
		expect(s.trace.map((l) => l.split(id).join("<new>").split(ID).join("<old>"))).toEqual(CALLS[how]);
	});

	it("a note with its blocks, opened, typed on, drawn on and closed, makes the same calls: no copy at all", async () => {
		const v = await vaultWith(pane), s = start(v, pane);
		await s.settle();
		s.trace.length = 0;
		const own = s.openPane(A);
		await s.settle();
		own.type("First", "Typed on top.\n\n");
		inlineInk.commitGesture(A, [stroke("loose-too", 200)]);
		s.inBlock(A, `${ID}.block1`, (list) => [...list, stroke("just-now")]);
		await s.settle();
		own.close();
		await s.settle();
		expect(s.trace.map((l) => l.split(ID).join("<old>"))).toEqual(CALLS["no copy at all"]);
	});
});

describe("two notes merged into one, blocks and loose ink in both", () => {
	const KEPT = "Kept.md", K = "2c670000-0000-4000-8000-00000000000c";
	const MERGED: [string, string, string, number | "end"][] = [
		["every line stands once", "Kept one.\n\nKept two.\n\nKept three.\n", "Other one.\n\nOther two.\n\nOther three.\n", 2],
		["two daily notes, a line of its own over the block", "## Morning\n\nWoke up.\n\n## Tasks\n\nKept task.\n", "## Morning\n\nRan.\n\n## Tasks\n\nOther task.\n", 4],
		["two daily notes, the block between two headings of both", "## Morning\n\n## Tasks\n\nKept task.\n", "## Morning\n\n## Tasks\n\nOther task.\n", 2],
		["two daily notes with nothing else written", "## Morning\n\n## Tasks\n\n## Evening\n", "## Morning\n\n## Tasks\n\n## Evening\n", 2],
		["the same list in both", "Kept.\n\n- [ ] run\n- [ ] read\n", "- [ ] run\n- [ ] read\n\nOther.\n", 1],
		["the block at the other note's end", "Kept one.\n\nKept two.\n", "Other one.\n", "end"],
	];
	const OPEN = ["neither note open", "the kept note open", "both open"] as const;

	async function merged(kept: string, other: string, over: number | "end", open: string, hear: (s: Session, gone: () => Promise<void>) => Promise<void>) {
		const v = await vaultWith(pane, { body: other, over: [over], loose: ["other-loose"] });
		addNote(v, { id: K, path: KEPT, body: kept, over: [0], loose: ["kept-loose"] });
		const s = start(v, pane);
		await s.settle();
		const keptPane = open === "neither note open" ? null : s.openPane(KEPT), otherPane = open === "both open" ? s.openPane(A) : null;
		await s.settle();
		const own = new Map([...v.files].filter(([f]) => f.includes(K)));
		const vault = s.p.app.vault as unknown as { process(f: unknown, change: () => string): Promise<string> };
		await vault.process(s.file(KEPT), () => withId(`${kept}\n${other}`));
		await hear(s, async () => {
			otherPane?.close();
			await s.trash(A);
		});
		await s.settle(60000);
		keptPane?.close();
		await s.settle();
		const id = idOf(v, KEPT), text = v.texts.get(KEPT)!;
		expect(new Map([...v.files].filter(([f]) => f.includes(K))), "the kept note's own block and ink stay under its old id, byte for byte").toEqual(own);
		expect(strokesOf(v, `${id}.block1`), "the block's ink").toEqual(["ink1"]);
		expect(await s.draws(KEPT), "one block is drawn").toHaveLength(1);
		return { s, v, id, from: placesOf(v, KEPT).filter((e) => e.block === "own.block1").map((e) => e.from), place: over === "end" ? text.length : startOfLine(text, `${kept}\n`.split("\n").length - 1 + over) };
	}

	it.each(MERGED.flatMap(([what, ...note]) => OPEN.map((open) => [what, open, ...note] as const)))("%s, %s: the other note's block stands over its line in the text that came in", async (_what, open, kept, other, over) => {
		const m = await merged(kept, other, over, open, async (s, gone) => {
			await s.settle(50);
			await gone();
		});
		expect([ID, K], "premise: the kept note got a page id of its own").not.toContain(m.id);
		expect(m.from).toEqual([m.place]);
		expect(strokesOf(m.v, m.id)).toEqual([open === "neither note open" ? "other-loose" : "kept-loose"]);
		expect((await m.s.recover()).map((f) => f.replace(m.id, "own").replace(/-\d+[.]json$/, ".json")).sort()).toEqual(
			[page(`${K}.block1`), page(K), page("own.conflict"), page(`${ID}.block1`), `.handwriting/trash/${ID}.json`].sort());
	});

	it.each(OPEN)("%s, the delete heard at each file step: once the other note's text is gone before the repair has ended, the kept note goes on as that note, its block where it was saved", async (open) => {
		const [, kept, other, over] = MERGED[2]!, ends: string[] = [];
		for (let n = 1, more = true; more; n++) {
			const m = await merged(kept, other, over, open, async (s, gone) => {
				let k = 0, done: Promise<void> | null = null;
				s.step = () => {
					if (++k === n) done = gone();
				};
				await s.settle(12000);
				s.step = null;
				more = done !== null;
				await (done ?? gone());
			});
			const goesOn = m.id === ID;
			expect(m.from, `step ${n}`).toEqual([goesOn ? startOfLine(withId(other), over as number) : m.place]);
			ends.push(goesOn ? "goes on as the other note" : "a copy");
			m.s.end();
		}
		expect([...new Set(ends)], "first the one end, then the other").toEqual(["goes on as the other note", "a copy"]);
		expect(ends.lastIndexOf("goes on as the other note"), "and no way back").toBeLessThan(ends.indexOf("a copy"));
	});
});

describe("the other notes", () => {
	it("a note of its own beside them keeps its blocks and its bytes", async () => {
		const v = await vaultWith(pane), other = "1b670000-0000-4000-8000-00000000000b";
		addNote(v, { id: other, path: "Other.md" });
		const s = start(v, pane);
		await s.settle();
		const before = originalOf(v, "Other.md", other);
		s.put(B, v.texts.get(A)!);
		await s.settle();
		expect(originalOf(v, "Other.md", other)).toEqual(before);
		expect(touchesOf(s, "Other.md", other)).toEqual([]);
	});
});
