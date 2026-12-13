// The lasso loop, the selection box, its handles and the Attach button keep their screen size at any canvas zoom.
import { describe, expect, it } from "vitest";
import { TailRenderer } from "../ink/TailRenderer";
import { hitTransformHandle } from "./LassoTransform";

type Call = { name: string; args: unknown[]; lineWidth: number; dash: number[] };

/** A tail on a canvas whose 2D context records each call with the line width and dash in force. */
function tailAt(cssScale: number): { tail: TailRenderer; calls: Call[] } {
	const calls: Call[] = [];
	let lineWidth = 1, dash: number[] = [];
	const saved: [number, number[]][] = [];
	const ctx = new Proxy({} as CanvasRenderingContext2D, {
		get(_t, prop) {
			if (prop === "getContextAttributes") return () => ({ desynchronized: false });
			if (prop === "lineWidth") return lineWidth;
			if (prop === "measureText") return () => ({ width: 40 });
			if (typeof prop !== "string") return undefined;
			return (...args: unknown[]) => {
				if (prop === "save") saved.push([lineWidth, dash]);
				else if (prop === "restore") { const s = saved.pop(); if (s) [lineWidth, dash] = s; }
				else if (prop === "setLineDash") dash = [...(args[0] as number[])];
				calls.push({ name: prop, args, lineWidth, dash });
			};
		},
		set(_t, prop, v) { if (prop === "lineWidth") lineWidth = v as number; return true; },
	});
	const win = { devicePixelRatio: 2, getComputedStyle: () => ({ fontSize: "16px" }), CSS: { supports: (p: string) => p === "translate" } };
	const style: Record<string, string> = {};
	const canvas = {
		width: 1, height: 1, style, ownerDocument: { defaultView: win },
		setCssStyles: (s: Record<string, string>) => Object.assign(style, s),
		getContext: () => ctx,
	} as unknown as HTMLCanvasElement;
	const tail = new TailRenderer(canvas);
	tail.configureInlineBacking(640, 480, 2, cssScale, false);
	calls.length = 0;
	return { tail, calls };
}

const cam = { x: 40, y: 150, zoom: 1.25 };
const BOX = { x: 100, y: 200, width: 80, height: 40 };
const LOOP = [{ x: 90, y: 190 }, { x: 190, y: 190 }, { x: 190, y: 250 }, { x: 90, y: 250 }];
const COLOURS = { attached: "#1e6ec8", loose: "#888888", background: "#ffffff" };
const ZOOMS = [0.25, 1, 2, 8];
const screenPx = (canvasPx: number, k: number) => canvasPx * k;

describe("the lasso and the selection hold their screen size at any canvas zoom", () => {
	for (const k of ZOOMS) {
		it(`at ${k * 100}% the loop's line is 1.5 screen px with 6 and 4 px dashes`, () => {
			const { tail, calls } = tailAt(k);
			tail.drawLasso(cam, LOOP, "#1e6ec8");
			const stroke = calls.find(c => c.name === "stroke");
			expect(stroke, "the loop was stroked").toBeDefined();
			expect(screenPx(stroke!.lineWidth, k), "loop line, screen px").toBeCloseTo(1.5, 9);
			expect(stroke!.dash.map(d => screenPx(d, k)), "loop dashes, screen px").toEqual([6, 4].map(d => expect.closeTo(d, 9)));
		});

		it(`at ${k * 100}% the box's line is 1.5 screen px, dashes 4 and 4, 6 screen px out from the ink`, () => {
			const { tail, calls } = tailAt(k);
			tail.drawSelectionBox(cam, BOX, "#1e6ec8");
			const rect = calls.find(c => c.name === "strokeRect");
			expect(rect, "the box was stroked").toBeDefined();
			expect(screenPx(rect!.lineWidth, k), "box line, screen px").toBeCloseTo(1.5, 9);
			expect(rect!.dash.map(d => screenPx(d, k)), "box dashes, screen px").toEqual([4, 4].map(d => expect.closeTo(d, 9)));
			const [x, y, w, h] = rect!.args as number[];
			expect(screenPx((BOX.x - cam.x) * cam.zoom - x!, k), "gap left, screen px").toBeCloseTo(6, 9);
			expect(screenPx((BOX.y - cam.y) * cam.zoom - y!, k), "gap top, screen px").toBeCloseTo(6, 9);
			expect(screenPx(x! + w! - (BOX.x + BOX.width - cam.x) * cam.zoom, k), "gap right, screen px").toBeCloseTo(6, 9);
			expect(screenPx(y! + h! - (BOX.y + BOX.height - cam.y) * cam.zoom, k), "gap bottom, screen px").toBeCloseTo(6, 9);
		});

		it(`at ${k * 100}% the knob's stem is 1.5 screen px and each corner square sits on the drawn box's corner`, () => {
			const { tail, calls } = tailAt(k);
			tail.drawSelectionBox(cam, BOX, "#1e6ec8", true);
			const [x, y, w, h] = calls.find(c => c.name === "strokeRect")!.args as number[];
			const drawn = [[x!, y!], [x! + w!, y!], [x! + w!, y! + h!], [x!, y! + h!]];
			const squares = calls.filter(c => c.name === "rect").map(c => { const [rx, ry, rw, rh] = c.args as number[]; return [rx! + rw! / 2, ry! + rh! / 2]; });
			expect(squares, "four corner squares").toHaveLength(4);
			squares.forEach((s, i) => {
				expect(s[0], `square ${i} x on the drawn corner`).toBeCloseTo(drawn[i]![0]!, 9);
				expect(s[1], `square ${i} y on the drawn corner`).toBeCloseTo(drawn[i]![1]!, 9);
			});
			const stem = calls.filter(c => c.name === "stroke").at(-1);
			expect(stem, "the stem was stroked").toBeDefined();
			expect(screenPx(stem!.lineWidth, k), "stem line, screen px").toBeCloseTo(1.5, 9);
		});

		it(`at ${k * 100}% the Attach button's lines are 1.5 and 2 screen px and its centre sits 32 screen px under the ink`, () => {
			const { tail, calls } = tailAt(k);
			tail.drawAttachButton(cam, BOX, true, COLOURS);
			const strokes = calls.filter(c => c.name === "stroke").map(c => screenPx(c.lineWidth, k));
			expect(strokes, "circle edge, then the two links").toEqual([1.5, 2, 2].map(v => expect.closeTo(v, 9)));
			const circle = calls.find(c => c.name === "arc")!.args as number[];
			expect(screenPx(circle[1]! - (BOX.y + BOX.height - cam.y) * cam.zoom, k), "ink bottom to button centre, screen px").toBeCloseTo(32, 9);
		});

		it(`at ${k * 100}% a pen tap 6 screen px out from the ink's top-left corner lands on that corner's handle`, () => {
			const out = 6 / (cam.zoom * k);
			expect(hitTransformHandle(BOX, cam.zoom, { x: BOX.x - out, y: BOX.y - out }, "pen", k)).toBe("nw");
		});
	}

	it("the attached tag's pill sits where it does at 100% from the dashed box's top-left corner, at 25% and at 800%", () => {
		const place = (k: number): [number, number] => {
			const { tail, calls } = tailAt(k);
			tail.drawSelectionBox(cam, BOX, "#1e6ec8");
			const from = calls.length;
			tail.drawGroupTag(cam, BOX, "Attached", "#1e6ec8", "#ffffff", k);
			const [x, y] = calls.find(c => c.name === "strokeRect")!.args as number[];
			const pill = calls.slice(from).find(c => c.name === "translate");
			expect(pill, `the pill was placed at ${k * 100}%`).toBeDefined();
			const [px, py] = pill!.args as number[];
			return [screenPx(px! - x!, k), screenPx(py! - y!, k)];
		};
		const at100 = place(1);
		for (const k of [0.25, 8]) {
			const [dx, dy] = place(k);
			expect(Math.abs(dx - at100[0]), `pill left from the box corner at ${k * 100}%: ${dx} against ${at100[0]} screen px`).toBeLessThanOrEqual(1);
			expect(Math.abs(dy - at100[1]), `pill top from the box corner at ${k * 100}%: ${dy} against ${at100[1]} screen px`).toBeLessThanOrEqual(1);
		}
	});
});
