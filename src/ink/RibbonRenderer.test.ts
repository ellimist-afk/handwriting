import { describe, expect, it } from "vitest";
import { CameraState } from "../camera/coordinates";
import { RibbonPt } from "./Ribbon";
import { fillRibbon, signedArea } from "./RibbonRenderer";

const CAM: CameraState = { x: 0, y: 0, zoom: 1 };

type Quad = Array<[number, number]>;

function recordingCtx() {
	const quads: Quad[] = [];
	const arcs: boolean[] = [];
	let current: Quad | null = null;
	let fills = 0;
	const endSubpath = () => {
		if (current && current.length === 4) quads.push(current);
		current = null;
	};
	const ctx = {
		fillStyle: "",
		beginPath() {},
		moveTo(x: number, y: number) {
			endSubpath();
			current = [[x, y]];
		},
		lineTo(x: number, y: number) {
			current?.push([x, y]);
		},
		closePath() {
			endSubpath();
		},
		arc(
			_x: number,
			_y: number,
			_r: number,
			_a0: number,
			_a1: number,
			anticlockwise?: boolean
		) {
			arcs.push(anticlockwise === true);
		},
		fill() {
			endSubpath();
			fills++;
		},
	};
	return {
		ctx: ctx as unknown as CanvasRenderingContext2D,
		quads,
		arcs,
		get fills() {
			return fills;
		},
	};
}

function straightish(): RibbonPt[] {
	const pts: RibbonPt[] = [];
	for (let i = 0; i < 8; i++) pts.push({ x: 10 + i * 6, y: 20 + i, hw: 2 });
	return pts;
}

function stationaryThenLoop(): RibbonPt[] {
	const pts: RibbonPt[] = [
		{ x: 100, y: 100, hw: 4 },
		{ x: 100, y: 100, hw: 4 },
		{ x: 100, y: 100, hw: 4 },
	];
	const r = 3;
	for (let k = 0; k <= 12; k++) {
		const a = (k / 12) * Math.PI * 2;
		pts.push({ x: 100 + r * Math.cos(a), y: 100 + r * Math.sin(a), hw: 4 });
	}
	return pts;
}

const EPS = 1e-9;

describe("fillRibbon winding is enforced, never guessed", () => {
	it("well-behaved stroke: all quads negative, all discs anticlockwise", () => {
		const rec = recordingCtx();
		fillRibbon(rec.ctx, CAM, straightish(), "#000");
		expect(rec.quads.length).toBeGreaterThan(0);
		for (const q of rec.quads) {
			expect(signedArea(q)).toBeLessThanOrEqual(EPS);
		}
		expect(rec.arcs.length).toBeGreaterThanOrEqual(2);
		expect(rec.arcs.every((a) => a)).toBe(true);
		expect(rec.fills).toBe(1);
	});

	it("stationary start into a tight loop: nothing in the path can subtract", () => {
		const rec = recordingCtx();
		fillRibbon(rec.ctx, CAM, stationaryThenLoop(), "#000");
		for (const q of rec.quads) {
			expect(signedArea(q)).toBeLessThanOrEqual(EPS);
		}
		expect(rec.arcs.length).toBeGreaterThan(2);
		expect(rec.arcs.every((a) => a)).toBe(true);
	});

	it("a dot still renders as one disc", () => {
		const rec = recordingCtx();
		fillRibbon(rec.ctx, CAM, [{ x: 5, y: 5, hw: 2 }], "#000");
		expect(rec.arcs.length).toBe(1);
		expect(rec.fills).toBe(1);
	});
});

describe("signedArea", () => {
	it("distinguishes the two windings and the degenerate quad", () => {
		const ccw: Quad = [
			[0, 0],
			[10, 0],
			[10, 10],
			[0, 10],
		];
		const cw = [...ccw].reverse();
		expect(signedArea(ccw)).toBeGreaterThan(0);
		expect(signedArea(cw)).toBeLessThan(0);
		expect(
			signedArea([
				[5, 5],
				[5, 5],
				[5, 5],
				[5, 5],
			])
		).toBe(0);
	});
});


function argRecordingCtx() {
	const quads: Quad[] = [];
	const arcs: Array<{ x: number; y: number; r: number; anticlockwise: boolean }> = [];
	let current: Quad | null = null;
	const endSubpath = () => {
		if (current && current.length === 4) quads.push(current);
		current = null;
	};
	const ctx = {
		fillStyle: "",
		beginPath() {},
		moveTo(x: number, y: number) {
			endSubpath();
			current = [[x, y]];
		},
		lineTo(x: number, y: number) {
			current?.push([x, y]);
		},
		closePath() {
			endSubpath();
		},
		arc(x: number, y: number, r: number, _a0: number, _a1: number, anticlockwise?: boolean) {
			arcs.push({ x, y, r, anticlockwise: anticlockwise === true });
		},
		fill() {
			endSubpath();
		},
	};
	return { ctx: ctx as unknown as CanvasRenderingContext2D, quads, arcs };
}

function polygoniseArc(
	a: { x: number; y: number; r: number; anticlockwise: boolean },
	steps = 64
): Quad {
	const out: Quad = [];
	for (let k = 0; k < steps; k++) {
		const t = ((k / steps) * Math.PI * 2) * (a.anticlockwise ? -1 : 1);
		out.push([a.x + a.r * Math.cos(t), a.y + a.r * Math.sin(t)]);
	}
	return out;
}

function unevenCorner(): RibbonPt[] {
	return [
		{ x: 0, y: 0, hw: 2 },
		{ x: 12, y: 0, hw: 2 },
		{ x: 13, y: 6, hw: 2 },
		{ x: 13, y: 20, hw: 2 },
	];
}

describe("the raw path offsets per segment", () => {
	it("a disc winds the same way as a normalised quad, so it can only add", () => {
		const rec = argRecordingCtx();
		fillRibbon(rec.ctx, CAM, unevenCorner(), "#000", true);
		expect(rec.quads.length).toBeGreaterThan(0);
		expect(rec.arcs.length).toBeGreaterThan(0);
		const quadSign = Math.sign(signedArea(rec.quads[0]!));
		expect(quadSign).toBe(-1);
		for (const a of rec.arcs) {
			expect(Math.sign(signedArea(polygoniseArc(a)))).toBe(quadSign);
		}
	});

	it("each quad's sides are perpendicular to its OWN segment", () => {
		const pts = unevenCorner();
		const rec = argRecordingCtx();
		fillRibbon(rec.ctx, CAM, pts, "#000", true);
		expect(rec.quads).toHaveLength(pts.length - 1);
		for (let i = 0; i < rec.quads.length; i++) {
			const q = rec.quads[i]!;
			const dx = pts[i + 1]!.x - pts[i]!.x;
			const dy = pts[i + 1]!.y - pts[i]!.y;
			const len = Math.hypot(dx, dy);
			const offsets = q
				.map(([x, y]) => [x - pts[i]!.x, y - pts[i]!.y] as const)
				.filter(([ox, oy]) => Math.hypot(ox, oy) <= pts[i]!.hw + 1e-9);
			expect(offsets).toHaveLength(2);
			for (const [ox, oy] of offsets) {
				expect((ox * dx + oy * dy) / len).toBeCloseTo(0, 9);
				expect(Math.hypot(ox, oy)).toBeCloseTo(pts[i]!.hw, 9);
			}
		}
	});

	it("puts a disc at every join, at any zoom", () => {
		const pts: RibbonPt[] = [];
		for (let i = 0; i < 40; i++) pts.push({ x: i * 0.15, y: (i % 3) * 0.05, hw: 1 });
		for (const zoom of [0.05, 1, 4]) {
			const rec = argRecordingCtx();
			fillRibbon(rec.ctx, { x: 0, y: 0, zoom }, pts, "#000", true);
			expect(rec.arcs).toHaveLength(pts.length);
		}
	});

	it("leaves the smoothed path on the shared normal and the 12 degree threshold", () => {
		const pts = unevenCorner();
		const smoothed = argRecordingCtx();
		fillRibbon(smoothed.ctx, CAM, pts, "#000");
		const raw = argRecordingCtx();
		fillRibbon(raw.ctx, CAM, pts, "#000", true);
		expect(smoothed.quads).toHaveLength(raw.quads.length);
		expect(smoothed.quads).not.toEqual(raw.quads);
		expect(smoothed.arcs.length).toBeLessThan(raw.arcs.length);
	});

	it("keeps every raw quad negatively wound, degenerate points included", () => {
		const rec = argRecordingCtx();
		fillRibbon(rec.ctx, CAM, stationaryThenLoop(), "#000", true);
		for (const q of rec.quads) expect(signedArea(q)).toBeLessThanOrEqual(EPS);
		for (const a of rec.arcs) expect(a.anticlockwise).toBe(true);
	});
});
