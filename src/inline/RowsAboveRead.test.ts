import { afterEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";

(globalThis as { window?: unknown }).window = globalThis;

import { inlineInk, InkOverlayPlugin } from "./InkOverlay";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { rowsAboveSoon, rowsRead } from "./RowsAboveRead";
import { computeBBox, type InkStroke } from "../ink/Stroke";

const PATH = "note.md", ROWS = 300, PLAIN = 15, high = (n: number): number => (n % 10 === 5 ? 40 : PLAIN);
const stroke = (n: number, y: number): InkStroke => {
	const points = [0, 1, 2, 3].map((i) => ({ x: 40 + i * 4, y: y + (i % 2) * 2 - 1, pressure: 0.5, t: i }));
	return { id: `${n}`, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
};

function opened(inked: number[]) {
	const at = { px: 1, block: 0, doc: Text.of(Array.from({ length: ROWS }, (_, i) => (high(i + 1) > PLAIN ? "## A heading" : "some words"))), real: Array.from({ length: ROWS }, (_, i) => high(i + 1)), map: Array.from({ length: ROWS }, () => PLAIN) };
	const top = (heights: number[], n: number): number => heights.slice(0, n - 1).reduce((a, h) => a + h, 0), strokes = inked.map((n) => stroke(n, top(at.real, n) + at.real[n - 1]! / 2));
	const anchors = new LineAnchors((): LineLayout => ({ lines: at.doc.lines, lineText: (n: number) => at.doc.line(n).text, lineTop: (n: number) => top(at.map, n) * at.px, pxPerWorld: at.px, row: PLAIN * at.px, text: (n: number) => n !== at.block, hidden: () => false, full: 1, selected: () => false }) as LineLayout, () => false, () => true);
	const draws = (from: number, to: number): void => { for (let n = from; n <= to; n++) at.map[n - 1] = at.real[n - 1]!; };
	anchors.setSignature({ width: 700, fontPx: 10, charWidth: 5 });
	anchors.measuredFor(PATH);
	const note = {
		at, anchors, strokes,
		shows(from: number, to: number) { anchors.drawn(from, to); draws(from, to); anchors.closeWindow(PATH, strokes); anchors.drawn(from, to, true, true); anchors.layoutChanged(PATH, strokes, "measure"); },
		reads(to: number, halt = 241) { draws(1, to); anchors.book(1, to); anchors.haltAt(halt); rowsRead(anchors, 1, to, () => anchors.drawn(200, 240, true, true)); anchors.booking = true; note.lines(); anchors.booking = false; },
		lines() { for (let i = 0; i < 2; i++) anchors.anchorMeasured(PATH, strokes, true); return Object.fromEntries(strokes.map((s) => [s.id, s.lineAnchor?.line ?? null])); },
	};
	note.shows(200, 240);
	return note;
}

describe("old ink once the rows above the pane were read in one go", () => {
	it("before, no ink far down has a line; after, each stroke has its own row's, above the pane and in it", () => {
		const note = opened([50, 120, 210, 238, 260]);
		expect(note.lines()).toEqual({ 50: null, 120: null, 210: null, 238: null, 260: null });
		note.reads(199);
		expect(note.lines(), "row 260 was never drawn").toEqual({ 50: 50, 120: 120, 210: 210, 238: 238, 260: null });
	});

	it("read down to a row that can still grow: the ink above it has its line, and none below, however often a pass goes by", () => {
		const note = opened([50, 120, 210]);
		note.reads(99, 100);
		expect(note.lines()).toEqual({ 50: 50, 120: null, 210: null });
	});

	it("a row in the pane that can still grow: the ink under it waits, also once that row was drawn again, until a hand has drawn every row above that only the reading had", () => {
		const note = opened([120, 210, 238]);
		note.reads(199, 220);
		expect(note.lines()).toEqual({ 120: 120, 210: 210, 238: null });
		note.shows(1, 100); note.shows(200, 240);
		expect(note.lines(), "rows 101 to 199 are left").toEqual({ 120: 120, 210: 210, 238: null });
		note.shows(140, 199); note.shows(101, 139);
		expect(note.lines()).toEqual({ 120: 120, 210: 210, 238: 238 });
	});

	it.each<[string, [number, number][]]>([
		["from its top down", [[1, 60], [50, 110], [100, 160], [150, 210]]],
		["from the pane up", [[150, 210], [100, 160], [50, 110], [1, 60]]],
		["from the middle up, and then from the pane up to the middle", [[80, 120], [40, 90], [1, 50], [160, 210], [110, 170]]],
	])("rows drawn under the pane after the reading, by a hand nobody asked: the ink there waits until a hand has gone through the rows above %s, and has its line then", (_name, way) => {
		const note = opened([120, 210, 260]);
		note.reads(199);
		note.shows(236, 280); note.shows(200, 240);
		expect(note.lines()).toEqual({ 120: 120, 210: 210, 260: null });
		for (const [i, [from, to]] of way.entries()) {
			note.shows(from, to);
			expect(note.lines()[260], `after ${i + 1} of ${way.length} parts of the way`).toBe(i + 1 < way.length ? null : 260);
		}
	});

	it("the next reading comes down to the rows drawn since: the ink above its last row has its line, and what lies under it waits", () => {
		const note = opened([120, 260, 290]);
		note.reads(199);
		note.shows(236, 300);
		expect(note.lines()).toEqual({ 120: 120, 260: null, 290: null });
		note.reads(235, 281);
		expect(note.lines()).toEqual({ 120: 120, 260: 260, 290: null });
	});

	it("the page zoomed far out and back after the reading, so that all rows were drawn once, and one of them is a block: the ink under the pane waits still", () => {
		const note = opened([120, 260]);
		note.reads(199); note.shows(236, 280); note.shows(200, 240);
		note.at.block = 150; note.at.px = 0.25; note.shows(1, ROWS); note.shows(1, ROWS);
		expect(note.anchors.booked).toEqual([{ from: 150, to: 150 }]);
		note.at.px = 1; note.shows(200, 240);
		expect(note.lines()).toEqual({ 120: 120, 260: null });
	});

	it("a row read before that a hand finds at another height: the next reading begins there", () => {
		const note = opened([120]), { at, anchors } = note;
		note.reads(199); anchors.asked = 199;
		at.real[104] = PLAIN;
		note.shows(90, 130);
		expect([anchors.asked, anchors.doubt]).toEqual([199, 105]);
	});

	it("right after the reading, and after the next measures with nothing touched, every row above the pane is on record through the reading alone", () => {
		const { anchors, ...note } = opened([120, 210, 260]);
		note.reads(199);
		expect(anchors.booked).toEqual([{ from: 1, to: 199 }]);
		for (let i = 0; i < 3; i++) { anchors.drawn(200, 240, true, true); note.lines(); }
		expect(anchors.booked).toEqual([{ from: 1, to: 199 }]);
	});

	it("rows a hand drew and no measure has read before the pane was elsewhere: they stay on record through the reading alone, and the ink under the pane waits", () => {
		const { anchors, ...note } = opened([120, 260]);
		note.reads(199); note.shows(236, 280); note.shows(200, 240);
		note.shows(150, 210); note.shows(60, 160);
		anchors.drawn(1, 70); anchors.drawn(200, 240, true, false);
		expect(anchors.booked).toEqual([{ from: 1, to: 59 }]);
		note.shows(200, 240);
		expect(note.lines()).toEqual({ 120: 120, 260: null });
	});

	it.each<[string, number, [number, number][], [number, number]]>([
		["the first ones, on the way up", 260, [[150, 210], [60, 160]], [1, 70]],
		["the last ones, on the way down", 260, [[1, 60], [50, 110], [100, 160]], [150, 210]],
	])("the last rows left are %s, each as high as the editor had them, so that no update tells of their measure: at rest the ink under the pane has its line", (_name, ink, way, rest) => {
		const { anchors, ...note } = opened([120, ink]);
		note.reads(199); note.shows(236, 280); note.shows(200, 240);
		for (const [from, to] of way) note.shows(from, to);
		expect(note.lines()[ink], "premise: not all rows yet").toBe(null);
		expect(anchors.drawn(...rest), "a pass is asked for").toBe(true);
		expect(anchors.markable).toBe(true);
		expect(note.lines()).toEqual({ 120: 120, [ink]: ink });
		expect(anchors.booked).toEqual([]);
	});

	it("five rows taken out above: no row under the last one asked comes to count by that", () => {
		const note = opened([242, 244, 260]), { at, anchors, strokes } = note;
		note.reads(199); note.shows(236, 280); note.shows(200, 240);
		const before = at.doc, changes = ChangeSet.of({ from: before.line(101).from, to: before.line(106).from }, before.length);
		at.doc = changes.apply(before); at.real.splice(100, 5); at.map.splice(100, 5);
		anchors.docChanged(PATH, strokes, before, changes, at.doc);
		anchors.drawn(anchors.changedLines.from, anchors.changedLines.to, false);
		note.shows(195, 234); note.shows(200, 235);
		expect(note.lines()).toEqual({ 242: null, 244: null, 260: null });
	});

	it.each<[string, string[]]>([["taken out", [""]], ["cut and two rows pasted in their place", ["some words", "some words"]], ["cut and five rows pasted in their place", Array.from({ length: 5 }, () => "some words")]])("rows 8 to 10 %s, where a hand has not drawn rows 10 and 11: the ink under a row to stop at waits until the row that was 11 is drawn too", (_how, come) => {
		const note = opened([230]), { at, anchors, strokes } = note, own = 8 + come.length, more = come.length - 3;
		note.shows(12, 100); note.shows(90, 210); note.shows(1, 9); note.shows(200, 240);
		note.reads(199, 220);
		expect(anchors.booked).toEqual([{ from: 10, to: 11 }]);
		const before = at.doc, changes = ChangeSet.of({ from: before.line(8).from, to: before.line(10).to, insert: come.join("\n") }, before.length);
		at.doc = changes.apply(before); at.real.splice(7, 3, ...come.map(() => PLAIN)); at.map.splice(7, 3, ...come.map(() => PLAIN));
		anchors.docChanged(PATH, strokes, before, changes, at.doc);
		anchors.drawn(anchors.changedLines.from, anchors.changedLines.to, false);
		note.shows(1, own - 1); note.shows(200 + more, 240 + more);
		expect([anchors.booked, note.lines()]).toEqual([[{ from: own, to: own }], { 230: null }]);
		note.shows(1, 20); note.shows(200 + more, 240 + more);
		expect(anchors.booked).toEqual([]);
		expect(note.lines()[230]).not.toBeNull();
	});

	it("a stroke without a line that comes after the reading: it waits until a hand has drawn the rows above it", () => {
		const note = opened([50, 120]), [late] = note.strokes.splice(0, 1);
		note.reads(199);
		note.strokes.push(late!);
		expect(note.lines()).toEqual({ 50: null, 120: 120 });
		note.shows(1, 60);
		expect(note.lines()).toEqual({ 50: 50, 120: 120 });
	});

	it("nothing read, and a hand goes down from the note's top: old ink gets its lines as ever", () => {
		const note = opened([50, 120, 210]);
		note.shows(1, 100); note.shows(90, 210);
		expect(note.lines()).toEqual({ 50: 50, 120: 120, 210: 210 });
	});

	it("a stroke that came with a line of another width keeps it until a hand has drawn every row down to its own that only the reading had, whichever way", () => {
		const note = opened([120, 210]), [came] = note.strokes, own = { line: 130, top: 0, y: came!.bbox.y, key: 0, width: 300, fontPx: 10 };
		note.reads(199);
		came!.lineAnchor = own;
		note.shows(100, 150); note.shows(60, 110);
		expect(note.lines()[120], "rows 1 to 59 are left").toBe(130);
		note.shows(1, 70);
		expect(note.lines()[120], "rows 151 to 199 are left, and lie under it").toBe(120);
	});

	it("rows a hand has drawn all the way down before they are read once more: nothing is held back", () => {
		const note = opened([120, 210, 260, 290]);
		note.shows(1, 100); note.shows(90, 210); note.shows(200, 280);
		note.reads(199, 0);
		expect(note.anchors.booked).toEqual([]);
		expect(note.lines()).toEqual({ 120: 120, 210: 210, 260: 260, 290: null });
		note.shows(260, 300);
		expect(note.lines()[290]).toBe(290);
	});

	it("a row put in above it: the ink above still has its line, and the ink under it still waits", () => {
		const note = opened([120, 210, 238]), { at, anchors, strokes } = note;
		note.reads(199, 220);
		const before = at.doc, changes = ChangeSet.of({ from: before.line(215).from, insert: "a new row\n" }, before.length);
		at.doc = changes.apply(before); at.real.splice(214, 0, PLAIN); at.map.splice(214, 0, PLAIN);
		anchors.docChanged(PATH, strokes, before, changes, at.doc);
		anchors.drawn(anchors.changedLines.from, anchors.changedLines.to, false);
		note.shows(200, 241);
		const lines = note.lines();
		expect([lines[120], lines[210], lines[238]]).toEqual([120, 210, null]);
	});

	it("a closed section opened in the pane: the rows it hid count once the next reading has asked them, with the height they are drawn at", () => {
		const note = opened([210, 225, 238, 260]), { at } = note;
		at.map.fill(0, 220, 250); const real = at.real.slice(); at.real.fill(0, 220, 250);
		note.shows(200, 270); note.reads(199, 220);
		expect(note.lines()).toEqual({ 210: 210, 225: null, 238: null, 260: null });
		at.real.splice(0, ROWS, ...real); at.map.fill(PLAIN, 220, 250);
		note.shows(200, 230);
		expect(note.lines(), "nobody has asked them").toEqual({ 210: 210, 225: null, 238: null, 260: null });
		note.reads(199, 231); note.shows(200, 230);
		expect(note.lines()).toEqual({ 210: 210, 225: 225, 238: null, 260: null });
		note.shows(225, 270); note.reads(224, 271);
		expect(note.lines()).toEqual({ 210: 210, 225: 225, 238: 238, 260: 260 });
	});
});

describe("whether any old ink has a use for it", () => {
	it.each([
		["ink far down without a line", [120, 210], 0, true],
		["no ink", [], 0, false],
		["ink above the row to stop at", [50, 210], 100, true],
		["ink under the row to stop at alone", [120, 210], 60, false],
	] as const)("%s", (_name, inked, stop, use) => {
		const { anchors, strokes } = opened([...inked]);
		expect(anchors.waitsBelow(PATH, strokes, stop)).toBe(use);
	});

	it("not once each stroke has its line", () => {
		const note = opened([120, 210]);
		note.reads(199); note.lines();
		expect(note.anchors.waitsBelow(PATH, note.strokes)).toBe(false);
	});
});

describe("a short note back from a zoom with only paper in the pane", () => {
	afterEach(() => vi.restoreAllMocks());
	const COUNT = 20;
	function short() {
		const painted = Array.from({ length: COUNT }, (_, i) => high(i + 1)), list = painted.slice(), doc = Text.of(painted.map((h) => (h > PLAIN ? "## A heading" : "some words")));
		const at = { zoom: 1, inPane: true, now: 100_000, measures: 0, brings: 0 }, timers = new Map<number, { at: number; run: () => void }>();
		const top = (heights: number[], n: number): number => heights.slice(0, n - 1).reduce((a, h) => a + h, 0), strokes = [3, 12, 18].map((n) => stroke(n, top(painted, n) + painted[n - 1]! / 2));
		const layout = (): LineLayout => ({ lines: COUNT, lineText: (n: number) => doc.line(n).text, lineTop: (n: number) => top(list, n) * at.zoom, pxPerWorld: at.zoom, row: PLAIN * at.zoom, text: () => true, hidden: () => false, full: 1, selected: () => false }) as LineLayout;
		const anchors = new LineAnchors(layout, () => false, () => at.inPane);
		vi.spyOn(performance, "now").mockImplementation(() => at.now);
		vi.spyOn(inlineInk, "strokes").mockReturnValue(strokes);
		anchors.setSignature({ width: 700, fontPx: 10, charWidth: 5 });
		anchors.measuredFor(PATH);
		let ids = 0;
		const told = (measure: boolean): void => {
			o.lineDrawnAt = at.now;
			const asked = anchors.drawn(1, COUNT, true, measure);
			rowsAboveSoon(p, PATH);
			if ((asked || anchors.markable) && !(o.lineAnchorPassTimer > 0)) p.armLineAnchorPass(PATH, 300);
		};
		const rows = painted.map((height, i) => ({ row: i + 1, classList: { contains: () => false }, getBoundingClientRect: () => ({ height }) }));
		const o = {
			container: {}, destroyed: false, retiring: false, inUpdate: false, builder: null, router: null, frame: { locked: false }, pinchRefScale: null, pinchPreview: false, panAnchorHold: null, measureHold: null,
			lineAnchors: anchors, lineAnchorPassTimer: 0, lineAnchorPassWaits: false, lineDrawnAt: 0, pinchHeld: () => false, filePath: () => PATH, lineOnScreen: () => at.inPane, lineLayout: layout,
			lineAnchorsDrawn: () => told(true), lineAnchorsMoved() {}, applyColumnHold() {}, requestFollowMeasure() {}, requestLineBoxes() {},
			winRef: { setTimeout: (run: () => void, ms = 0) => { timers.set(++ids, { at: at.now + ms, run }); return ids; }, clearTimeout: (id: number) => timers.delete(id) },
			view: {
				state: { doc }, viewport: { from: 0, to: doc.length }, visibleRanges: [{ from: 0, to: doc.length }], dom: { closest: () => null }, composing: false, scrollDOM: Object.assign(new EventTarget(), { clientHeight: 500, scrollTop: 0 }),
				contentDOM: { ownerDocument: { activeElement: null }, contains: () => false, children: rows }, viewState: { mustMeasureContent: false }, posAtDOM: ({ row }: { row: number }) => doc.line(row).from,
				lineBlockAt: (pos: number) => { const { from, to, number } = doc.lineAt(pos); return { from, to, type: 0, height: list[number - 1]! * at.zoom }; },
				requestMeasure() {}, elementAtHeight() { at.measures++; this.viewport.to += at.brings; at.brings = 0; if (this.viewState.mustMeasureContent) list.splice(0, COUNT, ...painted); this.viewState.mustMeasureContent = false; },
			},
		};
		const p = Object.setPrototypeOf(Object.defineProperties(o, { pinchScaleNow: { get: () => at.zoom } }), InkOverlayPlugin.prototype) as InkOverlayPlugin;
		const note = {
			at, o, list, painted, told,
			goes(ms: number) {
				for (const end = at.now + ms; ;) {
					const [id, next] = [...timers].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
					if (!next || next.at > end) { at.now = end; return; }
					timers.delete(id!);
					at.now = Math.max(at.now, next.at);
					next.run();
				}
			},
			zooms(zoom: number, measured: boolean) { at.zoom = zoom; at.inPane = measured; told(measured); note.goes(1500); },
			scrolls(inPane: boolean) { at.inPane = inPane; o.view.scrollDOM.dispatchEvent(new Event("scroll")); },
			lines: () => strokes.map((s) => s.lineAnchor?.line ?? null),
		};
		told(false);
		return note;
	}
	const home = () => {
		const note = short();
		note.zooms(0.1, true);
		note.zooms(1, false);
		note.goes(8500);
		expect([...note.lines(), note.at.measures], "only paper in the pane yet").toEqual([null, null, null, 0]);
		return note;
	};

	it("the text back in the pane: each stroke has its own row's line some seconds later, the rows are measured for it once, and not again", () => {
		const note = home();
		note.scrolls(true);
		note.goes(6000);
		expect(note.lines()).toEqual([3, 12, 18]);
		note.scrolls(true);
		note.goes(20_000);
		expect(note.at.measures).toBe(1);
	});

	it.each<[string, number, number]>([
		["half a second in the pane, and four on the paper", 550, 4000],
		["half a second in the pane, and one on the paper", 550, 1000],
		["a tenth of a second in the pane, and four on the paper", 100, 4000],
	])("the text goes by, %s, and comes back: each stroke has its own row's line", (_name, seen, gone) => {
		const note = home();
		for (let i = 0; i < 2; i++) {
			note.scrolls(true);
			note.goes(seen);
			note.scrolls(false);
			note.goes(gone);
		}
		note.scrolls(true);
		note.goes(6000);
		expect(note.lines()).toEqual([3, 12, 18]);
		expect(note.at.measures).toBe(1);
	});

	it("a row the editor has at a guess as the text comes back: it is measured first, and the ink under it has its own row's line", () => {
		const note = home();
		note.list[4] = 100;
		note.scrolls(true);
		note.goes(6000);
		expect(note.lines()).toEqual([3, 12, 18]);
	});

	it("the caret stays in a table's cell all the while: each stroke has its own row's line, as in a note never zoomed", () => {
		const note = home();
		Object.assign(note.o.view.contentDOM, { ownerDocument: { activeElement: {} }, contains: () => true });
		note.scrolls(true);
		note.goes(6000);
		expect([...note.lines(), note.at.measures]).toEqual([3, 12, 18, 1]);
	});

	it.each<[string, (o: ReturnType<typeof short>["o"], on: boolean) => void]>([
		["two fingers are on the glass", (o, on) => { o.pinchHeld = () => on; }],
		["a word is being composed", (o, on) => { o.view.composing = on; }],
		["the pane has no height", (o, on) => { o.view.scrollDOM.clientHeight = on ? 0 : 500; }],
	])("no measure while %s, and the ink has its lines some seconds after that is over", (_name, holds) => {
		const note = home();
		holds(note.o, true);
		note.scrolls(true);
		note.goes(6000);
		expect([...note.lines(), note.at.measures]).toEqual([null, null, null, 0]);
		holds(note.o, false);
		note.goes(6000);
		expect([...note.lines(), note.at.measures]).toEqual([3, 12, 18, 1]);
	});

	it("rows that measure brings in are not told as read at once, before the app can give them their look: the next pass measures again", () => {
		const note = home();
		note.at.brings = 200;
		note.scrolls(true);
		note.goes(450);
		expect(note.at.measures).toBe(1);
		note.goes(6000);
		expect(note.at.measures).toBe(2);
		expect(note.lines()).toEqual([3, 12, 18]);
	});

	it.each<[string, number[]]>([["where one told of the landing", [0.1, 1]], ["in a note never zoomed", []]])("no measure is asked for %s", (_name, way) => {
		const note = short();
		note.told(true);
		for (const zoom of way) note.zooms(zoom, true);
		note.goes(8000);
		note.scrolls(true);
		note.goes(8000);
		expect([...note.lines(), note.at.measures]).toEqual([3, 12, 18, 0]);
	});
});
