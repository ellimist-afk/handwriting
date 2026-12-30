import { describe, expect, it } from "vitest";
import { splitStrokeByCircle } from "../ink/Eraser";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { cutPair } from "./InlineInkStoreLoad";

function seeded(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const stroke = (id: string, points: InkPoint[]): InkStroke => ({ id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) });
const saved = (...strokes: InkStroke[]): InkStroke[] => parsePage(serializePage({ ...emptyPage("p"), surface: "inline", strokes }), "p").data.strokes;
const moved = (s: InkStroke, dx: number, dy: number): InkStroke => saved({ ...s, points: s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) })[0]!;

function penLine(next: () => number): InkStroke {
	const angle = next() * Math.PI * 2, gap = 0.3 + next() * 5.7, count = 24 + Math.floor(next() * 30);
	let x = next() * 900, y = next() * 900, t = 0, pressure = 0.3 + next() * 0.3;
	return stroke("line", Array.from({ length: count }, () => {
		const turn = angle + (next() - 0.5) * 0.8;
		x += Math.cos(turn) * gap;
		y += Math.sin(turn) * gap;
		t += 2 + next() * 12;
		pressure = Math.min(1, Math.max(0.05, pressure + (next() - 0.5) * 0.06));
		return { x, y, pressure, t, tiltX: next() * 40, tiltY: next() * 40 };
	}));
}

function halves(s: InkStroke, at: number, reach: number, off: number, ids: [string, string]): [InkStroke, InkStroke] | null {
	const p = s.points[at]!;
	let n = 0;
	const pieces = splitStrokeByCircle(s, p.x, p.y + off, reach, () => ids[n++] ?? "more");
	return pieces.length === 2 ? [pieces[0]!, pieces[1]!] : null;
}

function cutAndCutAgain(next: () => number, off: number) {
	const line = penLine(next);
	const here = halves(line, Math.floor(line.points.length * 0.7), 1 + next() * 6, off, ["leaf", "rest"]);
	if (!here || here[0].points.length < 6) return null;
	const [leaf] = saved(here[0]);
	const there = halves(leaf!, Math.floor(leaf!.points.length / 2), 0.4 + next() * 3, off, ["left", "right"]);
	if (!there) return null;
	const [left, right] = saved(...there);
	return { leaf: leaf!, held: here[0], left: left!, right: right! };
}

describe.each([["on the line", 0], ["half a pixel off it", 0.5]] as const)("4000 seeded lines, both rings' centres %s", (_, off) => {
	const next = seeded(20261222 + off * 2);
	const cases: NonNullable<ReturnType<typeof cutAndCutAgain>>[] = [];
	for (let tries = 0; cases.length < 4000 && tries < 40_000; tries++) {
		const made = cutAndCutAgain(next, off);
		if (made) cases.push(made);
	}

	it("a true pair is always proven", () => {
		expect(cases.length, "premise: enough lines").toBe(4000);
		expect(cases.filter((c) => !cutPair(c.leaf, c.left, c.right, true)).length).toBe(0);
	});

	it("never with one half, or both, moved by a hundredth", () => {
		let proven = 0;
		for (const c of cases) {
			for (const [dx, dy] of [[0.01, 0], [-0.01, 0], [0, 0.01], [0, -0.01]] as const) {
				if (cutPair(c.leaf, moved(c.left, dx, dy), c.right, true)) proven++;
				if (cutPair(c.leaf, c.left, moved(c.right, dx, dy), true)) proven++;
				if (cutPair(c.leaf, moved(c.left, dx, dy), moved(c.right, dx, dy), true)) proven++;
			}
		}
		expect(proven).toBe(0);
	});

	it("never with a half, or both, of another line drawn at the same time", () => {
		let proven = 0;
		cases.forEach((c, i) => {
			const other = cases[(i + 1) % cases.length]!;
			if (cutPair(c.leaf, other.left, other.right, true)) proven++;
			if (cutPair(c.leaf, c.left, other.right, true)) proven++;
			if (cutPair(c.leaf, other.left, c.right, true)) proven++;
		});
		expect(proven).toBe(0);
	});
});

describe("the end a cut left", () => {
	const flat = (upright: boolean): InkStroke => stroke("leaf", Array.from({ length: 12 }, (_, i) => ({ x: upright ? 50 : i * 4, y: upright ? i * 4 : 50, pressure: 0.5, t: i * 8 })));
	const pair = (upright: boolean): [InkStroke, InkStroke] => {
		const [left, right] = saved(...halves(flat(upright), 6, 3, 0, ["left", "right"])!);
		return [left!, right!];
	};
	const withEnd = (s: InkStroke, by: Partial<InkPoint>): InkStroke => ({
		...s,
		points: s.points.map((p, i) => (i < s.points.length - 1 ? p : { ...p, x: p.x + (by.x ?? 0), y: p.y + (by.y ?? 0), pressure: p.pressure + (by.pressure ?? 0), t: p.t + (by.t ?? 0) })),
	});

	it.each([["level", false], ["upright", true]] as const)("a %s line: where the cut can put it is proven, a whole step beside it is not", (_, upright) => {
		const [left, right] = pair(upright);
		expect(cutPair(flat(upright), left, right, true), "premise: the pair is proven").toBe(true);
		const across = upright ? "x" : "y", along = upright ? "y" : "x";
		for (const by of [0.01, -0.01]) {
			expect(cutPair(flat(upright), withEnd(left, { [across]: by }), right, true), `${across} ${by}`).toBe(false);
			expect(cutPair(flat(upright), withEnd(left, { pressure: by / 10 }), right, true), `pressure ${by / 10}`).toBe(false);
		}
		for (const t of [1, -1]) expect(cutPair(flat(upright), withEnd(left, { t: 2 * t }), right, true), `t ${2 * t}`).toBe(false);
		expect(cutPair(flat(upright), withEnd(left, { [along]: 1 }), right, true), "a pixel on, the time left as it was").toBe(false);
	});

	it("a right half that begins before the left one ends is no pair", () => {
		const s = flat(false);
		const [left] = saved(...halves(s, 8, 3, 0, ["left", "x"])!);
		const [, right] = saved(...halves(s, 4, 3, 0, ["y", "right"])!);
		expect(cutPair(s, left!, right!, true)).toBe(false);
	});
});
