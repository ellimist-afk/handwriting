import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { InkPoint } from "./Stroke";
import { StrokeBuilder } from "./StrokeBuilder";

// Record 1's pen strokes through the builder at the commit: a light start is cut, a light line is kept whole.

type Sample = [t: number, x: number, y: number, p: number];
const record = JSON.parse(
	readFileSync(fileURLToPath(new URL("./StrokeBuilderLightStart.fixture.json", import.meta.url)), "utf8")
) as { strokes: { partial: boolean; samples: Sample[] }[] };

/** One stroke fed at zoom 1 (client px = world units); `from[i]` is the record sample each accepted point came from. */
function commit(samples: Sample[]): { accepted: InkPoint[]; from: number[]; committed: InkPoint[][] } {
	const b = new StrokeBuilder("pen", "#000000", 2.2);
	b.start(samples[0]![0]);
	const accepted: InkPoint[] = [];
	const from: number[] = [];
	samples.forEach(([t, x, y, p], i) => {
		const point = b.add(x, y, p, t);
		if (point) {
			accepted.push({ ...point });
			from.push(i);
		}
	});
	return { accepted, from, committed: b.finishReleaseFiltered().map((s) => s.points) };
}

const TRIMMED: Record<number, number> = { 3: 7, 6: 5, 9: 2, 15: 4 };
const LIGHT_LINE = [19, 21, 25];

describe("a stroke's light start at the commit (record 1)", () => {
	it("cuts the light start of strokes 3, 6, 9 and 15 (7, 5, 2 and 4 samples), and the kept stroke begins at its first kept sample", () => {
		const seen: string[] = [];
		for (const [n, run] of Object.entries(TRIMMED).map(([k, v]) => [Number(k), v] as const)) {
			const { accepted, from, committed } = commit(record.strokes[n]!.samples);
			const first = committed[0]?.[0];
			const cutAt = first ? accepted.findIndex((p) => p.t === first.t && p.x === first.x && p.y === first.y) : -1;
			seen.push(`stroke ${n}: groups ${committed.length}, first kept sample ${cutAt >= 0 ? from[cutAt] : "none"}, points ${committed[0]?.length ?? 0} of ${accepted.length}`);
			expect(committed.length, seen.join(" | ")).toBe(1);
			expect(cutAt >= 0 ? from[cutAt] : -1, seen.join(" | ")).toBe(run);
			expect(committed[0], seen.join(" | ")).toEqual(accepted.slice(cutAt));
		}
	});

	it("keeps every sample of the light line, strokes 19, 21 and 25", () => {
		for (const n of LIGHT_LINE) {
			const { accepted, committed } = commit(record.strokes[n]!.samples);
			expect(committed, `stroke ${n}: ${committed.map((g) => g.length).join("+")} of ${accepted.length} points`).toEqual([accepted]);
		}
	});

	it("leaves every other stroke byte-same: one stroke holding every accepted point", () => {
		const moved: string[] = [];
		record.strokes.forEach((stroke, n) => {
			if (n in TRIMMED || LIGHT_LINE.includes(n)) return;
			const { accepted, committed } = commit(stroke.samples);
			if (JSON.stringify(committed) !== JSON.stringify([accepted])) moved.push(`stroke ${n}: ${committed.map((g) => g.length).join("+")} of ${accepted.length}`);
		});
		expect(moved).toEqual([]);
	});
});

/** Synthetic stroke: light samples (0.05) at `lead` ms, then 20 firm samples (0.4) 5 ms apart, 2 px steps. */
function syntheticLightStart(lead: number[]): Sample[] {
	const last = lead[lead.length - 1]!;
	const light = lead.map((t, i): Sample => [t, 100 + 2 * i, 200, 0.05]);
	const firm = Array.from({ length: 20 }, (_, k): Sample => [last + 5 * (k + 1), 100 + 2 * (lead.length + k), 200, 0.4]);
	return [...light, ...firm];
}

describe("a synthetic light start at the 50 ms edge", () => {
	it("cuts a light start whose last light sample is 50 ms after the first, and keeps one 51 ms long whole", () => {
		const atEdge = commit(syntheticLightStart([0, 10, 20, 30, 40, 50]));
		expect(atEdge.committed, `50 ms: ${atEdge.committed.map((g) => g.length).join("+")} of ${atEdge.accepted.length} points`).toEqual([atEdge.accepted.slice(6)]);
		const over = commit(syntheticLightStart([0, 10, 20, 30, 40, 51]));
		expect(over.committed, `51 ms: ${over.committed.map((g) => g.length).join("+")} of ${over.accepted.length} points`).toEqual([over.accepted]);
	});

	it("cuts a light rest on one spot, 100 ms long, to its one stored sample, and keeps every later sample", () => {
		const rest = Array.from({ length: 11 }, (_, k): Sample => [10 * k, 100, 200, 0.05]);
		const move = Array.from({ length: 20 }, (_, k): Sample => [105 + 5 * k, 102 + 2 * k, 200, 0.4]);
		const { accepted, committed } = commit([...rest, ...move]);
		expect(accepted.length, "the rest is stored as one sample").toBe(21);
		expect(committed, `rest: ${committed.map((g) => g.length).join("+")} of ${accepted.length} points`).toEqual([accepted.slice(1)]);
	});
});
