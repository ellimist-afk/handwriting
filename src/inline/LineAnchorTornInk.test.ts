import { describe, expect, it } from "vitest";
import { ChangeSet, Text, type ChangeSpec } from "@codemirror/state";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";

const SIG = { width: 700, fontPx: 16, charWidth: 8 }, PATH = "note.md", ROW = 24, PARAGRAPHS = 20;
const rows = (i: number): number => 1 + ((i * 7) % 4);
const WORDS = Array.from({ length: PARAGRAPHS }, (_, k) => [`paragraph ${k + 1} ` + "of many words ".repeat(5 * rows(k + 1)), ""]).flat();
const real = (doc: Text): number[] => Array.from({ length: doc.lines }, (_, k) => { const m = /^paragraph (\d+) /.exec(doc.line(k + 1).text); return m ? rows(Number(m[1])) * ROW : ROW; });
const guessed = (doc: Text): number[] => real(doc).map(() => ROW);
const tops = (heights: readonly number[]): number[] => heights.reduce((t, h) => [...t, t.at(-1)! + h], [0]);

const stroke = (id: string, y: number): InkStroke => {
	const points = [0, 1, 2, 3].map((i) => ({ x: 740 + i * 4, y: y + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
};
const INK = (() => {
	const doc = Text.of(WORDS), at = tops(real(doc));
	return real(doc).flatMap((h, k) => Array.from({ length: h / ROW }, (_, row) => [0, 1, 2].map((l) => stroke(`${k + 1}.${row}.${l}`, at[k]! + row * ROW + 5 + l * 5))).flat());
})();

function note(doc: Text, heights: number[], strokes: InkStroke[]) {
	const at = { doc, map: heights };
	const layout = (): LineLayout => {
		const held = tops(at.map);
		return { lines: at.doc.lines, lineText: (n: number) => at.doc.line(n).text, lineTop: (n: number) => held[n - 1]!, pxPerWorld: 1, row: ROW } as LineLayout;
	};
	const anchors = new LineAnchors(layout, () => false, () => true);
	anchors.setSignature(SIG);
	const n = {
		at, anchors, strokes,
		read: () => {
			at.map = real(at.doc);
			for (const measure of [false, true]) anchors.drawn(1, at.doc.lines, true, measure);
			anchors.closeWindow(PATH, strokes);
			anchors.layoutChanged(PATH, strokes, "measure");
		},
		under: () => {
			at.map = guessed(at.doc);
			anchors.drawn(at.doc.lines, at.doc.lines, true, false);
			anchors.layoutChanged(PATH, strokes, "measure");
			anchors.drawn(at.doc.lines, at.doc.lines, true, true);
		},
		change: (spec: ChangeSpec): ChangeSet => {
			const before = at.doc, changes = ChangeSet.of(spec, before.length), back = changes.invert(before);
			at.doc = changes.apply(before);
			at.map = guessed(at.doc);
			anchors.docChanged(PATH, strokes, before, changes, at.doc);
			return back;
		},
		save: () => serializePage(Object.assign(emptyPage("torn"), { strokes })),
		moved: () => Object.fromEntries(strokes.map((s) => [s.id, Math.round((anchors.strokesFor(PATH, strokes).find((c) => c.id === s.id)!.bbox.y - s.bbox.y) * 100) / 100])),
	};
	return n;
}
const start = () => {
	const n = note(Text.of(WORDS), real(Text.of(WORDS)), structuredClone(INK));
	n.anchors.measuredFor(PATH);
	for (const measure of [false, true]) n.anchors.drawn(1, n.at.doc.lines, true, measure);
	for (const s of n.strokes) n.anchors.anchorNew(PATH, s);
	n.read();
	expect(n.moved(), "premise: read, the ink stands where it was written").toEqual(still());
	expect(words(n), "premise: every letter has its tie, on its own words").toEqual(own());
	n.under();
	expect(n.moved()["39.0.0"], "premise: zoomed in, a far line is held higher than it is").toBeLessThan(-600);
	return n;
};
type Note = ReturnType<typeof note>;
const opened = (n: Note): Note => {
	const again = note(n.at.doc, real(n.at.doc), parsePage(n.save(), "torn").data.strokes);
	again.read();
	return again;
};
const words = (n: Note): Record<string, string> => Object.fromEntries(parsePage(n.save(), "torn").data.strokes.map((s) => [s.id, n.at.doc.line(s.lineAnchor!.line).text]));
const own = (skip: (line: number) => boolean = () => false): Record<string, string> => Object.fromEntries(INK.filter((s) => !skip(parseInt(s.id))).map((s) => [s.id, WORDS[parseInt(s.id) - 1]!]));
const still = (by: (line: number) => number = () => 0): Record<string, number> => Object.fromEntries(INK.map((s) => [s.id, by(parseInt(s.id))]));
const from = (n: Note, line: number): number => n.at.doc.line(line).from, NEW = "a line that came in\n";

describe("the text changes while the editor only guesses the lines the ink stands on", () => {
	it.each([
		["a line over a paragraph of three rows", 3],
		["a line over the first paragraph", 1],
		["a line far down", 31],
	] as [string, number][])("%s: each letter keeps its words, and stands where it stood, read, opened again and taken back", (_, line) => {
		const n = start(), back = n.change({ from: from(n, line), insert: NEW });
		console.log("changePaths", JSON.stringify(n.anchors.changePaths));
		expect(n.anchors.changePaths, "premise: the lines are not on record").toMatchObject({ lazy: 0, eager: 1 });
		expect.soft(words(n), "tied to its own words").toEqual(own());
		expect.soft(opened(n).moved(), "opened again").toEqual(still());
		n.change(back);
		expect.soft(words(n), "taken back: tied to its own words").toEqual(own());
		expect.soft(opened(n).moved(), "taken back, opened again").toEqual(still());
		n.read();
		expect.soft(n.moved(), "taken back, the lines read").toEqual(still());
		expect.soft(opened(n).moved(), "and opened again after that").toEqual(still());
	});

	it("the lines read after the line came in: the ink stands, whole", () => {
		const n = start();
		n.change({ from: from(n, 3), insert: NEW });
		n.read();
		expect.soft(n.moved(), "read").toEqual(still());
		expect.soft(words(n), "tied to its own words").toEqual(own());
		expect.soft(opened(n).moved(), "opened again").toEqual(still());
	});

	it("two lines come in at once, far from each other: the ink between them keeps its words too", () => {
		const n = start();
		n.change([{ from: from(n, 5), insert: NEW }, { from: from(n, 33), insert: NEW }]);
		expect.soft(words(n), "tied to its own words").toEqual(own());
		expect.soft(opened(n).moved(), "opened again").toEqual(still());
	});

	it("words put into a paragraph beside ink: its letters stay on it, and the ink under it on its own", () => {
		const n = start();
		n.change({ from: from(n, 5) + 14, insert: "some " });
		expect.soft(words(n), "tied to its own words").toEqual({ ...own(), ...Object.fromEntries(INK.filter((s) => parseInt(s.id) === 5).map((s) => [s.id, n.at.doc.line(5).text])) });
		expect.soft(opened(n).moved(), "opened again").toEqual(still());
	});

	it("a paragraph taken out: the ink under it keeps its words", () => {
		const n = start();
		n.change({ from: from(n, 5), to: from(n, 7) });
		const gone = (line: number): boolean => line === 5 || line === 6;
		expect.soft(Object.fromEntries(Object.entries(words(n)).filter(([id]) => !gone(parseInt(id)))), "tied to its own words").toEqual(own(gone));
		const moves = Object.entries(opened(n).moved()).filter(([id]) => !gone(parseInt(id))).map(([, v]) => v);
		expect.soft([...new Set(moves)], "opened again").toEqual([0]);
	});

	it("the text back on the screen: ink shown by its line's painted box stands too, once the line that came in is read", () => {
		const n = start(), DRAWN = 30;
		n.change({ from: from(n, 5), insert: "paragraph 1 that came in\n" });
		const held = (read: number[]): number[] => real(n.at.doc).map((h, k) => (k < DRAWN && !read.includes(k + 1) ? h : ROW)), painted = tops(real(n.at.doc));
		n.at.map = held([5]);
		n.anchors.drawn(1, DRAWN, true, false);
		n.anchors.layoutChanged(PATH, n.strokes, "transaction");
		n.anchors.boxesRead(PATH, n.strokes, new Map(Array.from({ length: DRAWN }, (_, k) => [k + 1, painted[k]!])), DRAWN);
		expect(n.moved()["9.0.0"], "premise: shown by the painted box, off by the three rows the editor does not hold yet").toBe(3 * ROW);
		n.at.map = held([]);
		n.anchors.drawn(1, DRAWN, true, true);
		n.anchors.layoutChanged(PATH, n.strokes, "measure");
		const drawn = (id: string): boolean => parseInt(id) < DRAWN;
		expect.soft(Object.fromEntries(Object.entries(n.moved()).filter(([id]) => drawn(id))), "read").toEqual(Object.fromEntries(Object.entries(still()).filter(([id]) => drawn(id))));
		expect.soft(opened(n).moved(), "opened again").toEqual(still());
	});
});
