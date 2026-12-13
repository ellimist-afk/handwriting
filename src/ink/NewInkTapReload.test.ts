import { afterEach, describe, expect, it } from "vitest";
import type { CameraState } from "../camera/coordinates";
import { shiftedStroke } from "../inline/LineAnchor";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { setInkShaping } from "./InkShape";
import { computeBBox, type InkPoint, type InkStroke } from "./Stroke";
import { StrokeBuilder } from "./StrokeBuilder";
import { drawStroke, ribbonCacheStats } from "./StrokeRenderer";

/** A small piece of new ink paints the same end discs in the session and after a save and reload. */

const CAM: CameraState = { x: 0, y: 0, zoom: 1 };
const AT_800 = { backing: 16, dpr: 2 };
type Call = readonly unknown[];

afterEach(() => setInkShaping(true));

/** A context that records every call, in order. */
function recCtx(): { ctx: CanvasRenderingContext2D; calls: Call[] } {
	const calls: Call[] = [];
	const canvas = { width: 800, height: 600 };
	const ctx = new Proxy({} as CanvasRenderingContext2D, {
		get(_t, prop) {
			if (prop === "canvas") return canvas;
			if (prop === "getTransform") return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
			if (prop === "getContextAttributes") return () => ({ desynchronized: false });
			return (...args: unknown[]) => void calls.push([String(prop), ...args]);
		},
		set(_t, prop, value) {
			calls.push([`=${String(prop)}`, value]);
			return true;
		},
	});
	return { ctx, calls };
}

/** A hairline new pen stroke from the builder. */
function newLine(): InkStroke {
	const b = new StrokeBuilder("pen", "#123456", 0.02);
	b.start(0);
	[[90, 40], [110, 50], [130, 45]].forEach(([x, y], i) => b.add(x!, y!, 0.5, i * 8));
	return b.finish()!;
}

/** A piece of that stroke with these two points, built as the eraser builds one. */
function piece(a: readonly [number, number], b: readonly [number, number]): InkStroke {
	const s = newLine();
	const points: InkPoint[] = [{ x: a[0], y: a[1], pressure: 0.5, t: 0 }, { x: b[0], y: b[1], pressure: 0.5, t: 8 }];
	return { ...s, id: "piece", points, bbox: computeBBox(points, s.width * 2) };
}

/** The piece after a save at this page version and a reload. */
function reloaded(s: InkStroke, version: number): InkStroke {
	const page = emptyPage("p1");
	page.strokes.push(s);
	const back = parsePage(serializePage(page, version), "p1");
	expect(back.damaged).toBeFalsy();
	return back.data.strokes[0]!;
}

/** "dot" when every end disc paints at the 0.25 floor, "thin" when every one is under it. */
function look(s: InkStroke, cache: boolean): string {
	const { ctx, calls } = recCtx();
	drawStroke(ctx, CAM, s, undefined, true, cache, AT_800);
	const r = calls.filter(c => c[0] === "arc").map(c => c[3] as number);
	if (r.length > 0 && r.every(x => x === 0.25)) return "dot";
	if (r.length > 0 && r.every(x => x < 0.25)) return "thin";
	return `mixed ${r.join(",")}`;
}

// Points beside the 0.01 save grid: each pair is one tap-test answer before the save grid and the other after it.
const CASES: readonly (readonly [string, readonly [number, number], readonly [number, number], string])[] = [
	["x, 0.0104 apart, saved one step apart", [100.0051, 50.0037], [100.0155, 50.0037], "dot"],
	["x, 0.01008 apart, saved two steps apart", [100.00495, 50], [100.01503, 50], "thin"],
	["y, 0.0104 apart, saved one step apart", [50.0037, 100.0051], [50.0037, 100.0155], "dot"],
	["y, 0.01008 apart, saved two steps apart", [50, 100.00495], [50, 100.01503], "thin"],
];

describe("a small new-ink piece keeps its look across a save and reload", () => {
	for (const [name, a, b, saved] of CASES) {
		for (const version of [1, 2]) {
			for (const shaping of [true, false]) {
				it(`${name}: v${version} file, ${shaping ? "shaped" : "flat"}, at 800%`, () => {
					setInkShaping(shaping);
					const s = piece(a, b);
					const back = reloaded(s, version);
					expect(back.gen, "the reload keeps the mark").toBe(1);
					for (const cache of [false, true]) {
						expect(look(back, cache), `after the reload, cache ${cache}`).toBe(saved);
						expect(look(s, cache), `in the session, cache ${cache}`).toBe(saved);
					}
				});
			}
		}
	}

	it("a new tap as the builder saves it stays the 0.25 dot in the session and after a reload", () => {
		const b = new StrokeBuilder("pen", "#123456", 0.02);
		b.start(0);
		b.add(100.0051, 50.0037, 0.5, 0);
		const tap = b.finish()!;
		for (const version of [1, 2]) {
			expect(look(tap, false), "in the session").toBe("dot");
			expect(look(reloaded(tap, version), false), `after a v${version} reload`).toBe("dot");
		}
	});
});

// Line moves that carry each case's points across a save-grid step on the moved axis.
const MOVES: readonly (readonly [number, number])[] = [[0, 27.2097], [3.4797, 27.2097]];

describe("a small new-ink piece shown on a moved line keeps its look", () => {
	it("at rest and moved, in the session and after a reload, cache off, missed and hit", () => {
		for (const [name, a, b, saved] of CASES) {
			for (const version of [1, 2]) {
				for (const shaping of [true, false]) {
					setInkShaping(shaping);
					const s = piece(a, b);
					for (const [when, src] of [["in the session", s], [`after a v${version} reload`, reloaded(s, version)]] as const) {
						const shown: (readonly [string, InkStroke])[] = [["at rest", src], ...MOVES.map(([dx, dy]) => [`moved ${dx}, ${dy}`, shiftedStroke(src, dy, dx)] as const)];
						for (const [where, stroke] of shown) {
							const label = `${name}, ${shaping ? "shaped" : "flat"}, ${when}, ${where}`;
							const before = ribbonCacheStats();
							expect(look(stroke, false), `${label}, cache off`).toBe(saved);
							expect(look(stroke, true), `${label}, cache miss`).toBe(saved);
							expect(look(stroke, true), `${label}, cache hit`).toBe(saved);
							const after = ribbonCacheStats();
							expect([after.misses - before.misses, after.hits - before.hits], label).toEqual([1, 1]);
						}
					}
				}
			}
		}
	});
});
