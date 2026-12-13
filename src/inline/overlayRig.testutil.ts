/**
 * A REAL `InkOverlay` driven through ONE REAL `repaint`, for claims that must
 * be executed rather than read as text.
 *
 * A source assertion is a spelling test: it proves a line is typed the way
 * someone typed it, never that the code does what the line was written for.
 * Claims about what one repaint does (what it draws, what it asks, what it
 * reads back) were pinned by reading `InkOverlay.ts` because nothing could
 * instantiate an overlay that far. This rig closes that gap. It was written on
 * the 1.5.0 line and ported to the 1.4.24 base as its own commit, so both lines
 * carry the same rig. It is derived from `FirstPaintSharedLoad.test.ts`'s
 * `makeRig` - the same construction through `inlineInk`, the same real
 * `loadInk`, `handleResize`, `syncBand`, `syncCamera` and drawing methods,
 * with only the file read, the editor DOM, the canvas contexts and unrelated
 * UI hooks faked - trimmed to what a repaint needs and given two hooks a test
 * can hang a scripted clock on:
 *
 *   - `onCommittedDraw` fires ONCE per repaint, on the first drawing call that
 *     lands on a committed context. Every such call is inside the bracket, so
 *     a test that advances the clock there advances it during the DRAW.
 *   - `onPostDraw` fires from the diagnostics-only work that shares the
 *     drawing branch (`countVisible`) and from the chrome after it
 *     (`redrawSelectionUI`) - both strictly AFTER the end points. A test that
 *     advances the clock by a different amount there gets a recorded `drawMs`
 *     that names which bracket ran.
 *
 * `FirstPaintSharedLoad.test.ts` is deliberately NOT edited to grow these
 * hooks: it is the release line's file, it keeps changing there, and
 * refactoring it here would buy a conflict at the next merge-up for nothing.
 *
 * Not a test file (no `.test.` in the name), so vitest does not collect it and
 * importing it cannot register another file's cases twice. Nothing that ships
 * imports this module.
 */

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

/** The scroller once Obsidian has laid the leaf out. */
const SCROLLER_W = 900;
const SCROLLER_H = 800;
/** Where the text column sits, for the origin scan. */
const COLUMN_LEFT = 60;

type Fields = Record<string, unknown>;

export interface RigHooks {
	/**
	 * Once per repaint, at the first drawing call on a committed context -
	 * i.e. inside the bracket, whichever branch is drawing.
	 */
	onCommittedDraw(): void;
	/** The diagnostics-only work and the chrome that follow the end points. */
	onPostDraw(): void;
}

export interface RepaintRig {
	/** The overlay itself, for the fields a test has to arrange. */
	overlay: Fields;
	/** Mark the whole world dirty, so the next repaint takes the full path. */
	damageAll(): void;
	/** Mark one world rect dirty, so the next repaint takes the partial path. */
	damageRect(rect: BBox): void;
	/** Move the scroller, so the next repaint's `syncBand` reports a move. */
	scrollTo(top: number): void;
	/** Run ONE real repaint; returns the drawing calls it put on the committed context. */
	repaintNow(): number;
	/** Deliver captured rAF callbacks synchronously and report their count. */
	deliverPaintCallbacks(): number;
	/** With `sized`: the overlay's canvases, each with what its context saw. */
	canvases?: SizedCanvases;
	/** With `mix`: the editor's history, the zoom and the pen. */
	mix?: MixControls;
}

/** The note text under a mix rig. */
const MIX_DOC = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of the note`).join("\n");

export interface MixControls {
	state(): EditorState;
	/** The editor's own undo and redo commands, on its own state; false when there was nothing to take. */
	undo(): boolean;
	redo(): boolean;
	/** The ink steps written into the history so far, by the gestures themselves. */
	readonly written: number;
	/** One tap of the zoom bar's + (1) or − (-1) through the product's zoom commit; false when the product refused it. */
	zoomTap(direction: 1 | -1): boolean;
	/** A pen stroke built so far, ended by the pen's own lift (endPenGesture). */
	lift(builder: StrokeBuilder): void;
	/** The rig's clock: `frame` runs the next frame (how many callbacks); `wait` lets `ms` pass with all that falls due. */
	frame(): number;
	wait(ms: number): Promise<void>;
}

/** The running mix rig's clock, read by `performance.now` once a mix rig is open. */
let clockNow: (() => number) | null = null;
let clockInstalled = false;
function installClock(): void {
	if (clockInstalled) return;
	clockInstalled = true;
	const real = performance.now.bind(performance);
	Object.defineProperty(performance, "now", { value: () => (clockNow ? clockNow() : real()), configurable: true, writable: true });
}
const FRAME_MS = 16;

/**
 * Options for a rig whose resize arm runs. Without `sized` the rig is the one the purge cells use, unchanged: its canvases
 * keep no context and its resize pass stops before the arm.
 */
export interface RigOptions {
	/** The window's device pixel ratio, so the backing scale is not 1. Default 1. */
	dpr?: number;
	/**
	 * Every canvas the overlay owns is a fake that keeps its own context, its listeners and its clones; wet, highlight wet and
	 * tail are the real renderers on them; the pinch scale is 1, so the resize pass at open runs the arm, as mount's does.
	 */
	sized?: boolean;
	/** With `sized`: an attached layer on fake canvases, its tile canvases kept in `tiles`. */
	attached?: boolean;
	/** With `sized`: the highlight pair left at 0x0, as mount leaves it for a note with no highlighter stroke. */
	highlightDeferred?: boolean;
	/** A document with the editor's real history under the overlay, the real selection, and a zoom (MixControls). */
	mix?: boolean;
}

/** One fake canvas and what its context saw. */
export interface FakeCanvas {
	readonly el: HTMLCanvasElement;
	/** Every setTransform its context took, in order. */
	readonly transforms: number[][];
	/** The horizontal scale in force at each drawing call. */
	readonly drawScales: number[];
	/** The horizontal scale in force at each clearRect: a clear in css px leans on it as a draw does. */
	readonly clearScales: number[];
	/** The source of each drawImage, in order: a copy from a kept picture, where a path draw makes none. */
	readonly images: unknown[];
	/** The colour of each fill and stroke, in order. */
	readonly styles: string[];
	/** Whether anything was drawn since the backing was last blanked (a size write or a restore). */
	readonly painted: boolean;
	/** The browser gives the backing back blank: the context at its default state, no pixels, then `contextrestored`. */
	restore(): void;
	/** How many listeners it holds for `type`. */
	listeners(type: string): number;
	/** What the backing holds now, by colour: each fill and stroke's box on the backing, less every clear since. */
	scene(): Map<string, DeviceRect[]>;
	/** Copies drawn from another picture since the backing was last blanked. */
	readonly copies: number;
}

/** A box on a backing, in its px. */
export interface DeviceRect {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/** Each fake canvas's scene, by its element, so a copy from one onto another carries what the source holds. */
const scenes = new WeakMap<object, () => ReadonlyArray<{ color: string; rects: DeviceRect[] }>>();

function meet(a: DeviceRect, b: DeviceRect): DeviceRect | null {
	const r = { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
	return r.x1 > r.x0 && r.y1 > r.y0 ? r : null;
}

/** `r` less `cut`, as up to four boxes. */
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

/** The area of `a`'s boxes, taken as one shape, that no box of `b` covers. */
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
	/** The attached layer's tile canvases, in the order it made them. */
	tiles: FakeCanvas[];
	/** Canvases made by cloning one of these (a stand-in copy, an extent raster layer). */
	clones: FakeCanvas[];
}

/**
 * A canvas whose 2d context keeps its transform as a browser does: a size write or a restore puts it back to the identity and
 * empties the save stack. Drawing calls note the scale in force; any other call is taken and does nothing.
 */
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
	// The scene: each fill and stroke's box on the backing under the transform and clip in force, cut by later clears.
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
	// A backing has no pixels past its edge: what lands there is not held.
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
		// A box of no area still marks the stroke drawn: a dot or a straight line under a pen of no width.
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
			// A copy from a fake canvas puts the source's boxes where the copy lands.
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
		// No layout in this rig: a box of no size, which the drag picture's window reads as "the canvas's own rows".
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

/** One ordinary `.cm-line`, which is what the origin scan is looking for. */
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

	// ---- the scroller, 0x0 until layout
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

	// ---- the band container: measured size is whatever `syncBand` last wrote
	const containerStyle = { left: 0, top: 0, width: 0, height: 0 };
	/** The zoom the container is shown at: its measured box over its layout box. */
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
	// Accessors, defined after `el()`: a spread would copy their values once.
	Object.defineProperties(container, {
		offsetWidth: { get: () => containerStyle.width },
		offsetHeight: { get: () => containerStyle.height },
	});

	// ---- canvases: a fresh <canvas> is 300x150 until something sizes it.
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

	// ---- the drawing record and the clock hook
	let drawOps = 0;
	let armed = false;
	/**
	 * A 2d context that counts DRAWING calls (`stroke`, `fill`, `drawImage`)
	 * and nothing else - a `clearRect` happens on an empty page too, and the
	 * vacuity check exists to tell those apart.
	 */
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

	// ---- the scheduling boundary: no frame runs on its own in this rig
	const paintCallbacks: Array<() => void> = [];
	const win = {
		devicePixelRatio: opts.dpr ?? 1,
		getComputedStyle: () => ({ fontSize: "16px", paddingTop: undefined, position: "relative" }),
		cancelAnimationFrame: () => undefined,
		// Inert: the idle index rebuild never fires here, so a paint that leaves the index dirty has it rebuilt at the next read.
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

	// ---- state, as the field initializers leave it. `Object.create` runs
	// none of them, so every field `repaint` reads is set here by hand -
	// including the four the first-paint rig never needed because it never
	// reached the diagnostics record (`lastSyncRectLeft`, `lastSyncRectTop`,
	// `repaintVia`, `rasterBacking`).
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

	// ---- mix: a document, the editor's history, the real selection and a zoom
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
			// The ink half of the overlay's own update (updateInner), copied step for step.
			if (ops.length > 1) {
				call("endLiveGestureForHistory");
				if (!ops.every((op) => call("inkOpStands", op, tr.docChanged))) return;
			}
			for (const op of ops) call("applyInkOp", op, tr.docChanged);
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
		// Field initializers the lasso, the pen's lift and the history reach.
		o.frontierCache = new FrontierCache();
		o.erased = [];
		o.erasePieces = new Set<string>();
		o.selectionDeleteKeys = new InlineSelectionDeleteKeys(() => !(o.selection as SelectionModel).isEmpty, () => call("deleteSelectedInk"));
		o.spaceIds = [];
		o.extentFrontierSeen = new Map<string, number>();
		o.shrinkStepped = new Map<string, number>();
		o.shrinksSeen = new Map<string, number>();
		// No pen tools strip.
		o.ensurePenTools = () => undefined;
		// The clock (MixControls.frame and wait).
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
		// The zoom commit's fields, as the initializers leave them, on a canvas note.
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
		// The extent raster's gate reads how long since the last scroll repaint; none yet.
		o.lastScrollAskAt = Number.NEGATIVE_INFINITY;
		o.standInRetryTimer = 0;
		// The pane: a scroll position the browser clamps to its range, and its box on the screen.
		const scroller = scrollDOM as Fields & { clientWidth: number; clientHeight: number; scrollWidth: number; scrollHeight: number; scrollLeft: number; scrollTop: number };
		let left = 0, top = 0;
		Object.defineProperties(scroller, {
			scrollLeft: { get: () => left, set: (v: number) => { left = Math.max(0, Math.min(v, scroller.scrollWidth - scroller.clientWidth)); }, configurable: true },
			scrollTop: { get: () => top, set: (v: number) => { top = Math.max(0, Math.min(v, scroller.scrollHeight - scroller.clientHeight)); }, configurable: true },
		});
		scroller.getBoundingClientRect = () => ({ left: 0, top: 0, width: SCROLLER_W, height: SCROLLER_H, right: SCROLLER_W, bottom: SCROLLER_H });
		// A box inside the scroller shows at its place in the note less the scroll, times the zoom.
		const shown = (x: number, y: number, w: number, h: number) => {
			const l = (x - scroller.scrollLeft) * visual, t = (y - scroller.scrollTop) * visual;
			return { left: l, top: t, width: w * visual, height: h * visual, right: l + w * visual, bottom: t + h * visual };
		};
		const content = view.contentDOM as Fields & { children: Fields[] };
		content.getBoundingClientRect = () => shown(COLUMN_LEFT, 0, SCROLLER_W, 0);
		content.children[0]!.getBoundingClientRect = () => shown(COLUMN_LEFT, 0, 400, 20);
		container.getBoundingClientRect = () => shown(containerStyle.left, containerStyle.top, containerStyle.width, containerStyle.height);
		Object.defineProperty(view, "documentTop", { get: () => shown(0, 0, 0, 0).top, configurable: true });
		// DOM, stood in for: the host box the zoom commit writes (applyViewportBox).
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

	// ---- sized: the canvases mount makes, in mount's order, on fakes that keep their contexts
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
		// Mount's step before its resize observers: the restore listeners, where the overlay has them.
		proto.watchBackingRestore?.call(o);
	}

	// ---- shadowed: needs an editor, the DOM or the file system; paints nothing
	o.filePath = () => path;
	o.updateHandwritingPageClass = () => undefined;
	o.updateExtent = () => undefined;
	o.repaintPath = () => undefined;
	o.refreshBoxStyle = () => undefined;
	o.inkLoadedPath = null;

	// ---- the two post-draw hooks.
	// `countVisible` calls through to the real one, so `rasterized` still
	// means what it means; `redrawSelectionUI` needs the editor DOM and is
	// replaced outright - the point here is only that it runs after the end.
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

/**
 * A mounted overlay on a note carrying `strokeCount` real strokes, with the
 * sidecar read already resolved and the load's own paint delivered. The
 * strokes sit near the top-left of the note, inside the first band.
 */
export async function openRepaintRig(
	strokeCount: number,
	hooks: RigHooks,
	opts: RigOptions = {},
	/** Which of the strokes are highlighter strokes, by index. */
	highlighter: (i: number) => boolean = () => false,
	/** Each stroke's stored colour, by index; the default pen's when not given. */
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
			// Spread down the page, so a band move of a few hundred px still
			// has ink to draw and a scrolled repaint is not silently empty.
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

/** A mix rig, and every page the store handed to the save, in order. */
export interface MixRig extends RepaintRig {
	path: string;
	canvases: SizedCanvases;
	mix: MixControls;
	saved: PageData[];
}

/** A mounted overlay with a document, its history and a zoom (`mix`), on canvases that keep their scenes, over `strokes`. */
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
