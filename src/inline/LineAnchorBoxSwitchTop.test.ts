/**
 * Ink drawn on a line with no box read, while another line has one, waits for its line's first box read. When that read
 * comes from a frame in another layout (the same tab switching to another note, while the pane still names this one), the
 * wait must not end with the gap that frame shows: the saved tops stay, and the ink sits where it was drawn back on the
 * note and after a reopen. Replays a device trace: lines 6 and 9 of a 537-line note, editor px equal to world units.
 * Through the overlay's real line box read and the real store, its persist replaced by a recorder.
 */
import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { computeBBox, type InkStroke, type LineAnchor } from "../ink/Stroke";

const SIG = { width: 892, fontPx: 19, charWidth: 10 };
const doc = Text.of(Array.from({ length: 537 }, (_, i) => `line ${i + 1} words`));

/** A layout with line 6's top at `l6` and line 9's at `l9`, other lines spaced evenly on either side of line 6. */
function layoutOf(l6: number, l9: number): LineLayout {
	const above = l6 / 5, below = (l9 - l6) / 3;
	return {
		lines: doc.lines,
		lineText: (n) => doc.line(n).text,
		lineTop: (n) => (n <= 6 ? (n - 1) * above : l6 + (n - 6) * below),
		pxPerWorld: 1,
	};
}

/** The note in Source, where the ink was drawn: box and map agree on both lines. */
const SOURCE = layoutOf(168.967, 313.264);
const SOURCE_BOXES = new Map([[6, 168.967], [9, 313.264]]);
/** The frame read just after the switch: another layout, line 9's box 47.987 below its map. */
const SWITCHED = layoutOf(95.972, 215.937);
const SWITCHED_BOXES = new Map([[6, 95.972], [9, 263.924]]);
/** Live Preview at rest, the same map as the switch frame: line 9's box has settled 69.584 below its map. */
const AT_REST_BOXES = new Map([[6, 95.972], [9, 285.521]]);

function strokeAt(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 4, y: y + 4 + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

type Written = Array<{ id: string; anchor: LineAnchor | undefined }>;

function rig(path: string) {
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.strokes = [];
	const writes: Written[] = [];
	Object.defineProperty(inlineInk, "persist", {
		value: (_p: string, r: { strokes: readonly InkStroke[] }) => {
			writes.push(r.strokes.map((s) => ({ id: s.id, anchor: s.lineAnchor ? { ...s.lineAnchor } : undefined })));
		},
		configurable: true,
	});
	const state = { layout: SOURCE };
	const anchors = new LineAnchors(() => state.layout);
	anchors.setSignature(SIG);
	let next: { path: string; tops: Map<number, number>; reads: number; wait: boolean } | null = null;
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(overlay, {
		lineAnchorState: anchors,
		filePath: () => path,
		lineAnchorsMoved: () => {},
		view: { requestMeasure: (req: { write: (m: unknown) => void }) => req.write(next) },
	});
	/** One line box read through the overlay's measure request, then a paint of every stroke. */
	const readBoxes = (tops: Map<number, number>) => {
		next = { path, tops: new Map(tops), reads: tops.size + 2, wait: false };
		overlay.requestLineBoxes();
		for (const s of rec.strokes) anchors.dyOf(s);
	};
	/** A pen commit at height `y`: the anchor is taken, the stroke goes in the store, the page is written. */
	const draw = (id: string, y: number) => {
		const s = strokeAt(id, 10, y);
		anchors.anchorNew(path, s);
		rec.strokes = [...rec.strokes, s];
		anchors.tracks(path, rec.strokes);
		inlineInk.save(path);
		return s;
	};
	anchors.drawn(1, doc.lines);
	const s6 = draw("s6", 180);
	readBoxes(new Map([[6, 168.967]]));
	expect(s6.lineAnchor?.line, "premise: the older ink anchors on line 6").toBe(6);
	expect(anchors.dyOf(s6), "premise: line 6's box agrees with its map").toBe(0);
	// Strokes 5-9 drawn on line 9, whose box was never read; nothing reads the page before the switch.
	const waiting = [5, 6, 7, 8, 9].map((k) => draw(`w${k}`, 320 + k));
	for (const s of waiting) expect(s.lineAnchor?.line, `premise: ${s.id} anchors on line 9`).toBe(9);
	const atCommit = waiting.map((s) => s.lineAnchor!.top);
	for (const top of atCommit) expect(top, "premise: committed on line 9's map top").toBeCloseTo(313.264, 3);
	return { path, state, anchors, rec, writes, readBoxes, waiting, atCommit };
}

/** The switch: a layout update, then the frame in the other layout read twice, 0.3 ms apart, then the pane's next read. */
function switchFrame(r: ReturnType<typeof rig>): void {
	r.state.layout = SWITCHED;
	r.anchors.layoutChanged(r.path, r.rec.strokes, "transaction");
	r.readBoxes(SWITCHED_BOXES);
	r.readBoxes(SWITCHED_BOXES);
	r.readBoxes(new Map());
}

/** A fresh surface over `src` in Source, its boxes read: the note shown again. */
function shownIn(path: string, src: InkStroke[]) {
	const a = new LineAnchors(() => SOURCE);
	a.setSignature(SIG);
	a.tracks(path, src);
	a.drawn(1, doc.lines);
	a.boxesRead(path, src, SOURCE_BOXES, 2);
	return a;
}

describe("ink waiting on its line's first box read keeps its place when the tab switches notes", () => {
	it("the switch frame's gap moves no saved top; the ink sits where drawn back on the note and after a reopen", () => {
		// Defect: two reads of line 9 in the switch frame agree, the waiting anchors take that frame's box less map (47.987),
		// and the page is written with tops 313.264 -> 361.25; back in Source the ink shows 48 px above where it was drawn.
		const path = "switch-top-move.md";
		const r = rig(path);
		const before = r.writes.length;
		switchFrame(r);
		r.waiting.forEach((s, i) => expect(s.lineAnchor!.top, `${s.id}'s anchor top after the switch frame`).toBeCloseTo(r.atCommit[i]!, 3));
		expect(r.writes.length, "page writes after the switch").toBe(before);
		const last = r.writes[r.writes.length - 1]!;
		r.waiting.forEach((s, i) => expect(last.find((w) => w.id === s.id)?.anchor?.top, `${s.id}'s saved top`).toBeCloseTo(r.atCommit[i]!, 3));
		const back = shownIn(path, r.rec.strokes);
		for (const s of r.waiting) expect(back.dyOf(s), `${s.id} back on the note in Source (editor px)`).toBeCloseTo(0, 3);
		const src = r.rec.strokes.map((s) => {
			const anchor = last.find((w) => w.id === s.id)?.anchor;
			return { ...s, lineAnchor: anchor ? { ...anchor } : undefined };
		});
		const reopened = shownIn(path, src);
		for (const s of src.filter((t) => t.id !== "s6")) expect(reopened.dyOf(s), `${s.id} after a reopen (editor px)`).toBeCloseTo(0, 3);
		back.detached();
		reopened.detached();
		r.anchors.detached();
	});

	it("the same surface back in Source after the switch frame: the ink is with the pen and its tops stay", () => {
		// Defect: as above, then the surface itself reads line 9 in Source again; the moved tops show the ink 48 px high.
		const path = "switch-top-return.md";
		const r = rig(path);
		switchFrame(r);
		r.state.layout = SOURCE;
		r.anchors.layoutChanged(path, r.rec.strokes, "transaction");
		r.readBoxes(SOURCE_BOXES);
		r.readBoxes(SOURCE_BOXES);
		r.readBoxes(SOURCE_BOXES);
		for (const s of r.waiting) expect(r.anchors.dyOf(s), `${s.id} back in Source (editor px)`).toBeCloseTo(0, 3);
		r.waiting.forEach((s, i) => expect(s.lineAnchor!.top, `${s.id}'s anchor top back in Source`).toBeCloseTo(r.atCommit[i]!, 3));
		r.anchors.detached();
	});

	it("line 9 read before the switch with its box on its map: the switch frame still moves and writes nothing", () => {
		// Defect: a first read that agrees with the map moves no correction, so nothing ends the wait; the switch frame's two
		// agreeing reads then move the tops as above.
		const path = "switch-top-read-first.md";
		const r = rig(path);
		r.readBoxes(SOURCE_BOXES);
		r.waiting.forEach((s, i) => expect(s.lineAnchor!.top, `premise: ${s.id}'s top at a box on its map`).toBeCloseTo(r.atCommit[i]!, 3));
		const before = r.writes.length;
		switchFrame(r);
		r.waiting.forEach((s, i) => expect(s.lineAnchor!.top, `${s.id}'s anchor top after the switch frame`).toBeCloseTo(r.atCommit[i]!, 3));
		expect(r.writes.length, "page writes after the switch").toBe(before);
		const back = shownIn(path, r.rec.strokes);
		for (const s of r.waiting) expect(back.dyOf(s), `${s.id} back on the note in Source (editor px)`).toBeCloseTo(0, 3);
		back.detached();
		r.anchors.detached();
	});

	it("the other layout read twice in separate tasks, a layout update between: the saved tops stay and the ink sits where drawn back on the note", () => {
		// Defect: the second read agrees with the first and settles line 9; the waiting anchors take the box less map of a
		// layout that is not the one they were drawn in, and the page is written with the moved tops.
		const path = "switch-top-two-tasks.md";
		const r = rig(path);
		const before = r.writes.length;
		r.state.layout = SWITCHED;
		r.anchors.layoutChanged(path, r.rec.strokes, "transaction");
		r.readBoxes(SWITCHED_BOXES);
		r.anchors.layoutChanged(path, r.rec.strokes, "transaction");
		r.readBoxes(SWITCHED_BOXES);
		r.waiting.forEach((s, i) => expect(s.lineAnchor!.top, `${s.id}'s anchor top after the second read`).toBeCloseTo(r.atCommit[i]!, 3));
		expect(r.writes.length, "page writes after the two reads").toBe(before);
		const back = shownIn(path, r.rec.strokes);
		for (const s of r.waiting) expect(back.dyOf(s), `${s.id} back on the note in Source (editor px)`).toBeCloseTo(0, 3);
		back.detached();
		r.anchors.detached();
	});

	it("control: line 9 read before the switch 3 px off its map takes the waiting ink at once; the switch moves and writes nothing", () => {
		const path = "switch-top-read-first-gap.md";
		const r = rig(path);
		const boxes = new Map([[6, 168.967], [9, 316.264]]);
		const before = r.writes.length;
		r.readBoxes(boxes);
		r.waiting.forEach((s, i) => expect(s.lineAnchor!.top - r.atCommit[i]!, `premise: ${s.id} taken under its box`).toBeCloseTo(3, 3));
		expect(r.writes.length, "premise: the moved tops asked for a write").toBeGreaterThan(before);
		const tops = r.waiting.map((s) => s.lineAnchor!.top), written = r.writes.length;
		switchFrame(r);
		r.waiting.forEach((s, i) => expect(s.lineAnchor!.top, `${s.id}'s anchor top after the switch frame`).toBe(tops[i]));
		expect(r.writes.length, "page writes after the switch").toBe(written);
		const back = new LineAnchors(() => SOURCE);
		back.setSignature(SIG);
		back.tracks(path, r.rec.strokes);
		back.drawn(1, doc.lines);
		back.boxesRead(path, r.rec.strokes, boxes, 2);
		for (const s of r.waiting) expect(back.dyOf(s), `${s.id} back on the note in Source (editor px)`).toBeCloseTo(0, 3);
		back.detached();
		r.anchors.detached();
	});
});

describe("ink waiting on its line's first box read stops waiting at the frame after the pen commit", () => {
	it("the commit's frame reads line 9 on its map: the wait ends; in Live Preview at rest the ink sits on line 9's box, no top moved, nothing written", () => {
		// Defect: a first read that agrees with the map ends no wait; in Live Preview the ink is held under line 9's map,
		// 69.584 above its box.
		const path = "switch-top-frame-read.md";
		const r = rig(path);
		const before = r.writes.length;
		r.readBoxes(SOURCE_BOXES);
		switchFrame(r);
		r.readBoxes(AT_REST_BOXES);
		r.readBoxes(AT_REST_BOXES);
		r.waiting.forEach((s, i) => expect(r.atCommit[i]! + r.anchors.dyOf(s), `${s.id}'s shown top in Live Preview at rest, against line 9's box`).toBeCloseTo(285.521, 3));
		r.waiting.forEach((s, i) => expect(s.lineAnchor!.top, `${s.id}'s anchor top`).toBeCloseTo(r.atCommit[i]!, 3));
		expect(r.writes.length, "page writes after the commit").toBe(before);
		const back = shownIn(path, r.rec.strokes);
		for (const s of r.waiting) expect(back.dyOf(s), `${s.id} back on the note in Source (editor px)`).toBeCloseTo(0, 3);
		back.detached();
		r.anchors.detached();
	});

	it("the commit's frame reads line 6 alone, the next read reads line 9 on its map: the wait ends there; in Live Preview at rest the ink sits on line 9's box", () => {
		// Defect: a read that does not reach the waiting ink's line drops its wait's end; the later read on the map ends nothing.
		const path = "switch-top-frame-later.md";
		const r = rig(path);
		r.readBoxes(new Map([[6, 168.967]]));
		r.readBoxes(SOURCE_BOXES);
		switchFrame(r);
		r.readBoxes(AT_REST_BOXES);
		r.readBoxes(AT_REST_BOXES);
		r.waiting.forEach((s, i) => expect(r.atCommit[i]! + r.anchors.dyOf(s), `${s.id}'s shown top in Live Preview at rest, against line 9's box`).toBeCloseTo(285.521, 3));
		r.waiting.forEach((s, i) => expect(s.lineAnchor!.top, `${s.id}'s anchor top`).toBeCloseTo(r.atCommit[i]!, 3));
		r.anchors.detached();
	});

	it("control: old ink taken again on line 9 (an attach step), not new ink: a read on its map ends no wait; a later read of its box 20 below in that layout moves its top by 20", () => {
		const path = "switch-top-old-ink.md";
		const anchors = new LineAnchors(() => SOURCE);
		anchors.setSignature(SIG);
		const s6 = strokeAt("s6", 10, 180), old = strokeAt("old", 10, 325);
		const src = [s6, old];
		anchors.tracks(path, src);
		anchors.drawn(1, doc.lines);
		for (const s of src) anchors.anchorNew(path, s);
		anchors.boxesRead(path, src, new Map([[6, 168.967]]), 3);
		anchors.retake(path, [old], [0], src);
		expect(old.lineAnchor?.line, "premise: taken again on line 9").toBe(9);
		expect(old.lineAnchor!.top, "premise: taken under line 9's map").toBeCloseTo(313.264, 3);
		anchors.boxesRead(path, src, SOURCE_BOXES, 4);
		expect(old.lineAnchor!.top, "premise: a read on its map moves no top").toBeCloseTo(313.264, 3);
		anchors.boxesRead(path, src, new Map([[6, 168.967], [9, 333.264]]), 4);
		expect(old.lineAnchor!.top, "the anchor top after the read of its box 20 below").toBeCloseTo(333.264, 3);
		expect(anchors.dyOf(old), "the ink on line 9's box (editor px)").toBeCloseTo(0, 3);
		expect(anchors.takeBoxTopMoved(), "the moved top asks a page write").toBe(true);
		anchors.detached();
	});

	it("the overlay asks one line box read at the next frame for new ink that waits, and none for new ink on a line already read", () => {
		const path = "switch-top-frame-ask.md";
		const anchors = new LineAnchors(() => SOURCE);
		anchors.setSignature(SIG);
		const src: InkStroke[] = [];
		anchors.tracks(path, src);
		anchors.drawn(1, doc.lines);
		anchors.boxesRead(path, src, new Map([[6, 168.967]]), 3);
		const frames: Array<() => void> = [];
		const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
		Object.assign(overlay, { lineAnchorState: anchors, filePath: () => path, destroyed: false });
		Object.defineProperty(overlay, "winRef", { value: { requestAnimationFrame: (cb: () => void) => frames.push(cb) } });
		const on6 = strokeAt("on6", 10, 180), on9 = strokeAt("on9", 10, 325), more9 = strokeAt("more9", 40, 325);
		overlay.anchorNewInk(path, [on6]);
		expect([on6.lineAnchor?.line, frames.length], "ink on line 6, whose box was read: no frame asked").toEqual([6, 0]);
		overlay.anchorNewInk(path, [on9]);
		overlay.anchorNewInk(path, [more9]);
		expect([on9.lineAnchor?.line, more9.lineAnchor?.line, frames.length], "two strokes on line 9, never read, before the frame: one frame asked").toEqual([9, 9, 1]);
		anchors.detached();
	});
});
