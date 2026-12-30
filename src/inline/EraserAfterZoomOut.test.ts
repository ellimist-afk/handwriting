import { describe, expect, it } from "vitest";
import { openMixRig, type MixRig } from "./overlayRig.testutil";
import { inlineInk } from "./InkOverlayRegistry";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { Platform } from "obsidian";

type P = { x: number; y: number };
type Fields = Record<string, any>;

const BASE = ["near", "half", "far", "far2"], OUT = ["out1", "out2", "out3", "out4", "out5"];
const COLOUR: Record<string, string> = Object.fromEntries([...BASE, "late", "inner", ...OUT].map((id, i) => [id, `#a000${10 + i}`]));

function stroke(id: string, x: number, y: number, len = 60): InkStroke {
	const points = Array.from({ length: 13 }, (_, j) => ({ x: x + (j * len) / 12, y: y + (j % 2) * 4, pressure: 0.5, t: j * 8 }));
	return { id, tool: "pen", color: COLOUR[id]!, width: DEFAULT_PEN.baseWidth, points, bbox: computeBBox(points, DEFAULT_PEN.baseWidth), createdAt: 1 };
}

const NEAR: P = { x: 380, y: 422 }, FAR: P = { x: 1530, y: 562 }, FAR2: P = { x: 1530, y: 702 }, LATE: P = { x: 1530, y: 632 };
const HALF_SHOWN: P = { x: 750, y: 502 }, HALF_HIDDEN: P = { x: 1290, y: 502 };
const ink = (): InkStroke[] => [stroke("near", 350, 420), stroke("half", 700, 500, 600), stroke("far", 1500, 560), stroke("far2", 1500, 700)];

const ids = (rig: MixRig): string[] => [...new Set(inlineInk.strokes(rig.path).map((s) => Object.keys(COLOUR).find((k) => COLOUR[k] === s.color)!))];
const shows = (rig: MixRig, id: string): boolean => (rig.canvases.committed.scene().get(COLOUR[id]!) ?? []).some((r) => r.x1 - r.x0 > 2 && r.y1 - r.y0 > 2);
const endOf = (rig: MixRig): P => { const st = (rig.overlay as Fields).standIn, k = st.at.zoom * st.backing; return { x: st.at.x + st.pen.width / k, y: st.at.y + st.pen.height / k }; };
const edgeOf = (rig: MixRig): number => endOf(rig).x;
const painted = (rig: MixRig): void => { rig.mix.frame(); rig.mix.frame(); };

let t = 0;
function rub(rig: MixRig, at: P): { gone: string[]; unseen: string[] } {
	const o = rig.overlay as Fields, before = [...inlineInk.strokes(rig.path)], shown = new Set(Object.keys(COLOUR).filter((id) => shows(rig, id)).map((id) => COLOUR[id]!));
	const s = o.camera.worldToScreen(at.x, at.y) as P;
	o.eraseAt({ x: s.x, y: s.y, pressure: 0.5, timestamp: ++t * 8, tiltX: 0, tiltY: 0 });
	const now = new Set(inlineInk.strokes(rig.path)), left = before.filter((x) => !now.has(x));
	return { gone: left.map((x) => x.id), unseen: left.filter((x) => !shown.has(x.color)).map((x) => x.id) };
}
const NOTHING = { gone: [], unseen: [] };

function land(rig: MixRig, whole = true): void {
	const o = rig.overlay as Fields;
	Object.assign(o, { mode: "erase", erased: [], eraseFrom: [...inlineInk.strokes(rig.path)], eraseWhole: whole });
	o.erasePieces.clear();
	o.frame.begin();
}
const lift = (rig: MixRig): void => (rig.overlay as Fields).endPenGesture();

async function open(more: InkStroke[] = []): Promise<MixRig> {
	const rig = await openMixRig([...more, ...ink()]), o = rig.overlay as Fields;
	o.currentIndexes = () => [o.strokeIndex];
	for (let i = 0; i < 20 && rig.mix.frame() > 0; i++);
	return rig;
}

function zoom(rig: MixRig, by: number): void {
	const o = rig.overlay as Fields;
	expect(o.zoomNoteBy(by), `premise: the zoom by ${by} ran`).toBe(true);
	o.scheduleRepaint("scroll");
	rig.mix.frame();
	rig.mix.frame();
}

async function zoomedOut(more: InkStroke[] = []): Promise<MixRig> {
	const rig = await open(more), o = rig.overlay as Fields;
	zoom(rig, 0.5);
	expect([o.cssScale < 1, o.standIn !== null, ids(rig).filter((id) => BASE.includes(id))], "premise: under 100 percent, the copy held, every stroke in the note").toEqual([true, true, BASE]);
	expect(BASE.map((id) => shows(rig, id)), "premise: the layer shows the old view's ink alone").toEqual([true, true, false, false]);
	return rig;
}

function fingersDown(rig: MixRig): void {
	const o = rig.overlay as Fields;
	o.pinchRefScale = o.pinchScaleNow;
	o.damage.addRect({ x: 0, y: 0, width: 4, height: 4 });
	o.scheduleRepaint("partial");
	rig.mix.frame();
	expect([o.standIn, o.damage.isEmpty], "premise: the copy is gone, the whole paint is owed").toEqual([null, false]);
	o.pinchRefScale = null;
}

async function zooms(by: readonly number[], more: InkStroke[] = [], between: (rig: MixRig) => void = () => undefined): Promise<MixRig> {
	const rig = await open(more);
	zoom(rig, by[0]!);
	between(rig);
	for (const z of by.slice(1)) {
		fingersDown(rig);
		zoom(rig, z);
	}
	return rig;
}
function write(rig: MixRig, s: InkStroke): void {
	const o = rig.overlay as Fields;
	inlineInk.commit(rig.path, s);
	o.damage.addRect(s.bbox);
	o.scheduleRepaint("partial");
	rig.mix.frame();
	o.indexDirty = true;
}

for (const whole of [true, false]) describe(whole ? "the whole-stroke eraser" : "the partial eraser", () => {
	it("over the part whose ink is not on the screen: no stroke goes before it is painted", async () => {
		const rig = await zoomedOut();
		land(rig, whole);
		expect(rub(rig, FAR), "the first touch").toEqual(NOTHING);
		expect(rub(rig, FAR2), "the next, before a paint").toEqual(NOTHING);
		expect(ids(rig)).toEqual(BASE);
	});

	it("held there: the ink is back in the next frame, and the same contact takes it", async () => {
		const rig = await zoomedOut(), o = rig.overlay as Fields;
		land(rig, whole);
		const unseen: string[] = [], from = performance.now();
		let back = -1, all = -1, took = -1;
		for (let i = 0; i < 60 && took < 0; i++) {
			const r = rub(rig, FAR);
			unseen.push(...r.unseen);
			if (r.gone.length) took = performance.now() - from;
			rig.mix.frame();
			if (back < 0 && shows(rig, "far")) back = performance.now() - from;
			if (all < 0 && shows(rig, "far2")) all = performance.now() - from;
		}
		expect(o.frame.locked, "premise: the pen is still down").toBe(true);
		expect(unseen, "taken while not on the screen").toEqual([]);
		expect(back, "in the next frame").toBeGreaterThan(0);
		expect(back).toBeLessThanOrEqual(17);
		expect(all, "the rest of the note one frame later").toBeGreaterThan(0);
		expect(all).toBeLessThanOrEqual(33);
		expect(took, "and the contact takes what it shows").toBeGreaterThan(0);
		expect(took).toBeLessThanOrEqual(33);
		expect(ids(rig), "the stroke nobody touched stays").toContain("far2");
	});

	it("a stroke of the old view goes at the first touch", async () => {
		const rig = await zoomedOut();
		land(rig, whole);
		expect(rub(rig, NEAR)).toEqual({ gone: ["near"], unseen: [] });
	});

	it("a stroke half in the old view: taken where it is shown, not where it is not", async () => {
		const rig = await zoomedOut(), edge = edgeOf(rig);
		expect(edge > HALF_SHOWN.x + 40 && edge < HALF_HIDDEN.x - 40, `premise: the copy ends between the two places, at ${edge}`).toBe(true);
		land(rig, whole);
		expect(rub(rig, HALF_HIDDEN).gone, "past the copy").toEqual([]);
		expect(rub(rig, HALF_SHOWN).gone, "inside it").toEqual(["half"]);
		expect(rub(rig, HALF_HIDDEN).gone, "what is left of it past the copy, before the next paint").toEqual([]);
	});

	it("the ring half over the old view's edge: the shown stroke goes, the hidden one beside it stays", async () => {
		const edge = edgeOf(await zoomedOut()), rig = await zoomedOut([stroke("inner", edge - 70, 300), stroke("out1", edge + 6, 300)]);
		expect([edgeOf(rig), shows(rig, "inner"), shows(rig, "out1")], "premise: one stroke on each side of the edge").toEqual([edge, true, false]);
		land(rig, whole);
		expect(rub(rig, { x: edge - 5, y: 302 })).toEqual({ gone: ["inner"], unseen: [] });
	});

	it("down on shown ink at the old view's edge, then one move outward a frame: nothing goes that the frame before did not show", async () => {
		const edge = edgeOf(await zoomedOut()), rig = await zoomedOut([stroke("inner", edge - 70, 300, 50), ...OUT.map((id, i) => stroke(id, edge + 14 + 40 * i, 300, 20))]);
		land(rig, whole);
		expect(rub(rig, { x: edge - 45, y: 302 }).gone, "premise: the shown one goes").toEqual(["inner"]);
		const unseen: string[] = [];
		for (let i = 0; i < 5; i++) {
			rig.mix.frame();
			unseen.push(...rub(rig, { x: edge + 24 + 40 * i, y: 302 }).unseen);
		}
		expect(unseen).toEqual([]);
		expect(ids(rig).some((id) => id === "out3"), "and the shown ink goes on the way").toBe(false);
	});

	it("a stroke of the old view, then others in the same frame: only shown ink goes", async () => {
		const rig = await zoomedOut();
		land(rig, whole);
		expect(rub(rig, NEAR).gone, "premise: the shown one goes").toEqual(["near"]);
		expect(rub(rig, FAR), "before the next paint").toEqual(NOTHING);
		expect(rub(rig, FAR2), "the note's last stroke").toEqual(NOTHING);
		painted(rig);
		expect(BASE.slice(1).map((id) => shows(rig, id)), "the whole note two frames on").toEqual([true, true, true]);
		expect(rub(rig, FAR2)).toEqual({ gone: ["far2"], unseen: [] });
		expect([shows(rig, "half"), ids(rig).includes("half")], "the rest of the old view stays on the screen").toEqual([true, true]);
	});

	it("a word written in the gap past the old view: it is on the screen, and goes at the first touch, alone", async () => {
		for (const first of [false, true]) {
			const rig = await zoomedOut(), o = rig.overlay as Fields, late = stroke("late", 1500, 630);
			write(rig, late);
			expect([o.standIn !== null, shows(rig, "late"), shows(rig, "far")], "premise: the copy still held, the new stroke drawn over it").toEqual([true, true, false]);
			land(rig, whole);
			if (first) expect(rub(rig, NEAR).gone, "a stroke of the old view in the same frame").toEqual(["near"]);
			expect(rub(rig, FAR), "a hidden one").toEqual(NOTHING);
			expect(rub(rig, LATE), "the new one").toEqual({ gone: ["late"], unseen: [] });
			expect(rub(rig, FAR2), "a hidden one after it").toEqual(NOTHING);
			painted(rig);
			expect([shows(rig, "far"), shows(rig, "far2")], "all of it on the screen").toEqual([true, true]);
		}
	});

	it("a page still moving after the zoom: no unseen stroke goes, and the ink is back in the next frame", async () => {
		const rig = await zoomedOut(), o = rig.overlay as Fields;
		for (let i = 1; i <= 5; i++) {
			o.view.scrollDOM.scrollTop += 12;
			o.scheduleRepaint("scroll");
			rig.mix.frame();
		}
		expect([o.view.scrollDOM.scrollTop > 0, o.standIn !== null, shows(rig, "far")], "premise: scrolled, the copy still held").toEqual([true, true, false]);
		land(rig, whole);
		expect(rub(rig, FAR)).toEqual(NOTHING);
		rig.mix.frame();
		expect(shows(rig, "far")).toBe(true);
		rig.mix.frame();
		expect(rub(rig, FAR).gone).toEqual(["far"]);
	});

	for (const [name, by] of [["one more out", [0.8, 0.7125]], ["two more out", [0.8, 0.875, 0.8143]], ["in between a little in", [0.8, 1.125, 0.6334]]] as const) it(`a zoom begun before the ink of the one before is painted, ${name}: the ink the first view did not show stays`, async () => {
		const first = edgeOf(await zooms(by.slice(0, 1))), last = edgeOf(await zooms(by));
		expect(last - first, "premise: the last copy is wider than the first view").toBeGreaterThan(80);
		const at = { x: first + 40, y: 302 }, late = { x: first + 40, y: 262 };
		const rig = await zooms(by, [stroke("inner", first - 70, 300, 50), stroke("out1", first + 20, 300, 40)], (r) => {
			write(r, stroke("late", first + 20, 260, 40));
			(r.overlay as Fields).scheduleRepaint("other");
			r.mix.frame();
		});
		expect([(rig.overlay as Fields).standIn !== null, shows(rig, "inner"), shows(rig, "late"), shows(rig, "out1")], "premise: a copy held, with the first view's ink and the stroke written since").toEqual([true, true, true, false]);
		land(rig, whole);
		expect(rub(rig, at), "past the first view").toEqual(NOTHING);
		expect(rub(rig, late), "written since, on the screen").toEqual({ gone: ["late"], unseen: [] });
		expect(rub(rig, { x: first - 45, y: 302 }), "in the first view").toEqual({ gone: ["inner"], unseen: [] });
		expect(rub(rig, at), "past it, before the next paint").toEqual(NOTHING);
		painted(rig);
		expect(rub(rig, at), "once painted").toEqual({ gone: ["out1"], unseen: [] });
	});

	it("the copy let go by the frame before, the whole paint still owed: nothing goes that the layer does not show", async () => {
		const rig = await zoomedOut();
		fingersDown(rig);
		expect(shows(rig, "far"), "premise: not on the screen").toBe(false);
		land(rig, whole);
		expect(rub(rig, FAR)).toEqual(NOTHING);
		expect(rub(rig, NEAR), "a shown one").toEqual({ gone: ["near"], unseen: [] });
		painted(rig);
		expect(rub(rig, FAR)).toEqual({ gone: ["far"], unseen: [] });
	});

	it("a tablet and a note with a highlighter stroke, where the copy is remade on the grid of the whole note: the ink outside the old view stays", async () => {
		const was = Platform.isMobile;
		Platform.isMobile = true;
		try {
			const rig = await zoomedOut([{ ...stroke("inner", 350, 300), tool: "highlighter" }, stroke("late", 1500, 2600)]);
			expect(edgeOf(rig), "premise: the copy's canvas is as wide as the note's ink").toBeGreaterThan(1560);
			land(rig, whole);
			expect(rub(rig, FAR)).toEqual(NOTHING);
			expect(rub(rig, NEAR), "a shown one").toEqual({ gone: ["near"], unseen: [] });
			painted(rig);
			expect(rub(rig, FAR)).toEqual({ gone: ["far"], unseen: [] });
		} finally {
			Platform.isMobile = was;
		}
	});

	it("a pass that took nothing leaves no undo step and no save; the next takes the stroke, and one undo brings it back", async () => {
		const rig = await zoomedOut(), steps = rig.mix.written, saves = rig.saved.length;
		land(rig, whole);
		expect(rub(rig, FAR)).toEqual(NOTHING);
		lift(rig);
		await rig.mix.wait(1500);
		expect([rig.mix.written - steps, rig.saved.length - saves, rig.mix.undo(), ids(rig)], "after the empty pass").toEqual([0, 0, false, BASE]);
		const as = JSON.stringify(inlineInk.strokes(rig.path));
		land(rig, whole);
		expect(rub(rig, FAR)).toEqual({ gone: ["far"], unseen: [] });
		lift(rig);
		expect([rig.mix.written - steps, rig.mix.undo(), JSON.stringify(inlineInk.strokes(rig.path)) === as], "one step, and all of it back").toEqual([1, true, true]);
	});

	it("2.5 s after the zoom: every stroke goes at the first touch, as before", async () => {
		const rig = await zoomedOut();
		await rig.mix.wait(2500);
		expect(shows(rig, "far"), "premise: the whole note is on the screen").toBe(true);
		land(rig, whole);
		for (const [id, at] of [["far", FAR], ["far2", FAR2], ["near", NEAR]] as const) expect(rub(rig, at), id).toEqual({ gone: [id], unseen: [] });
	});
});

describe("nothing keeps the eraser off ink that is on the screen", () => {
	const takesAll = (rig: MixRig): void => {
		land(rig);
		for (const [id, at] of [["far", FAR], ["far2", FAR2], ["near", NEAR], ["half", HALF_HIDDEN]] as const) expect(rub(rig, at), id).toEqual({ gone: [id], unseen: [] });
		lift(rig);
	};
	const inGap = (rig: MixRig, what: string): void => {
		expect([(rig.overlay as Fields).standIn !== null, shows(rig, "far")], `premise: ${what}, the ink not on the screen`).toEqual([true, false]);
		land(rig);
		expect(rub(rig, FAR), what).toEqual(NOTHING);
		lift(rig);
	};

	it("a zoom out by the zoom bar: not in its gap, and all of it once painted", async () => {
		const rig = await open(), o = rig.overlay as Fields;
		for (let i = 0; i < 12 && o.cssScale > 0.55; i++) {
			expect(rig.mix.zoomTap(-1), "premise: a tap out").toBe(true);
			o.scheduleRepaint("scroll");
			rig.mix.frame();
		}
		expect(o.cssScale, "premise: far enough for every stroke to be in the pane").toBeLessThanOrEqual(0.55);
		inGap(rig, "after the taps");
		await rig.mix.wait(1500);
		takesAll(rig);
	});

	it("a zoom out and a second one", async () => {
		const rig = await zoomedOut();
		zoom(rig, 0.8);
		inGap(rig, "in the second gap");
		await rig.mix.wait(1500);
		takesAll(rig);
	});

	it("a zoom out and back in over 100 percent", async () => {
		const rig = await zoomedOut();
		zoom(rig, 3);
		land(rig);
		expect(rub(rig, NEAR).gone, "at once").toEqual(["near"]);
	});

	it("a zoom in alone: a stroke goes at the first touch, and stays gone from the screen", async () => {
		const rig = await open();
		zoom(rig, 1.5);
		land(rig);
		expect(rub(rig, NEAR)).toEqual({ gone: ["near"], unseen: [] });
		rig.mix.frame();
		rig.mix.frame();
		expect(shows(rig, "near")).toBe(false);
	});

	it("a second zoom broken off before its lift", async () => {
		const rig = await zoomedOut(), o = rig.overlay as Fields;
		o.pinchRefScale = o.pinchScaleNow;
		o.pinchPreview = true;
		o.restorePinchLayers = () => undefined;
		o.askRestorePass = () => undefined;
		o.endPreviewPaper = () => undefined;
		o.releaseMeasures = () => undefined;
		o.followPinchEnded = () => undefined;
		o.clearPreviewInkOffset = () => undefined;
		o.cancelZoomPreview();
		expect([o.pinchRefScale, o.pinchPreview], "premise: the zoom is off").toEqual([null, false]);
		await rig.mix.wait(1500);
		takesAll(rig);
	});

	it("another note in the pane", async () => {
		const other = await openMixRig([{ ...stroke("far", FAR.x - 30, FAR.y - 2), id: "of the other note" }]);
		const rig = await zoomedOut(), o = rig.overlay as Fields, now = { ...rig, path: other.path };
		o.filePath = () => other.path;
		o.indexDirty = true;
		land(now);
		expect(rub(now, FAR).gone).toEqual(["of the other note"]);
	});

	for (const [by, to, wide] of [[1.25, "1.00", 900], [1.5, "1.20", 3000]] as const) it(`out to 80 percent, down the page, and back in to ${100 * Number(to)} percent before the ink is painted: the ink is there, no copy without it`, async () => {
		const low = endOf(await zooms([0.8])).y + 60, rig = await open([stroke("out1", 420, low)]), o = rig.overlay as Fields, box = o.applyViewportBox;
		o.applyViewportBox = (next: number) => { box(next); o.view.scrollDOM.scrollWidth = Math.max(wide, o.view.scrollDOM.clientWidth); };
		const layer = (): number[] => { const { x, y, zoom: z } = o.camera.snapshot; return [x, y, -x - o.cssWidth / z, -y - o.cssHeight / z]; };
		zoom(rig, 0.8);
		Object.assign(o, { predReal: [], predLastTail: [], standInSnapshots: 0 });
		for (let i = 0; i < 40 && o.view.scrollDOM.scrollTop < low - o.view.scrollDOM.clientHeight / 2; i++) {
			o.view.scrollDOM.scrollTop += 60;
			o.scheduleRepaint("scroll");
			rig.mix.frame();
		}
		expect([o.standIn !== null, shows(rig, "out1")], "premise: scrolled to a place the first view did not hold, blank under the copy").toEqual([true, false]);
		fingersDown(rig);
		const taken = o.standInSnapshots, copied = layer();
		zoom(rig, by);
		expect([o.cssScale.toFixed(2), o.standInSnapshots - taken, layer().every((v, i) => v >= copied[i]! - 1)], "premise: at that zoom, the lift copied the layer, and its own view lies in the copied one").toEqual([to, 1, true]);
		expect(shows(rig, "out1"), "the ink of that place").toBe(true);
		land(rig);
		expect(rub(rig, { x: 450, y: low + 2 })).toEqual({ gone: ["out1"], unseen: [] });
	});

	it("a pane resized in the gap", async () => {
		const rig = await zoomedOut(), o = rig.overlay as Fields;
		o.view.scrollDOM.clientHeight *= 0.95;
		o.handleResize();
		o.scheduleRepaint("scroll");
		rig.mix.frame();
		land(rig);
		expect(rub(rig, FAR).unseen).toEqual([]);
		painted(rig);
		expect(shows(rig, "far2"), "the ink is back").toBe(true);
		lift(rig);
		await rig.mix.wait(1500);
		land(rig);
		expect(rub(rig, FAR2)).toEqual({ gone: ["far2"], unseen: [] });
	});

	it("a pane hidden in the gap and shown again", async () => {
		const rig = await zoomedOut(), o = rig.overlay as Fields;
		o.releaseBackings();
		expect([o.standIn, o.committedCanvas.width], "premise: the hidden pane holds no picture").toEqual([null, 0]);
		o.handleResize();
		rig.mix.frame();
		takesAll(rig);
	});

	it("a copy that holds the whole note: nothing is turned away, at its edge as well", async () => {
		const rig = await zoomedOut(), o = rig.overlay as Fields;
		await rig.mix.wait(1500);
		expect(o.extentRaster !== null, "premise: the picture of the whole note is there").toBe(true);
		zoom(rig, 0.8);
		expect([o.standIn !== null, shows(rig, "far")], "premise: it is held as the copy, with every stroke").toEqual([true, true]);
		land(rig);
		expect(rub(rig, { x: FAR2.x, y: FAR2.y + 20 }), "the note's lowest stroke, the ring's middle below it").toEqual({ gone: ["far2"], unseen: [] });
		for (const [id, at] of [["far", FAR], ["near", NEAR], ["half", HALF_HIDDEN]] as const) expect(rub(rig, at), id).toEqual({ gone: [id], unseen: [] });
	});

	it("attached ink past the old view, on a layer of its own", async () => {
		const rig = await open(), o = rig.overlay as Fields;
		const free = (o.freeStrokes(rig.path) as InkStroke[]).filter((s) => s.id !== "far");
		o.freeStrokes = () => free;
		o.scheduleRepaint("other");
		rig.mix.frame();
		zoom(rig, 0.5);
		expect([o.standIn !== null, shows(rig, "far2")], "premise: the copy held, the free ink there not on the screen").toEqual([true, false]);
		land(rig);
		expect(rub(rig, FAR2).gone, "free ink there stays").toEqual([]);
		expect(rub(rig, FAR).gone).toEqual(["far"]);
	});
});
