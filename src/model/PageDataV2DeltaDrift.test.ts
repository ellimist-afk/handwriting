import { describe, expect, it } from "vitest";
import { InkPoint } from "../ink/Stroke";
import { packPointsV2, parsePage, unpackPointsV2 } from "./PageData";

const POINTS: InkPoint[] = [
	{ x: 10, y: 10, pressure: 0.1, t: 0 },
	{ x: 20, y: 20, pressure: 0.2, t: 10 },
	{ x: 30, y: 30, pressure: 0.3, t: 20 },
	{ x: 40, y: 40, pressure: 0.4, t: 30 },
	{ x: 50, y: 50, pressure: 0.5, t: 40 },
	{ x: 60, y: 60, pressure: 0.6, t: 50 },
];

const BAD = 2;
const DX = 0;
const DY = 1;
const DP = 2;
const DT = 3;
const OFFSETS = [DX, DY, DP, DT];

function corrupted(offset: number): unknown[] {
	const flat: unknown[] = packPointsV2(POINTS);
	flat[BAD * 4 + offset] = "junk";
	return flat;
}

function sidecar(flat: unknown[]): string {
	return JSON.stringify({
		schemaVersion: 2,
		pageId: "v2-delta-drift",
		surface: "inline",
		textBoxes: [],
		images: [],
		strokes: [{ id: "s1", tool: "pen", color: "#000", width: 2, createdAt: 1, ptsd: flat }],
	});
}

describe("a v2 delta that does not decode truncates the stroke and marks the file damaged", () => {
	it("the harness holds: clean packing round-trips every sample exactly", () => {
		const clean = unpackPointsV2(packPointsV2(POINTS));
		expect(clean).toHaveLength(POINTS.length);
		expect(clean.map((p) => p.x)).toEqual([10, 20, 30, 40, 50, 60]);
		expect(clean.map((p) => p.pressure)).toEqual([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
		expect(clean.map((p) => p.t)).toEqual([0, 10, 20, 30, 40, 50]);
		const loss = { lost: false };
		unpackPointsV2(packPointsV2(POINTS), loss);
		expect(loss.lost).toBe(false);
	});

	it("stops at the unreadable delta, whichever field it is: the samples before it are exact and none follow", () => {
		for (const offset of OFFSETS) {
			const pts = unpackPointsV2(corrupted(offset));
			expect(pts, `offset ${offset}`).toHaveLength(BAD);
			expect(pts.map((p) => p.x), `offset ${offset}`).toEqual([10, 20]);
			expect(pts.map((p) => p.y), `offset ${offset}`).toEqual([10, 20]);
			expect(pts.map((p) => p.pressure), `offset ${offset}`).toEqual([0.1, 0.2]);
			expect(pts.map((p) => p.t), `offset ${offset}`).toEqual([0, 10]);
		}
	});

	it("reports the loss through the codec's own out-parameter, for every field", () => {
		for (const offset of OFFSETS) {
			const loss = { lost: false };
			unpackPointsV2(corrupted(offset), loss);
			expect(loss.lost, `offset ${offset}`).toBe(true);
		}
	});

	it("the file is reported DAMAGED, so the next save preserves the original instead of overwriting it", () => {
		for (const offset of OFFSETS) {
			const parsed = parsePage(sidecar(corrupted(offset)), "v2-delta-drift");
			expect(parsed.damaged, `offset ${offset}`).toBe(true);
			expect(parsed.problem, `offset ${offset}`).toBeDefined();
			expect(parsed.data.strokes, `offset ${offset}`).toHaveLength(1);
			expect(parsed.data.strokes[0]!.points, `offset ${offset}`).toHaveLength(BAD);
		}
	});

	it("an unreadable FIRST quadruple yields no points at all, and is still reported", () => {
		const flat: unknown[] = packPointsV2(POINTS);
		flat[DP] = "junk";
		const loss = { lost: false };
		expect(unpackPointsV2(flat, loss)).toHaveLength(0);
		expect(loss.lost).toBe(true);
	});

	it("a readable delta whose point is refused still advances the accumulator, so later points do not slide", () => {
		const flat: unknown[] = packPointsV2(POINTS);
		const HUGE = 1e12;
		flat[BAD * 4 + DX] = (flat[BAD * 4 + DX] as number) + HUGE;
		flat[(BAD + 1) * 4 + DX] = (flat[(BAD + 1) * 4 + DX] as number) - HUGE;
		const loss = { lost: false };
		const pts = unpackPointsV2(flat, loss);
		expect(pts.map((p) => p.x)).toEqual([10, 20, 40, 50, 60]);
		expect(pts.map((p) => p.pressure)).toEqual([0.1, 0.2, 0.4, 0.5, 0.6]);
		expect(pts.map((p) => p.t)).toEqual([0, 10, 30, 40, 50]);
		expect(loss.lost).toBe(true);
	});
});
