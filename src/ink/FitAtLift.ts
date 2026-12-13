/** Fit at the lift: a finished stroke's points moved onto a cubic fit within a tolerance; ends, pressure and time kept. */
import { computeBBox, type InkPoint, type InkStroke } from "./Stroke";

export type P = { x: number; y: number };
export interface Bez { a: P; b: P; c: P; d: P }
const sub = (p: P, q: P): P => ({ x: p.x - q.x, y: p.y - q.y });
const addP = (p: P, q: P): P => ({ x: p.x + q.x, y: p.y + q.y });
const mul = (p: P, k: number): P => ({ x: p.x * k, y: p.y * k });
const dot = (p: P, q: P): number => p.x * q.x + p.y * q.y;
const dist = (p: P, q: P): number => Math.hypot(p.x - q.x, p.y - q.y);
const unit = (p: P): P => {
	const l = Math.hypot(p.x, p.y);
	return l > 0 ? { x: p.x / l, y: p.y / l } : { x: 1, y: 0 };
};

function at(z: Bez, t: number): P {
	const m = 1 - t;
	return addP(addP(mul(z.a, m * m * m), mul(z.b, 3 * m * m * t)), addP(mul(z.c, 3 * m * t * t), mul(z.d, t * t * t)));
}
function d1(z: Bez, t: number): P {
	const m = 1 - t;
	return addP(addP(mul(sub(z.b, z.a), 3 * m * m), mul(sub(z.c, z.b), 6 * m * t)), mul(sub(z.d, z.c), 3 * t * t));
}
function d2(z: Bez, t: number): P {
	return addP(mul(addP(sub(z.c, mul(z.b, 2)), z.a), 6 * (1 - t)), mul(addP(sub(z.d, mul(z.c, 2)), z.b), 6 * t));
}

/** A tangent from point i toward its neighbours `dir` steps away, reaching at least `reach` of travel (grid steps alone mislead). */
function tangent(d: P[], i: number, dir: 1 | -1, lo: number, hi: number, reach: number): P {
	let k = i + dir;
	while (k + dir >= lo && k + dir <= hi && dist(d[k]!, d[i]!) < reach) k += dir;
	return unit(sub(d[k]!, d[i]!));
}

function chord(d: P[], first: number, last: number): number[] {
	const u = [0];
	for (let i = first + 1; i <= last; i++) u.push(u[u.length - 1]! + dist(d[i]!, d[i - 1]!));
	const total = u[u.length - 1]!;
	return u.map((v) => (total > 0 ? v / total : 0));
}

function generate(d: P[], first: number, last: number, u: number[], t1: P, t2: P): Bez {
	const p0 = d[first]!, p3 = d[last]!;
	let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
	for (let i = 0; i < u.length; i++) {
		const s = u[i]!, m = 1 - s;
		const b0 = m * m * m, b1 = 3 * s * m * m, b2 = 3 * s * s * m, b3 = s * s * s;
		const a0 = mul(t1, b1), a1 = mul(t2, b2);
		c00 += dot(a0, a0);
		c01 += dot(a0, a1);
		c11 += dot(a1, a1);
		const tmp = sub(d[first + i]!, addP(mul(p0, b0 + b1), mul(p3, b2 + b3)));
		x0 += dot(a0, tmp);
		x1 += dot(a1, tmp);
	}
	const det = c00 * c11 - c01 * c01;
	let al = det !== 0 ? (x0 * c11 - x1 * c01) / det : 0;
	let ar = det !== 0 ? (c00 * x1 - c01 * x0) / det : 0;
	const seg = dist(p0, p3);
	if (al < 1e-6 * seg || ar < 1e-6 * seg) al = ar = seg / 3;
	return { a: p0, b: addP(p0, mul(t1, al)), c: addP(p3, mul(t2, ar)), d: p3 };
}

/** How far the fit may go before the stroke is kept as drawn: recursion depth and point evaluations. */
export interface FitCaps { depth: number; work: number }
export const FIT_CAPS: FitCaps = { depth: 64, work: 500_000 };

/** Work done by one fit, counted against the caps. */
export interface FitWork { evals: number; depth: number }

class OverCap extends Error {}

/** The range's largest miss and where it is; a miss that is not a finite number is the largest. */
export function worst(d: P[], first: number, last: number, z: Bez, u: number[], work?: FitWork, caps?: FitCaps): { err: number; split: number } {
	if (work) {
		work.evals += Math.max(0, last - first - 1);
		if (caps && work.evals > caps.work) throw new OverCap("work");
	}
	let err = 0, split = Math.floor((first + last) / 2);
	for (let i = first + 1; i < last; i++) {
		const e = dist(at(z, u[i - first]!), d[i]!);
		if (!Number.isFinite(e)) return { err: Infinity, split: i };
		if (e > err) {
			err = e;
			split = i;
		}
	}
	return { err, split };
}

function reparam(d: P[], first: number, z: Bez, u: number[]): number[] {
	return u.map((t, k) => {
		const q = sub(at(z, t), d[first + k]!);
		const q1 = d1(z, t), q2 = d2(z, t);
		const den = dot(q1, q1) + dot(q, q2);
		return den !== 0 ? Math.min(1, Math.max(0, t - dot(q, q1) / den)) : t;
	});
}

function fitRange(
	d: P[], first: number, last: number, t1: P, t2: P, tol: number, reach: number, out: P[],
	work: FitWork, caps: FitCaps, depth: number
): void {
	if (depth > work.depth) work.depth = depth;
	if (depth > caps.depth) throw new OverCap("depth");
	if (last - first < 2) {
		for (let i = first; i <= last; i++) out[i] = d[i]!;
		return;
	}
	let u = chord(d, first, last);
	let z = generate(d, first, last, u, t1, t2);
	let w = worst(d, first, last, z, u, work, caps);
	for (let iter = 0; w.err >= tol && w.err < tol * 4 && iter < 6; iter++) {
		u = reparam(d, first, z, u);
		z = generate(d, first, last, u, t1, t2);
		w = worst(d, first, last, z, u, work, caps);
	}
	if (w.err < tol) {
		for (let i = first; i <= last; i++) out[i] = at(z, u[i - first]!);
		return;
	}
	const back = tangent(d, w.split, -1, first, last, reach);
	const fwd = tangent(d, w.split, 1, first, last, reach);
	const centre = unit(sub(back, fwd));
	fitRange(d, first, w.split, t1, centre, tol, reach, out, work, caps, depth + 1);
	fitRange(d, w.split, last, mul(centre, -1), t2, tol, reach, out, work, caps, depth + 1);
}

/** Why a fit kept the stroke as drawn, or null when it fitted. */
export type AsDrawn = "bad-in" | "bad-out" | "depth" | "work" | "throw" | null;

export interface FitResult { points: InkPoint[]; maxMove: number; work: FitWork; asDrawn: AsDrawn }

const finite = (p: { x: number; y: number }): boolean => Number.isFinite(p.x) && Number.isFinite(p.y);

/** Every point moved onto a cubic fit within `tol` page units; ends, pressure and time kept. Any failure keeps the points as drawn. */
export function fitAtLift(points: InkPoint[], tol: number, caps: FitCaps = FIT_CAPS): FitResult {
	const work: FitWork = { evals: 0, depth: 0 };
	const asDrawn = (why: AsDrawn): FitResult => ({ points, maxMove: 0, work, asDrawn: why });
	if (!(tol > 0) || !Number.isFinite(tol) || !points.every(finite)) return asDrawn("bad-in");
	if (points.length < 2) return { points: [...points], maxMove: 0, work, asDrawn: null };
	try {
		const d: P[] = points.map((p) => ({ x: p.x, y: p.y }));
		const last = d.length - 1;
		const reach = tol * 4;
		const out: P[] = new Array<P>(d.length);
		fitRange(d, 0, last, tangent(d, 0, 1, 0, last, reach), tangent(d, last, -1, 0, last, reach), tol, reach, out, work, caps, 0);
		out[0] = d[0]!;
		out[last] = d[last]!;
		if (!out.every(finite)) return asDrawn("bad-out");
		let maxMove = 0;
		const fitted = points.map((p, i) => {
			maxMove = Math.max(maxMove, dist(out[i]!, p));
			return { ...p, x: out[i]!.x, y: out[i]!.y };
		});
		return { points: fitted, maxMove, work, asDrawn: null };
	} catch (e) {
		return asDrawn(e instanceof OverCap ? (e.message as AsDrawn) : "throw");
	}
}

/** The stroke with its points fitted within `tol` page units and its box taken again, as the builder takes it; on any failure, the stroke as drawn. */
export function fitStrokeAtLift(stroke: InkStroke, tol: number, caps: FitCaps = FIT_CAPS): InkStroke {
	try {
		const fit = fitAtLift(stroke.points, tol, caps);
		if (fit.asDrawn !== null) return stroke;
		return { ...stroke, points: fit.points, bbox: computeBBox(fit.points, stroke.width * 2) };
	} catch {
		return stroke;
	}
}
