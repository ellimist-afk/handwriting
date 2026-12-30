import type { CameraState } from "../camera/coordinates";
import { splitStrokeByCircle, strokesHitByCircle } from "../ink/Eraser";
import { presentLagMs } from "../ink/LatencyEstimate";
import { HIGHLIGHTER_ALPHA, type PenStyle } from "../ink/PenStyle";
import { adaptiveCaps, buildTail, EINK_CAPS } from "../ink/Prediction";
import { type InkPoint, type InkStroke, type InkTool, newStrokeId } from "../ink/Stroke";
import { coarseGridFor, StrokeBuilder } from "../ink/StrokeBuilder";
import type { PressureProfile } from "../ink/StrokeWidth";
import { InkFeedArbiter } from "../inline/InkFeed";
import { penCursorLayout } from "../inline/PenCursor";
import { predictionEinkOn, predictionEnabled } from "../inline/StrokePrediction";
import { type PenContactIntent, penContactIntent, type TipMode, tipMode } from "../inline/TipMode";
import { type PenSample, silentLift } from "../input/PointerRouter";
import { type BandFit, type BoardRect, bandDiscScreen, bandDrawFrame } from "./BoardBandFit";
import { recordCut, stepOnto } from "./BoardInkHistory";
import type { BoardInkSink } from "./BoardPenRouter";
import { sameBoardStroke } from "./BoardStore";

export interface BoardWet {
	shape: boolean;
	applyDpr(sx: number, sy?: number): void;
	beginStroke(first: InkPoint, style?: PenStyle, flat?: boolean, pressureProfile?: PressureProfile): void;
	appendPoint(cam: CameraState, style: PenStyle, point: InkPoint): void;
	clear(cssWidth: number, cssHeight: number): void;
	clearStroke(cssWidth: number, cssHeight: number): void;
	contactHalfWidth(style: PenStyle, pressure: number): number;
	liveWidthPx(cam: CameraState, style: PenStyle, pressure: number): number;
	head(): { from: { x: number; y: number }; to: { x: number; y: number }; pressure: number } | undefined;
	liveHalfWidth(style: PenStyle, pressure: number): number;
	setDiscScreen(screen: { backing: number; dpr: number } | null): void;
	stripEnd?(): Readonly<{ x: number; y: number; hw: number }> | undefined;
}

export interface BoardHead {
	applyDpr(sx: number, sy?: number): void;
	clear(cssWidth?: number, cssHeight?: number): void;
	clearAll(cssWidth: number, cssHeight: number): void;
	drawHead(cam: CameraState, style: PenStyle, from: { x: number; y: number }, to: { x: number; y: number }, pressure: number, hwWorld?: number): void;
	draw(fromX: number, fromY: number, points: readonly PenSample[], color: string, lineWidthPx: number): void;
	setDiscScreen(screen: { backing: number; dpr: number } | null): void;
	cutDisc?(cam: CameraState, end: Readonly<{ x: number; y: number; hw: number }>, run?: Readonly<{ from: { x: number; y: number }; to: { x: number; y: number } }>): void;
}

const nothing = (): undefined => undefined;

export const noWet = (): BoardWet => ({
	shape: false, applyDpr: nothing, beginStroke: nothing, appendPoint: nothing, clear: nothing, clearStroke: nothing, head: nothing, setDiscScreen: nothing,
	contactHalfWidth: (style) => style.baseWidth / 2, liveHalfWidth: (style) => style.baseWidth / 2, liveWidthPx: (cam, style) => style.baseWidth * cam.zoom,
});
export const noHead = (): BoardHead => ({ applyDpr: nothing, clear: nothing, clearAll: nothing, drawHead: nothing, draw: nothing, setDiscScreen: nothing });

export interface BoardNib {
	tool: InkTool;
	color: string;
	width: number;
}

export interface BoardRing {
	x: number;
	y: number;
	r: number;
	hover: "pen" | "mouse" | null;
	tip: TipMode;
	look?: { cls: string; color: string; opacity: string };
}

export type BoardPointer = "hidden" | "plain" | "own";

const LASSO_CLASS = "handwriting-pen-cursor handwriting-pen-hover-lasso";
const LASSO_R = 9;

export interface BoardInkPathHost {
	eraserRing?(ring: BoardRing | null): void;
	hoverRing?(): boolean;
	pointer?(to: BoardPointer): void;
	began?(): void;
	cuts?(): Map<string, readonly InkStroke[]> | undefined;
	toBoard(clientX: number, clientY: number): { x: number; y: number } | null;
	scale(): number;
	dpr(): number;
	wetFit(): { region: BoardRect; fit: BandFit } | null;
	wet(tool: InkTool): BoardWet;
	head(tool: InkTool): BoardHead;
	nib(): BoardNib;
	style(nib: BoardNib): PenStyle;
	strokes(): readonly InkStroke[];
	stored?: (s: InkStroke) => InkStroke;
	save(after: readonly InkStroke[], removed: readonly string[]): void;
	record(before: readonly InkStroke[], after: readonly InkStroke[]): void;
	redraw(after: readonly InkStroke[]): void;
	live(after: readonly InkStroke[]): void;
	eraserRadiusPx(): number;
	eraseWholeStrokes(): boolean;
}

interface Ink {
	kind: "ink";
	pointerId: number;
	builder: StrokeBuilder;
	fromMouse: boolean;
	wet: BoardWet;
	head: BoardHead;
	dot: boolean;
	first: InkPoint;
	dotHw: number;
	real: PenSample[];
	tail: boolean;
	washed: boolean;
	style: PenStyle;
	cam: CameraState;
	w: number;
	h: number;
}

type Live = Ink | { kind: "erase"; pointerId: number; before: readonly InkStroke[]; current: InkStroke[]; sources: Map<string, string> };

const TAIL_SAMPLES = 12;

export function boardContactIntent(e: PointerEvent, barrel: boolean): PenContactIntent {
	return penContactIntent((e.buttons ?? 0) | (barrel ? 2 : 0), e.button ?? -1, tipMode());
}

export class BoardInkPath implements BoardInkSink {
	private live: Live | null = null;
	private lassoId: number | null = null;
	private readonly gate = new InkFeedArbiter();

	constructor(private readonly host: BoardInkPathHost) {}

	get active(): "ink" | "erase" | null {
		return this.live?.kind ?? null;
	}

	down(e: PointerEvent, barrel: boolean): void {
		if (this.live) this.cancel();
		if (e.pointerType === "pen") this.penPointer();
		this.gate.strokeStart(e.timeStamp);
		const intent = boardContactIntent(e, barrel);
		if (intent === "erase") {
			const before = this.host.strokes();
			this.live = { kind: "erase", pointerId: e.pointerId, before, current: [...before], sources: new Map() };
			this.showEraserCursor(e);
			this.eraseAt(e);
			return;
		}
		this.hideEraserCursor();
		this.lassoId = intent === "lasso" && e.pointerType === "pen" ? e.pointerId : null;
		if (this.lassoId !== null) this.showPenMark(e, null);
		if (intent !== "ink") return;
		const band = this.host.wetFit();
		const p = this.host.toBoard(e.clientX, e.clientY);
		if (!band || !p) return;
		const { region, fit } = band;
		if (!(region.x1 - region.x0 > 0) || !(region.y1 - region.y0 > 0)) return;
		const nib = this.host.nib();
		const style = this.host.style(nib);
		const fromMouse = e.pointerType === "mouse";
		const wet = this.host.wet(nib.tool);
		const frame = bandDrawFrame(region, fit);
		const { kx, ky, x: ox, y: oy, w, h } = frame;
		const dpr = this.host.dpr();
		wet.applyDpr(kx, ky);
		wet.clear(w, h);
		wet.shape = !fromMouse;
		const screen = bandDiscScreen(frame, dpr);
		wet.setDiscScreen(screen);
		const builder = new StrokeBuilder(nib.tool, nib.color, nib.width, undefined, fromMouse ? "mouse" : undefined);
		builder.start(e.timeStamp, fromMouse ? undefined : coarseGridFor("board", e.pointerType, dpr, dpr * this.host.scale()));
		builder.add(p.x, p.y, e.pressure, e.timeStamp, e.tiltX, e.tiltY);
		const first: InkPoint = { x: p.x, y: p.y, pressure: e.pressure, t: e.timeStamp };
		wet.beginStroke(first, style, nib.tool === "highlighter", builder.resolvedPressureProfile);
		const cam: CameraState = { x: ox, y: oy, zoom: 1 };
		const head = this.host.head(nib.tool);
		head.applyDpr(kx, ky);
		head.setDiscScreen(screen);
		head.clear(w, h);
		const dotHw = wet.contactHalfWidth(style, e.pressure);
		head.drawHead(cam, style, { x: p.x, y: p.y }, { x: p.x, y: p.y }, e.pressure, dotHw);
		const real = [penSample(p, e)];
		this.live = { kind: "ink", pointerId: e.pointerId, builder, fromMouse, wet, head, dot: true, first, dotHw, real, tail: false, washed: nib.tool === "highlighter", style, cam, w, h };
		this.host.began?.();
	}

	move(e: PointerEvent): void {
		const live = this.live;
		if (this.lassoId === e.pointerId) this.showPenMark(e, null);
		if (!live || e.pointerId !== live.pointerId) return;
		const lift = e.pointerType === "pen" && silentLift(e);
		const list = lift ? liftContact(e) : samples(e);
		for (const i of this.gate.feed(list.map((s) => s.timeStamp))) {
			const s = list[i];
			if (!s) continue;
			if (live.kind === "erase") this.eraseAt(s);
			else this.addSample(live, s);
		}
		if (lift) return;
		if (live.kind === "ink") this.drawTail(live, e);
		else this.showEraserCursor(e);
	}

	hover(e: PointerEvent): void {
		if (this.live) return;
		const mouse = e.pointerType === "mouse";
		if (!mouse) this.penPointer();
		if (tipMode() === "eraser" && this.marksShown()) this.showEraserCursor(e, mouse ? "mouse" : "pen");
		else if (mouse) this.hideEraserCursor();
		else this.showPenMark(e, "pen");
	}

	ownPointer(): void {
		if (!this.live) this.host.pointer?.("own");
	}

	private marksShown(): boolean {
		return this.host.hoverRing?.() ?? true;
	}

	private penPointer(): void {
		const tip = tipMode();
		this.host.pointer?.(tip === "pan" || tip === "space" ? "own" : this.marksShown() ? "hidden" : "plain");
	}

	private showPenMark(e: PointerEvent, hover: "pen" | null): void {
		const tip = tipMode();
		if (!this.marksShown() || (tip !== "nib" && tip !== "lasso")) return this.hideEraserCursor();
		const at = { x: e.clientX, y: e.clientY, hover, tip };
		if (tip === "lasso") {
			this.host.eraserRing?.({ ...at, r: LASSO_R, look: { cls: LASSO_CLASS, color: "transparent", opacity: "1" } });
			return;
		}
		const { tool, color, width } = this.host.nib();
		const { diameter } = penCursorLayout({ x: at.x, y: at.y, strokeWidth: width, cameraZoom: this.host.scale(), cssScale: 1 });
		const opacity = tool === "highlighter" ? String(HIGHLIGHTER_ALPHA) : "0.9";
		this.host.eraserRing?.({ ...at, r: diameter / 2, look: { cls: "handwriting-pen-cursor", color, opacity } });
	}

	away(): void {
		if (!this.live) this.hideEraserCursor();
	}

	lostHold(): void {
		if (this.live?.kind === "erase" || this.lassoId !== null) this.hideEraserCursor();
	}

	up(e: PointerEvent): void {
		const live = this.live;
		if (this.lassoId === e.pointerId) this.endLasso();
		if (!live || e.pointerId !== live.pointerId) return;
		if (live.kind === "ink") {
			if (live.fromMouse) this.addSample(live, e);
		} else this.eraseAt(e);
		this.end();
	}

	cancel(): void {
		this.endLasso();
		this.end();
	}

	private endLasso(): void {
		if (this.lassoId === null) return;
		this.lassoId = null;
		this.hideEraserCursor();
	}

	private addSample(live: Ink, e: PointerEvent): void {
		const p = this.host.toBoard(e.clientX, e.clientY);
		if (!p) return;
		live.real.push(penSample(p, e));
		if (live.real.length > TAIL_SAMPLES) live.real.shift();
		const point = live.builder.add(p.x, p.y, e.pressure, e.timeStamp, e.tiltX, e.tiltY);
		if (!point) return;
		if (live.dot) {
			live.head.clear();
			live.dot = false;
			live.tail = false;
		}
		live.wet.appendPoint(live.cam, live.style, point);
	}

	private drawTail(live: Ink, e: PointerEvent): void {
		const head = live.dot ? undefined : live.wet.head();
		if (live.tail || head) {
			live.head.clear();
			live.tail = false;
			if (live.dot) live.head.drawHead(live.cam, live.style, live.first, live.first, live.first.pressure, live.dotHw);
		}
		if (head) {
			live.head.drawHead(live.cam, live.style, head.from, head.to, head.pressure, live.wet.liveHalfWidth(live.style, head.pressure));
			live.tail = true;
		}
		this.drawGuess(live, e);
		const end = live.washed && live.tail ? live.wet.stripEnd?.() : undefined;
		if (end) live.head.cutDisc?.(live.cam, end, head);
	}

	private drawGuess(live: Ink, e: PointerEvent): void {
		if (!predictionEnabled()) return;
		const newest = live.real[live.real.length - 1];
		const s = this.host.scale();
		if (!newest || !(s > 0)) return;
		const { x: ox, y: oy } = live.cam;
		const toScreen = (q: PenSample): PenSample => ({ ...q, x: (q.x - ox) * s, y: (q.y - oy) * s });
		const predicted = this.predicted(e).map(toScreen);
		const caps = predictionEinkOn() ? EINK_CAPS : adaptiveCaps(presentLagMs());
		const result = buildTail(live.real.map(toScreen), predicted, predicted.length > 0 ? "chromium" : "extrap", caps);
		if (result.suppressed || result.points.length === 0) return;
		const points = result.points.map((q) => ({ ...q, x: q.x / s, y: q.y / s }));
		live.head.draw(newest.x - ox, newest.y - oy, points, live.style.color, live.wet.liveWidthPx(live.cam, live.style, newest.pressure));
		live.tail = true;
	}

	private predicted(e: PointerEvent): PenSample[] {
		if (typeof e.getPredictedEvents !== "function") return [];
		let guesses: PointerEvent[];
		try {
			guesses = e.getPredictedEvents();
		} catch {
			return [];
		}
		const out: PenSample[] = [];
		for (const g of guesses) {
			const p = this.host.toBoard(g.clientX, g.clientY);
			if (p) out.push(penSample(p, g));
		}
		return out;
	}

	private eraseCircle(e: PointerEvent): { p: { x: number; y: number }; r: number; scale: number } | null {
		const p = this.host.toBoard(e.clientX, e.clientY);
		const scale = this.host.scale();
		if (!p || !(scale > 0)) return null;
		return { p, r: this.host.eraserRadiusPx() / scale, scale };
	}

	private showEraserCursor(e: PointerEvent, hover: "pen" | "mouse" | null = null): void {
		const c = this.eraseCircle(e);
		this.host.eraserRing?.(c ? { x: e.clientX, y: e.clientY, r: c.r * c.scale, hover, tip: "eraser" } : null);
	}

	private hideEraserCursor(): void {
		this.host.eraserRing?.(null);
	}

	ringRadiusPx(): number | null {
		const scale = this.host.scale();
		if (!(scale > 0)) return null;
		return (this.host.eraserRadiusPx() / scale) * scale;
	}

	private eraseAt(e: PointerEvent): void {
		const live = this.live;
		if (live?.kind !== "erase") return;
		const c = this.eraseCircle(e);
		if (!c) return;
		const { p, r } = c;
		const hits = new Set(strokesHitByCircle(live.current, p.x, p.y, r));
		if (hits.size === 0) return;
		const whole = this.host.eraseWholeStrokes();
		const next: InkStroke[] = [];
		for (const s of live.current) {
			if (!hits.has(s.id)) next.push(s);
			else if (!whole) {
				const source = live.sources.get(s.id) ?? s.id;
				live.sources.delete(s.id);
				for (const piece of splitStrokeByCircle(s, p.x, p.y, r, newStrokeId)) {
					live.sources.set(piece.id, source);
					next.push(piece);
				}
			}
		}
		live.current = next;
		this.host.live(next);
	}

	private end(): void {
		const live = this.live;
		this.live = null;
		if (!live) return;
		if (live.kind === "erase") this.hideEraserCursor();
		let before: readonly InkStroke[];
		let after: readonly InkStroke[];
		const removed: string[] = [];
		if (live.kind === "ink") {
			const made = finishContact(live.builder, live.fromMouse);
			if (made.length === 0) {
				clearAtLift(live);
				return;
			}
			before = this.host.strokes();
			after = [...before, ...made];
			this.host.redraw(after);
			clearAtLift(live);
		} else {
			if (sameList(live.before, live.current)) return;
			before = this.host.strokes();
			const stored = this.host.stored ?? ((s: InkStroke) => s);
			const now = new Map(before.map((s) => [s.id, s]));
			const began = live.before.map((s) => {
				const held = now.get(s.id);
				return held && sameBoardStroke(stored(held), stored(s)) ? held : s;
			});
			const there = new Set(before.map((s) => s.id));
			const kept = live.current.filter((s) => !live.sources.has(s.id) || there.has(live.sources.get(s.id)!));
			after = stepOnto(before, began, kept, undefined, removed);
			if (sameList(before, after)) {
				this.host.redraw(before);
				return;
			}
			this.host.redraw(after);
			const cuts = this.host.cuts?.();
			for (const source of new Set(live.sources.values())) {
				const made = kept.filter((s) => live.sources.get(s.id) === source);
				const parent = live.before.find((s) => s.id === source);
				if (parent && made.length > 0 && there.has(source)) cuts?.set(source, recordCut(parent, made));
			}
		}
		this.host.save(after, removed);
		this.host.record(before, after);
	}
}

function clearAtLift(live: Ink): void {
	live.wet.setDiscScreen(null);
	live.head.setDiscScreen(null);
	if (predictionEinkOn()) {
		live.wet.clearStroke(live.w, live.h);
		live.head.clear();
	} else {
		live.wet.clear(live.w, live.h);
		live.head.clearAll(live.w, live.h);
	}
}

function penSample(p: { x: number; y: number }, e: PointerEvent): PenSample {
	return { x: p.x, y: p.y, pressure: e.pressure, timestamp: e.timeStamp, tiltX: e.tiltX ?? 0, tiltY: e.tiltY ?? 0 };
}

function finishContact(builder: StrokeBuilder, fromMouse: boolean): InkStroke[] {
	if (fromMouse) {
		const stroke = builder.finish();
		return stroke ? [stroke] : [];
	}
	builder.flushRaw();
	return builder.finishReleaseFiltered();
}

function samples(e: PointerEvent): PointerEvent[] {
	const all = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
	return all.length > 0 ? all : [e];
}

export function liftContact(e: PointerEvent): PointerEvent[] {
	if (e.pointerType !== "pen" || !silentLift(e) || typeof e.getCoalescedEvents !== "function") return [];
	return e.getCoalescedEvents().filter((s) => s.pointerType === "pen" && s.pointerId === e.pointerId && s.timeStamp <= e.timeStamp && !silentLift(s));
}

function sameList(a: readonly InkStroke[], b: readonly InkStroke[]): boolean {
	return a.length === b.length && a.every((s, i) => s === b[i]);
}
