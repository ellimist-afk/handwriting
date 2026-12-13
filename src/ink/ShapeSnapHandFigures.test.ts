import { describe, expect, it } from "vitest";
import demo from "../../test/fixtures/snap-hand-figures-demo.json";
import { visualToNote } from "../inline/ZoomScale";
import { DWELL_MS, snapKindOf, snapStroke, type SnappedKind } from "./ShapeSnap";
import { computeBBox, type InkPoint, type InkStroke } from "./Stroke";
import { StrokeBuilder } from "./StrokeBuilder";

/** His one-stroke arrows, pentagons and hexagon from a device run snap to those figures; the rest he drew keeps what it did. */

interface Dump {
	scale: number;
	strokes: { n: string; base: string; points: [number, number, number, number][] }[];
}
const dump = demo as unknown as Dump;

function saved(n: string): InkPoint[] {
	const s = dump.strokes.find((x) => x.n === n);
	if (!s) throw new Error(`no stroke ${n} in the fixture`);
	return s.points.map(([x, y, pressure, t]) => ({ x, y, pressure, t }));
}

/**
 * The stroke as the snap preview fits it: the samples up to the hold (DWELL_MS after the last one past the hold's slack,
 * 4 screen px at the note's scale) through the pen's builder, read with the release filter. Saved points are on the
 * builder's grid already, so the builder takes them as given.
 */
function atHold(n: string, scale: number): InkStroke[] {
	const pts = saved(n);
	const slack = visualToNote(4, scale);
	let ax = pts[0]!.x;
	let ay = pts[0]!.y;
	let movedAt = pts[0]!.t;
	for (const p of pts) {
		if (Math.hypot(p.x - ax, p.y - ay) <= slack) continue;
		ax = p.x;
		ay = p.y;
		movedAt = p.t;
	}
	const b = new StrokeBuilder("pen", "#000000", 2);
	b.start(1000);
	for (const p of pts) if (p.t <= movedAt + DWELL_MS) b.add(p.x, p.y, p.pressure, 1000 + p.t);
	return b.snapshotReleaseFiltered();
}

function heldSnap(n: string, scale: number): InkStroke | null {
	const strokes = atHold(n, scale);
	expect(strokes.length, `${n} reaches the preview as one stroke`).toBe(1);
	return snapStroke(strokes[0]!, true);
}

function heldKind(n: string, scale: number): SnappedKind | null {
	const s = heldSnap(n, scale);
	return s ? (snapKindOf(s) ?? null) : null;
}

/** Furthest over nearest distance of the outline from its centre: 1 / cos(180 deg / n) for a regular figure of n sides. */
function spread(points: readonly InkPoint[]): number {
	const ring = points.slice(0, -2);
	const cx = ring.reduce((a, p) => a + p.x, 0) / ring.length;
	const cy = ring.reduce((a, p) => a + p.y, 0) / ring.length;
	const radii = ring.map((p) => Math.hypot(p.x - cx, p.y - cy));
	return Math.max(...radii) / Math.min(...radii);
}

/** The note scale of the device run, and 1. */
const SCALES = [dump.scale, 1];
/** His arrows whose ends fell near each other: shaft, then a barb, back towards the tip, the other barb (or the head first). */
const ARROWS = ["#82", "#83", "#84", "#87", "#88", "#89", "#91", "#92", "#93"].map((n) => `a887867a${n}`);
const FIGURES: Array<[string, SnappedKind, number]> = [
	["a887867a#73", "pentagon", 5],
	["a887867a#74", "pentagon", 5],
	["a887867a#75", "hexagon", 6],
];

describe("his one-stroke arrows whose ends fall near each other snap to arrows", () => {
	for (const scale of SCALES) {
		it.each(ARROWS)(`%s, held at note scale ${scale}, snaps to an arrow`, (n) => {
			expect(heldKind(n, scale)).toBe("arrow");
		});

		it(`a887867a#87, held at note scale ${scale}, is never a rectangle`, () => {
			expect(heldKind("a887867a#87", scale)).not.toBe("rectangle");
		});
	}
});

describe("his pentagons and hexagon snap to the regular figure, corners uneven", () => {
	for (const scale of SCALES)
		it.each(FIGURES)(`%s, read when the hold fired at note scale ${scale}, snaps to a regular %s`, (n, kind, sides) => {
			const s = heldSnap(n, scale);
			expect(s, `${n} stayed as drawn`).not.toBeNull();
			expect(snapKindOf(s!)).toBe(kind);
			expect(spread(s!.points)).toBeCloseTo(1 / Math.cos(Math.PI / sides), 1);
		});

	it("a887867a#73 at the hold is 8 points shorter than saved, and still snaps to a pentagon", () => {
		expect(saved("a887867a#73").length - atHold("a887867a#73", dump.scale)[0]!.points.length).toBe(8);
		expect(heldKind("a887867a#73", dump.scale)).toBe("pentagon");
	});
});

describe("the rest of what he drew keeps what it did", () => {
	const named = new Set([...ARROWS, ...FIGURES.map(([n]) => n), "a887867a#94"]);
	/** A pentagram try: the star snap may take it. */
	const STAR_TRIES = new Set(["a887867a#72"]);
	for (const s of dump.strokes.filter((x) => !named.has(x.n)))
		it(`${s.n}, held as saved, ${s.base === "none" ? "stays as drawn" : `still snaps to a ${s.base}`}`, () => {
			const pts = saved(s.n);
			const stroke = { id: "replay", tool: "pen", color: "#000000", width: 2, points: pts, bbox: computeBBox(pts, 4), createdAt: 0 } as InkStroke;
			const out = snapStroke(stroke, true);
			const kind = out ? (snapKindOf(out) ?? "?") : "none";
			if (STAR_TRIES.has(s.n) && kind === "star") return;
			expect(kind).toBe(s.base);
		});

	it("a887867a#94, his right-pointing arrow try, snaps to an arrow too", () => {
		for (const scale of SCALES) expect(heldKind("a887867a#94", scale), `scale ${scale}`).toBe("arrow");
	});
});

describe("a one-stroke arrow whose head breaks the hand-arrow bounds stays as drawn", () => {
	const S = 150;
	const TIP = { x: 300, y: 300 };
	const TAIL = { x: TIP.x + S, y: TIP.y };
	/** A barb point `r` shafts from the tip at `deg` off the shaft, above (1) or below (-1) it. */
	const barb = (r: number, deg: number, side: 1 | -1) => ({
		x: TIP.x + r * S * Math.cos((deg * Math.PI) / 180),
		y: TIP.y - side * r * S * Math.sin((deg * Math.PI) / 180),
	});
	/** The pen along straight legs through `path`, a sample every 5 units, held at the end. */
	function heldAs(path: ReadonlyArray<{ x: number; y: number }>): string {
		const pts: InkPoint[] = [];
		for (let c = 0; c < path.length - 1; c++) {
			const a = path[c]!;
			const b = path[c + 1]!;
			const n = Math.max(4, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 5));
			for (let i = 0; i < n; i++) pts.push({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n, pressure: 0.4, t: pts.length * 10 });
		}
		pts.push({ x: TAIL.x, y: TAIL.y, pressure: 0.4, t: pts.length * 10 });
		const stroke = { id: "made", tool: "pen", color: "#000000", width: 2, points: pts, bbox: computeBBox(pts, 4), createdAt: 0 } as InkStroke;
		const out = snapStroke(stroke, true);
		return out ? (snapKindOf(out) ?? "?") : "none";
	}

	it("the pen goes from one barb end to the other without coming back near the tip", () => {
		expect(heldAs([barb(0.85, 35, 1), barb(0.65, 35, 1), barb(0.65, 35, -1), barb(0.85, 35, -1), TIP, TAIL])).toBe("none");
	});

	it("the head, drawn over and over, runs more than three shafts of ink", () => {
		const head = [barb(0.85, 35, 1), { x: TIP.x + 1, y: TIP.y - 1 }, barb(0.8, 35, 1), { x: TIP.x + 1, y: TIP.y + 1 }, barb(0.85, 35, -1)];
		expect(heldAs([...head, TIP, TAIL])).toBe("none");
	});
});
