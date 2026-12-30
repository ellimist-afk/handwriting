import { describe, expect, it } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { InlinePenRouter } from "./InlinePenRouter";
import { Camera } from "../camera/Camera";
import { worldToScreen } from "../camera/coordinates";
import { StrokeFrame } from "./StrokeFrame";
import { StrokeIndex } from "../ink/StrokeIndex";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { DEFAULT_PEN } from "../ink/PenStyle";
import type { InkStroke } from "../ink/Stroke";

const PATH = "note.md";

const OVERLAY_LEFT = 200;
const OVERLAY_TOP = 100;
const OVERLAY_W = 800;
const OVERLAY_H = 600;
const COLUMN_LEFT = 260;
const DOC_TOP_EARLY = 40;
const PADDING = 8;
const INCH = 96;
const PEN_CLIENT = { x: 400, y: 300 };
const ERASER_R = 14;

type Fields = Record<string, unknown>;

function fakeCtx(): CanvasRenderingContext2D {
	return {
		fillStyle: "",
		strokeStyle: "",
		lineWidth: 0,
		lineCap: "",
		lineJoin: "",
		beginPath() {},
		moveTo() {},
		lineTo() {},
		quadraticCurveTo() {},
		bezierCurveTo() {},
		arc() {},
		ellipse() {},
		rect() {},
		closePath() {},
		fill() {},
		stroke() {},
		clip() {},
		save() {},
		restore() {},
		clearRect() {},
		setTransform() {},
	} as unknown as CanvasRenderingContext2D;
}

function el(extra: Fields = {}): Fields {
	return {
		setCssStyles: () => undefined,
		remove: () => undefined,
		classList: { add: () => undefined, remove: () => undefined },
		style: { removeProperty: () => undefined },
		...extra,
	};
}

function cmLine(left: number): Fields {
	return {
		classList: { contains: (name: string) => name === "cm-line" },
		children: [] as unknown[],
		getBoundingClientRect: () => ({
			left,
			top: 0,
			width: 400,
			height: 20,
			right: left + 400,
			bottom: 20,
		}),
	};
}

interface Rig {
	setDocumentTop(top: number): void;
	documentTop(): number;
	scrollBy(delta: number): void;
	setVisualWidth(width: number): void;
	syncCamera(): void;
	handleResize(): void;
	beginStroke(): void;
	endStroke(): void;
	repaints(): number;
	raw(): Fields;
	sample(client: { x: number; y: number }): {
		x: number;
		y: number;
		pressure: number;
		timestamp: number;
		tiltX: number;
		tiltY: number;
	};
	draw(client: { x: number; y: number }): readonly InkStroke[];
	eraseAt(client: { x: number; y: number }): void;
	paintedClient(world: { x: number; y: number }): { x: number; y: number };
	rasterClient(world: { x: number; y: number }): { x: number; y: number };
	cameraY(): number;
	probedWorld(client: { x: number; y: number }): { x: number; y: number };
	setDeclaredPadding(css: string | undefined): void;
	latchPadding(px: number): void;
}

function makeRig(): Rig {
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
 o.pinchScaleNow = 1;

	let documentTop = DOC_TOP_EARLY;
	let believedPadding = 0;
	let declaredPadding: string | undefined = undefined;
	let repaints = 0;
	let rasterCam: { x: number; y: number; zoom: number } | null = null;

	const overlayRect = {
		left: OVERLAY_LEFT,
		top: OVERLAY_TOP,
		width: OVERLAY_W,
		height: OVERLAY_H,
		right: OVERLAY_LEFT + OVERLAY_W,
		bottom: OVERLAY_TOP + OVERLAY_H,
	};
	const container = el({
		getBoundingClientRect: () => overlayRect,
		offsetWidth: OVERLAY_W,
		offsetHeight: OVERLAY_H,
	});

	const canvas = (): Fields => el({ width: 0, height: 0, getContext: () => null });
	const canvases = [canvas(), canvas(), canvas(), canvas(), canvas()];

	const scrollDOM = el({
		scrollLeft: 0,
		scrollTop: 0,
		clientWidth: OVERLAY_W,
		clientHeight: OVERLAY_H,
		scrollWidth: OVERLAY_W,
		scrollHeight: OVERLAY_H,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	});

	const contentHost = { fontSize: "16px" };
	const win = {
		devicePixelRatio: 1,
		getComputedStyle: () => ({
			get fontSize() {
				return contentHost.fontSize;
			},
			get paddingTop() {
				return declaredPadding;
			},
		}),
		cancelAnimationFrame: () => undefined,
		clearTimeout: () => undefined,
		requestAnimationFrame: () => 0,
	};

	o.view = {
		dom: el({ ownerDocument: { defaultView: win }, parentElement: null }),
		scrollDOM,
		contentDOM: el({
			children: [cmLine(COLUMN_LEFT)],
			getBoundingClientRect: () => ({
				left: OVERLAY_LEFT,
				top: documentTop - believedPadding,
				width: OVERLAY_W,
				height: 0,
				right: OVERLAY_LEFT + OVERLAY_W,
				bottom: documentTop - believedPadding,
			}),
		}),
		scaleX: 1,
		scaleY: 1,
		get documentTop() {
			return documentTop;
		},
	};

	o.camera = new Camera();
	o.frame = new StrokeFrame();
	o.container = container;
	o.contentStyle = null;
	o.refFontPx = 0;
	o.lastFontStr = "";
	o.lastSyncFontStr = "";
	o.cssScale = 1;
	o.fontZoom = 1;
	o.scale = 1;
	o.dpr = 1;
	o.cssWidth = 0;
	o.cssHeight = 0;
	o.lastGoodColumnLeft = null;
	o.lastSyncContentLeft = 0;
	o.lastSyncDocumentTop = 0;
	o.originLine = null;
	o.originLineObserver = null;
	o.band = null;
	o.router = null;
	o.axisChecked = false;
	o.lastReach = null;
	o.resizeObserver = null;
	o.contentResizeObserver = null;

	o.committedCanvas = canvases[0];
	o.wetCanvas = canvases[1];
	o.tailCanvas = canvases[2];
	o.highlightCanvas = canvases[3];
	o.highlightWetCanvas = canvases[4];
	o.committedCtx = fakeCtx();
	o.highlightCtx = fakeCtx();
	const wetLayer = {
		applyDpr: () => undefined,
		clear: () => undefined,
		clearStroke: () => undefined,
		countPainted: () => 0,
	};
	o.wet = wetLayer;
	o.highlightWet = { ...wetLayer };
	o.activeWet = wetLayer;
	o.tail = {
		applyDpr: () => undefined, clear: () => undefined, clearAll: () => undefined,
		configureInlineBacking: () => undefined,
		placeInline: () => undefined,
		restoreFullSurface: () => undefined,
		prepareLive: () => undefined,
	};

	o.mode = "ink";
	o.builder = null;
	o.mouseStroke = false;
	o.strokePenGesture = false;
	o.strokeRawMax = 0;
	o.rawLastMoveT = 0;
	o.frameTicking = false;
	o.scrollsDuringStroke = 0;
	o.erased = [];
	o.erasePieces = new Set<string>();
	o.eraseFrom = [];
	o.eraseWhole = true;
	o.strokeIndex = new StrokeIndex();
	o.indexDirty = true;
	o.repaintQueued = false;
	o.lastPaintCam = null;
	o.damage = { addRect: () => undefined, addAll: () => undefined };
	o.eraserEl = null;
	o.mobileTools = null;
	o.viewportPan = { x: 0, y: 0 };
	o.previewInkOffset = 0;
	o.boundReadout = { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0,
		dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false,
		restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false };

	const paintNow = (): void => {
		repaints++;
		const cam = (o.camera as Camera).snapshot;
		o.lastPaintCam = { x: cam.x, y: cam.y, zoom: cam.zoom };
		rasterCam = { x: cam.x, y: cam.y, zoom: cam.zoom };
	};
	o.filePath = () => PATH;
	o.updateHandwritingPageClass = () => undefined;
	o.dispatchInk = () => undefined;
	o.repaintPath = () => undefined;
	o.updateExtent = () => undefined;
	o.recordCommitDiagnostics = () => undefined;
	o.scheduleRepaint = paintNow;
	o.repaint = paintNow;

	const proto = InkOverlayPlugin.prototype as unknown as {
		syncCamera(this: unknown): void;
		handleResize(this: unknown): void;
		penUp(this: unknown): void;
		eraseAt(this: unknown, sample: unknown): void;
	};

	const routerRig = Object.create(InlinePenRouter.prototype) as Fields;
	routerRig.rect = overlayRect;
	routerRig.scaleProvider = () => o.cssScale as number;
	const sampleFrom = (
		InlinePenRouter.prototype as unknown as {
			sampleFrom(this: unknown, e: unknown): {
				x: number;
				y: number;
				pressure: number;
				timestamp: number;
				tiltX: number;
				tiltY: number;
			};
		}
	).sampleFrom;

	const sample = (client: { x: number; y: number }) =>
		sampleFrom.call(routerRig, {
			clientX: client.x,
			clientY: client.y,
			pressure: 0.5,
			pointerType: "pen",
			timeStamp: 0,
			tiltX: 0,
			tiltY: 0,
		});

	return {
		setDocumentTop(top) {
			documentTop = top;
		},
		documentTop: () => documentTop,
		setDeclaredPadding(css) {
			declaredPadding = css;
		},
		latchPadding(px) {
			documentTop += px - believedPadding;
			believedPadding = px;
		},
		scrollBy(delta) {
			documentTop -= delta;
			overlayRect.top -= delta;
			overlayRect.bottom -= delta;
			scrollDOM.scrollTop = (scrollDOM.scrollTop as number) + delta;
		},
		setVisualWidth(width) {
			overlayRect.width = width;
			overlayRect.right = overlayRect.left + width;
		},
		syncCamera() {
			proto.syncCamera.call(o);
		},
		handleResize() {
			proto.handleResize.call(o);
		},
		beginStroke() {
			(o.frame as StrokeFrame).begin();
		},
		endStroke() {
			(o.frame as StrokeFrame).end();
		},
		repaints: () => repaints,
		raw: () => o,
		sample,
		draw(client) {
			const cam = o.camera as Camera;
			const before = new Set(inlineInk.strokes(PATH).map((k) => k.id));
			const builder = new StrokeBuilder("pen", DEFAULT_PEN.color, DEFAULT_PEN.baseWidth);
			builder.start(0);
			for (let i = 0; i < 6; i++) {
				const step = sample({ x: client.x + i * 2, y: client.y });
				const w = cam.screenToWorld(step.x, step.y);
				builder.add(w.x, w.y, 0.5, i * 8);
			}
			o.builder = builder;
			o.mode = "ink";
			o.rawLastMoveT = performance.now();
			proto.penUp.call(o);
			const snap = cam.snapshot;
			rasterCam = { x: snap.x, y: snap.y, zoom: snap.zoom };
			return inlineInk.strokes(PATH).filter((k) => !before.has(k.id));
		},
		eraseAt(client) {
			o.mode = "erase";
			proto.eraseAt.call(o, sample(client));
			o.mode = "ink";
		},
		paintedClient(world) {
			const cam = o.camera as Camera;
			const p = cam.worldToScreen(world.x, world.y);
			const s = o.cssScale as number;
			return { x: OVERLAY_LEFT + p.x * s, y: OVERLAY_TOP + p.y * s };
		},
		rasterClient(world) {
			if (!rasterCam) throw new Error("nothing has painted yet");
			const p = worldToScreen(rasterCam, world.x, world.y);
			const s = o.cssScale as number;
			return { x: OVERLAY_LEFT + p.x * s, y: OVERLAY_TOP + p.y * s };
		},
		cameraY: () => (o.camera as Camera).y,
		probedWorld(client) {
			const s = sample(client);
			return (o.camera as Camera).screenToWorld(s.x, s.y);
		},
	};
}

function idsInStore(): string[] {
	return inlineInk.strokes(PATH).map((s) => s.id);
}

function clearNote(): void {
	inlineInk.applyRemove(PATH, idsInStore());
}

describe("a document top that settles after the ink was already stored", () => {
	it("anchors a stored stroke to the document top and nothing else", () => {
		clearNote();
		const rig = makeRig();
		rig.syncCamera();

		const drawn = rig.draw(PEN_CLIENT);
		expect(drawn).toHaveLength(1);
		const first = drawn[0]!.points[0]!;

		expect(first.y).toBeCloseTo(PEN_CLIENT.y - DOC_TOP_EARLY, 6);
		expect(first.x).toBeCloseTo(PEN_CLIENT.x - COLUMN_LEFT, 6);
		expect(rig.paintedClient(first).y).toBeCloseTo(PEN_CLIENT.y, 6);
		expect(rig.paintedClient(first).x).toBeCloseTo(PEN_CLIENT.x, 6);
	});

	it("teleports the committed stroke by the whole drift on the next repaint", () => {
		clearNote();
		const rig = makeRig();
		rig.syncCamera();
		const first = rig.draw(PEN_CLIENT)[0]!.points[0]!;
		expect(rig.paintedClient(first).y).toBeCloseTo(PEN_CLIENT.y, 6);

		rig.setDocumentTop(DOC_TOP_EARLY + INCH);
		rig.syncCamera();

		expect(rig.paintedClient(first).y).toBeCloseTo(PEN_CLIENT.y + INCH, 6);
		expect(rig.paintedClient(first).x).toBeCloseTo(PEN_CLIENT.x, 6);
	});

	it("leaves the eraser probing an inch away from the ink on the glass", () => {
		clearNote();
		const rig = makeRig();
		rig.syncCamera();
		const drawn = rig.draw(PEN_CLIENT);
		expect(idsInStore()).toEqual([drawn[0]!.id]);

		const probe = makeRig();
		probe.syncCamera();
		probe.eraseAt(PEN_CLIENT);
		expect(idsInStore()).toEqual([]);

		clearNote();
		const again = makeRig();
		again.syncCamera();
		const stroke = again.draw(PEN_CLIENT)[0]!;
		expect(idsInStore()).toEqual([stroke.id]);
		again.setDocumentTop(DOC_TOP_EARLY + INCH);

		const seenAt = PEN_CLIENT;

		again.syncCamera();
		again.eraseAt(seenAt);

		expect(idsInStore()).toEqual([stroke.id]);
		expect(inlineInk.strokes(PATH).length).toBeGreaterThan(0);

		const probed = again.probedWorld(seenAt);
		expect(stroke.points[0]!.y - probed.y).toBeCloseTo(INCH, 6);
		expect(probed.x).toBeCloseTo(stroke.points[0]!.x, 6);
		expect(INCH).toBeGreaterThan(ERASER_R);
	});

	it("is invisible to handleResize, so nothing heals it on its own", () => {
		clearNote();
		const rig = makeRig();
		rig.handleResize();
		rig.syncCamera();
		const settledCameraY = rig.cameraY();
		const repaintsBefore = rig.repaints();

		rig.setDocumentTop(DOC_TOP_EARLY + INCH);
		rig.handleResize();

		expect(rig.cameraY()).toBe(settledCameraY);
		expect(rig.repaints()).toBe(repaintsBefore);
	});

	it("erases the ink where the drift left it drawn, instead of nothing at all", () => {
		clearNote();
		const rig = makeRig();
		rig.handleResize();
		rig.syncCamera();
		const stroke = rig.draw(PEN_CLIENT)[0]!;
		expect(idsInStore()).toEqual([stroke.id]);
		expect(rig.rasterClient(stroke.points[0]!).y).toBeCloseTo(PEN_CLIENT.y, 6);

		rig.setDocumentTop(DOC_TOP_EARLY + INCH);
		rig.syncCamera();

		rig.eraseAt(rig.rasterClient(stroke.points[0]!));
		expect(idsInStore()).toEqual([]);
	});

	it("asks for the repaint once per drift, not once per sync", () => {
		clearNote();
		const rig = makeRig();
		rig.handleResize();
		rig.syncCamera();
		const repaintsBefore = rig.repaints();

		rig.setDocumentTop(DOC_TOP_EARLY + INCH);
		rig.syncCamera();
		expect(rig.repaints()).toBe(repaintsBefore + 1);

		rig.syncCamera();
		rig.syncCamera();
		rig.syncCamera();
		expect(rig.repaints()).toBe(repaintsBefore + 1);
	});

	it("schedules nothing for a sync where nothing moved, a scroll included", () => {
		clearNote();
		const rig = makeRig();
		rig.handleResize();
		rig.syncCamera();
		const repaintsBefore = rig.repaints();
		const settledCameraY = rig.cameraY();

		for (let i = 0; i < 10; i++) rig.syncCamera();
		expect(rig.repaints()).toBe(repaintsBefore);

		for (let i = 0; i < 10; i++) {
			rig.scrollBy(37);
			rig.syncCamera();
		}
		expect(rig.cameraY()).toBeCloseTo(settledCameraY, 6);
		expect(rig.repaints()).toBe(repaintsBefore);

		rig.setDocumentTop(rig.documentTop() + INCH);
		rig.syncCamera();
		expect(rig.repaints()).toBe(repaintsBefore + 1);
	});

	it("does not re-scale a live stroke's samples when the editor resizes under it", () => {
		clearNote();
		const rig = makeRig();
		rig.handleResize();
		rig.syncCamera();

		rig.beginStroke();
		const first = rig.probedWorld(PEN_CLIENT);

		rig.setVisualWidth(OVERLAY_W * 1.5);
		rig.handleResize();

		const later = rig.probedWorld(PEN_CLIENT);
		expect(later.x).toBeCloseTo(first.x, 6);
		expect(later.y).toBeCloseTo(first.y, 6);

		rig.endStroke();
		rig.syncCamera();
		expect(rig.probedWorld(PEN_CLIENT).x).not.toBeCloseTo(first.x, 6);
	});

	it("stores a pre-measure stroke where a post-measure stroke of the same point goes", () => {
		clearNote();
		const rig = makeRig();
		rig.setDeclaredPadding(`${PADDING}px`);
		rig.handleResize();
		rig.syncCamera();
		const early = rig.draw(PEN_CLIENT)[0]!.points[0]!;

		rig.latchPadding(PADDING);
		rig.syncCamera();
		const late = rig.draw(PEN_CLIENT)[0]!.points[0]!;

		expect(early.y).toBeCloseTo(late.y, 6);
		expect(early.y).toBeCloseTo(PEN_CLIENT.y - (DOC_TOP_EARLY + PADDING), 6);
		expect(early.x).toBeCloseTo(PEN_CLIENT.x - COLUMN_LEFT, 6);
	});

	it("is the padding term alone: a top that moves with its text still moves nothing", () => {
		clearNote();
		const rig = makeRig();
		rig.setDeclaredPadding(`${PADDING}px`);
		rig.handleResize();
		rig.latchPadding(PADDING);
		rig.syncCamera();
		const stroke = rig.draw(PEN_CLIENT)[0]!.points[0]!;
		expect(rig.paintedClient(stroke).y).toBeCloseTo(PEN_CLIENT.y, 6);

		rig.setDocumentTop(rig.documentTop() + INCH);
		rig.syncCamera();
		expect(rig.paintedClient(stroke).y).toBeCloseTo(PEN_CLIENT.y + INCH, 6);

		const blind = makeRig();
		blind.handleResize();
		blind.syncCamera();
		const shipped = blind.draw(PEN_CLIENT)[0]!.points[0]!;
		expect(shipped.y).toBeCloseTo(PEN_CLIENT.y - DOC_TOP_EARLY, 6);
		expect(stroke.y - shipped.y).toBeCloseTo(-PADDING, 6);
	});
});

describe("a bounce off the page's edge", () => {
	function bounceClock(o: Fields) {
		let now = 1000;
		const queue: ((t: number) => void)[] = [];
		Object.defineProperty(o, "winRef", { configurable: true, value: {
			performance: { now: () => now },
			requestAnimationFrame: (cb: (t: number) => void) => { queue.push(cb); return queue.length; },
			cancelAnimationFrame: () => undefined,
		} });
		o.bounceOffset = { x: 0, y: 0 };
		o.bounceState = null;
		o.beginPreviewPaper = () => undefined;
		o.endPreviewPaper = () => undefined;
		o.writeViewportPan = () => undefined;
		return {
			frame(dt = 16): boolean {
				const cb = queue.shift();
				if (!cb) return false;
				now += dt;
				cb(now);
				return true;
			},
		};
	}
	function recordVias(o: Fields): string[] {
		const vias: string[] = [];
		const paint = o.repaint as () => void;
		o.scheduleRepaint = (via?: string) => { vias.push(via ?? "other"); paint(); };
		return vias;
	}
	const proto = InkOverlayPlugin.prototype as unknown as {
		startOverscrollBounce(this: unknown, hold: object, dx: number, dy: number): boolean;
		syncCamera(this: unknown): void;
	};

	it("asks for no repaint while a bounce lives, when the camera is a hair off the one last painted", () => {
		clearNote();
		const rig = makeRig();
		rig.handleResize();
		rig.syncCamera();
		const o = rig.raw();
		const vias = recordVias(o);
		const cam = (o.camera as Camera).snapshot;
		o.bounceState = { hold: {}, fromX: 20, fromY: 0, startedAt: 0, raf: 0 };
		o.lastPaintCam = { x: cam.x + 1e-9, y: cam.y, zoom: cam.zoom };
		rig.syncCamera();
		expect(vias, "a bounce frame's sync queued a repaint").toEqual([]);
		rig.setDocumentTop(rig.documentTop() + INCH);
		rig.syncCamera();
		expect(vias, "a bounce frame's sync queued a repaint").toEqual([]);
		expect(rig.cameraY(), "the camera stopped syncing during the bounce").toBeCloseTo(cam.y - INCH, 6);
	});

	it("asks for exactly one repaint when the bounce ends with the camera moved since the last paint", () => {
		clearNote();
		const rig = makeRig();
		rig.handleResize();
		rig.syncCamera();
		const o = rig.raw();
		const clock = bounceClock(o);
		const vias = recordVias(o);
		expect(proto.startOverscrollBounce.call(o, {}, 20, 0), "premise: the bounce started").toBe(true);
		clock.frame();
		const painted = o.lastPaintCam as { x: number; y: number; zoom: number };
		o.lastPaintCam = { x: painted.x - 1, y: painted.y, zoom: painted.zoom };
		let frames = 1;
		while (o.bounceState !== null && clock.frame()) frames++;
		expect(o.bounceState, `premise: the bounce ended (${frames} frames)`).toBeNull();
		expect(vias, "the bounce's end did not ask once for the repaint the moved camera owes").toEqual(["scroll"]);
	});

	it("asks for nothing at the bounce's end when the camera did not move", () => {
		clearNote();
		const rig = makeRig();
		rig.handleResize();
		rig.syncCamera();
		const o = rig.raw();
		const clock = bounceClock(o);
		const vias = recordVias(o);
		expect(proto.startOverscrollBounce.call(o, {}, 20, 0), "premise: the bounce started").toBe(true);
		while (o.bounceState !== null && clock.frame()) { }
		expect(o.bounceState, "premise: the bounce ended").toBeNull();
		expect(vias, "a still camera asked for a repaint at the bounce's end").toEqual([]);
	});
});
