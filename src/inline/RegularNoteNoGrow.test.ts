import { afterEach, describe, expect, it, vi } from "vitest";
import * as rig from "./mountRig.test.util";
import type { MountedOverlay } from "./mountRig.test.util";
import * as overlayModule from "./InkOverlay";
import * as extentModule from "./SurfaceExtent";
import type { InlineInkHost } from "./InlineInkStore";
import { emptyPage, newPageId, parsePage, serializePage, type PageData } from "../model/PageData";
import { computeBBox, newStrokeId, type InkPoint, type InkStroke } from "../ink/Stroke";
import { splitStrokeByCircle } from "../ink/Eraser";
import { snapStroke } from "../ink/ShapeSnap";
import { invertInkOp, type InkOp } from "./InkHistory";
import { handlePoints } from "./LassoTransform";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import type { AttachmentRecord } from "./InkAttachments";
import { notifyInkChanged } from "./InkEvents";

const { inlineInk } = overlayModule;
const { EXTENT_MARGIN, grownExtent, surfaceExtents, writeFrontier, ZERO_EXTENT, zoomFrontier } = extentModule;
type Extent = extentModule.Extent;

const PANE_W = 800;
const PANE_H = 600;
const TEXT_BOTTOM = 400;
const WRITE_ROOM = 1280;

let mounted: MountedOverlay[] = [];
let hosted: Array<{ host: unknown }> = [];
let n = 0;

afterEach(() => {
	for (const m of mounted) m.destroy();
	mounted = [];
	for (const store of hosted) store.host = null;
	hosted = [];
	vi.restoreAllMocks();
});

interface Session {
	mountOverlay: typeof rig.mountOverlay;
	inlineInk: typeof overlayModule.inlineInk;
	surfaceExtents: typeof extentModule.surfaceExtents;
}
const thisSession: Session = { mountOverlay: rig.mountOverlay, inlineInk, surfaceExtents };

interface NoteOpts { canvas: boolean; frontier: Extent; pinch?: number; path?: string; drawn?: boolean; session?: Session; reopen?: boolean;
	pane?: number; text?: number;
	plain?: boolean;
}
function note(opts: NoteOpts) {
	const s = opts.session ?? thisSession;
	const { inlineInk, surfaceExtents } = s;
	const path = opts.path ?? `no-grow-${++n}.md`;
	if (!opts.reopen) surfaceExtents.handleDelete(path);
	const m = s.mountOverlay(path);
	mounted.push(m);
	const o = m.o;
	const ink = { frontier: opts.frontier };
	const pane = opts.pane ?? PANE_H;
	const scroller = m.scrollDOM as unknown as Record<string, unknown>;
	scroller.clientWidth = PANE_W;
	scroller.clientHeight = pane;
	scroller.scrollWidth = PANE_W;
	scroller.scrollHeight = pane;
	scroller.scrollLeft = 0;
	scroller.scrollTop = 0;
	const rect = (bottom: number) => () => ({ left: 0, top: 0, right: PANE_W, bottom, width: PANE_W, height: bottom, x: 0, y: 0 });
	scroller.getBoundingClientRect = rect(pane);
	(m.contentDOM as unknown as Record<string, unknown>).getBoundingClientRect = rect(opts.text ?? TEXT_BOTTOM);
	o.columnLeft = () => 0;
	o.documentTopUnpanned = () => 0;
	o.panY = () => 0;
	o.holdLeftReserve = () => 0;
	o.viewportLayout = null;
	o.canvasMode = opts.canvas;
	o.scrollExpansion = null;
	o.fontZoom = 1;
	o.cssScale = 1;
	o.pinchScaleNow = opts.pinch ?? 1;
	if (!opts.drawn) o.inkReach = () => ink;
	o.deferPinchRaster = () => false;
	for (const name of ["syncGridPaperBox", "syncPageGuideBox", "releaseBandMargin", "ensureScrollableAxis", "measureReach", "followPageGuideInk", "capturePaperOrigin"]) o[name] = vi.fn();
	const win = Object.create(o.winRef as object) as Record<string, unknown>;
	win.getComputedStyle = () => ({ position: "relative", overflowX: "auto", getPropertyValue: () => "" });
	Object.defineProperty(o, "winRef", { value: win, configurable: true });
	expect((o.frame as { locked: boolean }).locked, "premise: no stroke holds the frame").toBe(false);
	if (!opts.plain) vi.spyOn(inlineInk, "hasInk").mockImplementation((p: string) => p === path);
	const pass = (force = true) => (o.updateExtent as (f: boolean) => void).call(o, force);
	const granted = () => surfaceExtents.get(path);
	const spacer = () => ({ left: o.spacerLeft as number, top: o.spacerTop as number });
	return { path, o, m, ink, pass, granted, spacer };
}

describe("Infinite canvas off: drawing near an edge never adds room", () => {
	it("(a) a stroke within 120 px of the bottom of the room: the room does not grow", () => {
		const r = note({ canvas: false, frontier: { x: 200, y: 300 } });
		r.pass();
		expect(r.granted().y, "premise: the write room below the text").toBe(WRITE_ROOM);
		const before = r.granted();
		r.ink.frontier = { x: 200, y: WRITE_ROOM - 40 };
		expect(WRITE_ROOM - 40 > WRITE_ROOM - EXTENT_MARGIN, "premise: inside the old margin").toBe(true);
		r.pass();
		expect(r.granted(), "the room does not grow down").toEqual(before);
		r.pass();
		expect(r.granted(), "nor on the next pass").toEqual(before);
		expect(r.spacer().top, "the scroll range ends where it did").toBe(WRITE_ROOM);
	});

	it("(b) a stroke within 120 px of the right edge: no sideways room", () => {
		const r = note({ canvas: false, frontier: { x: 200, y: 300 } });
		r.pass();
		expect(r.granted().x, "premise: no sideways room").toBe(0);
		r.ink.frontier = { x: PANE_W - 50, y: 300 };
		r.pass();
		expect(r.granted().x, "no sideways room").toBe(0);
		r.pass();
		expect(r.granted().x, "nor on the next pass").toBe(0);
	});
});

describe("Infinite canvas off: ink that already lies past an edge stays reachable", () => {
	it("(c) a note opens with saved ink past the bottom and past the right edge: the room reaches it", () => {
		const far = { x: 1900, y: 3000 };
		const r = note({ canvas: false, frontier: far });
		r.pass();
		expect(r.granted().x, "the sideways room reaches the ink").toBeGreaterThanOrEqual(far.x);
		expect(r.granted().y, "the room below reaches the ink").toBeGreaterThanOrEqual(far.y);
		expect(r.spacer().left, "the scroll range reaches the ink's right edge").toBeGreaterThanOrEqual(far.x);
		expect(r.spacer().top, "the scroll range reaches the ink's bottom").toBeGreaterThanOrEqual(far.y);
		r.pass();
		expect(r.spacer().left, "and keeps it on the next pass").toBeGreaterThanOrEqual(far.x);
		expect(r.spacer().top, "and keeps it on the next pass").toBeGreaterThanOrEqual(far.y);
	});

	it("(d) the same ink arriving from another device after open: the room reaches it", () => {
		const r = note({ canvas: false, frontier: { x: 200, y: 300 } });
		r.pass();
		const far = { x: 2500, y: 4000 };
		r.ink.frontier = far;
		r.pass(false);
		expect(r.spacer().left, "the scroll range reaches the synced ink's right edge").toBeGreaterThanOrEqual(far.x);
		expect(r.spacer().top, "the scroll range reaches the synced ink's bottom").toBeGreaterThanOrEqual(far.y);
		r.pass(true);
		expect(r.spacer().left, "and keeps it on a forced pass").toBeGreaterThanOrEqual(far.x);
		expect(r.spacer().top, "and keeps it on a forced pass").toBeGreaterThanOrEqual(far.y);
	});
});

describe("Infinite canvas off: the fixed rooms are as they were", () => {
	it("(e) the write room below the text", () => {
		const r = note({ canvas: false, frontier: { x: 100, y: 100 } });
		r.pass();
		const write = writeFrontier({ clientHeight: PANE_H, contentBottom: TEXT_BOTTOM, origin: { top: 0 }, fontZoom: 1 });
		expect(r.granted(), "the chunked write room").toEqual(grownExtent(ZERO_EXTENT, write));
		expect(r.granted().y).toBe(WRITE_ROOM);
	});

	it("(e) the zoom overhang", () => {
		const r = note({ canvas: false, frontier: { x: 100, y: 100 }, pinch: 2 });
		r.pass();
		const zoom = zoomFrontier({ clientWidth: PANE_W, clientHeight: PANE_H, contentBottom: TEXT_BOTTOM, origin: { left: 0, top: 0 }, pinchScale: 2, fontZoom: 1 });
		const write = writeFrontier({ clientHeight: PANE_H, contentBottom: TEXT_BOTTOM, origin: { top: 0 }, fontZoom: 1 });
		expect(r.granted(), "the chunked overhang and write room").toEqual(grownExtent(ZERO_EXTENT, { x: zoom.x, y: Math.max(zoom.y, write.y) }));
		expect(r.granted().x, "premise: the overhang gives sideways room").toBeGreaterThan(0);
	});
});

function vault() {
	const ids = new Map<string, string>();
	const files = new Map<string, string>();
	let writes = 0;
	const save = (id: string, page: PageData): void => {
		files.set(id, serializePage(page));
		writes++;
	};
	const host = (): InlineInkHost => ({
		readPageId: (p) => ids.get(p) ?? null,
		claimId: async (p, id) => {
			ids.set(p, id);
			return { pageId: id };
		},
		loadSidecar: async (id) => (files.has(id) ? parsePage(files.get(id)!, id) : null),
		scheduleSidecar: save,
		scheduleSidecarNow: async (id, page) => save(id, page),
		notify: () => {},
	});
	const saved = (path: string): InkStroke[] => {
		const id = ids.get(path);
		return id !== undefined && files.has(id) ? parsePage(files.get(id)!, id).data.strokes : [];
	};
	const seed = (path: string, strokes: InkStroke[]): void => {
		const id = newPageId();
		ids.set(path, id);
		save(id, { ...emptyPage(id), surface: "inline", strokes });
	};
	return { host, saved, seed, bytes: (path: string) => files.get(ids.get(path)!), writes: () => writes };
}

async function settle(): Promise<void> {
	for (let i = 0; i < 200; i++) await Promise.resolve();
}

let drawnIds = 0;
function penStroke(points: ReadonlyArray<readonly [number, number]>, width = 2): InkStroke {
	const pts: InkPoint[] = points.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i * 8 }));
	return { id: `drawn-${++drawnIds}`, tool: "pen", color: "#000000", width, points: pts, bbox: computeBBox(pts, width * 2), createdAt: 1 };
}

async function drawnNote(files: ReturnType<typeof vault>, path: string, session: Session = thisSession, reopen = false, more: Partial<NoteOpts> = {}) {
	session.inlineInk.attachHost(files.host());
	hosted.push(session.inlineInk as unknown as { host: unknown });
	const r = note({ canvas: false, frontier: ZERO_EXTENT, path, drawn: true, session, reopen, ...more });
	await session.inlineInk.ensureLoaded(path);
	await settle();
	return r;
}

const pointsOf = (strokes: readonly InkStroke[]) => strokes.map((s) => ({ id: s.id, points: s.points.map((p) => [p.x, p.y]) }));

describe("Infinite canvas off: ink drawn on this device never adds room", () => {
	it("(f) 20 strokes in a row at the bottom edge, then 20 at the right edge: the room is the same size after each one, and all 40 are saved whole", async () => {
		const files = vault();
		const r = await drawnNote(files, `no-grow-${++n}.md`);
		r.pass();
		const room = r.granted();
		const range = r.spacer();
		expect(room, "premise: the write room below the text, no sideways room").toEqual({ x: 0, y: WRITE_ROOM });
		const drawn: InkStroke[] = [];
		const draw = (s: InkStroke, label: string) => {
			drawn.push(s);
			inlineInk.commitGesture(r.path, [s]);
			r.pass();
			expect(r.granted(), `${label}: the room is the same size`).toEqual(room);
			expect(r.spacer(), `${label}: the scroll range ends where it did`).toEqual(range);
		};
		for (let i = 0; i < 20; i++) {
			const edge = r.granted().y;
			const s = penStroke([[100 + i * 30, edge - 20], [110 + i * 30, edge - 10], [120 + i * 30, edge]]);
			expect(s.bbox.y + s.bbox.height, "premise: the stroke's width lies past the bottom edge").toBeGreaterThan(edge);
			draw(s, `bottom stroke ${i + 1}`);
		}
		for (let i = 0; i < 20; i++) {
			const edge = Math.max(r.granted().x, PANE_W);
			const s = penStroke([[edge - 20, 300 + i * 30], [edge - 10, 305 + i * 30], [edge, 310 + i * 30]]);
			expect(s.bbox.x + s.bbox.width, "premise: the stroke's width lies past the right edge").toBeGreaterThan(edge);
			draw(s, `right stroke ${i + 1}`);
		}
		await settle();
		expect(pointsOf(inlineInk.strokes(r.path)), "all 40 are in the note whole").toEqual(pointsOf(drawn));
		expect(pointsOf(files.saved(r.path)), "and all 40 are saved whole, every point").toEqual(pointsOf(drawn));
	});

	it("(g) one stroke dragged 300 px past the bottom edge: no room in the session, saved whole, and reached after a cold reopen", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		r.pass();
		const room = r.granted();
		const range = r.spacer();
		expect(room.y, "premise: the write room below the text").toBe(WRITE_ROOM);
		const points: Array<[number, number]> = [];
		for (let y = WRITE_ROOM - 100; y <= WRITE_ROOM + 300; y += 10) points.push([300, y]);
		const s = penStroke(points);
		inlineInk.commitGesture(path, [s]);
		r.pass();
		expect(r.granted(), "no room is added in the session").toEqual(room);
		expect(r.spacer(), "the scroll range ends at the room's bottom, as before the stroke").toEqual(range);
		r.pass();
		expect(r.granted(), "nor on the next pass").toEqual(room);
		expect(pointsOf(inlineInk.strokes(path)), "the note holds the stroke whole").toEqual(pointsOf([s]));
		await settle();
		expect(pointsOf(files.saved(path)), "and it is saved whole, every point").toEqual(pointsOf([s]));
		expect(files.saved(path)[0]?.points, "premise: 41 points").toHaveLength(41);

		const bottom = s.bbox.y + s.bbox.height;
		vi.resetModules();
		const later: Session = {
			mountOverlay: (await import("./mountRig.test.util")).mountOverlay,
			inlineInk: (await import("./InkOverlay")).inlineInk,
			surfaceExtents: (await import("./SurfaceExtent")).surfaceExtents,
		};
		expect(later.inlineInk, "premise: a new session's store").not.toBe(inlineInk);
		const again = await drawnNote(files, path, later);
		again.pass();
		expect(pointsOf(later.inlineInk.strokes(path)), "premise: the reopened note read the stroke whole").toEqual(pointsOf([s]));
		expect(again.granted().y, "after a cold reopen the room reaches the stroke").toBeGreaterThanOrEqual(bottom);
		expect(again.spacer().top, "and the scroll range does").toBeGreaterThanOrEqual(bottom);
	});

	it("(g) the piece the eraser leaves of that stroke past the edge adds no room either", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		r.pass();
		const room = r.granted();
		const points: Array<[number, number]> = [];
		for (let y = WRITE_ROOM - 100; y <= WRITE_ROOM + 300; y += 10) points.push([300, y]);
		const s = penStroke(points);
		inlineInk.commitGesture(path, [s]);
		r.pass();
		expect(r.granted(), "premise: the stroke added no room").toEqual(room);
		const taken = inlineInk.takeLive(path, [s.id])[0];
		expect(taken?.stroke, "premise: the eraser took the stroke").toBe(s);
		const pieces = splitStrokeByCircle(taken!.stroke, 300, WRITE_ROOM - 50, 8, newStrokeId);
		inlineInk.reinsertLive(path, [{ index: taken!.index, pieces, parent: s.id }]);
		const lower = pieces.find((p) => p.bbox.y + p.bbox.height > WRITE_ROOM);
		expect(pieces, "premise: the cut left two pieces").toHaveLength(2);
		expect(lower && lower.bbox.y + lower.bbox.height, "premise: one piece still reaches 300 px past the edge").toBeGreaterThan(WRITE_ROOM + 300);
		r.pass();
		expect(r.granted(), "the piece adds no room").toEqual(room);
	});
});

const bottomOf = (s: InkStroke): number => s.bbox.y + s.bbox.height;
const rightOf = (s: InkStroke): number => s.bbox.x + s.bbox.width;
const live = (path: string, id: string): InkStroke => {
	const s = inlineInk.strokes(path).find((x) => x.id === id);
	if (!s) throw new Error(`premise: the note holds ${id}`);
	return s;
};
const downStroke = (x: number, y0: number, y1: number): InkStroke => {
	const points: Array<[number, number]> = [];
	for (let y = y0; y <= y1; y += 10) points.push([x, y]);
	return penStroke(points);
};
const roughBox = (x: number, y: number, w: number, h: number): Array<[number, number]> => {
	const out: Array<[number, number]> = [];
	const side = (x0: number, y0: number, x1: number, y1: number) => {
		const n = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / 10));
		for (let i = 0; i < n; i++) out.push([x0 + ((x1 - x0) * i) / n + (i % 3) - 1, y0 + ((y1 - y0) * i) / n + ((i + 1) % 3) - 1]);
	};
	side(x, y, x + w, y);
	side(x + w, y, x + w, y + h);
	side(x + w, y + h, x, y + h);
	side(x, y + h, x, y);
	out.push([x + 1, y]);
	return out;
};

const sample = (x: number, y: number) => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });

function lassoOn(r: ReturnType<typeof note>) {
	const o = r.o as Record<string, any>;
	o.camera.screenToWorld = (x: number, y: number) => ({ x, y });
	const steps = (): InkOp[] =>
		r.m.dispatched
			.flatMap((d) => {
				const e = (d as { effects?: unknown }).effects;
				return Array.isArray(e) ? e : [e];
			})
			.map((e) => (e as { value?: InkOp } | undefined)?.value)
			.filter((op): op is InkOp => op !== undefined);
	const box = () => o.selectionBounds() as { x: number; y: number; width: number; height: number };
	const gesture = (at: { x: number; y: number }, dx: number, dy: number, samples = 6, picture = true) => {
		const shows = o.strokesHere;
		if (!picture) o.strokesHere = () => [];
		o.lassoDown(sample(at.x, at.y));
		o.strokesHere = shows;
		expect(o.dragTotal, "premise: the pen-down took the selection").not.toBeNull();
		if (!picture) expect(o.spaceSnapshot?.kind, "premise: the drag has no picture, each sample moves the store").not.toBe("lasso");
		for (let i = 1; i <= samples; i++) o.lassoMove([sample(at.x + (dx * i) / samples, at.y + (dy * i) / samples)]);
		o.lassoUp();
	};
	return {
		steps,
		select: (ids: string[]) => o.selection.selectExactly(ids),
		drag(dx: number, dy: number, opts: { samples?: number; picture?: boolean } = {}): InkOp {
			const before = steps().length;
			const b = box();
			gesture({ x: b.x + b.width / 2, y: b.y + b.height / 2 }, dx, dy, opts.samples, opts.picture);
			const made = steps().slice(before);
			expect(made.map((op) => op.type), "premise: the drag recorded one move").toEqual(["move"]);
			return made[0]!;
		},
		dragGroup(dx: number, dy: number): InkOp[] {
			const before = steps().length;
			const b = box();
			gesture({ x: b.x + b.width / 2, y: b.y + b.height / 2 }, dx, dy);
			const made = steps().slice(before);
			expect(made.map((op) => op.type), "premise: the drop recorded the move and the group's new place").toEqual(["move", "attach"]);
			return made;
		},
		press(picture = false): { to(dx: number, dy: number, samples?: number): void; lift(): void; tearDown(): void } {
			const b = box();
			let pen = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
			const shows = o.strokesHere;
			if (!picture) o.strokesHere = () => [];
			o.lassoDown(sample(pen.x, pen.y));
			o.strokesHere = shows;
			expect(o.dragTotal, "premise: the pen-down took the selection").not.toBeNull();
			expect(o.spaceSnapshot?.kind === "lasso", "premise: only a pictured drag waits until lift to move the store").toBe(picture);
			return {
				to(dx: number, dy: number, samples = 6) {
					const from = pen;
					for (let i = 1; i <= samples; i++) o.lassoMove([sample(from.x + (dx * i) / samples, from.y + (dy * i) / samples)]);
					pen = { x: from.x + dx, y: from.y + dy };
				},
				lift() {
					o.lassoUp();
				},
				tearDown() {
					o.resetGestureState();
					expect(o.dragTotal, "premise: the teardown ended the drag").toBeNull();
				},
			};
		},
		resize(dx: number, dy: number): InkOp {
			const before = steps().length;
			gesture(handlePoints(box(), o.camera.snapshot.zoom, o.cssScale).se, dx, dy);
			const made = steps().slice(before);
			expect(made.map((op) => op.type), "premise: the pull recorded one resize").toEqual(["transform"]);
			return made[0]!;
		},
		undo: (op: InkOp) => expect(o.applyInkOp(invertInkOp(op)), "premise: the Undo applied").toBe(true),
		redo: (op: InkOp) => expect(o.applyInkOp(op), "premise: the Redo applied").toBe(true),
	};
}

const LINE_H = 40;

function textLines(r: ReturnType<typeof note>) {
	const count = TEXT_BOTTOM / LINE_H;
	const heights = Array.from({ length: count }, () => LINE_H);
	const layout = (): LineLayout => {
		const tops = [0];
		for (const h of heights) tops.push(tops.at(-1)! + h);
		return { lines: count, lineText: (k) => `line ${k} words`, lineTop: (k) => tops[k - 1]!, pxPerWorld: 1 };
	};
	const anchors = new LineAnchors(layout);
	anchors.setSignature({ width: PANE_W, fontPx: 16, charWidth: 8 });
	anchors.drawn(1, count);
	anchors.drawn(1, count, true, true);
	const o = r.o as Record<string, any>;
	o.lineAnchorState = anchors;
	return {
		anchors,
		draw(s: InkStroke) {
			inlineInk.commitGesture(r.path, [s]);
			o.anchorNewInk(r.path, [s]);
		},
		taller(k: number, by: number) {
			heights[k - 1]! += by;
			const src = inlineInk.strokes(r.path);
			anchors.tracks(r.path, src);
			anchors.drawn(1, count, true, true);
			if (anchors.layoutChanged(r.path, src, "measure")) o.lineAnchorsMoved(r.path);
			const bottom = layout().lineTop(count) + heights[count - 1]!;
			(r.m.contentDOM as unknown as Record<string, unknown>).getBoundingClientRect = () => ({ left: 0, top: 0, right: PANE_W, bottom, width: PANE_W, height: bottom, x: 0, y: 0 });
		},
	};
}

describe("Infinite canvas off: a close and reopen in the same session", () => {
	it("(h) a stroke drawn 300 px past the bottom edge, the note closed and opened again in the same session: counted again, the stroke is reached with room under it", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		r.pass();
		const room = r.granted();
		const s = downStroke(300, WRITE_ROOM - 100, WRITE_ROOM + 300);
		inlineInk.commitGesture(path, [s]);
		r.pass();
		expect(r.granted(), "premise: the stroke added no room").toEqual(room);
		await settle();
		r.m.destroy();
		mounted = mounted.filter((m) => m !== r.m);
		const again = await drawnNote(files, path, thisSession, true);
		again.pass();
		expect(pointsOf(inlineInk.strokes(path)), "premise: the reopened note holds the stroke whole").toEqual(pointsOf([s]));
		const counted = roomUnder(bottomOf(s), PANE_H);
		expect(counted, "premise: that is past the room before").toBeGreaterThan(room.y);
		expect(again.granted(), "the reopen counts the room from the stroke, and none sideways").toEqual({ x: 0, y: counted });
		expect(again.spacer().top, "and the scroll range ends there").toBe(counted);
	});
});

const roomUnder = (bottom: number, pane: number): number =>
	grownExtent(ZERO_EXTENT, writeFrontier({ clientHeight: pane, contentBottom: bottom, origin: { top: 0 }, fontZoom: 1 })).y;

describe("Infinite canvas off: a note of only handwriting opens with room under its last line (w)", () => {
	const PANE = 900;
	const longNote = (): InkStroke[] => Array.from({ length: 25 }, (_, i) => penStroke([[100, 170 + i * 200], [300, 200 + i * 200]]));
	const open = async (more: Partial<NoteOpts> = {}, strokes = longNote(), path = `no-grow-${++n}.md`) => {
		const files = vault();
		if (strokes.length) files.seed(path, strokes);
		const r = await drawnNote(files, path, thisSession, false, { pane: PANE, text: 0, ...more });
		return { files, path, r };
	};
	const lowest = (path: string) => Math.max(...inlineInk.strokes(path).map(bottomOf));

	it("no text, ink down to 5000 px, a pane of 900: the page reaches 5675 px at least, and stays that on the next passes", async () => {
		const { path, r } = await open();
		r.pass(false);
		expect(lowest(path), "premise: the ink ends at 5000 px, its width past it").toBe(5004);
		expect(r.granted().y, "three quarters of the pane under the last ink").toBeGreaterThanOrEqual(5000 + 675);
		expect(r.granted(), "the fixed room, and none sideways").toEqual({ x: 0, y: roomUnder(5004, PANE) });
		expect(r.spacer().top, "the scroll range ends there").toBe(r.granted().y);
		const at = r.granted();
		for (const force of [false, true, true]) r.pass(force);
		expect(r.granted(), "counted once").toEqual(at);
	});

	it("writing in that room, lifting, a snap, a lasso drag past the page's end and the Undo of it add nothing", async () => {
		const { path, r } = await open();
		r.pass(false);
		const at = r.granted();
		expect(at.y, "premise: the note opened with its room").toBeGreaterThanOrEqual(5675);
		const still = (what: string) => {
			r.pass(false);
			r.pass();
			expect(r.granted(), what).toEqual(at);
			expect(r.spacer().top, `${what}: the scroll range ends where it did`).toBe(at.y);
		};
		for (let y = 5100; y < at.y; y += 200) {
			inlineInk.commitGesture(path, [penStroke([[100, y], [300, y + 30]])]);
			still(`a line at ${y}`);
		}
		const freehand: InkStroke = { ...penStroke(roughBox(200, at.y - 100, 200, 200)), device: "mouse" };
		inlineInk.commitGesture(path, [freehand]);
		still("a freehand box over the page's end");
		const snapped = snapStroke(freehand, true);
		expect(snapped, "premise: the freehand snaps to a figure").not.toBeNull();
		(r.o.takeSnapOffer as (p: string, f: InkStroke, s: InkStroke) => void).call(r.o, path, freehand, snapped!);
		expect(live(path, snapped!.id), "premise: the figure is in the note").toBeTruthy();
		still("the snap");
		const l = lassoOn(r);
		l.select([snapped!.id]);
		const drag = l.drag(0, 400);
		still("the drag");
		l.undo(drag);
		still("the Undo");
	});

	it("closed and opened again: counted again, from the ink written meanwhile", async () => {
		const { files, path, r } = await open();
		r.pass(false);
		const first = r.granted().y;
		expect(first, "premise: the note opened with its room").toBeGreaterThanOrEqual(5675);
		inlineInk.commitGesture(path, [downStroke(300, first - 200, first)]);
		r.pass();
		expect(r.granted().y, "premise: writing down to the page's end added nothing").toBe(first);
		await settle();
		r.m.destroy();
		mounted = mounted.filter((m) => m !== r.m);
		const again = await drawnNote(files, path, thisSession, true, { pane: PANE, text: 0 });
		again.pass(false);
		expect(lowest(path), "premise: the reopened note holds the new ink").toBe(first + 4);
		expect(again.granted(), "the fixed room under the new last line").toEqual({ x: 0, y: roomUnder(first + 4, PANE) });
	});

	it("a second pane on the open note adds nothing, and closing one of two is no opening", async () => {
		const { files, path, r } = await open();
		r.pass(false);
		const at = r.granted();
		expect(at.y, "premise: the note opened with its room").toBeGreaterThanOrEqual(5675);
		inlineInk.commitGesture(path, [downStroke(300, at.y - 200, at.y)]);
		r.pass();
		const second = await drawnNote(files, path, thisSession, true, { pane: PANE, text: 0 });
		second.pass(false);
		r.pass(false);
		second.pass();
		expect(second.granted(), "the second pane").toEqual(at);
		expect([r.spacer().top, second.spacer().top], "both panes end where the first did").toEqual([at.y, at.y]);
		r.m.destroy();
		mounted = mounted.filter((m) => m !== r.m);
		const third = await drawnNote(files, path, thisSession, true, { pane: PANE, text: 0 });
		third.pass(false);
		expect(third.granted(), "a pane beside the one still open").toEqual(at);
	});

	it("ink that lands late (a big note, a slow disk): the room comes with it and the scroll stays", async () => {
		const files = vault(), path = `no-grow-${++n}.md`;
		files.seed(path, longNote());
		let land = () => {};
		const slow = new Promise<void>((done) => { land = done; }), host = files.host();
		inlineInk.attachHost({ ...host, loadSidecar: async (id) => { await slow; return host.loadSidecar(id); } });
		hosted.push(inlineInk as unknown as { host: unknown });
		const r = note({ canvas: false, frontier: ZERO_EXTENT, path, drawn: true, pane: PANE, text: 0 });
		await settle();
		r.pass(false);
		expect(inlineInk.strokes(path), "premise: no ink yet").toEqual([]);
		expect(r.granted().y, "premise: the room under the empty text").toBe(roomUnder(0, PANE));
		r.m.scrollDOM.scrollTop = 120;
		land();
		await inlineInk.ensureLoaded(path);
		await settle();
		r.pass(false);
		expect(r.granted().y, "the room under the ink that landed").toBe(roomUnder(5004, PANE));
		expect(r.m.scrollDOM.scrollTop, "the scroll stays").toBe(120);
	});

	it("a hidden pane counts nothing until it shows", async () => {
		const { r } = await open({ pane: 0 });
		r.pass(false);
		(r.m.scrollDOM as unknown as Record<string, unknown>).clientHeight = PANE;
		r.pass(false);
		expect(r.granted().y, "three quarters of the pane that shows").toBe(roomUnder(5004, PANE));
	});

	it("a pane that has not been shown does not take the opening: the pane that shows the note counts, and the first adds nothing when it shows", async () => {
		const { files, path, r: behind } = await open({ pane: 0 });
		behind.pass(false);
		const front = await drawnNote(files, path, thisSession, true, { pane: PANE, text: 0 });
		front.pass(false);
		expect(front.granted(), "the pane that shows").toEqual({ x: 0, y: roomUnder(5004, PANE) });
		const at = front.granted();
		inlineInk.commitGesture(path, [downStroke(300, at.y - 200, at.y)]);
		front.pass();
		(behind.m.scrollDOM as unknown as Record<string, unknown>).clientHeight = PANE;
		behind.pass(false);
		behind.pass();
		expect(behind.granted(), "the pane behind it, shown later, is a second pane").toEqual(at);
	});

	const arrives = async (files: ReturnType<typeof vault>, path: string, strokes: InkStroke[]) => {
		files.seed(path, strokes);
		await inlineInk.ensureLoaded(path);
		await settle();
	};

	it("the ink file arrives by sync into the note, open and empty: the room comes with it, once", async () => {
		const { files, path, r } = await open({}, []);
		r.pass(false);
		const empty = r.granted();
		expect(empty.y, "premise: the room under the empty text").toBe(roomUnder(0, PANE));
		await arrives(files, path, longNote());
		r.pass(false);
		expect(lowest(path), "premise: the file's ink is in the note").toBe(5004);
		expect(r.granted(), "the fixed room under the ink that arrived").toEqual({ x: 0, y: roomUnder(5004, PANE) });
		const at = r.granted();
		inlineInk.commitGesture(path, [downStroke(300, at.y - 200, at.y)]);
		r.pass(false);
		r.pass();
		overlayModule.inkExternallyReloaded(path);
		r.pass(false);
		expect(r.granted(), "writing to the page's end adds nothing, nor does a second read of the file").toEqual(at);
	});

	it("strokes written in the opening never count: written to the page's end, a read of the file that brings none or only higher ink adds nothing", async () => {
		const { files, path, r } = await open({}, []);
		r.pass(false);
		const at = r.granted();
		inlineInk.commitGesture(path, [downStroke(300, at.y - 200, at.y - 10)]);
		r.pass(false);
		overlayModule.inkExternallyReloaded(path);
		r.pass(false);
		r.pass();
		expect(r.granted(), "a read that brings nothing").toEqual(at);
		inlineInk.applyAdd(path, [penStroke([[400, at.y - 200], [400, at.y - 10 + 0.005]])]);
		overlayModule.inkExternallyReloaded(path);
		r.pass(false);
		expect(r.granted(), "a read that brings it back rounded to the file's hundredths").toEqual(at);
		await settle();
		inlineInk.applyAdd(path, [downStroke(500, 100, 200)]);
		overlayModule.inkExternallyReloaded(path);
		r.pass(false);
		r.pass();
		expect(r.granted(), "a read that brings ink above it").toEqual(at);
	});

	describe("what was written in this opening adds nothing when it comes back from the file", () => {
		type Pane = Awaited<ReturnType<typeof drawnNote>>;
		const height = (p: Pane, h: number) => { (p.m.scrollDOM as unknown as Record<string, unknown>).clientHeight = h; };
		const passes = (...panes: Pane[]) => { for (const p of panes) { p.pass(false); p.pass(); } };
		const close = (p: Pane) => { p.m.destroy(); mounted = mounted.filter((m) => m !== p.m); };
		const sync = async (files: ReturnType<typeof vault>, path: string, strokes: readonly InkStroke[]) => {
			await settle();
			const id = inlineInk.pageIdOf(path)!;
			expect(id, "premise: the note has its ink file").toBeTruthy();
			const data = parsePage(serializePage({ ...emptyPage(id), surface: "inline", strokes: [...strokes] }), id).data;
			inlineInk.attachHost({ ...files.host(),
				prepareExternalAdoption: async () => ({ kind: "prepared", prepared: { pageId: id, data, reused: false, mtime: 1, stamp: "s" } as never }),
				acceptExternalAdoption() {} } as InlineInkHost);
			const res = await inlineInk.adoptExternal(path, () => true) as { outcome: string; changed: boolean };
			expect(res.outcome, "premise: the synced file is taken").toBe("adopted");
			overlayModule.inkExternallyReloaded(path, res.changed);
			if (res.changed) notifyInkChanged(path);
			await settle();
		};
		const written = async (lift = 10) => {
			const o = await open({}, []);
			o.r.pass(false);
			const at = o.r.granted().y;
			expect(at, "premise: the room under the empty text").toBe(roomUnder(0, PANE));
			const mine = penStroke([[300, at - 200], [300, at - 100], [300, at - lift]]);
			inlineInk.commitGesture(o.path, [mine]);
			o.r.pass();
			expect(o.r.granted().y, "premise: written to the page's end, nothing added").toBe(at);
			return { ...o, at, mine };
		};
		const slowly = async (strokes: InkStroke[]) => {
			const files = vault(), path = `no-grow-${++n}.md`;
			files.seed(path, strokes);
			let land = () => {};
			const slow = new Promise<void>((done) => { land = done; }), host = files.host();
			inlineInk.attachHost({ ...host, loadSidecar: async (id) => { await slow; return host.loadSidecar(id); } });
			hosted.push(inlineInk as unknown as { host: unknown });
			const r = note({ canvas: false, frontier: ZERO_EXTENT, path, drawn: true, pane: PANE, text: 0 });
			await settle();
			r.pass(false);
			const at = r.granted().y;
			inlineInk.commitGesture(path, [downStroke(300, at - 200, at - 10)]);
			r.pass();
			expect(r.granted().y, "premise: written to the page's end, nothing added").toBe(at);
			land();
			await inlineInk.ensureLoaded(path);
			await settle();
			passes(r);
			return { path, r, at };
		};

		it("by a sync, three times", async () => {
			const { files, path, r, at, mine } = await written();
			for (let i = 0; i < 3; i++) { await sync(files, path, [mine]); passes(r); expect(r.granted().y, `sync ${i + 1}`).toBe(at); }
		});

		it("between five syncs that each bring another device's line a little lower: one room, for the first of them", async () => {
			const { files, path, r, at, mine } = await written();
			const all = [mine];
			for (let i = 0; i < 5; i++) {
				const foot = i === 0 ? at : r.granted().y;
				all.push(downStroke(400 + i * 20, foot - 60, foot + 30));
				await sync(files, path, all);
				passes(r);
				if (i === 0) expect(r.granted().y, "the first counts").toBe(roomUnder(lowest(path), PANE));
				else expect(r.granted().y - lowest(path), "no second room").toBeLessThan(0.75 * PANE);
				const now = r.granted().y, own = downStroke(500 + i * 20, now - 100, now - 10);
				inlineInk.commitGesture(path, [own]);
				all.push(own);
				passes(r);
				await sync(files, path, all);
				passes(r);
				expect(r.granted().y, `after sync ${i + 1}, my line at the end`).toBe(now);
			}
		});

		it("erased, then brought back by a sync", async () => {
			const { files, path, r, at, mine } = await written();
			inlineInk.applyRemove(path, [mine.id]);
			passes(r);
			await sync(files, path, [mine]);
			passes(r);
			expect(lowest(path), "premise: the line is back").toBe(bottomOf(mine));
			expect(r.granted().y).toBe(at);
		});

		it("erased, then brought back as the file has it, its end rounded a little lower than it was written", async () => {
			const { files, path, r, at, mine } = await written(10.004);
			await settle();
			const kept = files.saved(path);
			inlineInk.applyRemove(path, [mine.id]);
			passes(r);
			await sync(files, path, kept);
			expect(lowest(path) - bottomOf(mine), "premise: it is back lower, by less than a hundredth").toBeGreaterThan(0);
			passes(r);
			expect(r.granted().y).toBe(at);
		});

		it("erased, then put back by Recover ink", async () => {
			const { path, r, at } = await written();
			await settle();
			const id = inlineInk.pageIdOf(path)!, strokes = [...inlineInk.strokes(path)];
			inlineInk.applyRemove(path, strokes.map((s) => s.id));
			passes(r);
			await settle();
			expect(inlineInk.strokes(path), "premise: erased").toEqual([]);
			expect(await inlineInk.restoreRevision(id, parsePage(serializePage({ ...emptyPage(id), surface: "inline", strokes }), id).data), "premise: put back").toBe(path);
			overlayModule.inkExternallyReloaded(path);
			passes(r);
			expect(r.granted().y).toBe(at);
		});

		it("erased, put back by Undo, and the file read again", async () => {
			const { path, r, at, mine } = await written();
			inlineInk.applyRemove(path, [mine.id]);
			passes(r);
			inlineInk.applyAdd(path, [mine]);
			passes(r);
			await settle();
			overlayModule.inkExternallyReloaded(path);
			passes(r);
			expect(r.granted().y).toBe(at);
		});

		it("written before the note's empty ink file was read", async () => {
			const { r, at } = await slowly([]);
			expect(r.granted().y).toBe(at);
		});

		it("written before an ink file was read that reaches lower: the room is counted from the file's ink", async () => {
			const { path, r } = await slowly(longNote());
			expect(lowest(path), "premise: the file's ink is in the note").toBe(5004);
			expect(r.granted().y).toBe(roomUnder(5004, PANE));
		});

		it("a line lifted between a read of the file and the next pass", async () => {
			const { path, r } = await open({}, []);
			r.pass(false);
			const at = r.granted().y;
			inlineInk.commitGesture(path, [downStroke(300, 100, 200)]);
			passes(r);
			await settle();
			overlayModule.inkExternallyReloaded(path);
			inlineInk.commitGesture(path, [downStroke(400, at - 200, at - 10)]);
			passes(r);
			expect(r.granted().y).toBe(at);
		});

		it("a second pane opened and the first closed, by two syncs: on a note that was empty and on an old one", async () => {
			for (const old of [false, true]) {
				const { files, path, r } = await open({}, old ? longNote() : []);
				r.pass(false);
				const at = r.granted().y;
				inlineInk.commitGesture(path, [downStroke(300, at - 200, at - 10)]);
				passes(r);
				const second = await drawnNote(files, path, thisSession, true, { pane: PANE, text: 0 });
				passes(second, r);
				close(r);
				inlineInk.commitGesture(path, [downStroke(500, at - 100, at - 5)]);
				passes(second);
				const all = [...inlineInk.strokes(path)];
				for (let i = 0; i < 2; i++) { await sync(files, path, all); passes(second); }
				expect(second.granted().y, old ? "an old note" : "a note that was empty").toBe(at);
			}
		});

		it("the empty note open in two tabs, written on in one, its file read again, then the other tab shown", async () => {
			const { files, path, r } = await open({}, []);
			r.pass(false);
			const at = r.granted().y;
			const other = await drawnNote(files, path, thisSession, true, { pane: PANE, text: 0 });
			passes(other);
			height(other, 0);
			const mine = downStroke(300, at - 200, at - 10);
			inlineInk.commitGesture(path, [mine]);
			passes(r, other);
			await sync(files, path, [mine]);
			passes(r, other);
			expect(r.granted().y, "premise: the tab written on adds nothing").toBe(at);
			height(r, 0);
			height(other, PANE);
			passes(other);
			expect(other.granted().y).toBe(at);
		});
	});

	it("the ink ends above the text's end: the page is as it was (green before)", async () => {
		const { r } = await open({ text: 7000 });
		r.pass(false);
		expect(r.granted(), "the room under the text").toEqual({ x: 0, y: roomUnder(7000, PANE) });
	});

	it("Infinite canvas on: the page is as it was (green before)", async () => {
		const { r } = await open({ canvas: true });
		r.pass(false);
		expect(r.granted().y).toBe(grownExtent(ZERO_EXTENT, { x: 0, y: 5004 }).y);
	});

	it("a note with no ink: the page is as it was (green before)", async () => {
		const { r } = await open({ plain: true, text: 400 }, []);
		r.pass(false);
		expect(r.granted(), "nothing granted").toEqual(ZERO_EXTENT);
	});

	it("a note opened from a file whose ink lies far right too: no more sideways room than before (green before)", async () => {
		const { path, r } = await open({}, [...longNote(), penStroke([[1900, 300], [2000, 330]])]);
		r.pass(false);
		expect(r.granted().x, "the ink's own right edge and nothing past it").toBe(Math.max(...inlineInk.strokes(path).map(rightOf)));
	});
});

describe("Infinite canvas off: a mouse Snap adds no room", () => {
	it("(i) a mouse freehand past the bottom edge, snapped: no room; Undo and Redo add none", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		r.pass();
		const room = r.granted();
		const range = r.spacer();
		const freehand: InkStroke = { ...penStroke(roughBox(200, WRITE_ROOM - 100, 200, 200)), device: "mouse" };
		inlineInk.commitGesture(path, [freehand]);
		r.pass();
		expect(r.granted(), "premise: the freehand added no room").toEqual(room);
		const snapped = snapStroke(freehand, true);
		expect(snapped, "premise: the freehand snaps to a figure").not.toBeNull();
		expect(bottomOf(snapped!), "premise: the figure lies past the bottom edge").toBeGreaterThan(WRITE_ROOM + 50);
		(r.o.takeSnapOffer as (p: string, f: InkStroke, s: InkStroke) => void).call(r.o, path, freehand, snapped!);
		expect(inlineInk.strokes(path).map((s) => s.id), "premise: the figure replaced the freehand").toEqual([snapped!.id]);
		r.pass();
		expect(r.granted(), "the snap adds no room").toEqual(room);
		expect(r.spacer(), "the scroll range ends where it did").toEqual(range);
		const step = lassoOn(r).steps().at(-1)!;
		expect(step.type, "premise: the snap recorded one replace").toBe("replace");
		const l = lassoOn(r);
		l.undo(step);
		expect(inlineInk.strokes(path).map((s) => s.id), "premise: Undo put the freehand back").toEqual([freehand.id]);
		r.pass();
		expect(r.granted(), "Undo adds no room").toEqual(room);
		l.redo(step);
		expect(inlineInk.strokes(path).map((s) => s.id), "premise: Redo put the figure back").toEqual([snapped!.id]);
		r.pass();
		expect(r.granted(), "Redo adds no room").toEqual(room);
		expect(r.spacer(), "the scroll range ends where it did").toEqual(range);
	});
});

describe("Infinite canvas off: the lasso adds no room", () => {
	it("(j) a drag past the bottom edge adds no room and a repeat adds none; Redo adds none; Undo back inside lets the stroke go", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		r.pass();
		const room = r.granted();
		const range = r.spacer();
		const s = downStroke(300, WRITE_ROOM - 200, WRITE_ROOM - 100);
		inlineInk.commitGesture(path, [s]);
		r.pass();
		expect(surfaceExtents.heldInk(path)?.over(s.id), "premise: drawn inside the room, the stroke holds nothing").toBeUndefined();
		const start = pointsOf([live(path, s.id)]);
		const l = lassoOn(r);
		l.select([s.id]);
		const first = l.drag(0, 300);
		expect(bottomOf(live(path, s.id)), "premise: the drag left the stroke past the bottom edge").toBeGreaterThan(WRITE_ROOM + 150);
		r.pass();
		expect(r.granted(), "the drag adds no room").toEqual(room);
		expect(r.spacer(), "the scroll range ends where it did").toEqual(range);
		const second = l.drag(0, 200);
		r.pass();
		expect(r.granted(), "a repeat adds none").toEqual(room);
		l.undo(second);
		r.pass();
		expect(r.granted(), "Undo of the repeat adds none").toEqual(room);
		l.redo(second);
		r.pass();
		expect(r.granted(), "Redo of the repeat adds none").toEqual(room);
		l.undo(second);
		l.undo(first);
		r.pass();
		expect(pointsOf([live(path, s.id)]), "premise: Undo put the stroke back where it was drawn").toEqual(start);
		expect(r.granted(), "the room is as it was").toEqual(room);
		expect(surfaceExtents.heldInk(path)?.over(s.id), "Undo back inside the room lets the stroke go").toBeUndefined();
	});

	it("(k) a drag past the right edge stops at it and adds no sideways room, a repeat moves nothing and adds none; Undo lets the stroke go", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		r.pass();
		const room = r.granted();
		expect(room.x, "premise: no sideways room").toBe(0);
		const s = penStroke([[PANE_W - 200, 300], [PANE_W - 150, 340], [PANE_W - 100, 380]]);
		inlineInk.commitGesture(path, [s]);
		r.pass();
		expect(surfaceExtents.heldInk(path)?.over(s.id), "premise: drawn inside the pane, the stroke holds nothing").toBeUndefined();
		const l = lassoOn(r);
		l.select([s.id]);
		const first = l.drag(300, 0);
		const right = rightOf(live(path, s.id));
		expect([right <= PANE_W, right > PANE_W - 1.5], "the drag left the stroke at the right edge").toEqual([true, true]);
		r.pass();
		expect(r.granted(), "the drag adds no sideways room").toEqual(room);
		const done = l.steps().length;
		const again = l.press(true);
		again.to(250, 0);
		again.lift();
		expect([rightOf(live(path, s.id)), l.steps().length], "a repeat moves nothing and is no step").toEqual([right, done]);
		r.pass();
		expect(r.granted(), "a repeat adds none").toEqual(room);
		l.undo(first);
		r.pass();
		expect(r.granted(), "the room is as it was").toEqual(room);
		expect(surfaceExtents.heldInk(path)?.over(s.id), "Undo back inside the pane lets the stroke go").toBeUndefined();
	});

	it("(l) a resize past the bottom and the right edge stops at the right one and adds no room; Redo adds none; Undo lets the stroke go", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		r.pass();
		const room = r.granted();
		const s = penStroke([[PANE_W - 300, WRITE_ROOM - 300], [PANE_W - 250, WRITE_ROOM - 220], [PANE_W - 200, WRITE_ROOM - 200]]);
		inlineInk.commitGesture(path, [s]);
		r.pass();
		const l = lassoOn(r);
		l.select([s.id]);
		const step = l.resize(500, 500);
		const grown = live(path, s.id);
		expect([rightOf(grown) <= PANE_W, rightOf(grown) > PANE_W - 1.5, bottomOf(grown) > WRITE_ROOM + 100], "the resize took the stroke to the right edge and past the bottom one").toEqual([true, true, true]);
		r.pass();
		expect(r.granted(), "the resize adds no room").toEqual(room);
		l.undo(step);
		r.pass();
		expect(r.granted(), "Undo adds none").toEqual(room);
		expect(surfaceExtents.heldInk(path)?.over(s.id), "Undo back inside lets the stroke go").toBeUndefined();
		l.redo(step);
		r.pass();
		expect(r.granted(), "Redo adds none").toEqual(room);
	});

	it("(m) ink read from the file past both edges, dragged further down and back, stays reachable; the drag further adds no room, nor does its Redo; a pull to the right leaves it where it was", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		files.seed(path, [penStroke([[PANE_W + 100, WRITE_ROOM + 100], [PANE_W + 160, WRITE_ROOM + 160], [PANE_W + 200, WRITE_ROOM + 220]])]);
		const r = await drawnNote(files, path);
		r.pass();
		const read = inlineInk.strokes(path)[0]!;
		const reach = { x: rightOf(read), y: bottomOf(read) };
		const room = r.granted();
		expect([room.x >= reach.x, room.y >= reach.y], "premise: the room reaches the read ink").toEqual([true, true]);
		const l = lassoOn(r);
		l.select([read.id]);
		const start = pointsOf([live(path, read.id)]), kept = pointsOf(files.saved(path));
		const right = l.press(true);
		right.to(150, 0);
		right.lift();
		expect([pointsOf([live(path, read.id)]), pointsOf(files.saved(path)), l.steps()], "a pull to the right leaves it exactly where it was, its saved place too").toEqual([start, kept, []]);
		const further = l.drag(0, 150);
		r.pass();
		expect(r.granted(), "dragged further: no room added").toEqual(room);
		l.drag(0, -150);
		r.pass();
		expect([rightOf(live(path, read.id)), bottomOf(live(path, read.id))], "premise: dragged back where it was read").toEqual([reach.x, reach.y]);
		const back = r.granted();
		expect([back.x >= reach.x, back.y >= reach.y], "dragged back: the room reaches it").toEqual([true, true]);
		expect([r.spacer().left >= reach.x, r.spacer().top >= reach.y], "and the scroll range does").toEqual([true, true]);
		expect(surfaceExtents.heldInk(path)?.over(read.id), "dragged back where it was read, it holds nothing").toBeUndefined();
		const again = l.drag(0, 150);
		r.pass();
		expect(r.granted(), "dragged further again: no room added").toEqual(back);
		l.undo(again);
		r.pass();
		expect([r.granted().x >= reach.x, r.granted().y >= reach.y], "Undo: the room reaches it").toEqual([true, true]);
		expect(surfaceExtents.heldInk(path)?.over(read.id), "put back by Undo, it holds nothing").toBeUndefined();
		l.redo(further);
		r.pass();
		expect(r.granted(), "Redo of the drag further adds no room").toEqual(back);
	});

	it("(n) ink read from the file past the right edge, dragged inside until the room comes back in, then Undo: reached again (green before the lasso held anything too)", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		files.seed(path, [penStroke([[PANE_W + 100, 300], [PANE_W + 160, 340], [PANE_W + 200, 380]])]);
		const r = await drawnNote(files, path);
		r.pass();
		const read = inlineInk.strokes(path)[0]!;
		const reach = rightOf(read);
		expect(r.granted().x, "premise: the sideways room reaches the read ink").toBeGreaterThanOrEqual(reach);
		const l = lassoOn(r);
		l.select([read.id]);
		const inside = l.drag(-600, 0);
		r.pass();
		r.pass();
		expect(r.granted().x, "premise: with the ink inside the pane the sideways room comes back in").toBeLessThan(reach);
		l.undo(inside);
		r.pass();
		expect(rightOf(live(path, read.id)), "premise: Undo put it back where it was read").toBe(reach);
		expect(r.granted().x, "Undo: the sideways room reaches the read ink again").toBeGreaterThanOrEqual(reach);
	});

	it("(o) ink moved by its text is never held: an Insert Space step's Undo or Redo (a move with a text change) and a move of the store reach the ink (green before the lasso held anything too)", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		r.pass();
		const s = downStroke(300, WRITE_ROOM - 200, WRITE_ROOM - 100);
		inlineInk.commitGesture(path, [s]);
		r.pass();
		const op: InkOp = { type: "move", path, strokeIds: [s.id], dx: 0, dy: 300, historyIdentity: inlineInk.captureHistoryIdentity(path) };
		expect((r.o.applyInkOp as (op: InkOp, d: boolean) => boolean).call(r.o, op, true), "premise: the step applied").toBe(true);
		r.pass();
		expect(r.granted().y, "the room reaches ink its text moved").toBeGreaterThanOrEqual(bottomOf(live(path, s.id)));
		inlineInk.moveStrokes(path, [s.id], 0, 200);
		inlineInk.save(path);
		r.pass();
		expect(r.granted().y, "and ink the store moved for its text").toBeGreaterThanOrEqual(bottomOf(live(path, s.id)));
	});

	it("(p) ink shown lower than it is stored (the text above it measured taller, no edit), dragged past the bottom edge and again: no room added either time; Undo lets it go", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		const text = textLines(r);
		r.pass();
		const room = r.granted();
		expect(room, "premise: the write room below the text, no sideways room").toEqual({ x: 0, y: WRITE_ROOM });
		const s = downStroke(300, 330, 370);
		text.draw(s);
		r.pass();
		expect(s.lineAnchor?.line, "premise: the stroke rides line 9").toBe(9);
		expect(surfaceExtents.heldInk(path)?.over(s.id), "premise: drawn inside the room, the stroke holds nothing").toBeUndefined();
		text.taller(1, 300);
		expect(text.anchors.dyOf(live(path, s.id)), "premise: the stroke is shown 300 px below its stored place").toBe(300);
		r.pass();
		expect(r.granted(), "premise: shown lower, the stroke is still inside the room").toEqual(room);
		const start = pointsOf([live(path, s.id)]);
		const l = lassoOn(r);
		l.select([s.id]);
		const first = l.drag(0, 700);
		const moved = live(path, s.id);
		expect(text.anchors.dyOf(moved), "premise: the drop keeps the stroke where it is shown, 300 px below its stored place").toBe(300);
		expect([bottomOf(moved) < WRITE_ROOM, bottomOf(moved) + 300 > WRITE_ROOM + 50], "premise: stored inside the room, shown past its bottom edge").toEqual([true, true]);
		r.pass();
		expect(r.granted(), "the drag adds no room").toEqual(room);
		expect(r.spacer().top, "the scroll range ends where it did").toBe(WRITE_ROOM);
		const second = l.drag(0, 100);
		r.pass();
		expect(r.granted(), "a repeat adds none").toEqual(room);
		expect(r.spacer().top, "the scroll range ends where it did").toBe(WRITE_ROOM);
		l.undo(second);
		l.undo(first);
		r.pass();
		expect(pointsOf([live(path, s.id)]), "premise: Undo put the stroke back where it was drawn").toEqual(start);
		expect(r.granted(), "the room is as it was").toEqual(room);
		expect(surfaceExtents.heldInk(path)?.over(s.id), "Undo back inside the room lets the stroke go").toBeUndefined();
	});

	it("(q) ink read from the file past the right edge, dragged inside with no picture over more than 64 pen samples, then Undo: reached again", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		files.seed(path, [penStroke([[PANE_W + 100, 300], [PANE_W + 160, 340], [PANE_W + 200, 380]])]);
		const r = await drawnNote(files, path);
		r.pass();
		const read = inlineInk.strokes(path)[0]!;
		const reach = rightOf(read);
		expect(r.granted().x, "premise: the sideways room reaches the read ink").toBeGreaterThanOrEqual(reach);
		const l = lassoOn(r);
		l.select([read.id]);
		const inside = l.drag(-600, 0, { samples: 80, picture: false });
		expect(rightOf(live(path, read.id)), "premise: the drag left the ink inside the pane").toBeLessThan(PANE_W);
		r.pass();
		r.pass();
		expect(r.granted().x, "premise: with the ink inside the pane the sideways room comes back in").toBeLessThan(reach);
		l.undo(inside);
		r.pass();
		expect(rightOf(live(path, read.id)), "premise: Undo put it back where it was read").toBe(reach);
		expect(r.granted().x, "Undo: the sideways room reaches the read ink again").toBeGreaterThanOrEqual(reach);
		expect(surfaceExtents.heldInk(path)?.over(read.id), "and it holds nothing").toBeUndefined();
	});
});

function secondPane(r: ReturnType<typeof note>) {
	return note({ canvas: false, frontier: ZERO_EXTENT, path: r.path, drawn: true, reopen: true });
}

describe("Infinite canvas off: two panes on one note", () => {
	it("(r) the text above the ink laid out taller in one pane only: a drag past the bottom edge in the other adds no room, nor does a repeat; Undo lets the stroke go", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const near = await drawnNote(files, path);
		const far = secondPane(near);
		const textNear = textLines(near);
		const textFar = textLines(far);
		near.pass();
		far.pass();
		const room = near.granted();
		expect(room, "premise: the write room below the text, no sideways room").toEqual({ x: 0, y: WRITE_ROOM });
		const s = downStroke(300, 330, 370);
		textNear.draw(s);
		near.pass();
		far.pass();
		expect(s.lineAnchor?.line, "premise: the stroke rides line 9").toBe(9);
		expect(surfaceExtents.heldInk(path)?.over(s.id), "premise: drawn inside the room, the stroke holds nothing").toBeUndefined();
		textFar.taller(1, 300);
		expect([textNear.anchors.dyOf(live(path, s.id)), textFar.anchors.dyOf(live(path, s.id))], "premise: shown 300 px lower in the far pane only").toEqual([0, 300]);
		near.pass();
		far.pass();
		expect(near.granted(), "premise: shown lower, the stroke is still inside the room").toEqual(room);
		const start = pointsOf([live(path, s.id)]);
		const l = lassoOn(near);
		l.select([s.id]);
		const first = l.drag(0, 1000);
		const moved = live(path, s.id);
		expect([bottomOf(moved) > WRITE_ROOM + 50, textNear.anchors.dyOf(moved), textFar.anchors.dyOf(moved)], "premise: past the bottom edge in the near pane, 300 px lower in the far one").toEqual([true, 0, 300]);
		near.pass();
		far.pass();
		near.pass();
		expect(near.granted(), "the drag adds no room").toEqual(room);
		expect([near.spacer().top, far.spacer().top], "the scroll range ends where it did in both panes").toEqual([WRITE_ROOM, WRITE_ROOM]);
		const second = l.drag(0, 200);
		near.pass();
		far.pass();
		near.pass();
		expect(near.granted(), "a repeat adds none").toEqual(room);
		expect([near.spacer().top, far.spacer().top], "the scroll range ends where it did in both panes").toEqual([WRITE_ROOM, WRITE_ROOM]);
		l.undo(second);
		l.undo(first);
		near.pass();
		far.pass();
		expect(pointsOf([live(path, s.id)]), "premise: Undo put the stroke back where it was drawn").toEqual(start);
		expect(near.granted(), "the room is as it was").toEqual(room);
		expect(surfaceExtents.heldInk(path)?.over(s.id), "Undo back inside the room lets the stroke go").toBeUndefined();
	});

	it("(r) the same for the pen: a stroke drawn past the bottom edge in the other pane adds no room, nor does a second", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const near = await drawnNote(files, path);
		const far = secondPane(near);
		const textNear = textLines(near);
		const textFar = textLines(far);
		near.pass();
		far.pass();
		const room = near.granted();
		expect(room, "premise: the write room below the text, no sideways room").toEqual({ x: 0, y: WRITE_ROOM });
		textFar.taller(1, 300);
		near.pass();
		far.pass();
		expect(near.granted(), "premise: the taller line adds no room").toEqual(room);
		const drawn: InkStroke[] = [];
		for (const [i, x] of [300, 400].entries()) {
			const s = downStroke(x, WRITE_ROOM - 100, WRITE_ROOM + 100);
			drawn.push(s);
			textNear.draw(s);
			expect([textNear.anchors.dyOf(s), textFar.anchors.dyOf(s)], "premise: shown 300 px lower in the far pane only").toEqual([0, 300]);
			near.pass();
			far.pass();
			near.pass();
			expect(near.granted(), `stroke ${i + 1}: no room added`).toEqual(room);
			expect([near.spacer().top, far.spacer().top], `stroke ${i + 1}: the scroll range ends where it did in both panes`).toEqual([WRITE_ROOM, WRITE_ROOM]);
		}
		await settle();
		expect(pointsOf(files.saved(path)), "both strokes are saved whole, every point").toEqual(pointsOf(drawn));
	});
});

describe("Infinite canvas off: a lasso drag with no picture torn down with the pen down", () => {
	it("(s) the copy locked during the drag: the ink ends where the drag found it", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		r.pass();
		const s = downStroke(300, 300, 400);
		inlineInk.commitGesture(path, [s]);
		r.pass();
		const start = pointsOf([live(path, s.id)]);
		const top = live(path, s.id).bbox.y;
		const l = lassoOn(r);
		l.select([s.id]);
		const pen = l.press();
		pen.to(0, 60, 3);
		expect(live(path, s.id).bbox.y, "premise: each sample moved the store").toBe(top + 60);
		inlineInk.record(path).duplicateLocked = true;
		pen.to(0, 90, 3);
		expect(live(path, s.id).bbox.y, "premise: the locked copy refused the later samples").toBe(top + 60);
		pen.tearDown();
		expect(pointsOf([live(path, s.id)]), "the ink is where the drag found it").toEqual(start);
	});

	it("(t) ink read from the file past the right edge, dragged down past the bottom one, a frame painted, the drag torn down: put back where it was read, it holds nothing and the room reaches it", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		files.seed(path, [penStroke([[PANE_W + 100, 300], [PANE_W + 160, 340], [PANE_W + 200, 380]])]);
		const r = await drawnNote(files, path);
		r.pass();
		const read = inlineInk.strokes(path)[0]!;
		const reach = rightOf(read);
		expect(r.granted().x, "premise: the sideways room reaches the read ink").toBeGreaterThanOrEqual(reach);
		const start = pointsOf([read]);
		const l = lassoOn(r);
		l.select([read.id]);
		const pen = l.press();
		pen.to(0, WRITE_ROOM);
		expect([rightOf(live(path, read.id)), live(path, read.id).points[0]!.y], "premise: dragged down by the room's height").toEqual([reach, start[0]!.points[0]![1]! + WRITE_ROOM]);
		r.pass();
		expect(surfaceExtents.heldInk(path)?.over(read.id)?.y, "premise: dragged further, the part past the room is held").toBeGreaterThan(0);
		pen.tearDown();
		expect(pointsOf([live(path, read.id)]), "premise: the teardown put it back where it was read").toEqual(start);
		r.pass();
		expect(surfaceExtents.heldInk(path)?.over(read.id), "put back where it was read, it holds nothing").toBeUndefined();
		expect(r.granted().x, "the sideways room reaches it").toBeGreaterThanOrEqual(reach);
	});
});

describe("Infinite canvas off: the lasso under a correction", () => {
	it("(u) an attached member shown 300 px right of where it is stored (its group's correction), dragged past the right edge and again: it stops at the edge where it is shown, no sideways room either time; Undo lets it go", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		r.pass();
		const room = r.granted();
		expect(room.x, "premise: no sideways room").toBe(0);
		const s = penStroke([[300, 300], [350, 340], [400, 380]]);
		inlineInk.commitGesture(path, [s]);
		r.pass();
		const p0 = s.points[0]!;
		const group: AttachmentRecord = {
			v: 1, id: "sideways-group", strokeIds: [s.id],
			target: { kind: "range", from: 0, to: 0, text: "", before: "", after: "" },
			ref: { x: 0, y: 0 }, layout: { width: PANE_W, font: 16 }, probe: { id: s.id, x: p0.x, y: p0.y },
			shown: { dx: 300, dy: 0 },
		};
		inlineInk.setAttachments(path, [group], false);
		r.pass();
		const follow = (r.o as Record<string, any>).lineAnchors.follow;
		expect(follow.offsetOf(s.id), "premise: the member is shown at its group's correction").toEqual({ dx: 300, dy: 0 });
		expect(r.granted(), "premise: shown 300 px right, the member is still inside the pane").toEqual(room);
		(r.o as Record<string, unknown>).redrawSelectionUI = vi.fn();
		const l = lassoOn(r);
		l.select([s.id]);
		const first = l.dragGroup(250, 0);
		const moved = live(path, s.id);
		expect([rightOf(moved) + 300 <= PANE_W, follow.offsetOf(s.id)?.dx, rightOf(moved) + 300 > PANE_W - 1.5], "stored left of where it is shown, shown at the right edge").toEqual([true, 300, true]);
		r.pass();
		expect(r.granted(), "the drag adds no sideways room").toEqual(room);
		const done = l.steps().length;
		const again = l.press(true);
		again.to(100, 0);
		again.lift();
		expect([rightOf(live(path, s.id)), l.steps().length], "a repeat moves nothing and is no step").toEqual([rightOf(moved), done]);
		r.pass();
		expect(r.granted(), "a repeat adds none").toEqual(room);
		for (const op of [...first].reverse()) l.undo(op);
		r.pass();
		expect(rightOf(live(path, s.id)), "premise: Undo put the member back where it was drawn").toBe(rightOf(s));
		expect(r.granted(), "the room is as it was").toEqual(room);
		expect(surfaceExtents.heldInk(path)?.over(s.id), "Undo back inside lets it go").toBeUndefined();
	});

	it("(v) ink shown lower than it is stored, resized past the bottom edge: no room; Undo, Redo, and a drag's Redo add none", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const r = await drawnNote(files, path);
		const text = textLines(r);
		r.pass();
		const room = r.granted();
		expect(room, "premise: the write room below the text, no sideways room").toEqual({ x: 0, y: WRITE_ROOM });
		const s = downStroke(300, 330, 370);
		text.draw(s);
		r.pass();
		text.taller(1, 300);
		expect(text.anchors.dyOf(live(path, s.id)), "premise: the stroke is shown 300 px below its stored place").toBe(300);
		r.pass();
		expect(r.granted(), "premise: shown lower, the stroke is still inside the room").toEqual(room);
		const start = pointsOf([live(path, s.id)]);
		const l = lassoOn(r);
		l.select([s.id]);
		const step = l.resize(0, 900);
		const grown = live(path, s.id);
		expect([bottomOf(grown) < WRITE_ROOM, text.anchors.dyOf(grown), bottomOf(grown) + 300 > WRITE_ROOM + 50, rightOf(grown) < PANE_W], "premise: stored inside the room, shown past its bottom edge, inside the pane").toEqual([true, 300, true, true]);
		r.pass();
		expect(r.granted(), "the resize adds no room").toEqual(room);
		l.undo(step);
		r.pass();
		expect(r.granted(), "Undo adds none").toEqual(room);
		expect(pointsOf([live(path, s.id)]), "premise: Undo put the stroke back").toEqual(start);
		l.redo(step);
		r.pass();
		expect(r.granted(), "Redo of the resize adds none").toEqual(room);
		l.undo(step);
		r.pass();
		const drag = l.drag(0, 700);
		expect(bottomOf(live(path, s.id)) + text.anchors.dyOf(live(path, s.id)), "premise: the drag left the stroke shown past the bottom edge").toBeGreaterThan(WRITE_ROOM + 50);
		r.pass();
		expect(r.granted(), "the drag adds none").toEqual(room);
		l.undo(drag);
		r.pass();
		l.redo(drag);
		r.pass();
		expect(r.granted(), "Redo of the drag adds none").toEqual(room);
		expect(r.spacer().top, "the scroll range ends where it did").toBe(WRITE_ROOM);
	});
});

describe("Infinite canvas off: a copy locks during a lasso drag", () => {
	it("Undo after lift and unlock puts the ink back exactly where it started, including the saved file", async () => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const s = downStroke(300, 300, 400);
		files.seed(path, [s]);
		const r = await drawnNote(files, path);
		r.pass();
		const start = pointsOf([live(path, s.id)]);
		const original = files.bytes(path);
		expect(original).toBeDefined();
		expect(pointsOf(files.saved(path))).toEqual(start);
		const top = live(path, s.id).bbox.y;
		const l = lassoOn(r);
		l.select([s.id]);
		const pen = l.press();
		pen.to(0, 60, 3);
		expect(live(path, s.id).bbox.y).toBe(top + 60);
		inlineInk.record(path).duplicateLocked = true;
		pen.to(0, 90, 3);
		expect(live(path, s.id).bbox.y).toBe(top + 60);
		pen.lift();
		expect(live(path, s.id).bbox.y).toBe(top + 60);
		inlineInk.record(path).duplicateLocked = false;
		const moves = l.steps().filter((op) => op.type === "move");
		expect(moves).toHaveLength(1);
		const writes = files.writes();
		l.undo(moves[0]!);
		await settle();
		expect(files.writes()).toBeGreaterThan(writes);
		expect.soft(pointsOf([live(path, s.id)])).toEqual(start);
		expect(files.bytes(path)).toBe(original);
		l.redo(moves[0]!);
		await settle();
		expect(live(path, s.id).bbox.y).toBe(top + 60);
	});

	it.each([false, true])("a fully refused drag adds no Undo step (picture %s)", async (picture) => {
		const files = vault();
		const path = `no-grow-${++n}.md`;
		const s = downStroke(300, 300, 400);
		files.seed(path, [s]);
		const r = await drawnNote(files, path);
		r.pass();
		const l = lassoOn(r);
		l.select([s.id]);
		const start = pointsOf([live(path, s.id)]);
		const before = l.steps().length;
		const pen = l.press(picture);
		inlineInk.record(path).duplicateLocked = true;
		pen.to(30, 90, 3);
		pen.lift();
		inlineInk.record(path).duplicateLocked = false;
		expect(pointsOf([live(path, s.id)])).toEqual(start);
		expect(l.steps().slice(before)).toEqual([]);
	});
});
