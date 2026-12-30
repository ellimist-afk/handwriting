import { readFileSync } from "node:fs";
import { clearInlinePenTrace, TraceCapture } from "../src/inline/InlinePenRouter";
import { normalizeInlinePenPressure } from "../src/inline/PenPressure";
import { PenSample } from "../src/input/PointerRouter";
import { setDiagnosticsEnabled } from "../src/diag/DiagSwitch";
import { flattenStrokeShaped, PEN_SHAPE, shapedHalfWidths, type ShapeParams } from "../src/ink/InkShape";
import { DEFAULT_PEN, EXP7_PEN, type PenStyle, shapeFor } from "../src/ink/PenStyle";
import type { InkPoint, InkStroke } from "../src/ink/Stroke";
import { StrokeBuilder } from "../src/ink/StrokeBuilder";
import { strokeWidthPolicy } from "../src/ink/StrokeWidth";
import { harness, penEvent } from "./routerHarness";

declare const process: { env: Record<string, string | undefined> };

export const CAPTURE_NIB = 2.2 * 2.9818181818;

export function exp7Style(baseWidth = CAPTURE_NIB): PenStyle {
	return strokeWidthPolicy({ ...EXP7_PEN, color: "#000000", baseWidth }, undefined, "exp7").style;
}

export function legacyStyle(baseWidth = CAPTURE_NIB): PenStyle {
	return strokeWidthPolicy({ ...DEFAULT_PEN, color: "#000000", baseWidth }, undefined, undefined).style;
}

export function styleOf(stroke: InkStroke): PenStyle {
	return strokeWidthPolicy(
		{ color: stroke.color, baseWidth: stroke.width, ...shapeFor(false, stroke.pressureProfile) },
		stroke.widthMode,
		stroke.pressureProfile
	).style;
}

function lcg(seed: number): () => number {
	let s = seed >>> 0;
	return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

const onGrid = (p: number): number => Math.min(1023, Math.max(1, Math.round(p * 1024))) / 1024;

interface SynthSpec {
	n: number;
	speed: (u: number) => number;
	pressure: (u: number) => number;
	jitter: number;
	speedJitter: number;
	seed: number;
	lift?: number;
}

function synth(spec: SynthSpec): InkPoint[] {
	const r = lcg(spec.seed);
	const pts: InkPoint[] = [];
	let x = 0;
	let y = 0;
	let heading = 0;
	for (let i = 0; i < spec.n; i++) {
		const u = i / (spec.n - 1);
		if (i > 0) {
			const v = spec.speed(u) * (1 + spec.speedJitter * (r() - 0.5));
			heading += 0.02 + 0.04 * (r() - 0.5);
			x += v * 4 * Math.cos(heading);
			y += v * 4 * Math.sin(heading);
		}
		const p = onGrid(spec.pressure(u) + spec.jitter * (1 - u) * (r() - 0.5));
		pts.push({ x, y, pressure: p, t: i * 4 });
	}
	if (spec.lift !== undefined) {
		const last = pts[pts.length - 1]!;
		const prev = pts[pts.length - 2]!;
		last.pressure = prev.pressure * spec.lift;
	}
	return pts;
}

export function quickLiftStroke(seed = 7, lift: number | undefined = 0.25): InkPoint[] {
	return synth({
		n: 60,
		speed: (u) => 0.3 + 1.8 * Math.sin(Math.PI * Math.pow(u, 0.8)),
		pressure: (u) => (u === 0 ? 0.12 : 0.3 + 0.35 * Math.pow(u, 1.5)),
		jitter: 0.03,
		speedJitter: 0.5,
		seed,
		lift,
	});
}

export function pushStroke(seed = 11, lift: number | undefined = 0.249): InkPoint[] {
	return synth({
		n: 520,
		speed: (u) => (0.4 + 0.2 * Math.sin(u * 23)) * (u < 0.9 ? 1 : Math.max(0.35, 1 - (u - 0.9) * 6.5)),
		pressure: (u) => Math.min(0.999, 0.004 + Math.pow(u / 0.76, 1.6)),
		jitter: 0.012,
		speedJitter: 0.8,
		seed,
		lift,
	});
}

export interface EndReading {
	removed: number;
	endWidth: number;
}

export function endOf(points: readonly InkPoint[], style: PenStyle, params: ShapeParams = PEN_SHAPE): EndReading {
	const tapered = flattenStrokeShaped(points, style, 2, params);
	const flat = flattenStrokeShaped(points, style, 2, { ...params, taperWidths: 0 });
	let total = 0;
	for (let i = 1; i < tapered.length; i++) total += Math.hypot(tapered[i]!.x - tapered[i - 1]!.x, tapered[i]!.y - tapered[i - 1]!.y);
	const taperLen = Math.min(params.taperWidths * style.baseWidth, total * params.taperMaxShare);
	let arc = 0;
	let removed = 0;
	for (let i = 1; i < tapered.length; i++) {
		const d = Math.hypot(tapered[i]!.x - tapered[i - 1]!.x, tapered[i]!.y - tapered[i - 1]!.y);
		arc += d;
		if (total - arc <= taperLen) removed += (flat[i]!.hw - tapered[i]!.hw) * 2 * d;
	}
	return { removed, endWidth: tapered[tapered.length - 1]!.hw * 2 };
}

export function interiorMaxStepPct(points: readonly InkPoint[], style: PenStyle, params: ShapeParams = PEN_SHAPE): number {
	const hw = shapedHalfWidths(points, style, params).slice(1, -1);
	let max = 0;
	for (let i = 1; i < hw.length; i++) {
		const rel = Math.abs(hw[i]! - hw[i - 1]!) / Math.max(1e-9, Math.max(hw[i]!, hw[i - 1]!));
		if (rel > max) max = rel;
	}
	return max * 100;
}

export function liftRatio(points: readonly InkPoint[]): number {
	const n = points.length;
	return n > 1 ? points[n - 1]!.pressure / Math.max(1e-9, points[n - 2]!.pressure) : 1;
}

export function heldAtPrevious(points: readonly InkPoint[]): InkPoint[] {
	const n = points.length;
	return points.map((p, i) => (i === n - 1 ? { ...p, pressure: points[n - 2]!.pressure } : { ...p }));
}

export const CAPTURES = process.env.HW_PT_CAPTURES;

function loadTrace(path: string): TraceCapture {
	const text = readFileSync(path, "utf8");
	return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as TraceCapture;
}

const DISPATCHED = new Set(["pointerdown", "pointermove", "pointerrawupdate", "pointerup", "pointercancel"]);

export function replayTrace(
	path: string,
	baseWidth = CAPTURE_NIB,
	onContact?: (accepted: InkPoint[], committed: InkStroke[]) => void
): InkStroke[] {
	const cap = loadTrace(path);
	clearInlinePenTrace();
	setDiagnosticsEnabled(true);
	const h = harness();
	const out: InkStroke[] = [];
	let builder: StrokeBuilder | null = null;
	let accepted: InkPoint[] = [];
	const add = (s: PenSample): void => {
		const point = builder!.add(s.x, s.y, normalizeInlinePenPressure(s.pressure), s.timestamp);
		if (point) accepted.push(point);
	};
	h.rec.cb.onPenDown = (s: PenSample) => {
		builder = new StrokeBuilder("pen", "#000000", baseWidth);
		builder.start(s.timestamp);
		accepted = [];
		add(s);
	};
	h.rec.cb.onPenRaw = (samples: PenSample[]) => {
		for (const s of samples) if (builder) add(s);
	};
	h.rec.cb.onPenUp = () => {
		if (!builder) return;
		const committed = builder.finishReleaseFiltered();
		onContact?.(accepted, committed);
		out.push(...committed);
		builder = null;
	};
	let prevKey = "";
	for (const row of cap.events) {
		if (!DISPATCHED.has(row.type)) continue;
		const key = `${row.type}@${row.t}`;
		if (key === prevKey) continue;
		prevKey = key;
		h.fire(penEvent(row.type, row.t, {
			x: row.x, y: row.y, pressure: row.pressure, buttons: row.buttons, pointerType: row.ptr || "pen",
			tiltX: row.tx, tiltY: row.ty,
			coalescedSamples: row.cs?.map((c) => ({ t: c.t, x: c.x, y: c.y, pressure: c.p })),
		}));
	}
	setDiagnosticsEnabled(false);
	return out;
}
