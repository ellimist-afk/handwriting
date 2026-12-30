import { describe, expect, it } from "vitest";
import { snapKindOf, snapStroke } from "./ShapeSnap";
import { computeBBox, type InkPoint, type InkStroke } from "./Stroke";
import { StrokeBuilder } from "./StrokeBuilder";

interface Q {
	x: number;
	y: number;
}

function pen(path: readonly Q[]): InkPoint[] {
	const out: InkPoint[] = [{ x: path[0]!.x, y: path[0]!.y, pressure: 0.6, t: 0 }];
	let run = 0;
	for (let i = 1; i < path.length; i++) {
		const a = path[i - 1]!;
		const b = path[i]!;
		const d = Math.hypot(b.x - a.x, b.y - a.y);
		const k = Math.max(2, Math.ceil(d / 8));
		for (let j = 1; j <= k; j++) {
			run += d / k;
			const x = Math.round((a.x + ((b.x - a.x) * j) / k) * 100) / 100;
			const y = Math.round((a.y + ((b.y - a.y) * j) / k) * 100) / 100;
			out.push({ x, y, pressure: 0.6, t: Math.round((run / 380) * 1000) });
		}
	}
	return out;
}

function heldKind(points: InkPoint[]): string {
	const stroke = { id: "made", tool: "pen", color: "#000000", width: 2, points, bbox: computeBBox(points, 4), createdAt: 0 } as InkStroke;
	const out = snapStroke(stroke, true);
	return out ? (snapKindOf(out) ?? "?") : "none";
}

const S = 31;

function roughBox(r: number, tall: boolean, c0: number, dir: 1 | -1, phase: number, over = 0, short = S): Q[] {
	const W = tall ? short : r * short;
	const H = tall ? r * short : short;
	const box: Q[] = [
		{ x: 0, y: 0 },
		{ x: W, y: 0 },
		{ x: W, y: H },
		{ x: 0, y: H },
	];
	const off: Q[] = [
		{ x: 2, y: -3 },
		{ x: 0, y: 2 },
		{ x: -2, y: 0 },
		{ x: 0, y: -1 },
	];
	const at = (k: number): number => (((c0 + dir * k) % 4) + 4) % 4;
	const start = box[at(0)]!;
	const next = box[at(1)]!;
	const first = Math.hypot(next.x - start.x, next.y - start.y);
	const ux = (next.x - start.x) / first;
	const uy = (next.y - start.y) / first;
	const path: Q[] = [{ x: start.x + ux * phase, y: start.y + uy * phase }];
	for (let k = 1; k <= 4; k++) path.push({ x: box[at(k)]!.x + off[at(k)]!.x, y: box[at(k)]!.y + off[at(k)]!.y });
	if (phase + over > 0) path.push({ x: start.x + ux * (phase + over), y: start.y + uy * (phase + over) });
	return path;
}

function phaseOf(r: number, ph: number, of = 8, short = S): number {
	return 3 + (ph / of) * ((2 * (short + r * short)) / 64);
}

function turned(path: readonly Q[], deg: number): Q[] {
	const c = Math.cos((deg * Math.PI) / 180);
	const s = Math.sin((deg * Math.PI) / 180);
	return path.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
}

function rowMisses(r: number, want: string, phases: number, make: (tall: boolean, c0: number, dir: 1 | -1, ph: number) => Q[]): string[] {
	const misses: string[] = [];
	for (const tall of [false, true])
		for (let c0 = 0; c0 < 4; c0++)
			for (const dir of [1, -1] as const)
				for (let ph = 0; ph < phases; ph++) {
					const kind = heldKind(pen(make(tall, c0, dir, ph)));
					if (kind !== want) misses.push(`${r}:1 ${tall ? "tall" : "wide"} corner ${c0} ${dir === 1 ? "clockwise" : "anticlockwise"} phase ${ph}: ${kind}`);
				}
	return misses;
}

const FILM_BOX: Q[] = [
	{ x: 306.33, y: 319.5 },
	{ x: 479.33, y: 321.5 },
	{ x: 477.33, y: 350.83 },
	{ x: 303.33, y: 349.83 },
	{ x: 305.33, y: 316.5 },
];

describe("the recorded box round a typed line snaps to a rectangle", () => {
	it("its five pen points, sampled as the kit drew them, snap to a rectangle", () => {
		expect(heldKind(pen(FILM_BOX))).toBe("rectangle");
	});

	it("through the pen's stroke builder, they snap to the rectangle of the box the pen drew round", () => {
		const b = new StrokeBuilder("pen", "#000000", 2);
		b.start(1000);
		for (const p of pen(FILM_BOX)) b.add(p.x, p.y, p.pressure, 1000 + p.t);
		const strokes = b.snapshotReleaseFiltered();
		expect(strokes.length).toBe(1);
		const out = snapStroke(strokes[0]!, true);
		expect(out ? snapKindOf(out) : "none").toBe("rectangle");
		const box = (pts: readonly Q[]): number[] => [
			Math.min(...pts.map((p) => p.x)),
			Math.min(...pts.map((p) => p.y)),
			Math.max(...pts.map((p) => p.x)),
			Math.max(...pts.map((p) => p.y)),
		];
		const drawn = box(strokes[0]!.points);
		box(out!.points).forEach((v, i) => expect(v).toBeCloseTo(drawn[i]!, 2));
	});
});

describe("a rough box, every start corner, both ways round, wide and tall, eight start phases, snaps to a rectangle", () => {
	for (const r of [1, 1.5, 2, 3, 4, 4.5, 5, 5.5, 6])
		it(`sides ${r}:1 snap to a rectangle`, () => {
			expect(rowMisses(r, "rectangle", 8, (tall, c0, dir, ph) => roughBox(r, tall, c0, dir, phaseOf(r, ph)))).toEqual([]);
		});

	for (const r of [7, 8, 10, 12, 16, 20, 24])
		it(`thinner, sides ${r}:1, snap to a rectangle (as drawn is allowed; never a triangle or an ellipse)`, () => {
			expect(rowMisses(r, "rectangle", 8, (tall, c0, dir, ph) => roughBox(r, tall, c0, dir, phaseOf(r, ph)))).toEqual([]);
		});
});

describe("a rough box turned a little, or closed short or past its start, snaps to a rectangle", () => {
	for (const r of [4, 6, 10, 24])
		for (const deg of [-6, -3, 3, 6])
			it(`sides ${r}:1 turned ${deg} degrees snap to a rectangle`, () => {
				expect(rowMisses(r, "rectangle", 4, (tall, c0, dir, ph) => turned(roughBox(r, tall, c0, dir, phaseOf(r, ph, 4)), deg))).toEqual([]);
			});

	for (const r of [4, 6, 10, 24])
		for (const over of [-6, -3, 4, 10])
			it(`sides ${r}:1 ending ${over < 0 ? `${-over} short of` : `${over} past`} the start snap to a rectangle`, () => {
				expect(rowMisses(r, "rectangle", 4, (tall, c0, dir, ph) => roughBox(r, tall, c0, dir, phaseOf(r, ph, 4), over))).toEqual([]);
			});
});

describe("a drawn right triangle at 4:1 and 6:1 gives what it gave before the thin-box fix", () => {
	const BEFORE: Record<number, string> = {
		4: "t".repeat(192),
		6: "ttttttntttntnttnttnttttnttttntnntttnttttnttntttttttntnttnttntttnttnttnttnntnttttnttntnntttttnttntnttntttnttnttnttntttttnttttntnttttttnttntnnttttnttntnttttttntttttntttntnttntttttnntttttttttntnn",
	};
	for (const r of [4, 6])
		it(`right triangles ${r}:1, the right angle at each corner, wide and tall, each start vertex, both ways, four phases`, () => {
			let got = "";
			for (const tall of [false, true]) {
				const W = tall ? S : r * S;
				const H = tall ? r * S : S;
				const box: Q[] = [
					{ x: 0, y: 0 },
					{ x: W, y: 0 },
					{ x: W, y: H },
					{ x: 0, y: H },
				];
				for (let rc = 0; rc < 4; rc++) {
					const tri = [box[(rc + 3) % 4]!, box[rc]!, box[(rc + 1) % 4]!];
					for (let c0 = 0; c0 < 3; c0++)
						for (const dir of [1, -1])
							for (let ph = 0; ph < 4; ph++) {
								const at = (k: number): Q => tri[(((c0 + dir * k) % 3) + 3) % 3]!;
								const a = at(0);
								const b = at(1);
								const c = at(2);
								const len = Math.hypot(b.x - a.x, b.y - a.y);
								const p = 3 + ph * 4;
								const start = { x: a.x + ((b.x - a.x) / len) * p, y: a.y + ((b.y - a.y) / len) * p };
								got += heldKind(pen([start, { x: b.x + 1, y: b.y - 1 }, { x: c.x - 1, y: c.y + 1 }, { x: a.x + 1, y: a.y }, start])).slice(0, 1);
							}
				}
			}
			expect(got).toBe(BEFORE[r]);
		});
});

describe("round and crossing figures near a thin box keep what they gave", () => {
	function outline(a: number, b: number, st: number, dir: number, lead: number, f: (c: number) => number, g: (s: number) => number): Q[] {
		const path: Q[] = [];
		for (let k = 0; k <= 48; k++) {
			const th = (st * Math.PI) / 4 + lead + (dir * 2 * Math.PI * k) / 48;
			path.push({ x: a * f(Math.cos(th)), y: b * g(Math.sin(th)) });
		}
		return path;
	}
	function kinds(r: number, make: (a: number, b: number, st: number, dir: number) => Q[]): string[] {
		const got = new Set<string>();
		for (const tall of [false, true])
			for (let st = 0; st < 8; st++)
				for (const dir of [1, -1]) {
					const a = tall ? S / 2 : (r * S) / 2;
					const b = tall ? (r * S) / 2 : S / 2;
					got.add(heldKind(pen(make(a, b, st, dir))));
				}
		return [...got].sort();
	}

	for (const r of [1, 1.5, 2, 3, 4, 6, 8, 12])
		it(`a wobbly ellipse ${r}:1 snaps to ${r === 1 ? "a circle" : "an ellipse"}`, () => {
			const wobbly = (a: number, b: number, st: number, dir: number): Q[] => {
				const path: Q[] = [];
				for (let k = 0; k <= 48; k++) {
					const th = (st * Math.PI) / 4 + (dir * 2 * Math.PI * k) / 48;
					const w = 1 + 0.03 * Math.sin(3 * th + 1);
					path.push({ x: a * w * Math.cos(th), y: b * w * Math.sin(th) });
				}
				return path;
			};
			expect(kinds(r, wobbly)).toEqual([r === 1 ? "circle" : "ellipse"]);
		});

	for (const p of [2.5, 3])
		for (const r of [1, 1.5, 2, 3, 4, 6])
			it(`a rounded square, power ${p}, ${r}:1 snaps to ${r === 1 ? "a circle" : "an ellipse"}`, () => {
				const bend = (v: number): number => Math.sign(v) * Math.abs(v) ** (2 / p);
				expect(kinds(r, (a, b, st, dir) => outline(a, b, st, dir, 0.1, bend, bend))).toEqual([r === 1 ? "circle" : "ellipse"]);
			});

	for (const r of [4, 6, 8, 12, 24])
		it(`a thin bow-tie ${r}:1, corner to far corner and back across, stays as drawn`, () => {
			const L = r * S;
			const got = new Set<string>();
			for (let ph = 0; ph < 4; ph++) {
				const p = ph * 3;
				got.add(heldKind(pen([{ x: p, y: p / r }, { x: L, y: S }, { x: L + 1, y: 0 }, { x: 0, y: S + 1 }, { x: 1, y: 0 }, { x: p + 2, y: (p + 2) / r }])));
			}
			expect([...got]).toEqual(["none"]);
		});
});

describe("a rough box whose pen runs on past a corner snaps to a rectangle to 6:1, and to a rectangle or as drawn when thinner, never a triangle or an ellipse", () => {
	const LONG = [176, 186, 310, 744];
	const PAST = [0.1, 0.2, 0.3, 0.4];

	function roundFrom(L: number, tall: boolean, c0: number, dir: 1 | -1, phase: number, short: number): { begin: Q; corners: Q[] } {
		const W = tall ? short : L;
		const H = tall ? L : short;
		const box: Q[] = [
			{ x: 0, y: 0 },
			{ x: W, y: 0 },
			{ x: W, y: H },
			{ x: 0, y: H },
		];
		const off: Q[] = [
			{ x: 2, y: -3 },
			{ x: 0, y: 2 },
			{ x: -2, y: 0 },
			{ x: 0, y: -1 },
		];
		const at = (k: number): number => (((c0 + dir * k) % 4) + 4) % 4;
		const start = box[at(0)]!;
		const next = box[at(1)]!;
		const first = Math.hypot(next.x - start.x, next.y - start.y);
		const begin = { x: start.x + ((next.x - start.x) / first) * phase, y: start.y + ((next.y - start.y) / first) * phase };
		const corners = [1, 2, 3, 4].map((k) => ({ x: box[at(k)]!.x + off[at(k)]!.x, y: box[at(k)]!.y + off[at(k)]!.y }));
		return { begin, corners };
	}

	function onPast(p: Q, c: Q, past: number): Q {
		const d = Math.hypot(c.x - p.x, c.y - p.y);
		return { x: c.x + ((c.x - p.x) / d) * past, y: c.y + ((c.y - p.y) / d) * past };
	}

	function closeRunsPast(L: number, tall: boolean, c0: number, dir: 1 | -1, phase: number, past: number, short = S): Q[] {
		const { begin, corners } = roundFrom(L, tall, c0, dir, phase, short);
		return [begin, ...corners, onPast(corners[2]!, corners[3]!, past)];
	}

	function sideRunsPast(L: number, tall: boolean, c0: number, dir: 1 | -1, phase: number, at: number, past: number, short = S): Q[] {
		const { begin, corners } = roundFrom(L, tall, c0, dir, phase, short);
		const path: Q[] = [begin];
		corners.forEach((c, i) => {
			const before = path[path.length - 1]!;
			path.push(c);
			if (i + 1 === at) path.push(onPast(before, c, past), c);
		});
		path.push(begin);
		return path;
	}

	function outside(L: number, allowed: readonly string[], make: (tall: boolean, c0: number, dir: 1 | -1, phase: number) => Q[], short = S, phases = 4): string[] {
		const misses: string[] = [];
		for (const tall of [false, true])
			for (let c0 = 0; c0 < 4; c0++)
				for (const dir of [1, -1] as const)
					for (let ph = 0; ph < phases; ph++) {
						const kind = heldKind(pen(make(tall, c0, dir, phaseOf(L / short, ph, phases, short))));
						if (!allowed.includes(kind)) misses.push(`${L} x ${short} ${tall ? "tall" : "wide"} corner ${c0} ${dir === 1 ? "clockwise" : "anticlockwise"} phase ${ph}: ${kind}`);
					}
		return misses;
	}

	for (const L of LONG)
		for (const past of PAST) {
			const allowed = L <= 6 * S ? ["rectangle"] : ["rectangle", "none"];
			const want = L <= 6 * S ? "a rectangle" : "a rectangle or as drawn";
			it(`sides ${L} x ${S}, the close runs straight on ${past} of the short side past the start corner: ${want}`, () => {
				expect(outside(L, allowed, (tall, c0, dir, phase) => closeRunsPast(L, tall, c0, dir, phase, past * S))).toEqual([]);
			});
			it(`sides ${L} x ${S}, a side runs on ${past} of the short side past each corner and comes back: ${want}`, () => {
				const misses = [1, 2, 3, 4].flatMap((at) =>
					outside(L, allowed, (tall, c0, dir, phase) => sideRunsPast(L, tall, c0, dir, phase, at, past * S)).map((m) => `corner ${at} along: ${m}`)
				);
				expect(misses).toEqual([]);
			});
		}

	for (const short of [16, 60])
		for (const r of [6, 10, 24])
			for (const past of PAST) {
				const L = r * short;
				const allowed = r <= 6 ? ["rectangle"] : ["rectangle", "none"];
				const want = r <= 6 ? "a rectangle" : "a rectangle or as drawn";
				it(`sides ${L} x ${short}, the close runs straight on ${past} of the short side past the start corner: ${want}`, () => {
					expect(outside(L, allowed, (tall, c0, dir, phase) => closeRunsPast(L, tall, c0, dir, phase, past * short, short), short)).toEqual([]);
				});
				it(`sides ${L} x ${short}, a side runs on ${past} of the short side past each corner and comes back: ${want}`, () => {
					const misses = [1, 2, 3, 4].flatMap((at) =>
						outside(L, allowed, (tall, c0, dir, phase) => sideRunsPast(L, tall, c0, dir, phase, at, past * short, short), short).map((m) => `corner ${at} along: ${m}`)
					);
					expect(misses).toEqual([]);
				});
			}

	for (const short of [16, S, 60])
		it(`sides ${24 * short} x ${short}, eight start phases, the close runs straight on 0.1 to 0.5 of the short side past the start corner: a rectangle or as drawn`, () => {
			const L = 24 * short;
			const misses = [0.1, 0.2, 0.3, 0.4, 0.5].flatMap((past) =>
				outside(L, ["rectangle", "none"], (tall, c0, dir, phase) => closeRunsPast(L, tall, c0, dir, phase, past * short, short), short, 8).map((m) => `past ${past}: ${m}`)
			);
			expect(misses).toEqual([]);
		});
});

describe("with a short side of 16 or of 60, the same rough box keeps bounds 1 and 2, and the figures near it keep what they gave", () => {
	function sizedMisses(short: number, r: number, allowed: readonly string[], phases = 8, over = 0): string[] {
		const misses: string[] = [];
		for (const tall of [false, true])
			for (let c0 = 0; c0 < 4; c0++)
				for (const dir of [1, -1] as const)
					for (let ph = 0; ph < phases; ph++) {
						const kind = heldKind(pen(roughBox(r, tall, c0, dir, phaseOf(r, ph, phases, short), over, short)));
						if (!allowed.includes(kind)) misses.push(`short ${short} ${r}:1 ${tall ? "tall" : "wide"} corner ${c0} ${dir === 1 ? "clockwise" : "anticlockwise"} phase ${ph}: ${kind}`);
					}
		return misses;
	}

	for (const short of [16, 60])
		for (const r of [1, 1.5, 2, 3, 4, 4.5, 5, 5.5, 6, 7, 8, 10, 12, 16, 20, 24])
			it(`short side ${short}, sides ${r}:1: ${r <= 6 ? "a rectangle" : "a rectangle or as drawn"}`, () => {
				expect(sizedMisses(short, r, r <= 6 ? ["rectangle"] : ["rectangle", "none"])).toEqual([]);
			});

	for (const short of [16, 60])
		for (const r of [4, 6, 10, 24])
			for (const over of [-6, -3, 4, 10])
				it(`short side ${short}, sides ${r}:1 ending ${over < 0 ? `${-over} short of` : `${over} past`} the start: ${r <= 6 ? "a rectangle" : "a rectangle or as drawn"}`, () => {
					expect(sizedMisses(short, r, r <= 6 ? ["rectangle"] : ["rectangle", "none"], 4, over)).toEqual([]);
				});

	for (const short of [16, 60])
		for (const r of [1, 1.5, 2, 3, 4, 6, 8, 12])
			it(`short side ${short}, a wobbly ellipse ${r}:1 snaps to ${r === 1 ? "a circle" : "an ellipse"}`, () => {
				const got = new Set<string>();
				for (const tall of [false, true])
					for (let st = 0; st < 8; st++)
						for (const dir of [1, -1]) {
							const a = tall ? short / 2 : (r * short) / 2;
							const b = tall ? (r * short) / 2 : short / 2;
							const path: Q[] = [];
							for (let k = 0; k <= 48; k++) {
								const th = (st * Math.PI) / 4 + (dir * 2 * Math.PI * k) / 48;
								const w = 1 + 0.03 * Math.sin(3 * th + 1);
								path.push({ x: a * w * Math.cos(th), y: b * w * Math.sin(th) });
							}
							got.add(heldKind(pen(path)));
						}
				expect([...got]).toEqual([r === 1 ? "circle" : "ellipse"]);
			});

	const BEFORE: Record<string, string> = {
		"16 4": "t".repeat(192),
		"16 6": "ttttnnttnntttnntttnnntttttttnnnnttntttttnnnnttttttnnntttttnttttttttttnnnnnnnttttttntnnnnttttnnntnnnttttttttnnttntttttnttttttntnnttttnnttnnnnttttttttnttntnttttttnntnnttttnntttttnnnntttnttttnnnn",
		"60 4": "t".repeat(192),
		"60 6": "tntttntttttttttttttttnttttntnnttnttntttttntttnttttttnttntntttttttnttttnttnttttttttttttnttntttnttttnttttttntttnttnttttttttntttntttnttnttnnttntttttntttttntttttntttntttntttntttttttntttntttttntntt",
	};
	for (const short of [16, 60])
		for (const r of [4, 6])
			it(`short side ${short}, right triangles ${r}:1 give what they gave before the thin-box fix`, () => {
				let got = "";
				for (const tall of [false, true]) {
					const W = tall ? short : r * short;
					const H = tall ? r * short : short;
					const box: Q[] = [
						{ x: 0, y: 0 },
						{ x: W, y: 0 },
						{ x: W, y: H },
						{ x: 0, y: H },
					];
					for (let rc = 0; rc < 4; rc++) {
						const tri = [box[(rc + 3) % 4]!, box[rc]!, box[(rc + 1) % 4]!];
						for (let c0 = 0; c0 < 3; c0++)
							for (const dir of [1, -1])
								for (let ph = 0; ph < 4; ph++) {
									const at = (k: number): Q => tri[(((c0 + dir * k) % 3) + 3) % 3]!;
									const a = at(0);
									const b = at(1);
									const c = at(2);
									const len = Math.hypot(b.x - a.x, b.y - a.y);
									const p = 3 + ph * 4;
									const start = { x: a.x + ((b.x - a.x) / len) * p, y: a.y + ((b.y - a.y) / len) * p };
									got += heldKind(pen([start, { x: b.x + 1, y: b.y - 1 }, { x: c.x - 1, y: c.y + 1 }, { x: a.x + 1, y: a.y }, start])).slice(0, 1);
								}
					}
				}
				expect(got).toBe(BEFORE[`${short} ${r}`]);
			});

	for (const short of [16, 60])
		for (const r of [4, 6, 8, 12, 24])
			it(`short side ${short}, a thin bow-tie ${r}:1 stays as drawn`, () => {
				const L = r * short;
				const got = new Set<string>();
				for (let ph = 0; ph < 4; ph++) {
					const p = ph * 3;
					got.add(heldKind(pen([{ x: p, y: p / r }, { x: L, y: short }, { x: L + 1, y: 0 }, { x: 0, y: short + 1 }, { x: 1, y: 0 }, { x: p + 2, y: (p + 2) / r }])));
				}
				expect([...got]).toEqual(["none"]);
			});
});
