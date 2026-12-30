import { beforeEach, describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, serializePageSliced } from "../model/PageData";

const SIG = { width: 987, fontPx: 10, charWidth: 5 }, PATH = "note.md", PX = 1 / 1.2, ROW = 15;
const OVER = Array.from({ length: 8 }, () => 52.66 / 8), UNDER = Array.from({ length: 30 }, () => 15);
const INK = [["on", 52.66 + 35], ["under", 52.66 + 65], ["next", 52.66 + 80], ["far-under", 52.66 + 400]] as const;

const stroke = (id: string, y: number): InkStroke => {
	const points = [0, 1, 2, 3].map((i) => ({ x: 40 + i * 4, y: y / PX + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
};
const tops = (heights: readonly number[]): number[] => heights.reduce((t, h) => [...t, t.at(-1)! + h], [0]);

function editor(doc: Text, map: number[], strokes: InkStroke[]) {
	const at = { doc, map, shown: map, out: false, painted: true, old: false };
	const layout = (): LineLayout => {
		const held = tops(at.map);
		return {
			lines: at.doc.lines, lineText: (n: number) => at.doc.line(n).text, lineTop: (n: number) => held[n - 1]!, pxPerWorld: PX, old: at.old, row: ROW, text: () => true,
		} as LineLayout;
	};
	const anchors = new LineAnchors(layout, () => false, () => !at.out);
	anchors.setSignature(SIG);
	const note = {
		at, anchors, strokes,
		change: (spec: { from: number; to?: number; insert?: string }, guess: number[], shown: number[]) => {
			const before = at.doc, changes = ChangeSet.of(spec, before.length);
			Object.assign(at, { doc: changes.apply(before), map: guess, shown });
			anchors.docChanged(PATH, note.strokes, before, changes, at.doc);
			anchors.drawn(anchors.changedLines.from, anchors.changedLines.to, false);
		},
		frame: () => {
			if (!at.out) at.map = at.shown;
			anchors.closeWindow(PATH, note.strokes);
			if (!at.out) anchors.drawn(1, at.doc.lines, true, true), anchors.layoutChanged(PATH, note.strokes, "measure");
			if (at.painted) note.read();
		},
		read: () => {
			const seen = tops(at.shown);
			anchors.boxesRead(PATH, note.strokes, new Map(anchors.boxLines(PATH, note.strokes, 1, at.doc.lines).map((n) => [n, seen[n - 1]! / PX])), 1);
		},
		write: (id: string, y: number) => {
			const s = stroke(id, y);
			anchors.anchorNew(PATH, s);
			note.strokes = [...note.strokes, s];
			anchors.strokesFor(PATH, note.strokes);
		},
		page: () => Object.assign(emptyPage("guess-saved"), { strokes: note.strokes }),
		save: () => serializePage(note.page()),
		stands: () => Object.fromEntries(note.strokes.map((s) => [s.id, Math.round((anchors.strokesFor(PATH, note.strokes).find((c) => c.id === s.id)!.bbox.y - s.bbox.y) * 100) / 100])),
	};
	return note;
}
function opened(file: string, of: ReturnType<typeof editor>) {
	const note = editor(of.at.doc, of.at.shown, parsePage(file, "guess-saved").data.strokes);
	note.anchors.drawn(1, of.at.doc.lines);
	note.anchors.drawn(1, of.at.doc.lines, true, true);
	note.anchors.layoutChanged(PATH, note.strokes, "measure");
	return note;
}
let onRecord = true;
function start(rows = 60) {
	const words = [...OVER.map((_, i) => `line ${i + 1} over it`), "the paragraph " + "of many words ".repeat(20), ...UNDER.map((_, i) => `line ${i + 1} under it`)];
	const heights = [...OVER, rows, ...UNDER], note = editor(Text.of(words), heights, INK.map(([id, y]) => stroke(id, y)));
	for (const s of note.strokes) note.anchors.anchorNew(PATH, s);
	for (const measure of [false, true]) note.anchors.drawn(1, heights.length, true, measure);
	if (!onRecord) note.anchors.drawn(heights.length - 5, heights.length);
	note.read();
	expect(note.stands(), "premise: before").toEqual(STILL);
	return note;
}
const STILL = Object.fromEntries(INK.map(([id]) => [id, 0]));
const NEW = "a line from outside\n", lineAt = (n: ReturnType<typeof editor>, line: number) => n.at.doc.line(line).from;
const lines = (file: string): number[] => JSON.parse(file).strokes.map((s: InkStroke) => s.lineAnchor?.line);
const TIES = (rows?: number): number[] => lines(start(rows).save()).map((n) => n + 1);
const off = (guessed: number, painted: number) => Object.fromEntries(INK.map(([id]) => [id, Math.round(((painted - Math.round(guessed / ROW) * ROW) / PX) * 100) / 100 + 0]));
function out(guess: [number, number] = [16.01, 29], shown: [number, number] = [15, 60]) {
	const note = start(shown[1]);
	note.at.out = true;
	note.change({ from: lineAt(note, 9), insert: NEW }, [...OVER, ...guess, ...UNDER], [...OVER, ...shown, ...UNDER]);
	expect(note.anchors.changePaths, "premise: the road").toMatchObject(onRecord ? { lazy: 1, eager: 0 } : { lazy: 0, eager: 1 });
	return note;
}

describe.each([["the changed lines drawn", true], ["the changed lines read once, not drawn now", false]] as [string, boolean][])("a page written while the editor only guesses the changed lines, %s", (_, recorded) => {
	beforeEach(() => void (onRecord = recorded));

	it.each([
		["too low, a paragraph of four rows", [16.01, 29], [15, 60]],
		["too high, a paragraph of two rows", [16.01, 75], [15, 30]],
		["right, lines of one row", [15, 15], [15, 15]],
		["too low, the new line a row short too", [31, 29], [45, 60]],
	] as [string, [number, number], [number, number]][])("guessed %s: opened again the ink stands beside its words, whole, off by no more than the rows the new line was guessed short", (_, guess, shown) => {
		const note = out(guess, shown), OFF = off(guess[0], shown[0]);
		expect.soft(note.stands(), "on the screen, at the change").toEqual(STILL);
		note.frame();
		expect.soft(note.stands(), "on the screen, the text out of the pane").toEqual(OFF);
		const file = note.save(), again = opened(file, note);
		expect.soft(lines(file), "each on its own words' line").toEqual(TIES(shown[1]));
		expect.soft(again.stands(), "opened again").toEqual(OFF);
		expect.soft(opened(again.save(), note).stands(), "and once more").toEqual(OFF);
	});

	it("the text back in the pane before the save, or after it: the ink stands, and the next save holds the same", () => {
		for (const first of [false, true]) {
			const note = out();
			note.frame();
			if (first) note.save();
			note.at.out = false;
			note.frame();
			expect.soft(note.stands(), `the text back, ${first ? "saved before" : "not saved"}`).toEqual(STILL);
			expect.soft(note.anchors.windowOpen).toBe(false);
			expect.soft(opened(note.save(), note).stands(), "opened again").toEqual(STILL);
		}
	});

	it("a stroke written beside the painted text then stands where it was written: saved, with the text back, and saved again", () => {
		const note = out();
		note.frame();
		note.write("new", 52.66 + 15 + 60 + 7);
		note.frame();
		const all = { ...STILL, new: 0 };
		expect.soft(opened(note.save(), note).stands(), "opened again").toEqual(all);
		note.at.out = false;
		note.frame();
		expect.soft(note.stands(), "the text back").toEqual(all);
		expect.soft(opened(note.save(), note).stands(), "and opened again after that").toEqual(all);
	});

	it.each([
		["a second line over the paragraph", 9, 9, NEW, [16.01, 16.01, 29], [15, 15, 60]],
		["the new line taken out again", 9, 10, "", [29], [60]],
		["words put into the paragraph, a row more", 10, 10, "more of them ".repeat(6), [16.01, 44], [15, 75]],
	] as [string, number, number, string, number[], number[]][])("%s, still out of the pane: opened again the ink stands, and nothing is left of it once the editor reads the lines", (_, from, to, insert, guess, shown) => {
		for (const between of ["nothing", "a frame", "a frame and a save", "a save"]) {
			const note = out();
			if (between.includes("frame")) note.frame();
			if (between.includes("save")) note.save();
			note.change({ from: lineAt(note, from), to: lineAt(note, to), insert }, [...OVER, ...guess, ...UNDER], [...OVER, ...shown, ...UNDER]);
			note.frame();
			expect.soft(note.stands(), `on the screen, ${between} between`).toEqual(STILL);
			expect.soft(opened(note.save(), note).stands(), `opened again, ${between} between`).toEqual(STILL);
			note.at.out = false;
			note.frame();
			expect.soft(note.stands(), `the text back, ${between} between`).toEqual(STILL);
			const file = note.save();
			expect.soft([note.anchors.windowOpen, note.anchors.pendingShifts], "nothing owed, nothing left over").toEqual([false, 0]);
			note.frame();
			expect.soft(note.save(), "the same file").toBe(file);
			expect.soft(opened(file, note).stands(), `opened again after it, ${between} between`).toEqual(STILL);
		}
	});

	it("a zoom the editor takes without reading its text, while the lines are owed: those heights are no read, and the ink stands", () => {
		const note = out(), { at, anchors } = note, map = at.map;
		note.frame();
		Object.assign(at, { old: true, map: map.map((h) => h * 1.44) });
		anchors.drawn(1, at.doc.lines, true, true);
		anchors.layoutChanged(PATH, note.strokes, "measure");
		expect.soft(anchors.windowOpen, "still owed").toBe(true);
		expect.soft(opened(note.save(), note).stands(), "opened again").toEqual(STILL);
		Object.assign(at, { old: false, out: false });
		note.frame();
		expect.soft(anchors.windowOpen, "read").toBe(false);
		expect.soft(note.stands(), "on the screen").toEqual(STILL);
		expect.soft(opened(note.save(), note).stands(), "opened again after that").toEqual(STILL);
	});

	it("the editor reads the lines while nobody sees them, the window behind another: the ink stands from then on", () => {
		const note = out(), { at, anchors } = note;
		at.map = at.shown;
		anchors.drawn(1, at.doc.lines, true, true);
		anchors.layoutChanged(PATH, note.strokes, "measure");
		expect.soft(anchors.windowOpen, "read").toBe(false);
		expect.soft(note.stands(), "behind").toEqual(STILL);
		expect.soft(opened(note.save(), note).stands(), "opened again").toEqual(STILL);
		at.out = false;
		note.frame();
		expect.soft(note.stands(), "in front again").toEqual(STILL);
		expect.soft(opened(note.save(), note).stands(), "opened again after that").toEqual(STILL);
	});

	it("a save in the moment before the editor reads a typed line, the text in the pane: the same", () => {
		const note = start();
		note.change({ from: lineAt(note, 9), insert: NEW }, [...OVER, 16.01, 29, ...UNDER], [...OVER, 15, 60, ...UNDER]);
		expect.soft(opened(note.save(), note).stands(), "opened again").toEqual(STILL);
		note.frame();
		expect.soft(note.stands(), "read").toEqual(STILL);
		expect.soft(opened(note.save(), note).stands(), "saved after it").toEqual(STILL);
	});

	it("the save waits for nothing: it is whole at once, every tie in it, and the editor's read still owed", async () => {
		const ties = TIES(), note = out();
		expect(lines(note.save()), "each tied").toEqual(ties);
		expect(note.anchors.windowOpen).toBe(true);
		expect(lines(await serializePageSliced(note.page(), async () => undefined)), "the save in slices").toEqual(ties);
		expect(note.anchors.windowOpen).toBe(true);
	});

	it("the note closed before the editor ever read the lines loses no tie", () => {
		const note = out();
		note.frame();
		note.anchors.detached();
		const file = note.save(), again = opened(file, note);
		expect.soft(lines(file)).toEqual(TIES());
		expect.soft(again.stands(), "opened again").toEqual(STILL);
		again.at.map = [OVER[0]! + 5, ...again.at.map.slice(1)];
		again.anchors.layoutChanged(PATH, again.strokes);
		expect.soft(again.stands(), "a line over it grows").toEqual(off(0, 5));
	});

	it("lines nobody has painted yet, far off or in a hidden note: opened again where the editor only guesses them the ink goes with its words, and stands once they are read", () => {
		const note = start();
		note.at.painted = false;
		note.at.out = true;
		note.change({ from: lineAt(note, 9), insert: NEW }, [...OVER, 16.01, 29, ...UNDER], [...OVER, 15, 60, ...UNDER]);
		note.frame();
		expect.soft(note.stands(), "nothing moves behind").toEqual(STILL);
		const file = note.save(), read = note.at.shown;
		note.at.shown = note.at.map;
		const again = opened(file, note);
		expect.soft(again.stands(), "the paragraph guessed 31 px too low").toEqual({ on: 1.21, under: -35.99, next: -35.99, "far-under": -35.99 });
		Object.assign(again.at, { map: read, shown: read });
		again.frame();
		expect.soft(again.stands(), "read").toEqual(STILL);
	});

	it("every correction read again while the text is out of the pane and unpainted: the ink under the change stands until the editor reads the lines", () => {
		const note = start();
		Object.assign(note.at, { painted: false, out: true });
		note.change({ from: lineAt(note, 9), insert: NEW }, [...OVER, 16.01, 29, ...UNDER], [...OVER, 15, 60, ...UNDER]);
		note.anchors.layoutChanged(PATH, note.strokes);
		expect.soft(note.stands(), "and so does the ink on the paragraph").toEqual(STILL);
		Object.assign(note.at, { painted: true, out: false });
		note.frame();
		expect.soft(note.stands(), "read").toEqual(STILL);
	});

	it("a paragraph the change left as it was, a row taller when the editor reads it: the ink under it goes down with its words", () => {
		const note = start(), doc = note.at.doc, from = lineAt(note, 9), old = doc.line(9).text;
		note.at.out = true;
		note.change({ from, to: doc.line(9).to, insert: NEW + old }, [...OVER, 16.01, 29, ...UNDER], [...OVER, 15, 75, ...UNDER]);
		note.at.out = false;
		note.frame();
		expect.soft(note.stands()).toEqual({ on: 0, under: 18, next: 18, "far-under": 18 });
		expect.soft(opened(note.save(), note).stands(), "opened again").toEqual({ on: 0, under: 18, next: 18, "far-under": 18 });
	});
});
