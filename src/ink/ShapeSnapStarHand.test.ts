import { describe, expect, it } from "vitest";
import report from "../../test/fixtures/star-snap-21527832.json";
import { DWELL_MS, snapKindOf, snapStroke, type SnappedKind } from "./ShapeSnap";
import { InkPoint, InkStroke, computeBBox } from "./Stroke";
import { StrokeBuilder, coarseGridFor } from "./StrokeBuilder";

/** Five-point stars drawn by hand, arms uneven, snap to the regular star; round petals still do not. */

interface Dump {
	scale: number;
	strokes: { n: number; points: InkPoint[] }[];
}
const dump = report as unknown as Dump;

/** Each device stroke through the pen's builder as the note feeds it (dpr 2), read as the snap preview reads it at the hold. */
const held = new Map<number, InkStroke[]>();
for (const s of dump.strokes) {
	const b = new StrokeBuilder("pen", "#000000", 2);
	const t0 = 1000;
	b.start(t0, coarseGridFor("note", "pen", 2, 2 * dump.scale));
	for (const p of s.points) b.add(p.x, p.y, p.pressure, t0 + p.t);
	held.set(s.n, b.snapshotReleaseFiltered());
}

function heldFit(n: number): InkStroke | null {
	const strokes = held.get(n)!;
	expect(strokes.length, `stroke ${n} reaches the preview as one stroke`).toBe(1);
	return snapStroke(strokes[0]!, true);
}

/** The corners of a snapped outline: where it turns more than 20 degrees. */
function corners(s: InkStroke): { x: number; y: number }[] {
	const ring = s.points.slice(0, -2);
	const out: { x: number; y: number }[] = [];
	for (let i = 0; i < ring.length; i++) {
		const a = ring[(i + ring.length - 1) % ring.length]!;
		const p = ring[i]!;
		const b = ring[(i + 1) % ring.length]!;
		const t1 = Math.atan2(p.y - a.y, p.x - a.x);
		const t2 = Math.atan2(b.y - p.y, b.x - p.x);
		let d = Math.abs(t2 - t1);
		if (d > Math.PI) d = 2 * Math.PI - d;
		if (d > (20 * Math.PI) / 180) out.push(p);
	}
	return out;
}

/** True when a snapped star is the regular one: ten corners, points on one radius 72 degrees apart, inner corners at 0.382 of it. */
function regularStar(s: InkStroke): string | null {
	const c = corners(s);
	if (c.length !== 10) return `${c.length} corners`;
	const cx = c.reduce((a, p) => a + p.x, 0) / 10;
	const cy = c.reduce((a, p) => a + p.y, 0) / 10;
	const radii = c.map((p) => Math.hypot(p.x - cx, p.y - cy));
	const outer = Math.max(...radii);
	const tips = radii.map((r, i) => [r, i] as const).filter(([r]) => r > outer * 0.7);
	const inner = radii.filter((r) => r <= outer * 0.7);
	if (tips.length !== 5 || inner.length !== 5) return `${tips.length} points, ${inner.length} inner corners`;
	for (const [r] of tips) if (Math.abs(r - outer) > outer * 1e-6) return `a point at ${(r / outer).toFixed(4)} of the radius`;
	for (const r of inner) if (Math.abs(r / outer - 0.382) > 0.002) return `an inner corner at ${(r / outer).toFixed(4)} of the radius`;
	const angles = tips.map(([, i]) => Math.atan2(c[i]!.y - cy, c[i]!.x - cx)).sort((a, b) => a - b);
	for (let k = 0; k < 5; k++) {
		const gap = k < 4 ? angles[k + 1]! - angles[k]! : angles[0]! + 2 * Math.PI - angles[4]!;
		if (Math.abs(gap - (2 * Math.PI) / 5) > 1e-6) return `points ${((gap * 180) / Math.PI).toFixed(3)} deg apart`;
	}
	return null;
}

describe("his five-point stars from the device run snap to the star", () => {
	it.each([1, 2, 5, 6])("stroke %s, a closed pentagram held at the end, snaps to a star", (n) => {
		const s = heldFit(n);
		expect(s, `stroke ${n} stayed as drawn`).not.toBeNull();
		expect(snapKindOf(s!)).toBe("star");
	});

	it.each([1, 2, 5, 6])("stroke %s snaps to the regular star, not to its uneven arms", (n) => {
		const s = heldFit(n);
		expect(s, `stroke ${n} stayed as drawn`).not.toBeNull();
		expect(regularStar(s!)).toBeNull();
	});
});

/** A seeded hand: the same wobble every run. */
function hand(seed: number): (amp: number) => number {
	let s = seed | 0;
	return (amp) => {
		s = (s + 0x6d2b79f5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1) * amp;
	};
}

interface Q {
	x: number;
	y: number;
}

/** The pen along a path of corners, a sample every 5 units, each off by up to `amp`. */
function drawn(path: readonly Q[], amp: number, seed: number): InkPoint[] {
	const jit = hand(seed);
	const out: InkPoint[] = [];
	let t = 0;
	for (let c = 0; c < path.length - 1; c++) {
		const a = path[c]!;
		const b = path[c + 1]!;
		const n = Math.max(4, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 5));
		for (let i = 0; i < n; i++) {
			const f = i / n;
			out.push({ x: a.x + (b.x - a.x) * f + jit(amp), y: a.y + (b.y - a.y) * f + jit(amp), pressure: 0.4, t: t++ * 10 });
		}
	}
	return out;
}

function snapsTo(points: InkPoint[]): SnappedKind | null {
	const last = points[points.length - 1]!;
	const all = [...points];
	for (let i = 1; i <= 6; i++) all.push({ x: last.x, y: last.y, pressure: 0.4, t: last.t + i * (DWELL_MS / 5) });
	const s = snapStroke({ id: "raw", tool: "pen", color: "#4b7bec", width: 2.2, points: all, bbox: computeBBox(all, 4.4), createdAt: 1 } as InkStroke);
	return s ? (snapKindOf(s) ?? null) : null;
}

/** The tip radii of his stroke 1, as shares of their mean. */
const UNEVEN = [0.83, 1.06, 1.03, 1.1, 0.98];

describe("uneven arms against round petals", () => {
	it.each([
		[120, 0.3, 21],
		[80, 1.1, 22],
		[200, 2.0, 23],
	])("a pentagram of radius %s turned %s with arms from 0.83 to 1.10 of their mean snaps to a star (hand %s)", (r, turn, seed) => {
		const tip = (i: number): Q => {
			const a = turn + (i * 2 * Math.PI) / 5;
			return { x: 300 + r * UNEVEN[i]! * Math.cos(a), y: 300 + r * UNEVEN[i]! * Math.sin(a) };
		};
		expect(snapsTo(drawn([0, 2, 4, 1, 3, 0].map(tip), 1, seed))).toBe("star");
	});

	it.each([
		[120, 0.3, 31],
		[80, 1.1, 32],
		[200, 2.0, 33],
	])("a pentagram of radius %s turned %s, arms uneven and points up to 14 degrees off their turns, snaps to a star (hand %s)", (r, turn, seed) => {
		// Stroke 1's points: each off its regular turn by this many degrees.
		const off = [7.3, -7.2, -9.1, -2.6, 13.8];
		const tip = (i: number): Q => {
			const a = turn + (i * 2 * Math.PI) / 5 + (off[i]! * Math.PI) / 180;
			return { x: 300 + r * UNEVEN[i]! * Math.cos(a), y: 300 + r * UNEVEN[i]! * Math.sin(a) };
		};
		expect(snapsTo(drawn([0, 2, 4, 1, 3, 0].map(tip), 1, seed))).toBe("star");
	});

	it.each([
		[0.7, 0.3],
		[0.6, 0.4],
		[0.75, 0.25],
	])("a five-petal flower, petals %s + %s of the radius, petal sizes from 0.83 to 1.10, stays as drawn", (base, swing) => {
		const pts: InkPoint[] = [];
		for (let i = 0; i <= 150; i++) {
			const a = (i / 150) * 2 * Math.PI;
			// Each petal's size eases from one uneven share to the next.
			const k = (a / ((2 * Math.PI) / 5)) % 5;
			const lo = Math.floor(k);
			const f = (1 - Math.cos((k - lo) * Math.PI)) / 2;
			const size = UNEVEN[lo]! * (1 - f) + UNEVEN[(lo + 1) % 5]! * f;
			const rr = 80 * size * (base + swing * Math.cos(5 * a));
			pts.push({ x: 300 + Math.cos(a) * rr, y: 300 + Math.sin(a) * rr, pressure: 0.4, t: i * 10 });
		}
		expect(snapsTo(pts)).toBeNull();
	});
});
