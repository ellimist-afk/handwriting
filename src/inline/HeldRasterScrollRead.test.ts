/**
 * The held picture's translate on a pinch preview frame: it carries the scroll the frame read and the ink layer's translate, and is
 * written after the frame's last scroll read. Runs the real applyPinchScale on a bare overlay holding one stand-in, with
 * applyPreviewInkOffset, refreshPinchConstraint, anchorPanTo, writeViewportPan, writeInkLayerTransform, putUpHeldRaster and
 * writeHeldRaster real; the measuring and paper writes are stubbed.
 */
import { describe, expect, it } from "vitest";

import { InkOverlayPlugin, inkLookKey, inlineInk } from "./InkOverlay";
import type { InkStroke } from "../ink/Stroke";

const PATH = "held-raster-scroll-read.md";
const CAM = { x: 0, y: 0, zoom: 0.5 };
/** The ink layer's translate this frame (writeInkLayerTransform's numbers), layer px. */
const AT = { x: 5, y: 7 };
/** Two frames of the scroll at 13% zoom, from the device-sized note's pinch (p2-out-10 frames 16 and 17). */
const BEFORE = { x: 1734.69, y: 2642.13 };
const AFTER = { x: 1732.87, y: 2640.19 };
/** The frame: a zoom-out to 0.5 from 1, the pan standing where anchorPanTo puts it (x held, y the fingers less the host's top). */
const NEXT = 0.5;
const PAN = { x: 20, y: 150 };
const FINGERS = { x: 100, y: 200 };
const HOST_TOP = 50;

function overlay(held = true) {
	const proto = Object.create(InkOverlayPlugin.prototype) as object;
	const o = new Proxy(proto, {
		set(target, key, value) {
			Object.defineProperty(target, key, { value, writable: true, configurable: true, enumerable: true });
			return true;
		},
	}) as Record<string, unknown>;
	const strokes: readonly InkStroke[] = [{ id: "s1", tool: "pen", bbox: { x: 10, y: 20, width: 30, height: 10 } } as unknown as InkStroke];
	const canvas = () => ({ width: 64, height: 64, remove: () => {}, style: {} }) as unknown as HTMLCanvasElement;
	o.filePath = () => PATH;
	o.freeStrokes = () => inlineInk.strokes(PATH);
	o.extentRaster = null;
	o.overview = null;
	o.pinchAnchor = null;
	o.shownMoves = 0;
	o.committedCanvas = { width: 64, height: 64, style: { width: "64px", height: "64px", transform: "" }, setCssStyles: () => {} };
	o.container = { style: { left: "12px", top: "30px", transform: "" } };
	// Every scroll read and every write of the picture's translate, in order.
	const log: ("read" | "write")[] = [];
	const at = { ...BEFORE };
	const host = { style: {}, clientWidth: 800, clientHeight: 600, insertBefore: () => {} };
	const sd = {
		get scrollLeft() { log.push("read"); return at.x; },
		set scrollLeft(v: number) { at.x = v; },
		get scrollTop() { log.push("read"); return at.y; },
		set scrollTop(v: number) { at.y = v; },
		style: {}, parentElement: host, nextSibling: null, offsetTop: 0, offsetLeft: 0, clientTop: 0, clientLeft: 0, clientWidth: 800, clientHeight: 600,
	};
	o.view = { scrollDOM: sd, dom: host, contentHeight: 1000 };
	o.standIn = {
		path: PATH, pen: canvas(), hl: null, at: { ...CAM }, backing: 2, dpr: 1, look: inkLookKey(), strokes, count: strokes.length,
		generation: inlineInk.generation(PATH), mark: null, shownMoves: 0, store: inlineInk.strokes(PATH),
	};
	// The held picture's inner box: its translate, and how many times it was written.
	let transform = "", writes = 0;
	const inner = {
		style: { clipPath: "", get transform() { return transform; }, set transform(v: string) { transform = v; writes++; log.push("write"); } },
		appendChild: () => {},
	};
	o.heldRaster = held ? {
		src: o.standIn, f: 1, path: PATH, count: inlineInk.strokes(PATH).length, generation: inlineInk.generation(PATH),
		inner, scroll: { ...BEFORE }, offX: 0, offY: 0, rasterScale: Number.NaN,
		box: "64px 64px", transform: "", hidden: [], shownMoves: 0, penTiles: [], hlTiles: [], hlWrap: null, lastX: 0, lastY: 0,
	} : null;
	// The scroll the scroller took since the latch, unlogged: the column read follows it.
	const col = { shift: 0 };
	return { o, plugin: o as unknown as InkOverlayPlugin, sd, inner, writes: () => writes, log, col };
}

/** A preview frame's state: the column read keeps the ink layer's column offset at 0, and the layer's translate is AT. */
function frame(f: ReturnType<typeof overlay>, firstFrame = false) {
	const { o } = f;
	o.canvasMode = true;
	o.frame = { locked: false };
	o.pinchRefScale = 1;
	o.pinchScaleNow = NEXT;
	o.cssScale = NEXT;
	o.fontZoom = 1;
	o.pinchPreview = !firstFrame;
	o.previewAnchorStale = false;
	o.pinchAnchor = {
		focalX: FINGERS.x, focalY: FINGERS.y, targetX: FINGERS.x, targetY: FINGERS.y, hostLeft: FINGERS.x, hostTop: FINGERS.y,
		columnLocal: null, contentTopLocal: 40, fromScale: 1, scrollLeft: BEFORE.x, scrollTop: BEFORE.y, constraint: null,
	};
	o.viewportLayout = { width: 800, height: 600, paneWidth: 800, paneHeight: 600, externalScale: 1, gutterScreen: 0, columnBox: 600, columnInset: false };
	for (const k of ["holdMeasures", "applyViewportBox", "captureRasterColumn", "beginPreviewPaper", "measurePreviewPaperBox", "writePaperPan", "writePageGuidePan", "releaseWetIfIdle"]) o[k] = () => {};
	o.prepareViewportLayout = () => true;
	o.pageContentWidth = () => 0;
	o.panFloor = () => -1e9;
	o.contentTopLocalAt = () => 40;
	const origin = { valid: false, left: 0, top: HOST_TOP };
	o.previewHostOrigin = origin;
	// Host-local px fall by the scroll the scroller took since the latch, so the column offset stays 0 (applyPreviewInkOffset).
	o.rasterColumnLocal = 0;
	o.rasterColumnScroll = BEFORE.x;
	o.columnLocalAt = () => { origin.valid = true; return -f.col.shift; };
	o.previewInkOffset = 0;
	o.previewInkOffsetY = 0;
	o.rasterPan = { x: PAN.x / NEXT - AT.x, y: PAN.y / NEXT - AT.y };
	o.viewportPan = { ...PAN };
	o.inkLayer = { style: { transform: "" } };
	const sizer = { style: { transform: "" } };
	o.panSizer = () => sizer;
	o.paperColumnDrift = 0;
	o.boundReadout = {};
	o.pinchBand = { history: [], lastPan: { x: 0, y: 0 } };
	o.pinchStartPan = { x: 0, y: 0 };
	// The put-up's own reads: the stand-in as the pick, the clip element already made.
	o.lastPaintCam = { ...CAM };
	o.cssWidth = 64;
	o.cssHeight = 64;
	o.committedStrokes = (s: unknown) => s;
	o.heldRasterSource = () => ({
		src: { pen: (o.standIn as { pen: HTMLCanvasElement }).pen, hl: null }, f: 1, offX: 0, offY: 0, count: inlineInk.strokes(PATH).length,
		generation: inlineInk.generation(PATH), shownMoves: 0, world: { x: 0, y: 0, width: 64, height: 64 }, clip: false,
	});
	o.heldRasterClip = { firstElementChild: f.inner, setCssStyles: () => {}, remove: () => {} };
	o.placeHeldRasterCanvases = (h: { box: string; transform: string }) => { h.box = "64px 64px"; h.transform = ""; };
	o.pinchHiddenCanvases = new Map();
	return { sizer, layer: o.inkLayer as { style: { transform: string } }, pan: o.viewportPan as { x: number; y: number } };
}

/** Moves the scroll to `s` (unlogged) and keeps the column read in step with it. */
function scrollTo(f: ReturnType<typeof overlay>, s: { x: number; y: number }) {
	const n = f.log.length;
	f.sd.scrollLeft = s.x;
	f.sd.scrollTop = s.y;
	f.col.shift = s.x - BEFORE.x;
	f.log.length = n;
}

/** The translate writeHeldRaster gives at this scroll: the band's place less the scroll, plus the ink layer's translate. */
const translateAt = (s: { x: number; y: number }, layer = AT) => `translate(${12 - s.x + layer.x}px,${30 - s.y + layer.y}px)`;

/** Scroll reads after the frame's first write of the picture; -1 when it wrote nothing. */
const readsAfterWrite = (log: readonly string[]) => {
	const i = log.indexOf("write");
	return i < 0 ? -1 : log.slice(i).filter((e) => e === "read").length;
};

describe("a held picture's translate carries the scroll its frame read", () => {
	it("control: the frame's first write places the picture at the scroll the held raster holds", () => {
		const { o, plugin, inner } = overlay();
		plugin.writeHeldRaster(AT.x, AT.y);
		expect(o.heldRaster, "premise: the picture still holds").not.toBeNull();
		expect(inner.style.transform).toBe(translateAt(BEFORE));
	});

	it("a frame whose pan stands: after the frame's scroll read the picture is at the scroll read, in one write", () => {
		const f = overlay();
		const { o, plugin, inner, writes } = f;
		const { sizer, pan } = frame(f);
		plugin.writeHeldRaster(AT.x, AT.y);
		expect(inner.style.transform, "premise: the frame before, at the scroll before").toBe(translateAt(BEFORE));
		const before = writes();
		scrollTo(f, AFTER);
		plugin.applyPinchScale(NEXT, false);
		expect([pan, sizer.style.transform], "premise: the pan stood").toEqual([PAN, ""]);
		expect(o.heldRaster, "premise: the picture still holds").not.toBeNull();
		expect(inner.style.transform, "the held picture is placed at the scroll this frame read").toBe(translateAt(AFTER));
		expect(writes() - before, "one style write for the read").toBe(1);
	});

	it("a frame whose scroll stands: the read writes nothing", () => {
		const f = overlay();
		const { plugin, inner, writes } = f;
		const { sizer, pan } = frame(f);
		plugin.writeHeldRaster(AT.x, AT.y);
		const before = writes();
		plugin.applyPinchScale(NEXT, false);
		expect([pan, sizer.style.transform], "premise: the pan stood").toEqual([PAN, ""]);
		expect(inner.style.transform).toBe(translateAt(BEFORE));
		expect(writes() - before, "no style write when the scroll did not move").toBe(0);
	});

	it("a frame whose pan stands: no scroll read after the picture's write", () => {
		const f = overlay();
		const { plugin, log } = f;
		const { sizer, pan } = frame(f);
		plugin.writeHeldRaster(AT.x, AT.y);
		scrollTo(f, AFTER);
		log.length = 0;
		plugin.applyPinchScale(NEXT, false);
		expect([pan, sizer.style.transform], "premise: the pan stood").toEqual([PAN, ""]);
		expect(log.includes("write"), `premise: the frame wrote the picture; ${log.join(" ")}`).toBe(true);
		expect(readsAfterWrite(log), `scroll reads after the picture's write: ${log.join(" ")}`).toBe(0);
	});

	it("a frame whose scroll and pan both moved: one write, at the scroll read and the pan's numbers", () => {
		const f = overlay();
		const { o, plugin, inner, writes, log } = f;
		const { pan } = frame(f);
		plugin.writeHeldRaster(AT.x, AT.y);
		scrollTo(f, AFTER);
		// The fingers move 6 px down: anchorPanTo writes the pan, and the ink layer's y with it.
		(o.pinchAnchor as { targetY: number }).targetY = FINGERS.y + 6;
		log.length = 0;
		const before = writes();
		plugin.applyPinchScale(NEXT, false);
		expect(pan, "premise: the pan moved 6 px down").toEqual({ x: PAN.x, y: PAN.y + 6 });
		const layer = { x: AT.x, y: AT.y + 6 / NEXT };
		expect(inner.style.transform, "at the scroll read and the ink layer's new translate").toBe(translateAt(AFTER, layer));
		expect(writes() - before, `one write of the picture; ${log.join(" ")}`).toBe(1);
		expect(readsAfterWrite(log), `scroll reads after the picture's write: ${log.join(" ")}`).toBe(0);
	});

	it("the put-up on a frame whose pan stands: the picture carries the ink layer's translate", () => {
		const f = overlay(false);
		const { o, plugin, inner } = f;
		const { sizer, pan, layer } = frame(f, true);
		plugin.applyPinchScale(NEXT, false);
		expect(o.heldRaster, "premise: the picture went up").not.toBeNull();
		expect(layer.style.transform, "premise: the ink layer's translate is not zero").toBe(`translate(${AT.x}px,${AT.y}px)`);
		expect([pan, sizer.style.transform], "premise: the pan stood").toEqual([PAN, ""]);
		expect(inner.style.transform, "the put-up picture carries the ink layer's translate").toBe(translateAt(BEFORE));
	});
});
