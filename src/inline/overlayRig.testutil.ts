import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import type { InlineInkHost } from "./InlineInkStore";
import { emptyPage, type ParseResult } from "../model/PageData";
import { Camera } from "../camera/Camera";
import { StrokeFrame } from "./StrokeFrame";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DamageLedger } from "../ink/DamageLedger";
import { DEFAULT_PEN } from "../ink/PenStyle";
import type { BBox, InkStroke } from "../ink/Stroke";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { TailRenderer } from "../ink/TailRenderer";
import { AttachedLayer } from "./InkOverlayAttachedLayer";
import { EditorState, Transaction, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import { SelectionModel } from "../objects/SelectionModel";
import type { StrokeBuilder } from "../ink/StrokeBuilder";
import { FrontierCache } from "./FrontierCache";
import type { PageData } from "../model/PageData";
import { MAX_PINCH_SCALE, MIN_PINCH_SCALE } from "./PinchScale";
import { nextZoomStep } from "./ZoomStep";
import { InlineSelectionDeleteKeys } from "./InlineSelectionDelete";

let nextPath = 0;

const SCROLLER_W = 900;
const SCROLLER_H = 800;
const COLUMN_LEFT = 60;

type Fields = Record<string, unknown>;

export interface RigHooks {
	onCommittedDraw(): void;
	onPostDraw(): void;
}

export interface RepaintRig {
	overlay: Fields;
	damageAll(): void;
	damageRect(rect: BBox): void;
	scrollTo(top: number): void;
	repaintNow(): number;
	deliverPaintCallbacks(): number;
	canvases?: SizedCanvases;
	mix?: MixControls;
}

const MIX_DOC = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of the note`).join("\n");

export interface MixControls {
	state(): EditorState;
	undo(): boolean;
	redo(): boolean;
	readonly written: number;
	zoomTap(direction: 1 | -1): boolean;
	lift(builder: StrokeBuilder): void;
	frame(): number;
	wait(ms: number): Promise<void>;
}

let clockNow: (() => number) | null = null;
let clockInstalled = false;
function installClock(): void {
	if (clockInstalled) return;
	clockInstalled = true;
	const real = performance.now.bind(performance);
	Object.defineProperty(performance, "now", { value: () => (clockNow ? clockNow() : real()), configurable: true, writable: true });
}
const FRAME_MS = 16;

export interface RigOptions {
	dpr?: number;
	sized?: boolean;
	attached?: boolean;
	highlightDeferred?: boolean;
	mix?: boolean;
}

export interface FakeCanvas {
	readonly el: HTMLCanvasElement;
	readonly transforms: number[][];
	readonly drawScales: number[];
	readonly clearScales: number[];
	readonly images: unknown[];
	readonly styles: string[];
	readonly painted: boolean;
	restore(): void;
	listeners(type: string): number;
	scene(): Map<string, DeviceRect[]>;
	readonly copies: number;
}

export interface DeviceRect {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

const scenes = new WeakMap<object, () => ReadonlyArray<{ color: string; rects: DeviceRect[] }>>();

function meet(a: DeviceRect, b: DeviceRect): DeviceRect | null {
	const r = { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
	return r.x1 > r.x0 && r.y1 > r.y0 ? r : null;
}

function less(r: DeviceRect, cut: DeviceRect): DeviceRect[] {
	const m = meet(r, cut);
	if (!m) return [r];
	const out: DeviceRect[] = [];
	if (m.y0 > r.y0) out.push({ x0: r.x0, y0: r.y0, x1: r.x1, y1: m.y0 });
	if (m.y1 < r.y1) out.push({ x0: r.x0, y0: m.y1, x1: r.x1, y1: r.y1 });
	if (m.x0 > r.x0) out.push({ x0: r.x0, y0: m.y0, x1: m.x0, y1: m.y1 });
	if (m.x1 < r.x1) out.push({ x0: m.x1, y0: m.y0, x1: r.x1, y1: m.y1 });
	return out;
}

export function areaOutside(a: readonly DeviceRect[], b: readonly DeviceRect[]): number {
	const kept: DeviceRect[] = [];
	for (const r of a) {
		let left = [r];
		for (const c of [...b, ...kept]) left = left.flatMap((x) => less(x, c));
		kept.push(...left);
	}
	return kept.reduce((n, r) => n + (r.x1 - r.x0) * (r.y1 - r.y0), 0);
}

export interface SizedCanvases {
	committed: FakeCanvas;
	highlight: FakeCanvas;
	highlightWet: FakeCanvas;
	wet: FakeCanvas;
	wetTile: FakeCanvas;
	tail: FakeCanvas;
	attachedPen: FakeCanvas | null;
	attachedHl: FakeCanvas | null;
	tiles: FakeCanvas[];
	clones: FakeCanvas[];
}

export function fakeCanvas(clones: FakeCanvas[], onDraw?: () => void): FakeCanvas {
	let w = 300;
	let h = 150;
	let m = [1, 0, 0, 1, 0, 0];
	let stack: Array<{ m: number[]; clip: DeviceRect | null }> = [];
	let painted = false;
	const transforms: number[][] = [];
	const drawScales: number[] = [];
	const clearScales: number[] = [];
	const images: unknown[] = [];
	const styles: string[] = [];
	const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
	let items: Array<{ color: string; rects: DeviceRect[] }> = [];
	let copies = 0;
	let pathBox: DeviceRect | null = null;
	let clip: DeviceRect | null = null;
	const onBacking = (x: number, y: number): [number, number] => [m[0]! * x + m[2]! * y + m[4]!, m[1]! * x + m[3]! * y + m[5]!];
	const boxOf = (pts: Array<[number, number]>): DeviceRect => {
		const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
		return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
	};
	const grow = (...pts: number[]): void => {
		for (let i = 0; i + 1 < pts.length; i += 2) {
			const [x, y] = onBacking(pts[i]!, pts[i + 1]!);
			pathBox = pathBox ? { x0: Math.min(pathBox.x0, x), y0: Math.min(pathBox.y0, y), x1: Math.max(pathBox.x1, x), y1: Math.max(pathBox.y1, y) } : { x0: x, y0: y, x1: x, y1: y };
		}
	};
	const rectBox = (x: number, y: number, w: number, h: number): DeviceRect => boxOf([onBacking(x, y), onBacking(x + w, y), onBacking(x, y + h), onBacking(x + w, y + h)]);
	const clipped = (r: DeviceRect | null): DeviceRect | null => {
		const on = r && meet(r, { x0: 0, y0: 0, x1: w, y1: h });
		return on && clip ? meet(on, clip) : on;
	};
	const cut = (r: DeviceRect | null): void => {
		const c = clipped(r);
		if (!c) return;
		for (const it of items) it.rects = it.rects.flatMap((x) => less(x, c));
		items = items.filter((it) => it.rects.length > 0);
	};
	const put = (color: unknown, r: DeviceRect | null): void => {
		if (props.globalCompositeOperation === "destination-out") return cut(r);
		const c = clipped(r && { ...r, x1: Math.max(r.x1, r.x0 + 1e-6), y1: Math.max(r.y1, r.y0 + 1e-6) });
		if (c) items.push({ color: String(color), rects: [c] });
	};
	const blank = (): void => {
		m = [1, 0, 0, 1, 0, 0];
		stack = [];
		painted = false;
		items = [];
		copies = 0;
		pathBox = null;
		clip = null;
	};
	const drew = (): void => {
		drawScales.push(m[0]!);
		painted = true;
		onDraw?.();
	};
	const methods: Record<string, (...a: number[]) => unknown> = {
		setTransform: (...a: number[]) => {
			m = a.slice(0, 6);
			transforms.push([...m]);
		},
		resetTransform: () => {
			m = [1, 0, 0, 1, 0, 0];
		},
		save: () => void stack.push({ m: [...m], clip }),
		restore: () => {
			const top = stack.pop();
			if (top) {
				m = top.m;
				clip = top.clip;
			}
		},
		beginPath: () => {
			pathBox = null;
		},
		moveTo: (x: number, y: number) => grow(x, y),
		lineTo: (x: number, y: number) => grow(x, y),
		quadraticCurveTo: (...a: number[]) => grow(...a),
		bezierCurveTo: (...a: number[]) => grow(...a),
		arc: (x: number, y: number, r: number) => grow(x - r, y - r, x + r, y - r, x - r, y + r, x + r, y + r),
		ellipse: (x: number, y: number, rx: number, ry: number) => {
			const r = Math.max(rx, ry);
			grow(x - r, y - r, x + r, y - r, x - r, y + r, x + r, y + r);
		},
		rect: (x: number, y: number, w: number, h: number) => grow(x, y, x + w, y, x, y + h, x + w, y + h),
		clip: () => {
			const p = pathBox ?? { x0: 0, y0: 0, x1: 0, y1: 0 };
			clip = clip ? meet(clip, p) ?? { x0: 0, y0: 0, x1: 0, y1: 0 } : p;
		},
		scale: (x: number, y: number) => {
			m = [m[0]! * x, m[1]! * x, m[2]! * y, m[3]! * y, m[4]!, m[5]!];
		},
		translate: (x: number, y: number) => {
			m = [m[0]!, m[1]!, m[2]!, m[3]!, m[4]! + m[0]! * x + m[2]! * y, m[5]! + m[1]! * x + m[3]! * y];
		},
		stroke: () => {
			styles.push(String(props.strokeStyle));
			const half = (Number(props.lineWidth) || 1) * Math.sqrt(Math.abs(m[0]! * m[3]! - m[1]! * m[2]!)) / 2;
			put(props.strokeStyle, pathBox && { x0: pathBox.x0 - half, y0: pathBox.y0 - half, x1: pathBox.x1 + half, y1: pathBox.y1 + half });
			drew();
		},
		fill: () => {
			styles.push(String(props.fillStyle));
			put(props.fillStyle, pathBox);
			drew();
		},
		fillRect: (x: number, y: number, w: number, h: number) => {
			put(props.fillStyle, rectBox(x, y, w, h));
			drew();
		},
		strokeRect: drew,
		fillText: drew,
		drawImage: (...a: number[]) => {
			images.push(a[0]);
			copies++;
			const src = scenes.get(a[0] as unknown as object);
			if (src) {
				const img = a[0] as unknown as { width: number; height: number };
				const [sx, sy, sw, sh, dx, dy, dw, dh] = a.length >= 9 ? a.slice(1, 9) : a.length >= 5 ? [0, 0, img.width, img.height, ...a.slice(1, 5)] : [0, 0, img.width, img.height, a[1]!, a[2]!, img.width, img.height];
				const fx = dw! / sw!, fy = dh! / sh!;
				for (const it of src().map((x) => ({ color: x.color, rects: [...x.rects] }))) {
					for (const r of it.rects) {
						const s = meet(r, { x0: sx!, y0: sy!, x1: sx! + sw!, y1: sy! + sh! });
						if (s) put(it.color, rectBox(dx! + (s.x0 - sx!) * fx, dy! + (s.y0 - sy!) * fy, (s.x1 - s.x0) * fx, (s.y1 - s.y0) * fy));
					}
				}
			}
			drew();
		},
		putImageData: () => {
			copies++;
			drew();
		},
		clearRect: (x: number, y: number, w: number, h: number) => {
			clearScales.push(m[0]!);
			cut(rectBox(x, y, w, h));
		},
		getImageData: () => ({ data: new Uint8ClampedArray(4) }),
		measureText: () => ({ width: 0 }),
		getContextAttributes: () => ({ desynchronized: false }),
		isContextLost: () => false,
	};
	const props: Record<string, unknown> = {};
	const el = {
		setCssStyles: () => undefined,
		remove: () => undefined,
		classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined },
		style: { removeProperty: () => undefined },
		addEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
			let set = listeners.get(type);
			if (!set) listeners.set(type, (set = new Set()));
			set.add(fn);
		},
		removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) => void listeners.get(type)?.delete(fn),
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }),
		cloneNode: () => {
			const c = fakeCanvas(clones);
			clones.push(c);
			return c.el;
		},
		getContext: () => ctx,
	} as Record<string, unknown>;
	const ctx = new Proxy(props, {
		get(target, key) {
			if (key === "canvas") return el;
			if (typeof key === "string" && key in methods) return methods[key];
			if (key in target) return target[key as string];
			return () => undefined;
		},
		set(target, key, value) {
			target[key as string] = value;
			return true;
		},
	});
	Object.defineProperties(el, {
		width: { get: () => w, set: (v: number) => { w = v; blank(); } },
		height: { get: () => h, set: (v: number) => { h = v; blank(); } },
	});
	scenes.set(el, () => items);
	return {
		el: el as unknown as HTMLCanvasElement,
		transforms,
		drawScales,
		clearScales,
		images,
		styles,
		get painted() { return painted; },
		restore() {
			blank();
			const ev = new Event("contextrestored");
			for (const fn of [...(listeners.get("contextrestored") ?? [])]) {
				if (typeof fn === "function") fn(ev);
				else fn.handleEvent(ev);
			}
		},
		listeners: (type: string) => listeners.get(type)?.size ?? 0,
		scene() {
			const out = new Map<string, DeviceRect[]>();
			for (const it of items) {
				if (it.rects.length === 0) continue;
				const list = out.get(it.color) ?? [];
				list.push(...it.rects);
				out.set(it.color, list);
			}
			return out;
		},
		get copies() { return copies; },
	};
}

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

function makeRig(path: string, hooks: RigHooks, opts: RigOptions = {}): RepaintRig {
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	const proto = InkOverlayPlugin.prototype as unknown as Record<
		string,
		(...a: unknown[]) => unknown
	>;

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
	let visual = 1;
	const container = el({
		setCssStyles: (styles: Record<string, string>) => {
			for (const key of ["left", "top", "width", "height"] as const) {
				if (styles[key] !== undefined) containerStyle[key] = Number.parseFloat(styles[key]);
			}
		},
		getBoundingClientRect: () => ({
			left: containerStyle.left,
			top: containerStyle.top,
			width: containerStyle.width * visual,
			height: containerStyle.height * visual,
			right: containerStyle.left + containerStyle.width * visual,
			bottom: containerStyle.top + containerStyle.height * visual,
		}),
	});
	Object.defineProperties(container, {
		offsetWidth: { get: () => containerStyle.width },
		offsetHeight: { get: () => containerStyle.height },
	});

	const canvas = (): Fields => {
		let w = 300;
		let h = 150;
		const c = el({ getContext: () => null });
		Object.defineProperties(c, {
			width: { get: () => w, set: (v: number) => { w = v; } },
			height: { get: () => h, set: (v: number) => { h = v; } },
		});
		return c;
	};
	const committedCanvas = canvas();
	const highlightCanvas = canvas();

	let drawOps = 0;
	let armed = false;
	const recordingCtx = (): CanvasRenderingContext2D => {
		const drew = () => {
			drawOps++;
			if (armed) {
				armed = false;
				hooks.onCommittedDraw();
			}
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
			fill: drew,
			stroke: drew,
			drawImage: drew,
			clip() {},
			save() {},
			restore() {},
			clearRect() {},
			setTransform() {},
			getImageData: () => ({ data: new Uint8ClampedArray(4) }),
			fillRect() {},
		} as unknown as CanvasRenderingContext2D;
	};

	const paintCallbacks: Array<() => void> = [];
	const win = {
		devicePixelRatio: opts.dpr ?? 1,
		getComputedStyle: () => ({ fontSize: "16px", paddingTop: undefined, position: "relative" }),
		cancelAnimationFrame: () => undefined,
		setTimeout: () => 0,
		clearTimeout: () => undefined,
		requestAnimationFrame: (fn: () => void) => {
			paintCallbacks.push(fn);
			return paintCallbacks.length;
		},
	};

	o.view = {
		dom: el({ ownerDocument: { defaultView: win }, parentElement: null }),
		scrollDOM,
		contentDOM: el({
			children: [cmLine(COLUMN_LEFT)],
			closest: () => null,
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
	o.rasterBacking = 1;
	o.lastGoodColumnLeft = null;
	o.lastSyncContentLeft = 0;
	o.lastSyncDocumentTop = 0;
	o.lastSyncRectLeft = 0;
	o.lastSyncRectTop = 0;
	o.lastSyncScrollLeft = 0;
	o.lastSyncScrollTop = 0;
	o.originLine = null;
	o.originLineObserver = null;
	o.band = null;
	o.router = null;
	o.createArm = { isArmed: false };
	o.armListeners = [];
	o.axisChecked = false;
	o.lastReach = null;
	o.resizeObserver = null;
	o.contentResizeObserver = null;
	o.committedCanvas = committedCanvas;
	o.wetCanvas = canvas();
	o.tailCanvas = canvas();
	o.highlightCanvas = highlightCanvas;
	o.highlightWetCanvas = canvas();
	o.committedCtx = recordingCtx();
	o.highlightCtx = recordingCtx();
	const layer = { applyDpr: () => undefined, clear: () => undefined, clearAll: () => undefined };
	o.wet = layer;
	o.highlightWet = layer;
	o.tail = layer;
	o.mode = "ink";
	o.builder = null;
	o.strokeIndex = new StrokeIndex();
	o.indexDirty = true;
	o.repaintQueued = false;
	o.repaintScrollOnly = false;
	o.repaintVia = "scroll";
	o.lastPaintCam = null;
	o.lastPurgeProbe = Number.NEGATIVE_INFINITY;
	o.damage = new DamageLedger();
	o.selection = { isEmpty: true };
	o.lassoActive = false;
	o.spaceLineY = null;

	let mix: MixControls | undefined;
	if (opts.mix) {
		const view = o.view as Fields;
		const call = (name: string, ...a: unknown[]): unknown => (o[name] as (...x: unknown[]) => unknown).apply(o, a);
		let state = EditorState.create({ doc: MIX_DOC, extensions: [history(), inkHistorySupport()] });
		let written = 0;
		Object.defineProperty(view, "state", { get: () => state, configurable: true });
		view.hasFocus = true;
		view.requestMeasure = (req?: { read?: () => unknown; write?: (m: unknown) => void }) => req?.write?.(req.read?.());
		view.dispatch = (input: Transaction | TransactionSpec) => {
			const tr = input instanceof Transaction ? input : state.update(input);
			state = tr.state;
			const ops = tr.effects.filter((e) => e.is(inkEffect)).map((e) => e.value);
			if (tr.annotation(inkApplied)) {
				if (ops.length > 0) written++;
				return;
			}
			const owns = Object.getOwnPropertyDescriptor(o, "ownsMarkdownEditorRoot"), unmount = Object.getOwnPropertyDescriptor(o, "unmount");
			o.ownsMarkdownEditorRoot = () => false;
			o.unmount = () => undefined;
			try {
				call("updateInner", { transactions: [tr] });
			} finally {
				if (owns) Object.defineProperty(o, "ownsMarkdownEditorRoot", owns); else delete o.ownsMarkdownEditorRoot;
				if (unmount) Object.defineProperty(o, "unmount", unmount); else delete o.unmount;
			}
		};
		const run = (cmd: StateCommand): boolean => cmd({ state, dispatch: (tr: Transaction) => (view.dispatch as (t: Transaction) => void)(tr) });
		o.selection = new SelectionModel();
		o.lassoPts = [];
		o.dragFrom = null;
		o.dragTotal = null;
		o.dragBox = null;
		o.dragIds = [];
		o.spaceSnapshot = null;
		o.pinPress = null;
		o.attachPress = null;
		o.frontierCache = new FrontierCache();
		o.erased = [];
		o.erasePieces = new Set<string>();
		o.selectionDeleteKeys = new InlineSelectionDeleteKeys(() => !(o.selection as SelectionModel).isEmpty, () => call("deleteSelectedInk"));
		o.spaceIds = [];
		o.extentFrontierSeen = new Map<string, number>();
		o.shrinkStepped = new Map<string, number>();
		o.shrinksSeen = new Map<string, number>();
		o.ensurePenTools = () => undefined;
		let now = 0, nextId = 1;
		const timers: Array<{ id: number; at: number; fn: () => void }> = [];
		const later = (fn: () => void, ms?: number): number => {
			const id = nextId++;
			timers.push({ id, at: now + Math.max(0, Number(ms) || 0), fn });
			return id;
		};
		const firstTimer = (): number => {
			let i = -1;
			for (let j = 0; j < timers.length; j++) if (i < 0 || timers[j]!.at < timers[i]!.at) i = j;
			return i;
		};
		const runFrame = (): number => {
			const run = paintCallbacks.splice(0);
			for (const fn of run) fn();
			return run.length;
		};
		Object.assign(win, {
			setTimeout: (fn: () => void, ms?: number) => later(fn, ms),
			clearTimeout: (id: number) => {
				const i = timers.findIndex((t) => t.id === id);
				if (i >= 0) timers.splice(i, 1);
			},
			MessageChannel: class {
				readonly port1 = { onmessage: null as null | ((e: { data: unknown }) => void), close: () => undefined };
				readonly port2 = { postMessage: (data: unknown) => void later(() => this.port1.onmessage?.({ data })) };
			},
		});
		installClock();
		clockNow = () => now;
		const frame = (): number => {
			const at = (Math.floor(now / FRAME_MS) + 1) * FRAME_MS;
			for (let i = firstTimer(); i >= 0 && timers[i]!.at <= at; i = firstTimer()) {
				const t = timers.splice(i, 1)[0]!;
				now = Math.max(now, t.at);
				t.fn();
			}
			now = at;
			return runFrame();
		};
		const wait = async (ms: number): Promise<void> => {
			const end = now + ms;
			for (let guard = 0; guard < 100_000; guard++) {
				await Promise.resolve();
				await Promise.resolve();
				const i = firstTimer(), timerAt = i >= 0 ? timers[i]!.at : Infinity;
				const frameAt = paintCallbacks.length > 0 ? (Math.floor(now / FRAME_MS) + 1) * FRAME_MS : Infinity;
				const next = Math.min(timerAt, frameAt);
				if (next > end) {
					now = end;
					return;
				}
				now = next;
				if (timerAt <= frameAt) timers.splice(i, 1)[0]!.fn();
				else runFrame();
			}
			throw new Error("the page never went quiet");
		};
		o.canvasMode = true;
		o.zoomFloor = MIN_PINCH_SCALE;
		o.pinchRefScale = null;
		o.pinchPreview = false;
		o.pinchHiddenCanvases = new Map();
		o.commitDepth = 0;
		o.viewportGeneration = 0;
		o.retiring = false;
		o.panAnchorHold = null;
		o.scrollExpansion = null;
		o.restingColumnMargin = null;
		o.lastScrollAskAt = Number.NEGATIVE_INFINITY;
		o.standInRetryTimer = 0;
		const scroller = scrollDOM as Fields & { clientWidth: number; clientHeight: number; scrollWidth: number; scrollHeight: number; scrollLeft: number; scrollTop: number };
		let left = 0, top = 0;
		Object.defineProperties(scroller, {
			scrollLeft: { get: () => left, set: (v: number) => { left = Math.max(0, Math.min(v, scroller.scrollWidth - scroller.clientWidth)); }, configurable: true },
			scrollTop: { get: () => top, set: (v: number) => { top = Math.max(0, Math.min(v, scroller.scrollHeight - scroller.clientHeight)); }, configurable: true },
		});
		scroller.getBoundingClientRect = () => ({ left: 0, top: 0, width: SCROLLER_W, height: SCROLLER_H, right: SCROLLER_W, bottom: SCROLLER_H });
		const shown = (x: number, y: number, w: number, h: number) => {
			const l = (x - scroller.scrollLeft) * visual, t = (y - scroller.scrollTop) * visual;
			return { left: l, top: t, width: w * visual, height: h * visual, right: l + w * visual, bottom: t + h * visual };
		};
		const content = view.contentDOM as Fields & { children: Fields[] };
		content.getBoundingClientRect = () => shown(COLUMN_LEFT, 0, SCROLLER_W, 0);
		content.children[0]!.getBoundingClientRect = () => shown(COLUMN_LEFT, 0, 400, 20);
		container.getBoundingClientRect = () => shown(containerStyle.left, containerStyle.top, containerStyle.width, containerStyle.height);
		Object.defineProperty(view, "documentTop", { get: () => shown(0, 0, 0, 0).top, configurable: true });
		const host = o.view as Fields & { dom: Fields };
		Object.assign(host.dom, { clientWidth: SCROLLER_W, clientHeight: SCROLLER_H, parentElement: el({ clientWidth: SCROLLER_W, clientHeight: SCROLLER_H }) });
		o.prepareViewportLayout = () => {
			o.viewportLayout ??= { parent: host.dom.parentElement, width: SCROLLER_W, height: SCROLLER_H, paneWidth: SCROLLER_W, paneHeight: SCROLLER_H, externalScale: 1, baseTransform: "none", baseZoom: 1, columnLocal: null, ownLines: false, column: 0, columnBox: 0, lineContent: 0, columnReserve: 0, columnAuto: null };
			return true;
		};
		o.applyViewportBox = (next: number) => {
			visual = next;
			view.scaleX = next;
			view.scaleY = next;
			scroller.clientWidth = SCROLLER_W / next;
			scroller.clientHeight = SCROLLER_H / next;
			scroller.scrollWidth = Math.max(SCROLLER_W, scroller.clientWidth);
			scroller.scrollHeight = Math.max(6000, scroller.clientHeight);
		};
		mix = {
			state: () => state,
			undo: () => run(undo),
			redo: () => run(redo),
			get written() { return written; },
			frame,
			wait,
			zoomTap(direction) {
				const zoom = (call("getNoteViewportState") as { zoom: number }).zoom;
				const next = nextZoomStep(zoom, direction, MIN_PINCH_SCALE, MAX_PINCH_SCALE);
				return next !== zoom && (call("zoomNoteBy", next / zoom) as boolean);
			},
			lift(b) {
				o.builder = b;
				o.mode = "ink";
				o.strokePenGesture = true;
				o.mouseStroke = false;
				(o.frame as StrokeFrame).begin();
				call("endPenGesture");
			},
		};
	}

	let canvases: SizedCanvases | undefined;
	if (opts.sized) {
		const clones: FakeCanvas[] = [];
		const tiles: FakeCanvas[] = [];
		const committedDraw = (): void => {
			drawOps++;
			if (armed) {
				armed = false;
				hooks.onCommittedDraw();
			}
		};
		const highlight = fakeCanvas(clones, committedDraw);
		const highlightWet = fakeCanvas(clones);
		const attachedHl = opts.attached ? fakeCanvas(clones) : null;
		const committed = fakeCanvas(clones, committedDraw);
		const attachedPen = opts.attached ? fakeCanvas(clones) : null;
		const wet = fakeCanvas(clones);
		const wetTile = fakeCanvas(clones);
		const tail = fakeCanvas(clones);
		canvases = { committed, highlight, highlightWet, wet, wetTile, tail, attachedPen, attachedHl, tiles, clones };
		o.highlightCanvas = highlight.el;
		o.highlightWetCanvas = highlightWet.el;
		o.committedCanvas = committed.el;
		o.wetCanvas = wet.el;
		o.wetTileCanvas = wetTile.el;
		o.tailCanvas = tail.el;
		o.tailWashed = false;
		if (attachedPen && attachedHl) {
			o.attachedLayer = new AttachedLayer(attachedPen.el, attachedHl.el, () => {
				const t = fakeCanvas(clones);
				tiles.push(t);
				return t.el;
			});
		}
		o.committedCtx = committed.el.getContext("2d");
		o.highlightCtx = highlight.el.getContext("2d");
		const wetRenderer = new WetInkRenderer(wet.el, false);
		wetRenderer.smooth = true;
		wetRenderer.shape = true;
		const highlightWetRenderer = new WetInkRenderer(highlightWet.el, false);
		highlightWetRenderer.smooth = true;
		o.wet = wetRenderer;
		o.highlightWet = highlightWetRenderer;
		o.activeWet = wetRenderer;
		o.tail = new TailRenderer(tail.el);
		o.highlightPairDeferred = !!opts.highlightDeferred;
		if (opts.highlightDeferred) {
			for (const c of [highlight.el, highlightWet.el]) {
				c.width = 0;
				c.height = 0;
			}
			highlightWetRenderer.noteBackingCleared();
		}
		o.highlightBlank = true;
		o.wetDeferred = false;
		o.pinchScaleNow = 1;
		proto.watchBackingRestore?.call(o);
	}

	o.filePath = () => path;
	o.lastPath = path;
	o.updateHandwritingPageClass = () => undefined;
	o.updateExtent = () => undefined;
	o.repaintPath = () => undefined;
	o.refreshBoxStyle = () => undefined;
	o.inkLoadedPath = null;

	o.countVisible = function (this: unknown, ...args: unknown[]) {
		hooks.onPostDraw();
		return proto.countVisible!.apply(this, args);
	};
	o.redrawSelectionUI = function () {
		hooks.onPostDraw();
	};

	const layout = (w: number, h: number): void => {
		scrollDOM.clientWidth = w;
		scrollDOM.clientHeight = h;
		scrollDOM.scrollWidth = w;
		scrollDOM.scrollHeight = Math.max(h, 6000);
	};
	layout(SCROLLER_W, SCROLLER_H);
	(proto.handleResize as () => void).call(o);

	return {
		overlay: o,
		damageAll: () => (o.damage as DamageLedger).addAll(),
		damageRect: (rect) => (o.damage as DamageLedger).addRect(rect),
		scrollTo: (top) => {
			scrollDOM.scrollTop = top;
		},
		repaintNow() {
			drawOps = 0;
			armed = true;
			(proto.repaint as () => void).call(o);
			return drawOps;
		},
		deliverPaintCallbacks() {
			const run = paintCallbacks.splice(0);
			for (const fn of run) fn();
			return run.length;
		},
		canvases,
		mix,
	};
}

export async function openRepaintRig(
	strokeCount: number,
	hooks: RigHooks,
	opts: RigOptions = {},
	highlighter: (i: number) => boolean = () => false,
	color?: (i: number) => string
): Promise<RepaintRig> {
	const path = "drawms-" + ++nextPath + ".md";
	const pageId = "page-" + nextPath;
	const host: InlineInkHost = {
		readPageId: () => pageId,
		claimId: async (_path, id) => ({ pageId: id }),
		loadSidecar: async (): Promise<ParseResult | null> => {
			const data = emptyPage(pageId);
			data.surface = "inline";
			data.strokes = Array.from({ length: strokeCount }, (_, i) => {
				const s = { ...stroke("s" + i, { x: 100, y: 50 + i * 300 }), ...(color ? { color: color(i) } : {}) };
				return highlighter(i) ? { ...s, tool: "highlighter" as const } : s;
			});
			return { data, recovered: false };
		},
		scheduleSidecar: () => undefined,
		notify: () => undefined,
	};
	inlineInk.attachHost(host);
	const rig = makeRig(path, hooks, opts);
	(rig.overlay.loadInk as (p: string) => void)(path);
	await inlineInk.ensureLoaded(path);
	rig.deliverPaintCallbacks();
	return rig;
}

export interface MixRig extends RepaintRig {
	path: string;
	canvases: SizedCanvases;
	mix: MixControls;
	saved: PageData[];
}

export async function openMixRig(strokes: readonly InkStroke[], dpr = 2): Promise<MixRig> {
	const path = "mix-" + ++nextPath + ".md";
	const pageId = "page-" + nextPath;
	const saved: PageData[] = [];
	const host: InlineInkHost = {
		readPageId: () => pageId,
		claimId: async (_path, id) => ({ pageId: id }),
		loadSidecar: async (): Promise<ParseResult | null> => {
			const data = emptyPage(pageId);
			data.surface = "inline";
			data.strokes = structuredClone([...strokes]);
			return { data, recovered: false };
		},
		scheduleSidecar: (_id, page) => void saved.push(structuredClone(page)),
		notify: () => undefined,
	};
	inlineInk.attachHost(host);
	const quiet = { onCommittedDraw: () => undefined, onPostDraw: () => undefined };
	const rig = makeRig(path, quiet, { sized: true, mix: true, dpr });
	(rig.overlay.loadInk as (p: string) => void)(path);
	await inlineInk.ensureLoaded(path);
	rig.deliverPaintCallbacks();
	return { ...rig, path, canvases: rig.canvases!, mix: rig.mix!, saved };
}
