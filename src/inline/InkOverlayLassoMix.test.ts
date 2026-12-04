/** Zoom, the lasso and undo mixed on one note: seeded random steps on the real overlay, every check after every step. */
import { describe, expect, it } from "vitest";
import { areaOutside, fakeCanvas, openMixRig, type DeviceRect, type MixRig } from "./overlayRig.testutil";
import { committedFloorFor, inlineInk } from "./InkOverlayRegistry";
import { drawCommitted, drawRegion } from "../ink/StrokeRenderer";
import { handlePoints, type TransformHandle } from "./LassoTransform";
import { parsePage, serializePage } from "../model/PageData";
import { computeBBox, type BBox, type InkStroke } from "../ink/Stroke";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import type { PenSample } from "../input/PointerRouter";
import type { SelectionModel } from "../objects/SelectionModel";
import { MAX_PINCH_SCALE, MIN_PINCH_SCALE } from "./PinchScale";
import { nextZoomStep } from "./ZoomStep";

declare const process: { env: Record<string, string | undefined> };

type P = { x: number; y: number };
type Corner = "nw" | "ne" | "sw" | "se";
type Drag = { k: "drag"; dx: number; dy: number };
type Pull = { k: "pull"; corner: Corner; f: number };
export type Step =
	| { k: "zoom"; z: number }
	| { k: "pen"; pts: P[] }
	| { k: "loop"; x: number; y: number; w: number; h: number }
	| Drag
	| Pull
	| { k: "turn"; deg: number }
	| { k: "undo" }
	| { k: "redo" }
	| { k: "tap"; at: P }
	// Undo taken with the pen still down, after `after` of the gesture's four moves.
	| { k: "undo mid"; of: Drag | Pull; after: number };

/** Seeds kept as their own cases. */
const REPLAY: Array<{ name: string; seed: number; steps: Step[] }> = [
	// Ink pulled past the backing's right edge.
	{ name: "seed 115: four corner pulls bigger, then a turn", seed: 115, steps: [{ k: "loop", x: 343.45, y: 371.83, w: 78.37, h: 61.33 }, { k: "pull", corner: "se", f: 2.15 }, { k: "pull", corner: "se", f: 2.01 }, { k: "pull", corner: "ne", f: 2.11 }, { k: "pull", corner: "se", f: 1.69 }, { k: "turn", deg: 94.86 }] },
];

const SEEDS = Number(process.env.MIX_SEEDS ?? 200);
const FIRST_SEED = Number(process.env.MIX_SEED_FROM ?? 1);
const STEPS = 40;
/** The zoom bar taps toward these, a tap at a time, and stops on its own step nearest each. */
const ZOOMS = [0.25, 1, 4, 8];
/** Where the ink and the gestures are, in note px: under the pane's centre, which the zoom bar holds. */
const AREA = { x: 345, y: 365, w: 90, h: 70 };
/** Device px a drawn box may stand off its stroke's box. */
const TOL = 2;
/** Device px² a cover compare may be off by. */
const COVER_EPS = 1e-6;

function rng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const round = (n: number): number => Math.round(n * 100) / 100;

function squiggle(r: () => number): P[] {
	const at = { x: AREA.x + r() * AREA.w, y: AREA.y + r() * AREA.h };
	return Array.from({ length: 3 + Math.floor(r() * 5) }, (_, i) => ({ x: round(at.x + i * (2 + r() * 4)), y: round(at.y + (r() - 0.5) * 8) }));
}

const dragStep = (r: () => number): Drag => ({ k: "drag", dx: round((r() - 0.5) * 50), dy: round((r() - 0.5) * 40) });
function pullStep(r: () => number): Pull {
	const bigger = r() < 0.5;
	return { k: "pull", corner: (["nw", "ne", "sw", "se"] as const)[Math.floor(r() * 4)]!, f: round(bigger ? 1.3 + r() * 0.9 : 0.4 + r() * 0.4) };
}

export function stepsFor(seed: number, n = STEPS): Step[] {
	const r = rng(seed);
	const kinds = ["zoom", "pen", "loop", "drag", "pull", "pull", "turn", "undo", "undo", "redo", "tap", "undo mid"] as const;
	return Array.from({ length: n }, (): Step => {
		const k = kinds[Math.floor(r() * kinds.length)]!;
		switch (k) {
			case "zoom":
				return { k, z: ZOOMS[Math.floor(r() * ZOOMS.length)]! };
			case "pen":
				return { k, pts: squiggle(r) };
			case "loop": {
				const w = round(20 + r() * 60), h = round(15 + r() * 50);
				return { k, x: round(AREA.x - 10 + r() * (AREA.w - w + 20)), y: round(AREA.y - 10 + r() * (AREA.h - h + 20)), w, h };
			}
			case "drag":
				return dragStep(r);
			case "pull":
				return pullStep(r);
			case "undo mid":
				return { k, of: r() < 0.5 ? dragStep(r) : pullStep(r), after: 1 + Math.floor(r() * 3) };
			case "turn":
				return { k, deg: round((r() < 0.5 ? -1 : 1) * (15 + r() * 120)) };
			case "tap":
				return { k, at: { x: round(AREA.x + r() * AREA.w), y: round(AREA.y + AREA.h + 20 + r() * 30) } };
			default:
				return { k };
		}
	});
}

/** A colour no other stroke has, and its stroke's index back. */
const colourOf = (i: number): string => `#a0${i.toString(16).padStart(4, "0")}`;

function seedStrokes(seed: number): InkStroke[] {
	const r = rng(seed * 7919 + 1);
	return Array.from({ length: 6 }, (_, i) => {
		const points = squiggle(r).map((p, j) => ({ ...p, pressure: 0.5, t: j * 8 }));
		return { id: `seed${i}`, tool: "pen" as const, color: colourOf(i), width: DEFAULT_PEN.baseWidth, points, bbox: computeBBox(points, DEFAULT_PEN.baseWidth), createdAt: i };
	});
}

interface Red {
	at: number;
	step: Step | null;
	check: string;
	detail: string;
}

class RedSeen extends Error {
	constructor(readonly red: Omit<Red, "at" | "step">) {
		super(`${red.check}: ${red.detail}`);
	}
}

const red = (check: string, detail: string): never => {
	throw new RedSeen({ check, detail });
};

type Store = Map<string, string>;
const storeOf = (path: string): Store => new Map(inlineInk.strokes(path).map((s) => [s.id, JSON.stringify(s)]));
const orderOf = (path: string): string => inlineInk.strokes(path).map((s) => s.id).join(",");
/** Place numbers this close count as equal; MIX_EPS=0 asks for byte for byte. */
const EPS = Number(process.env.MIX_EPS ?? 1e-9);
/** The place numbers: a point's x and y, the box, the line anchor's y. Every other number is exact. */
const GEOMETRY = /^\.(points\.\d+\.[xy]|bbox\.(x|y|width|height)|lineAnchor\.y)$/;

/** The first place two values differ, and by how much. */
function firstDiff(a: unknown, b: unknown, at = "", eps = EPS): string | null {
	if (typeof a === "number" && typeof b === "number") return a === b || (GEOMETRY.test(at) && Math.abs(a - b) <= eps) ? null : `${at} ${a} -> ${b} (by ${b - a})`;
	if (a && b && typeof a === "object" && typeof b === "object") {
		for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
			const d = firstDiff((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${at}.${key}`, eps);
			if (d) return d;
		}
		return null;
	}
	return a === b ? null : `${at} ${JSON.stringify(a)} -> ${JSON.stringify(b)}`;
}

function sameStore(a: Store, b: Store): string | null {
	for (const [id, s] of a) {
		const t = b.get(id);
		if (t === undefined) return `${id} gone`;
		const d = t === s ? null : firstDiff(JSON.parse(s), JSON.parse(t));
		if (d) return `${id} changed at${d}`;
	}
	for (const id of b.keys()) if (!a.has(id)) return `${id} gained`;
	return null;
}

function unionBox(boxes: BBox[]): BBox | null {
	if (boxes.length === 0) return null;
	const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
	const x1 = Math.max(...boxes.map((b) => b.x + b.width)), y1 = Math.max(...boxes.map((b) => b.y + b.height));
	return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
const rectsBox = (rects: DeviceRect[]): DeviceRect => ({
	x0: Math.min(...rects.map((r) => r.x0)), y0: Math.min(...rects.map((r) => r.y0)),
	x1: Math.max(...rects.map((r) => r.x1)), y1: Math.max(...rects.map((r) => r.y1)),
});

/** What the seeds did, so a green run says it reached the steps it claims. */
const counts = new Map<string, number>();
const count = (key: string): void => void counts.set(key, (counts.get(key) ?? 0) + 1);
/** Every scale a zoom step landed on. */
const zooms = new Set<number>();

/** One seed's note: the rig, the gestures as a pen makes them, and the checks. */
class Run {
	private t = 0;
	/** The store after each history step from the start; null where a gesture wrote more than one step. */
	private shadow: Array<Store | null>;
	private pos = 0;
	private colours = new Map<string, string>();
	private nextColour = 100;

	constructor(readonly rig: MixRig) {
		this.shadow = [storeOf(rig.path)];
		for (const s of inlineInk.strokes(rig.path)) this.colours.set(s.color, s.id);
	}

	get o(): Record<string, any> {
		return this.rig.overlay as Record<string, any>;
	}
	get selection(): SelectionModel {
		return this.o.selection as SelectionModel;
	}
	private sample(w: P): PenSample {
		const s = this.o.camera.worldToScreen(w.x, w.y) as P;
		return { x: s.x, y: s.y, pressure: 0.5, timestamp: ++this.t * 8, tiltX: 0, tiltY: 0 };
	}
	/** The frames a pen move is followed by, on the rig's clock. */
	settle(): void {
		for (let i = 0; i < 20 && this.rig.mix.frame() > 0; i++);
	}
	/** A lasso contact: down at `from`, through `path` a frame apart, up; undo before move `undoAt`. True when that undo took a step. */
	private gesture(from: P, path: P[], undoAt = -1): boolean {
		this.o.mode = "lasso";
		this.o.lassoDown(this.sample(from), "pen");
		for (let i = 0; i < path.length; i++) {
			if (i === undoAt && this.rig.mix.undo()) return true;
			this.o.lassoMove([this.sample(path[i]!)], false);
			this.settle();
		}
		this.o.mode = "ink";
		this.o.lassoUp(false);
		return false;
	}
	private dragPath(box: BBox, step: Drag): [P, P[]] {
		const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		return [c, [1, 2, 3, 4].map((i) => ({ x: c.x + (step.dx * i) / 4, y: c.y + (step.dy * i) / 4 }))];
	}
	private pullPath(box: BBox, step: Pull): [P, P[]] {
		const h = this.handles(box);
		const opposite = { nw: "se", ne: "sw", sw: "ne", se: "nw" } as const;
		const at = h[step.corner], pivot = h[opposite[step.corner]];
		const to = (k: number): P => ({ x: pivot.x + (at.x - pivot.x) * k, y: pivot.y + (at.y - pivot.y) * k });
		return [at, [1, 2, 3, 4].map((i) => to(1 + ((step.f - 1) * i) / 4))];
	}
	/** The user's pause: `ms` pass on the rig's clock, with every frame, timer and task due in it. */
	private async drain(ms: number): Promise<void> {
		await this.rig.mix.wait(ms);
	}
	private box(): BBox | null {
		return this.selection.isEmpty ? null : (this.o.selectionBounds() as BBox | null);
	}
	/** The pen layer a whole repaint draws now: the store on a fresh fake at the layer's backing, camera and floor. */
	wholePaint(): Map<string, DeviceRect[]> {
		const o = this.o, el = this.rig.canvases.committed.el, ref = fakeCanvas([]);
		ref.el.width = el.width;
		ref.el.height = el.height;
		const ctx = ref.el.getContext("2d")!;
		ctx.setTransform(o.committedBacking, 0, 0, o.committedBacking, 0, 0);
		const strokes = o.committedStrokes(o.freeStrokes(this.rig.path)) as InkStroke[];
		drawCommitted(ctx, o.camera.snapshot, strokes, o.cssWidth, o.cssHeight, true, "pen", false, committedFloorFor(o.committedBacking, o.dpr));
		return ref.scene();
	}
	private handles(box: BBox): Record<TransformHandle, P> {
		return handlePoints(box, this.o.camera.snapshot.zoom, this.o.cssScale);
	}

	/** Run one step; true when it was an undo with the pen down that took a step. */
	async apply(step: Step): Promise<boolean> {
		const box = this.box();
		switch (step.k) {
			case "zoom": {
				// The bar's + or −, a tap at a time, while the next tap brings the note nearer `z`.
				const far = (at: number): number => Math.abs(Math.log(at / step.z));
				for (let taps = 0; taps < 40; taps++) {
					const at = this.o.pinchScaleNow as number, dir = step.z > at ? 1 : -1;
					if (far(nextZoomStep(at, dir, MIN_PINCH_SCALE, MAX_PINCH_SCALE)) >= far(at)) break;
					if (!this.rig.mix.zoomTap(dir)) {
						count("zoom tap refused");
						break;
					}
					// The next tap a quick hand makes.
					await this.drain(200);
				}
				return false;
			}
			case "undo mid": {
				if (!box) return false;
				const [from, path] = step.of.k === "drag" ? this.dragPath(box, step.of) : this.pullPath(box, step.of);
				return this.gesture(from, path, step.after);
			}
			case "pen": {
				const b = new StrokeBuilder("pen", colourOf(this.nextColour++), DEFAULT_PEN.baseWidth);
				b.start(0);
				step.pts.forEach((p, i) => b.add(p.x, p.y, 0.5, i * 8));
				this.rig.mix.lift(b);
				return false;
			}
			case "loop": {
				const { x, y, w, h } = step;
				const ring: P[] = [];
				for (let i = 0; i <= 4; i++) ring.push({ x: x + (w * i) / 4, y });
				for (let i = 1; i <= 4; i++) ring.push({ x: x + w, y: y + (h * i) / 4 });
				for (let i = 1; i <= 4; i++) ring.push({ x: x + w - (w * i) / 4, y: y + h });
				for (let i = 1; i <= 4; i++) ring.push({ x, y: y + h - (h * i) / 4 });
				return this.gesture(ring[0]!, ring.slice(1));
			}
			case "drag":
				return !!box && this.gesture(...this.dragPath(box, step));
			case "pull":
				return !!box && this.gesture(...this.pullPath(box, step));
			case "turn": {
				if (!box) return false;
				const knob = this.handles(box).rotate;
				const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
				const turn = (deg: number): P => {
					const a = (deg * Math.PI) / 180, dx = knob.x - c.x, dy = knob.y - c.y;
					return { x: c.x + dx * Math.cos(a) - dy * Math.sin(a), y: c.y + dx * Math.sin(a) + dy * Math.cos(a) };
				};
				return this.gesture(knob, [1, 2, 3, 4].map((i) => turn((step.deg * i) / 4)));
			}
			case "undo":
				this.rig.mix.undo();
				return false;
			case "redo":
				this.rig.mix.redo();
				return false;
			case "tap": {
				const at = box ? { x: box.x + box.width + 25, y: box.y + box.height + 25 } : step.at;
				return this.gesture(at, []);
			}
		}
	}

	/** One step and every check after it. */
	async step(step: Step): Promise<void> {
		const path = this.rig.path;
		const before = storeOf(path), held = [...this.selection.strokeIds], written = this.rig.mix.written;
		const undoneMid = await this.apply(step);
		await this.drain(1000);
		const after = storeOf(path), wrote = this.rig.mix.written - written;
		const changed = sameStore(before, after) !== null;
		// An undo with the pen down that took a step is an undo; one that found nothing let the gesture run to its lift.
		const kind = step.k === "undo mid" ? (undoneMid ? "undo" : step.of.k) : step.k;
		count(`${step.k}${step.k === "undo mid" ? ` ${step.of.k}${undoneMid ? " undid" : " lifted"}` : ""}${held.length ? " held" : ""}${changed ? " changed" : ""}`);
		count(`selection after ${step.k}${held.length ? " held" : ""}: ${this.selection.isEmpty ? "none" : "some"}`);
		if (step.k === "zoom") {
			const z = this.o.pinchScaleNow as number;
			zooms.add(z);
			count(`zoom at ${z}, css ${this.o.cssScale}, backing ${this.o.committedBacking}`);
		}

		// a and b: ids come and go only by a write, its undo or its redo; ink outside the selection stays byte-equal.
		if (kind === "undo" || kind === "redo") {
			if (wrote > 0) red("a", `${step.k} wrote ${wrote} history steps`);
			const to = kind === "undo" ? this.pos - 1 : this.pos + 1;
			if (to < 0 || to >= this.shadow.length) {
				const diff = sameStore(before, after);
				if (diff) red("a", `${step.k} with nothing to take changed the store: ${diff}`);
			} else {
				this.pos = to;
				const want = this.shadow[to];
				const diff = want ? sameStore(want, after) : null;
				if (diff) red("a", `${step.k} did not give the store of history step ${to}: ${diff}`);
			}
		} else if (wrote > 0) {
			if (kind === "pen") {
				const gained = [...after.keys()].filter((id) => !before.has(id));
				if (gained.length !== 1 || after.size !== before.size + 1) red("a", `a pen stroke gained ${gained.length} ids, ${after.size - before.size} in all`);
				const diff = sameStore(before, new Map([...after].filter(([id]) => before.has(id))));
				if (diff) red("b", `a pen stroke changed other ink: ${diff}`);
				this.colours.set(JSON.parse(after.get(gained[0]!)!).color, gained[0]!);
			} else {
				const outside = (s: Store) => new Map([...s].filter(([id]) => !held.includes(id)));
				const diff = sameStore(outside(before), outside(after));
				if (diff) red("b", `a ${step.k} of [${held.join(",")}] changed ink outside it: ${diff}`);
				if (after.size !== before.size) red("a", `a ${step.k} changed the stroke count ${before.size} -> ${after.size}`);
			}
			this.shadow = this.shadow.slice(0, this.pos + 1);
			for (let i = 1; i < wrote; i++) this.shadow.push(null);
			this.shadow.push(after);
			this.pos = this.shadow.length - 1;
		} else {
			const diff = sameStore(before, after);
			if (diff) red("a", `a ${step.k} wrote no history step and changed the store: ${diff}`);
		}

		this.checkSaved("after the step");
		this.checkPaint("after the step");
		await this.checkHistory(after);
	}

	/** d: the last page handed to the save, written and read back, holds the store's strokes. */
	checkSaved(when: string): void {
		const page = this.rig.saved.at(-1);
		if (!page) {
			if (sameStore(this.shadow[0]!, storeOf(this.rig.path))) red("d", `${when}: the store changed and nothing was saved`);
			return;
		}
		// Both sides through the same write and read.
		const back = parsePage(serializePage(page), page.pageId).data.strokes;
		const store = parsePage(serializePage({ ...page, strokes: [...inlineInk.strokes(this.rig.path)] }), page.pageId).data.strokes;
		if (back.map((s) => s.id).join(",") !== store.map((s) => s.id).join(",")) red("d", `${when}: the saved file holds [${back.map((s) => s.id).join(",")}], the store [${store.map((s) => s.id).join(",")}]`);
		back.forEach((s, i) => {
			if (JSON.stringify(s) !== JSON.stringify(store[i])) red("d", `${when}: the saved ${s.id} is not the store's`);
		});
	}

	/** e: the pen layer holds the store's strokes where they are, none more, none missing; the box is the selection's. */
	checkPaint(when: string): void {
		const o = this.o, committed = this.rig.canvases.committed;
		const scene = committed.scene();
		const store = inlineInk.strokes(this.rig.path);
		const cam = o.camera.snapshot as { x: number; y: number; zoom: number };
		// Device px per layout px: the backing the product picked at this zoom.
		const k = o.committedBacking as number;
		const W = committed.el.width, H = committed.el.height;
		const want = new Map<string, DeviceRect>();
		for (const s of store) {
			const b = o.lineAnchors.shownOne(s)?.bbox ?? s.bbox;
			const r = { x0: (b.x - cam.x) * cam.zoom * k, y0: (b.y - cam.y) * cam.zoom * k, x1: (b.x + b.width - cam.x) * cam.zoom * k, y1: (b.y + b.height - cam.y) * cam.zoom * k };
			want.set(s.color, r);
		}
		for (const [colour, rects] of scene) {
			const id = this.colours.get(colour);
			if (!id) continue;
			const w = want.get(colour);
			if (!w) red("e", `${when}: the pen layer still shows ${id}, which the store does not hold`);
			const got = rectsBox(rects);
			if (got.x0 < w!.x0 - TOL || got.y0 < w!.y0 - TOL || got.x1 > w!.x1 + TOL || got.y1 > w!.y1 + TOL) {
				const s = store.find((x) => x.color === colour)!, shown = o.lineAnchors.shownOne(s) ?? s;
				const fresh = computeBBox(shown.points, shown.width);
				const dev = (n: number, c: number) => Math.round((n - c) * cam.zoom * k);
				const box = (r: DeviceRect) => `[${Math.round(r.x0)},${Math.round(r.y0)} ${Math.round(r.x1)},${Math.round(r.y1)}]`;
				red("e", `${when}: ${id} shows at ${box(got)} off its place ${box(w!)} (zoom ${o.cssScale}, backing ${W}x${H}, k ${k}, copies ${committed.copies}); ` +
					`its points' own box ${box({ x0: dev(fresh.x, cam.x), y0: dev(fresh.y, cam.y), x1: dev(fresh.x + fresh.width, cam.x), y1: dev(fresh.y + fresh.height, cam.y) })}; ` +
					`${rects.length} pieces: ${rects.slice(0, 8).map(box).join(" ")}`);
			}
		}
		for (const s of store) {
			const w = want.get(s.color)!;
			const inView = w.x0 >= TOL && w.y0 >= TOL && w.x1 <= W - TOL && w.y1 <= H - TOL;
			if (inView && !scene.has(s.color)) red("e", `${when}: ${s.id} is in the store and in view but not drawn (zoom ${o.cssScale})`);
			count(inView ? "paint: stroke in view, drawn" : "paint: stroke past the view edge, not asked");
		}
		// Each stroke's pieces cover what a whole repaint draws for it, and no more, within TOL both ways.
		const whole = this.wholePaint(), near = (rs: DeviceRect[]) => rs.map((r) => ({ x0: r.x0 - TOL, y0: r.y0 - TOL, x1: r.x1 + TOL, y1: r.y1 + TOL }));
		for (const s of store) {
			const full = whole.get(s.color) ?? [], got = scene.get(s.color) ?? [];
			const missing = areaOutside(full, near(got)), extra = areaOutside(got, near(full));
			if (missing > COVER_EPS) red("e", `${when}: ${s.id} is drawn only in part: ${Math.round(missing)} of the ${Math.round(areaOutside(full, []))} device px² a whole repaint draws are missing (zoom ${o.cssScale}, copies ${committed.copies})`);
			if (extra > COVER_EPS) red("e", `${when}: ${s.id} shows ${Math.round(extra)} device px² past what a whole repaint draws (zoom ${o.cssScale}, copies ${committed.copies})`);
			if (full.length > 0) count("paint: stroke covered");
		}
		// The layers over and under the pen layer hold nothing once the page settles.
		const c = this.rig.canvases;
		const others: Array<[string, { scene(): Map<string, DeviceRect[]> } | null]> = [["wet", c.wet], ["wet tile", c.wetTile], ["tail", c.tail], ["highlight", c.highlight], ["highlight wet", c.highlightWet], ["attached pen", c.attachedPen], ["attached highlight", c.attachedHl], ...c.tiles.map((t, i): [string, typeof t] => [`tile ${i}`, t])];
		for (const [name, layer] of others) {
			const held = layer?.scene();
			if (held && held.size > 0) red("e", `${when}: the ${name} layer still holds ${[...held.keys()].map((k) => this.colours.get(k) ?? k).join(", ")}`);
		}
		const frame = o.selectionFrame() as { box: BBox } | null;
		const sel = this.selection.isEmpty ? null : unionBox(store.filter((s) => this.selection.hasStroke(s.id)).map((s) => o.lineAnchors.shownOne(s)?.bbox ?? s.bbox));
		if (JSON.stringify(frame?.box ?? null) !== JSON.stringify(sel)) red("e", `${when}: the box is ${JSON.stringify(frame?.box ?? null)}, the selection's bounds ${JSON.stringify(sel)}`);
	}

	/** c: undo to the start gives the start store byte for byte; redo gives it back. */
	async checkHistory(now: Store): Promise<void> {
		const path = this.rig.path, order = orderOf(path), held = [...this.selection.strokeIds];
		let undos = 0;
		while (this.rig.mix.undo()) if (++undos > 500) red("c", "undo never ran out");
		await this.drain(1000);
		if (undos !== this.pos) red("c", `undo to the start took ${undos} steps; the gestures wrote ${this.pos} still standing`);
		const start = sameStore(this.shadow[0]!, storeOf(path));
		if (start) red("c", `undo to the start (${undos} steps) is not the start store: ${start}`);
		this.checkSaved("at the start");
		// Redo as many as were undone: the steps the user had undone before the walk stay undone.
		for (let i = 0; i < undos; i++) if (!this.rig.mix.redo()) red("c", `redo ${i + 1} of ${undos} found nothing to take`);
		await this.drain(1000);
		const back = sameStore(now, storeOf(path));
		if (back) red("c", `redo of the ${undos} steps undone is not the store it left: ${back}`);
		if (orderOf(path) !== order) red("c", `redo of the ${undos} steps undone gives the strokes in another order`);
		this.checkSaved("after the redo");
		this.checkPaint("after the redo");
		// The selection goes back to what the user held.
		const live = held.filter((id) => inlineInk.strokes(path).some((s) => s.id === id));
		if (live.length !== held.length || this.selection.size !== held.length) this.selection.selectExactly(live);
	}
}

async function play(steps: Step[], seed: number): Promise<Red | null> {
	const rig = await openMixRig(seedStrokes(seed));
	const run = new Run(rig);
	run.settle();
	for (let i = 0; i < steps.length; i++) {
		try {
			await run.step(steps[i]!);
		} catch (e) {
			if (e instanceof RedSeen) return { at: i, step: steps[i]!, ...e.red };
			return { at: i, step: steps[i]!, check: "throw", detail: e instanceof Error ? `${e.message}\n${e.stack?.split("\n").slice(1, 6).join("\n")}` : String(e) };
		}
	}
	return null;
}

/** The fewest steps that stay red with the same check, cutting one step at a time. */
async function shortest(steps: Step[], seed: number, first: Red): Promise<{ steps: Step[]; red: Red }> {
	let best = steps.slice(0, first.at + 1), last = first;
	for (let i = best.length - 2; i >= 0; i--) {
		const tryIt = [...best.slice(0, i), ...best.slice(i + 1)];
		const r = await play(tryIt, seed);
		if (r && r.check === first.check) {
			best = tryIt.slice(0, r.at + 1);
			last = r;
			i = Math.min(i, best.length - 1);
		}
	}
	return { steps: best, red: last };
}

describe("zoom, lasso and undo mixed on one note", () => {
	it(`${SEEDS} seeds of ${STEPS} steps hold every check after every step`, async () => {
		const t0 = Date.now();
		for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
			const steps = stepsFor(seed);
			const r = await play(steps, seed);
			if (!r) continue;
			const cut = await shortest(steps, seed, r);
			const print = JSON.stringify({ name: `seed ${seed}`, seed, steps: cut.steps });
			console.log(`RED seed ${seed} step ${r.at} ${r.check}: ${r.detail}\nSHORTEST ${cut.steps.length} steps, red at ${cut.red.check}: ${cut.red.detail}\nREPLAY ${print}`);
			expect.fail(`seed ${seed}: ${r.check} at step ${r.at} (${JSON.stringify(r.step)}): ${r.detail}\nshortest: ${print}`);
		}
		console.log(`GREEN ${SEEDS} seeds from ${FIRST_SEED}, ${STEPS} steps each, ${Date.now() - t0} ms, eps ${EPS}`);
		console.log([...counts].sort().map(([k, n]) => `COUNT ${k}: ${n}`).join("\n"));
		// Each gesture kind changed the store, a pen-down undo both undid and found nothing, the bar reached each zoom's step.
		for (const k of ["pen", "drag", "pull", "turn", "undo", "redo", "undo mid drag undid", "undo mid pull undid", "undo mid drag lifted", "undo mid pull lifted"]) {
			expect([...counts.keys()].some((key) => key.startsWith(k + " ") && key.endsWith(" changed")), `${k} changed the store`).toBe(true);
		}
		for (const z of ZOOMS) expect([...zooms].some((at) => Math.abs(Math.log(at / z)) < Math.log(1.25) / 2), `the bar reached ${z}`).toBe(true);
	}, 3_600_000);

	it("the store compare lets only a place number stand off, and only by the eps", () => {
		const s = { id: "a", width: 2, color: "#a00000", points: [{ x: 1, y: 1, pressure: 0.5, t: 0 }], bbox: { x: 0, y: 0, width: 2, height: 2 }, lineAnchor: { y: 3, top: 4, line: 1 } };
		const off = (by: number, edit: (c: typeof s, by: number) => void): string | null => {
			const c = structuredClone(s);
			edit(c, by);
			return firstDiff(s, c, "", 1e-9);
		};
		const places: Array<(c: typeof s, by: number) => void> = [(c, by) => (c.points[0]!.x += by), (c, by) => (c.points[0]!.y += by), (c, by) => (c.bbox.x += by), (c, by) => (c.bbox.height += by), (c, by) => (c.lineAnchor.y += by)];
		for (const edit of places) {
			expect(off(1e-12, edit)).toBeNull();
			expect(off(1e-6, edit)).not.toBeNull();
		}
		for (const edit of [(c: typeof s, by: number) => (c.width += by), (c: typeof s, by: number) => (c.points[0]!.pressure += by), (c: typeof s, by: number) => (c.points[0]!.t += by), (c: typeof s, by: number) => (c.lineAnchor.top += by)]) {
			expect(off(1e-12, edit)).not.toBeNull();
		}
	});

	describe("the paint check sees what the pen layer holds", () => {
		// The store changed behind the overlay's back; the layer still shows what it last drew.
		const opened = async () => {
			const run = new Run(await openMixRig(seedStrokes(1)));
			run.settle();
			run.checkPaint("at open");
			return { run, rec: inlineInk.record(run.rig.path) as { strokes: InkStroke[] } };
		};
		it("a stroke the store let go of that the layer still shows", async () => {
			const { run, rec } = await opened();
			rec.strokes = rec.strokes.filter((s) => s.id !== "seed0");
			expect(() => run.checkPaint("held back")).toThrow(/still shows seed0/);
		});
		it("a stroke in the store and in view that the layer does not show", async () => {
			const { run, rec } = await opened();
			rec.strokes = [...rec.strokes, { ...rec.strokes[0]!, id: "unseen", color: colourOf(999) }];
			expect(() => run.checkPaint("held back")).toThrow(/unseen is in the store and in view but not drawn/);
		});
		it("a stroke the layer shows off its place", async () => {
			const { run, rec } = await opened();
			const s = rec.strokes[1]!, points = s.points.map((p) => ({ ...p, x: p.x + 30 }));
			rec.strokes = rec.strokes.map((x) => (x === s ? { ...s, points, bbox: computeBBox(points, s.width) } : x));
			expect(() => run.checkPaint("held back")).toThrow(/seed1 shows at .* off its place/);
		});
		it("a stroke the layer shows only in part", async () => {
			const { run } = await opened();
			const o = run.o, strokes = inlineInk.strokes(run.rig.path), b = strokes[0]!.bbox;
			const floor = committedFloorFor(o.committedBacking, o.dpr);
			drawRegion(o.committedCtx, o.camera.snapshot, strokes.filter((s) => s.id !== "seed0"), { ...b, width: b.width / 2 }, true, "pen", floor);
			expect(() => run.checkPaint("half lost")).toThrow(/seed0 is drawn only in part/);
		});
		it("ink left on the wet layer", async () => {
			const { run } = await opened();
			const ctx = run.rig.canvases.wet.el.getContext("2d")!;
			ctx.fillStyle = colourOf(0);
			ctx.fillRect(10, 10, 20, 20);
			expect(() => run.checkPaint("left wet")).toThrow(/the wet layer still holds seed0/);
		});
	});

	for (const { name, steps, seed } of REPLAY as Array<{ name: string; steps: Step[]; seed?: number }>) {
		it(`replay: ${name}`, async () => {
			const r = await play(steps, seed ?? 1);
			expect(r, r ? `${r.check} at step ${r.at}: ${r.detail}` : "").toBeNull();
		});
	}
});
