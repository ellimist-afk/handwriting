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

function note(opts: { canvas: boolean; frontier: Extent; pinch?: number; path?: string; drawn?: boolean; session?: Session; reopen?: boolean }) {
	const s = opts.session ?? thisSession;
	const { inlineInk, surfaceExtents } = s;
	const path = opts.path ?? `no-grow-${++n}.md`;
	if (!opts.reopen) surfaceExtents.handleDelete(path);
	const m = s.mountOverlay(path);
	mounted.push(m);
	const o = m.o;
	const ink = { frontier: opts.frontier };
	const scroller = m.scrollDOM as unknown as Record<string, unknown>;
	scroller.clientWidth = PANE_W;
	scroller.clientHeight = PANE_H;
	scroller.scrollWidth = PANE_W;
	scroller.scrollHeight = PANE_H;
	scroller.scrollLeft = 0;
	scroller.scrollTop = 0;
	const rect = (bottom: number) => () => ({ left: 0, top: 0, right: PANE_W, bottom, width: PANE_W, height: bottom, x: 0, y: 0 });
	scroller.getBoundingClientRect = rect(PANE_H);
	(m.contentDOM as unknown as Record<string, unknown>).getBoundingClientRect = rect(TEXT_BOTTOM);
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
	vi.spyOn(inlineInk, "hasInk").mockImplementation((p: string) => p === path);
	const pass = (force = true) => (o.updateExtent as (f: boolean) => void).call(o, force);
	const granted = () => surfaceExtents.get(path);
	const spacer = () => ({ left: o.spacerLeft as number, top: o.spacerTop as number });
	return { path, o, m, ink, pass, granted, spacer };
}

import { shownStrokes } from "./EmbedInkLines";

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

async function drawnNote(files: ReturnType<typeof vault>, path: string, session: Session = thisSession, reopen = false) {
	session.inlineInk.attachHost(files.host());
	hosted.push(session.inlineInk as unknown as { host: unknown });
	const r = note({ canvas: false, frontier: ZERO_EXTENT, path, drawn: true, session, reopen });
	await session.inlineInk.ensureLoaded(path);
	return r;
}

const pointsOf = (strokes: readonly InkStroke[]) => strokes.map((s) => ({ id: s.id, points: s.points.map((p) => [p.x, p.y]) }));

const live = (path: string, id: string): InkStroke => {
	const s = inlineInk.strokes(path).find((x) => x.id === id);
	if (!s) throw new Error(`premise: the note holds ${id}`);
	return s;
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

const WIDTH_UNDER_ZOOM = 560;
const LINES = Array.from({ length: TEXT_BOTTOM / LINE_H }, (_, i) => `line ${i + 1} words`);

async function zoomedDrop(narrowed: boolean) {
	const files = vault();
	const r = await drawnNote(files, `zoomed-lasso-${++n}.md`);
	const t = textLines(r), l = lassoOn(r), o = r.o as Record<string, any>;
	o.pinchScaleNow = 1.5;
	if (narrowed) o.zoomedText = { width: WIDTH_UNDER_ZOOM, fontPx: 16 };
	const s = penStroke([[100, 90], [110, 94], [120, 98]]);
	const wasAt = s.bbox.y;
	t.draw(s);
	expect(live(r.path, s.id).lineAnchor?.line, "premise: written on line 3").toBe(3);
	l.select([s.id]);
	const step = l.drag(0, 200);
	expect(live(r.path, s.id).bbox.y, "premise: it lies on line 8").toBeCloseTo(wasAt + 200, 3);
	const width = narrowed ? WIDTH_UNDER_ZOOM : PANE_W;
	const settled = async () => {
		o.pinchScaleNow = 1;
		o.lineSignatureMeasured({ width, fontPx: 16, charWidth: 8 }, 1);
		t.anchors.drawn(1, LINES.length);
		t.anchors.drawn(1, LINES.length, true, true);
		t.anchors.anchorMeasured(r.path, inlineInk.strokes(r.path));
		inlineInk.save(r.path);
		await settle();
		const [back] = files.saved(r.path);
		if (!back) throw new Error("premise: the stroke is in the file");
		return back;
	};
	const inReadingView = (back: InkStroke) => {
		const top = (i: number) => i * LINE_H + (i > 4 ? 30 : 0);
		const blocks = LINES.map((_, i) => ({ lineStart: i, lineEnd: i, box: () => ({ top: top(i), height: LINE_H + (i === 4 ? 30 : 0) }), lineHeight: () => LINE_H }));
		return shownStrokes([back], { lines: LINES, blocks, skip: [] }, 1, null)[0]!.bbox.y - back.bbox.y;
	};
	return { r, l, s, wasAt, step, settled, inReadingView };
}

describe("zoomed lasso: ink is moved while the note is zoomed", () => {
	it("control: the text kept its width: the file names line 8 and Reading view shows the ink on it", async () => {
		const z = await zoomedDrop(false);
		const back = await z.settled();
		expect([back.lineAnchor?.line, z.inReadingView(back)], "the line in the file, and how far Reading view moves it").toEqual([8, 30]);
	});

	it("1: the text got another width under the zoom, the ink was written after that: the file names line 8 and Reading view shows the ink on it", async () => {
		const z = await zoomedDrop(true);
		const back = await z.settled();
		expect(back.bbox.y, "premise: the ink itself is saved where it was dropped").toBeCloseTo(z.wasAt + 200, 1);
		expect([back.lineAnchor?.line, z.inReadingView(back)], "the line in the file, and how far Reading view moves it").toEqual([8, 30]);
	});

	it("2: the same after Undo and Redo of the move", async () => {
		const z = await zoomedDrop(true);
		z.l.undo(z.step);
		z.l.redo(z.step);
		const back = await z.settled();
		expect([back.lineAnchor?.line, z.inReadingView(back)], "the line in the file, and how far Reading view moves it").toEqual([8, 30]);
	});

	it("3: the note is saved while it is still zoomed: the file names line 8", async () => {
		const z = await zoomedDrop(true);
		await settle();
		expect(live(z.r.path, z.s.id).lineAnchor?.line, "the line the stroke names").toBe(8);
	});
});
