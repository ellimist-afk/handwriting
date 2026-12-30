import { describe, expect, it, vi, afterEach } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import type { InlineInkHost } from "./InlineInkStore";
import { emptyPage, type ParseResult } from "../model/PageData";
import { Camera } from "../camera/Camera";
import { StrokeFrame } from "./StrokeFrame";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DamageLedger } from "../ink/DamageLedger";
import { DEFAULT_PEN } from "../ink/PenStyle";
import type { InkStroke } from "../ink/Stroke";

let nextPath = 0;
const SCROLLER_W = 900;
const SCROLLER_H = 800;
const COLUMN_LEFT = 60;
const STROKE_AT = { x: 100, y: 50 };

type Fields = Record<string, unknown>;

function stroke(id: string, at: { x: number; y: number }): InkStroke {
	return {
		id,
		tool: "pen",
		color: DEFAULT_PEN.color,
		width: DEFAULT_PEN.baseWidth,
		points: [
			{ x: at.x, y: at.y, pressure: 0.5, t: 0 },
			{ x: at.x + 40, y: at.y + 10, pressure: 0.5, t: 8 },
			{ x: at.x + 80, y: at.y, pressure: 0.5, t: 16 },
		],
		bbox: { x: at.x, y: at.y, width: 80, height: 10 },
		createdAt: 0,
	};
}

function el(extra: Fields = {}): Fields {
	return {
		setCssStyles: () => undefined,
		remove: () => undefined,
		classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined },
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

interface CanvasLog {
	sizes: string[];
	ops: string[];
}

interface Rig {
	overlay: Fields;
	trace: string[];
	canvas: CanvasLog;
	layout(w: number, h: number): void;
	hostResized(): void;
	deliverPaintCallbacks(): number;
	committedSize(): { width: number; height: number };
	drawnSinceClear(): number;
	band(): { left: number; top: number; width: number; height: number } | null;
	blits(): number;
}

function makeRig(path: string): Rig {
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
 o.pinchScaleNow = 1;
	const trace: string[] = [];
	const canvasLog: CanvasLog = { sizes: [], ops: [] };
	let blitCount = 0;

	const scrollDOM = el({
		scrollLeft: 0,
		scrollTop: 0,
		clientWidth: 0,
		clientHeight: 0,
		scrollWidth: 0,
		scrollHeight: 0,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	});

	const containerStyle = { left: 0, top: 0, width: 0, height: 0 };
	const container = el({
		setCssStyles: (styles: Record<string, string>) => {
			for (const key of ["left", "top", "width", "height"] as const) {
				if (styles[key] !== undefined) containerStyle[key] = Number.parseFloat(styles[key]);
			}
			trace.push(`container.style ${containerStyle.width}x${containerStyle.height}`);
		},
		getBoundingClientRect: () => ({
			left: containerStyle.left,
			top: containerStyle.top,
			width: containerStyle.width,
			height: containerStyle.height,
			right: containerStyle.left + containerStyle.width,
			bottom: containerStyle.top + containerStyle.height,
		}),
	});
	Object.defineProperties(container, {
		offsetWidth: { get: () => containerStyle.width },
		offsetHeight: { get: () => containerStyle.height },
	});

	const canvas = (name: string): Fields => {
		let w = 300;
		let h = 150;
		const c = el({ getContext: () => null });
		Object.defineProperties(c, {
			width: {
				get: () => w,
				set: (v: number) => {
					w = v;
					if (name === "committed") canvasLog.sizes.push(`width=${v}`);
				},
			},
			height: {
				get: () => h,
				set: (v: number) => {
					h = v;
					if (name === "committed") canvasLog.sizes.push(`height=${v}`);
				},
			},
		});
		return c;
	};
	const committedCanvas = canvas("committed");
	const sizeNow = () => `${committedCanvas.width as number}x${committedCanvas.height as number}`;

	const recordingCtx = (log: boolean): CanvasRenderingContext2D => {
		const op = (name: string) => () => {
			if (log) canvasLog.ops.push(`${name} @${sizeNow()}`);
		};
		return {
			fillStyle: "",
			strokeStyle: "",
			lineWidth: 0,
			lineCap: "",
			lineJoin: "",
			globalCompositeOperation: "",
			globalAlpha: 1,
			beginPath() {},
			moveTo() {},
			lineTo() {},
			quadraticCurveTo() {},
			bezierCurveTo() {},
			arc() {},
			ellipse() {},
			rect() {},
			closePath() {},
			fill: op("fill"),
			stroke: op("stroke"),
			clip() {},
			save() {},
			restore() {},
			clearRect(x: number, y: number, w: number, h: number) {
				if (log) canvasLog.ops.push(`clearRect ${w}x${h} @${sizeNow()}`);
			},
			setTransform() {},
			getImageData: () => ({ data: new Uint8ClampedArray(4) }),
			fillRect() {},
			drawImage() {
				if (log) blitCount++;
			},
		} as unknown as CanvasRenderingContext2D;
	};

	const paintCallbacks: Array<() => void> = [];
	const win = {
		devicePixelRatio: 1,
		getComputedStyle: () => ({ fontSize: "16px", paddingTop: undefined, position: "relative" }),
		cancelAnimationFrame: () => undefined,
		setTimeout: () => 0,
		clearTimeout: () => undefined,
		requestAnimationFrame: (fn: () => void) => {
			paintCallbacks.push(fn);
			trace.push("rAF queued");
			return paintCallbacks.length;
		},
	};

	o.view = {
		dom: el({ ownerDocument: { defaultView: win }, parentElement: null }),
		scrollDOM,
		contentDOM: el({
			children: [cmLine(COLUMN_LEFT)],
			getBoundingClientRect: () => ({
				left: COLUMN_LEFT,
				top: 0,
				width: SCROLLER_W,
				height: 0,
				right: COLUMN_LEFT + SCROLLER_W,
				bottom: 0,
			}),
		}),
		scaleX: 1,
		scaleY: 1,
		documentTop: 0,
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
	o.committedCanvas = committedCanvas;
	o.wetCanvas = canvas("wet");
	o.tailCanvas = canvas("tail");
	o.highlightCanvas = canvas("highlight");
	o.highlightWetCanvas = canvas("highlightWet");
	o.committedCtx = recordingCtx(true);
	o.highlightCtx = recordingCtx(false);
	const layer = {
		applyDpr: () => undefined, clear: () => undefined, clearAll: () => undefined,
		configureInlineBacking: () => undefined,
		placeInline: () => undefined,
		restoreFullSurface: () => undefined,
		prepareLive: () => undefined,
		carry: () => undefined,
	};
	o.wet = layer;
	o.highlightWet = layer;
	o.tail = layer;
	o.predReal = [];
	o.predLastTail = [];
	o.mode = "ink";
	o.builder = null;
	o.strokeIndex = new StrokeIndex();
	o.indexDirty = true;
	o.repaintQueued = false;
	o.repaintScrollOnly = false;
	o.lastPaintCam = null;
	o.lastPurgeProbe = Number.NEGATIVE_INFINITY;
	o.damage = new DamageLedger();
	o.selection = { isEmpty: true };
	o.lassoActive = false;
	o.spaceLineY = null;

	o.filePath = () => path;
	o.lastPath = path;
	o.updateHandwritingPageClass = () => undefined;
	o.updateExtent = () => undefined;
	o.repaintPath = () => undefined;

	const proto = InkOverlayPlugin.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
	const through = (name: string, label?: (result: unknown, args: unknown[]) => string) => {
		const real = proto[name];
		if (real === undefined) throw new Error(`not on the prototype: ${name}`);
		o[name] = function (this: unknown, ...args: unknown[]) {
			trace.push(`${name}${args.length ? `(${String(args[0])})` : ""}`);
			const result = real.apply(this, args);
			if (label) trace.push(label(result, args));
			return result;
		};
	};
	through("handleResize");
	through("syncBand", (r) => `  syncBand -> ${String(r)}`);
	through("scheduleRepaint");
	through("repaint");
	through("syncCamera");

	return {
		overlay: o,
		trace,
		canvas: canvasLog,
		layout(w, h) {
			scrollDOM.clientWidth = w;
			scrollDOM.clientHeight = h;
			scrollDOM.scrollWidth = w;
			scrollDOM.scrollHeight = Math.max(h, 6000);
			trace.push(`scroller ${w}x${h}`);
		},
		hostResized() {
			trace.push("ResizeObserver(host)");
			(o.handleResize as () => void)();
		},
		deliverPaintCallbacks() {
			const run = paintCallbacks.splice(0);
			for (const fn of run) {
				trace.push("rAF fires");
				fn();
			}
			return run.length;
		},
		committedSize: () => ({
			width: committedCanvas.width as number,
			height: committedCanvas.height as number,
		}),
		drawnSinceClear() {
			const ops = canvasLog.ops;
			let i = ops.length - 1;
			while (i >= 0 && !(ops[i] ?? "").startsWith("clearRect")) i--;
			return ops.slice(i + 1).length;
		},
		band: () => o.band as ReturnType<Rig["band"]>,
		blits: () => blitCount,
	};
}


function pendingLoad() {
	const path = "joined-load-" + (++nextPath) + ".md";
	let resolve!: (result: ParseResult | null) => void;
	const pending = new Promise<ParseResult | null>((done) => { resolve = done; });
	const host: InlineInkHost = {
		readPageId: () => "page-" + nextPath,
		claimId: async (_path, pageId) => ({ pageId }),
		loadSidecar: vi.fn(() => pending),
		scheduleSidecar: vi.fn(),
		notify: vi.fn(),
	};
	inlineInk.attachHost(host);
	const loaded = vi.spyOn(inlineInk, "ensureLoaded");
	return {
		path, host, loaded,
		async finish() {
			const data = emptyPage("page-" + nextPath);
			data.surface = "inline";
			data.strokes = [stroke("saved", STROKE_AT)];
			resolve({ data, recovered: false });
			await Promise.all(loaded.mock.results.map((result) => result.value));
		},
	};
}

function openOverlay(path: string): Rig {
	const rig = makeRig(path);
	rig.layout(SCROLLER_W, SCROLLER_H);
	rig.hostResized();
	(rig.overlay.loadInk as (path: string) => void)(path);
	return rig;
}

afterEach(() => vi.restoreAllMocks());

describe("first paint while a shared sidecar read is pending", () => {
	it("waits for the initiating file to return before finishing its read once", async () => {
		const load = pendingLoad();
		const rig = makeRig(load.path);
		const o = rig.overlay as unknown as InkOverlayPlugin;
		const initiating = { path: load.path };
		const info = { file: initiating };
		Object.assign(o.view, { state: { field: () => info } });
		o.lastFile = initiating;
		o.ownsMarkdownEditorRoot = () => true;
		o.updateLineAnchors = vi.fn();
		rig.layout(SCROLLER_W, SCROLLER_H);
		rig.hostResized();
		const anchors = vi.spyOn(o, "lineAnchorInkLoaded");
		const update = () => o.update({ transactions: [], startState: o.view.state, state: o.view.state } as unknown as Parameters<typeof o.update>[0]);
		o.loadInk(load.path);
		rig.deliverPaintCallbacks();
		info.file = { path: load.path };
		update();
		await load.finish();
		await Promise.resolve();
		rig.deliverPaintCallbacks();
		expect([rig.drawnSinceClear(), anchors.mock.calls.length]).toEqual([0, 0]);
		expect(o.inkOpening?.file).toBe(initiating);
		info.file = initiating;
		update();
		update();
		await Promise.resolve();
		rig.deliverPaintCallbacks();
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
		expect([rig.drawnSinceClear() > 0, anchors.mock.calls.length]).toEqual([true, 1]);
	});

	it.each(["before completion", "after completion"])("holds a new pen and scribble in just the unconfirmed pane %s", async order => {
		const { Text, EditorSelection } = await import("@codemirror/state");
		const { mountOverlay } = await import("./mountRig.test.util");
		const { setScribbleErase } = await import("./InkOverlayToolState");
		const { setTipMode, resetTipModeForTest } = await import("./TipMode");
		const load = pendingLoad();
		const mounted = mountOverlay(load.path);
		const o = mounted.o as unknown as InkOverlayPlugin;
		const state = o.view.state;
		const info = (state as unknown as { field(): { file: { path: string } } }).field();
		const initiating = info.file;
		const update = () => o.update({ transactions: [], state, startState: state } as unknown as Parameters<typeof o.update>[0]);
		const down = { type: "pointerdown", pointerType: "pen", buttons: 1, button: 0, clientX: 100, clientY: 50 } as PointerEvent;
		const point = { ...STROKE_AT, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
		const draw = (scribble: boolean) => {
			setScribbleErase(scribble);
			o.penDown(point, down);
			const accepted = !!o.builder;
			for (let i = 1; i <= (scribble ? 90 : 1); i++) {
				const x = point.x + (scribble ? 8 * (10 - Math.abs(i % 20 - 10)) : 80);
				o.penRaw([{ ...point, x, timestamp: i * 5 }], { ...down, type: "pointermove", clientX: x } as PointerEvent);
			}
			o.penUp({ ...down, type: "pointerup", buttons: 0, clientX: 180 } as PointerEvent);
			return accepted;
		};
		try {
			setTipMode("nib");
			Object.assign(state, { doc: Text.of([""]), selection: EditorSelection.single(0) });
			Object.assign(o.view, { posAtCoords: () => null, lineBlockAt: () => ({ top: 0, bottom: 24 }), scaleY: 1, defaultLineHeight: 24 });
			expect(o.inkOpening?.file).toBe(initiating);
			info.file = { path: load.path };
			if (order === "after completion") await load.finish();
			update();
			if (order === "before completion") await load.finish();
			const saved = JSON.stringify(inlineInk.strokes(load.path));
			expect(inlineInk.strokes(load.path).map(s => s.id)).toEqual(["saved"]);
			const persist = vi.spyOn(inlineInk, "persist");
			const nib = draw(false);
			const scribble = draw(true);
			expect([nib, scribble, mounted.dispatched.length, persist.mock.calls.length]).toEqual([false, false, 0, 0]);
			expect(JSON.stringify(inlineInk.strokes(load.path))).toBe(saved);
			expect(o.inkOpening?.file).toBe(initiating);
			info.file = initiating;
			update();
			await Promise.resolve();
			expect(draw(false)).toBe(true);
			expect(mounted.dispatched).toHaveLength(1);
			expect(inlineInk.strokes(load.path)).toHaveLength(2);
		} finally {
			setScribbleErase(false);
			resetTipModeForTest();
			mounted.destroy();
			inlineInk.handleDelete(load.path);
		}
	});

	it.each(["unchanged", "before completion", "after completion"])("first paint when a file at the same path is %s", async (order) => {
		const load = pendingLoad();
		const rig = makeRig(load.path);
		const o = rig.overlay as unknown as InkOverlayPlugin;
		const initiating = { path: load.path };
		const info = { file: initiating };
		Object.assign(o.view, { state: { field: () => info } });
		o.lastFile = info.file;
		o.ownsMarkdownEditorRoot = () => true;
		o.updateLineAnchors = vi.fn();
		rig.layout(SCROLLER_W, SCROLLER_H);
		rig.hostResized();
		const anchors = vi.spyOn(o, "lineAnchorInkLoaded");
		o.loadInk(load.path);
		rig.deliverPaintCallbacks();
		expect(rig.drawnSinceClear()).toBe(0);
		if (order !== "unchanged") info.file = { path: load.path };
		if (order === "after completion") await load.finish();
		o.update({ transactions: [], startState: o.view.state, state: o.view.state } as unknown as Parameters<typeof o.update>[0]);
		expect(o.lastFile).toBe(info.file);
		if (order !== "after completion") await load.finish();
		await Promise.resolve();
		rig.deliverPaintCallbacks();
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
		expect(inlineInk.strokes(load.path)).toHaveLength(1);

		if (order !== "unchanged") {
			expect(o.inkOpening?.file).toBe(initiating);
			expect([rig.drawnSinceClear(), anchors.mock.calls.length]).toEqual([0, 0]);
			const update = () => o.update({ transactions: [], startState: o.view.state, state: o.view.state } as unknown as Parameters<typeof o.update>[0]);
			update();
			await Promise.resolve();
			rig.deliverPaintCallbacks();
			expect([rig.drawnSinceClear(), anchors.mock.calls.length]).toEqual([0, 0]);
			const peer = openOverlay(load.path);
			peer.deliverPaintCallbacks();
			expect(peer.drawnSinceClear()).toBeGreaterThan(0);
			expect(rig.drawnSinceClear()).toBe(0);

			const paints = vi.spyOn(o, "repaint");
			info.file = initiating;
			update();
			update();
			await Promise.resolve();
			rig.deliverPaintCallbacks();
			rig.deliverPaintCallbacks();
			expect(paints).toHaveBeenCalledTimes(1);
			expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
		}
		expect([rig.drawnSinceClear() > 0, anchors.mock.calls.length]).toEqual([true, 1]);
	});

	it.each(["queued before", "queued after", "resize before", "resize after", "scroll before", "scroll after"])("waits for the right file through a repaint with %s completion", async route => {
		const load = pendingLoad();
		const rig = makeRig(load.path);
		const o = rig.overlay as unknown as InkOverlayPlugin;
		const first = { path: load.path };
		const info = { file: first };
		Object.assign(o.view, { state: { field: () => info } });
		delete rig.overlay.filePath;
		o.lastFile = first;
		o.ownsMarkdownEditorRoot = () => true;
		o.updateLineAnchors = vi.fn();
		rig.layout(SCROLLER_W, SCROLLER_H);
		rig.hostResized();
		const anchors = vi.spyOn(o, "lineAnchorInkLoaded");
		const update = () => o.update({ transactions: [], startState: o.view.state, state: o.view.state } as unknown as Parameters<typeof o.update>[0]);
		o.loadInk(load.path);
		rig.deliverPaintCallbacks();
		expect(rig.drawnSinceClear()).toBe(0);
		if (route.startsWith("queued")) o.scheduleRepaint();
		info.file = { path: load.path };
		if (route.endsWith("after")) await load.finish();
		update();
		if (route.endsWith("before")) await load.finish();
		await Promise.resolve();
		rig.deliverPaintCallbacks();
		if (route.startsWith("resize")) {
			rig.layout(SCROLLER_W + 10, SCROLLER_H);
			rig.hostResized();
			rig.deliverPaintCallbacks();
		}
		if (route.startsWith("scroll")) {
			for (const top of [1000, 0]) {
				o.view.scrollDOM.scrollTop = top;
				o.scheduleRepaint("scroll");
				rig.deliverPaintCallbacks();
			}
		}
		const held = [rig.drawnSinceClear(), anchors.mock.calls.length];
		const paints = vi.spyOn(o, "paintCommittedWork");
		info.file = first;
		update();
		update();
		await Promise.resolve();
		rig.deliverPaintCallbacks();
		rig.deliverPaintCallbacks();
		expect(held).toEqual([0, 0]);
		expect(rig.drawnSinceClear()).toBeGreaterThan(0);
		expect(paints).toHaveBeenCalledTimes(1);
		expect(paints.mock.calls[0]?.[2].map(s => s.id)).toEqual(["saved"]);
		expect(anchors).toHaveBeenCalledTimes(1);
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
	});

	it.each(["update", "queued paint"])("hides retained ink on a file change caught by %s until a confirmed paint", async via => {
		const load = pendingLoad();
		const rig = makeRig(load.path);
		const o = rig.overlay as unknown as InkOverlayPlugin;
		const first = { path: load.path };
		const info = { file: first };
		Object.assign(o.view, { state: { field: () => info } });
		delete rig.overlay.filePath;
		o.lastFile = first;
		o.ownsMarkdownEditorRoot = () => true;
		o.updateLineAnchors = vi.fn();
		rig.layout(SCROLLER_W, SCROLLER_H);
		rig.hostResized();
		const anchors = vi.spyOn(o, "lineAnchorInkLoaded");
		const update = () => o.update({ transactions: [], startState: o.view.state, state: o.view.state } as unknown as Parameters<typeof o.update>[0]);
		o.loadInk(load.path);
		await load.finish();
		rig.deliverPaintCallbacks();
		expect(rig.drawnSinceClear()).toBeGreaterThan(0);
		const surface = (visibility: string) => ({
			style: { visibility },
			setCssStyles(styles: Partial<CSSStyleDeclaration>) { Object.assign(this.style, styles); },
		});
		const layer = surface("");
		const clip = surface("visible");
		Object.assign(o, { inkLayer: layer, heldRasterClip: clip });
		const paints = vi.spyOn(o, "paintCommittedWork");
		if (via === "queued paint") o.scheduleRepaint();
		info.file = { path: load.path };
		if (via === "update") update();
		rig.deliverPaintCallbacks();
		expect([layer.style.visibility, clip.style.visibility]).toEqual(["hidden", "hidden"]);
		expect(paints).not.toHaveBeenCalled();
		info.file = first;
		update();
		await Promise.resolve();
		rig.deliverPaintCallbacks();
		expect(paints).toHaveBeenCalledTimes(1);
		expect([layer.style.visibility, clip.style.visibility]).toEqual(["", "visible"]);
		expect(anchors).toHaveBeenCalledTimes(1);
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
	});

	it.each(["background", "visible"])("paints the visible note with an unselected same-note tab when the %s viewer starts the read", async (owner) => {
		const load = pendingLoad();
		const background = makeRig(load.path);
		background.hostResized();
		const visible = makeRig(load.path);
		visible.layout(SCROLLER_W, SCROLLER_H);
		visible.hostResized();
		const viewers = owner === "background" ? [background, visible] : [visible, background];
		for (const viewer of viewers) (viewer.overlay.loadInk as (path: string) => void)(load.path);
		await load.finish();
		background.deliverPaintCallbacks();
		visible.deliverPaintCallbacks();
		expect(background.committedSize()).toEqual({ width: 0, height: 0 });
		expect(visible.drawnSinceClear(), "the visible viewer must paint even when a zero-size background viewer owns the read").toBeGreaterThan(0);
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
		background.layout(SCROLLER_W, SCROLLER_H);
		background.hostResized();
		expect(background.drawnSinceClear(), "fronting the background tab restores its released canvas from cached ink").toBeGreaterThan(0);
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
	});
	it("paints a second editor when the read started by another consumer completes", async () => {
		const load = pendingLoad();
		void inlineInk.ensureLoaded(load.path);
		const rig = openOverlay(load.path);
		expect(rig.drawnSinceClear()).toBe(0);
		await load.finish();
		rig.deliverPaintCallbacks();
		expect(inlineInk.strokes(load.path)).toHaveLength(1);
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
		expect(rig.drawnSinceClear(), "saved ink reached the store but the joining editor never repainted").toBeGreaterThan(0);
	});

	it("paints the replacement editor when the original reader switches files before resolution", async () => {
		const load = pendingLoad();
		const original = openOverlay(load.path);
		original.overlay.filePath = () => "another-note.md";
		const replacement = openOverlay(load.path);
		await load.finish();
		original.deliverPaintCallbacks();
		replacement.deliverPaintCallbacks();
		expect(original.drawnSinceClear()).toBe(0);
		expect(replacement.drawnSinceClear(), "the original reader left and the replacement lost the load completion").toBeGreaterThan(0);
	});

	it("paints when the editor itself starts the read", async () => {
		const load = pendingLoad();
		const rig = openOverlay(load.path);
		await load.finish();
		rig.deliverPaintCallbacks();
		expect(rig.drawnSinceClear()).toBeGreaterThan(0);
	});

	it("paints a cached note on its initial resize without another sidecar read", async () => {
		const load = pendingLoad();
		void inlineInk.ensureLoaded(load.path);
		await load.finish();
		const rig = openOverlay(load.path);
		await Promise.all(load.loaded.mock.results.map((result) => result.value));
		rig.deliverPaintCallbacks();
		expect(rig.drawnSinceClear()).toBeGreaterThan(0);
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
	});

	it("a real size change can recover the loaded ink without starting another read", async () => {
		const load = pendingLoad();
		void inlineInk.ensureLoaded(load.path);
		const rig = openOverlay(load.path);
		await load.finish();
		rig.deliverPaintCallbacks();
		const before = rig.canvas.ops.length;
		rig.hostResized();
		expect(rig.canvas.ops.length).toBe(before);
		rig.layout(SCROLLER_W + 10, SCROLLER_H);
		rig.hostResized();
		expect(rig.canvas.ops.length).toBeGreaterThan(before);
		expect(rig.drawnSinceClear()).toBeGreaterThan(0);
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
	});

	it("scrolling the band away and back can recover the loaded ink", async () => {
		const load = pendingLoad();
		void inlineInk.ensureLoaded(load.path);
		const rig = openOverlay(load.path);
		await load.finish();
		rig.deliverPaintCallbacks();
		const view = rig.overlay.view as { scrollDOM: { scrollTop: number } };
		for (const top of [1000, 0]) {
			view.scrollDOM.scrollTop = top;
			(rig.overlay.scheduleRepaint as (via: string) => void)("scroll");
			rig.deliverPaintCallbacks();
			if (top === 1000) expect(rig.drawnSinceClear()).toBe(0);
		}
		expect(rig.drawnSinceClear()).toBeGreaterThan(0);
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(1);
	});

	const scrollBandTo = (rig: Rig, top: number) => {
		(rig.overlay.view as { scrollDOM: { scrollTop: number } }).scrollDOM.scrollTop = top;
		(rig.overlay.scheduleRepaint as (via: string) => void)("scroll");
		rig.deliverPaintCallbacks();
	};
	it("a band move carries the painted pixels when the raster holds the store's strokes (control: the carry path is reached)", async () => {
		const load = pendingLoad();
		void inlineInk.ensureLoaded(load.path);
		const rig = openOverlay(load.path);
		await load.finish();
		rig.deliverPaintCallbacks();
		scrollBandTo(rig, 1000);
		expect(rig.blits(), "the band moved and slid its pixels").toBeGreaterThan(0);
	});
	it("a band move does not carry when ink reached the store after the last paint", async () => {
		const load = pendingLoad();
		void inlineInk.ensureLoaded(load.path);
		const rig = openOverlay(load.path);
		rig.deliverPaintCallbacks();
		await load.finish();
		scrollBandTo(rig, 1000);
		expect(rig.blits(), "a slide would have kept the loaded ink missing").toBe(0);
		expect(rig.band()!.top, "the band did move").toBeGreaterThan(0);
	});
	it("a partial paint does not stand in for the whole raster: ink that arrived unpainted stays owed to a band move", async () => {
		const load = pendingLoad();
		void inlineInk.ensureLoaded(load.path);
		const rig = openOverlay(load.path);
		await load.finish();
		rig.deliverPaintCallbacks();
		inlineInk.applyAdd(load.path, [stroke("late", { x: 100, y: 500 })]);
		const drawn = stroke("drawn", { x: 400, y: 50 });
		inlineInk.applyAdd(load.path, [drawn]);
		(rig.overlay.damage as { addRect(r: { x: number; y: number; width: number; height: number }): void }).addRect(drawn.bbox);
		(rig.overlay.scheduleRepaint as (via: string) => void)("partial");
		rig.deliverPaintCallbacks();
		expect(inlineInk.strokes(load.path)).toHaveLength(3);
		scrollBandTo(rig, 1000);
		expect(rig.blits(), "a slide would have kept the late stroke missing: the partial paint must not record the store's count").toBe(0);
		expect(rig.band()!.top, "the band did move").toBeGreaterThan(0);
	});
});

describe("first paint while an external reload restores session ink", () => {
	it.each(["missing", "damaged"])("paints the restored ink for a joining editor after a %s read", async (failure) => {
		const load = pendingLoad();
		void inlineInk.ensureLoaded(load.path);
		await load.finish();
		let resolve!: (result: ParseResult | null) => void;
		const read = new Promise<ParseResult | null>((done) => { resolve = done; });
		vi.mocked(load.host.loadSidecar).mockImplementation(() => read);
		const reload = inlineInk.reloadExternal(load.path);
		const rig = openOverlay(load.path);
		expect(rig.drawnSinceClear()).toBe(0);
		const data = emptyPage("page-" + nextPath);
		data.surface = "inline";
		resolve(failure === "missing" ? null : { data, recovered: false, damaged: true });
		expect(await reload, "unchanged session ink must not force every existing viewer to redraw").toBe(false);
		await Promise.all(load.loaded.mock.results.map((result) => result.value));
		rig.deliverPaintCallbacks();
		expect(inlineInk.strokes(load.path).map((s) => s.id)).toEqual(["saved"]);
		expect(rig.drawnSinceClear(), "the reload restored ink but the joining editor missed that completion").toBeGreaterThan(0);
		expect(load.host.loadSidecar).toHaveBeenCalledTimes(2);
		expect(load.host.scheduleSidecar).not.toHaveBeenCalled();
	});
});
