import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { tool: unknown; cam: unknown; w: number; h: number; floor: unknown }[] = [];
vi.mock("../ink/StrokeRenderer", () => ({
	drawCommitted: (_ctx: unknown, cam: unknown, _s: unknown, w: number, h: number, _r: unknown, tool: unknown, _p: unknown, floor: unknown) =>
		calls.push({ tool, cam, w, h, floor }),
}));

import type { InkStroke } from "../ink/Stroke";
import { BoardBand, inkBox, type BandCanvas } from "./BoardBand";
import { bandDrawTransform } from "./BoardBandFit";

const gridDist = (v: number) => Math.min(((v % 1) + 1) % 1, 1 - (((v % 1) + 1) % 1));

function setup(cx = 10.3, cy = -4.7, s = 1.5, dpr = 1.25) {
	const cam = { cx, cy, s };
	const transforms: number[][] = [];
	const ctx = new Proxy({} as Record<string, unknown>, {
		get: (_t, k) => (k === "setTransform" ? (...a: number[]) => transforms.push(a) : () => undefined),
	}) as unknown as CanvasRenderingContext2D;
	const px = (v: string) => Number.parseFloat(v) || 0;
	const makeCanvas = (): BandCanvas => {
		const c: BandCanvas = {
			width: 300,
			height: 150,
			style: {} as CSSStyleDeclaration,
			setCssStyles: (s) => void Object.assign(c.style, s),
			getContext: () => ctx,
			getBoundingClientRect: () => ({
				left: 500 + (px(c.style.left) - cam.cx) * cam.s,
				top: 350 + (px(c.style.top) - cam.cy) * cam.s,
				width: px(c.style.width) * cam.s,
				height: px(c.style.height) * cam.s,
			}),
		};
		return c;
	};
	const children: unknown[] = [];
	let removed = false;
	const board = {
		canvasEl: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }), appendChild: <T>(c: T) => (children.push(c), c) },
		wrapperEl: { getBoundingClientRect: () => ({ left: 100, top: 50, right: 900, bottom: 650, width: 800, height: 600 }), appendChild: <T>(c: T) => c },
		get x() { return cam.cx; },
		get y() { return cam.cy; },
		get scale() { return cam.s; },
		zoom: 0,
		undo: () => undefined,
		redo: () => undefined,
		posFromClient: (p: { x: number; y: number }) => ({ x: cam.cx + (p.x - 500) / cam.s, y: cam.cy + (p.y - 350) / cam.s }),
	};
	const layerKids: BandCanvas[] = [];
	const band = new BoardBand({
		board,
		makeLayer: () => ({ style: {} as CSSStyleDeclaration, appendChild: <T>(c: T) => (layerKids.push(c as BandCanvas), c), remove: () => void (removed = true) }),
		makeCanvas,
		dpr: () => dpr,
	});
	return { band, cam, dpr, transforms, children, layerKids, isRemoved: () => removed };
}

const stroke = (x: number, y: number, w: number, h: number, tool: "pen" | "highlighter" = "pen") => ({ tool, bbox: { x, y, width: w, height: h } }) as unknown as InkStroke;

beforeEach(() => {
	calls.length = 0;
});

describe("board band on screen", () => {
	it("ink in view: the committed pair sits on the band cut to the ink, backing = on-screen box, origin whole; highlighter under pen with one wash", () => {
		const { band, cam, dpr, children } = setup();
		const strokes = [stroke(-20.4, 3.2, 120.5, 40.1), stroke(30, 30, 10, 10, "highlighter")];
		band.redraw(strokes);
		expect(children.length).toBe(1);
		const lf = band.lastFit;
		expect(lf?.region).toEqual({ x0: -21.6, y0: 2.4, x1: 101.6, y1: 44 });
		if (!lf) return;
		for (const c of [band.highlight, band.pen]) {
			expect([c.width, c.height]).toEqual([lf.fit.backingW, lf.fit.backingH]);
			const m = c.getBoundingClientRect();
			const unit = cam.s * dpr;
			expect(Math.abs(m.width * dpr * lf.fit.sx - c.width)).toBeLessThan(1e-6);
			expect(gridDist(m.left * dpr + lf.fit.tx * unit)).toBeLessThan(1e-6);
			expect(gridDist(m.top * dpr + lf.fit.ty * unit)).toBeLessThan(1e-6);
			expect(c.style.display).toBe("");
		}
		expect(band.highlight.style.opacity).toBe("0.35");
		expect(band.pen.style.opacity).toBeUndefined();
		expect(calls.map((c) => c.tool)).toEqual(["highlighter", "pen"]);
		expect(calls[0]?.cam).toEqual({ x: -21.6 + lf.fit.tx, y: 2.4 + lf.fit.ty, zoom: 1 });
		expect(calls[0]?.floor).toEqual({ backing: lf.fit.backingW / ((101.6 - -21.6) * lf.fit.sx), dpr });
	});

	it("the committed pair draws under the band's transform on each axis, kx and ky apart, the one the wet takes", () => {
		const { band, transforms } = setup();
		band.redraw([stroke(-20.4, 3.2, 120.5, 40.1)]);
		const lf = band.lastFit;
		expect(lf).not.toBeNull();
		if (!lf) return;
		const t = bandDrawTransform(lf.region, lf.fit);
		expect(t[0]).not.toBe(t[3]);
		expect(transforms.slice(-2)).toEqual([
			[t[0], 0, 0, t[3], 0, 0],
			[t[0], 0, 0, t[3], 0, 0],
		]);
	});

	it("no ink in the band: the committed pair is hidden and nothing is drawn; the wet pair still covers the band", () => {
		const { band } = setup();
		band.redraw([stroke(5000, 5000, 10, 10)]);
		expect(band.lastFit).toBeNull();
		expect([band.highlight.style.display, band.pen.style.display]).toEqual(["none", "none"]);
		expect(calls).toEqual([]);
		expect(band.wetFit).not.toBeNull();
		expect(band.penWet.style.display).toBe("");
	});

	it("a settle redraws on a new zoom or a view outside the band, not on a pan inside it", () => {
		const { band, cam } = setup();
		const strokes = [stroke(0, 0, 50, 50)];
		expect(band.settle(strokes)).toBe(true);
		expect(band.settle(strokes)).toBe(false);
		cam.cx += 20;
		expect(band.settle(strokes)).toBe(false);
		cam.cx += 2000;
		expect(band.settle(strokes)).toBe(true);
		cam.s = 2;
		expect(band.settle(strokes)).toBe(true);
	});

	it("each wet canvas has a head canvas just above it for the contact dot: placed, fitted and shown with the wet, hidden until then", () => {
		const { band, layerKids } = setup();
		expect(layerKids).toHaveLength(6);
		const [hl, hlWet, hlHead, pen, penWet, penHead] = layerKids as [BandCanvas, BandCanvas, BandCanvas, BandCanvas, BandCanvas, BandCanvas];
		expect([hl, hlWet, pen, penWet]).toEqual([band.highlight, band.highlightWet, band.pen, band.penWet]);
		expect([hlHead.style.display, penHead.style.display]).toEqual(["none", "none"]);
		band.redraw([stroke(-20.4, 3.2, 120.5, 40.1)]);
		for (const [wet, head] of [
			[hlWet, hlHead],
			[penWet, penHead],
		] as const) {
			for (const k of ["display", "left", "top", "width", "height", "transform", "transformOrigin"] as const) expect(head.style[k], k).toBe(wet.style[k]);
			expect([head.width, head.height]).toEqual([wet.width, wet.height]);
		}
		expect(hlHead.style.opacity).toBe("0.35");
		expect(penHead.style.opacity).toBeUndefined();
	});

	it("destroy takes the layer off the board", () => {
		const { band, isRemoved } = setup();
		band.destroy();
		expect(isRemoved()).toBe(true);
	});

	it("the ink box is the union of the strokes' boxes", () => {
		expect(inkBox([])).toBeNull();
		expect(inkBox([stroke(0, 0, 10, 10), stroke(-5, 4, 2, 20)])).toEqual({ x0: -5, y0: 0, x1: 10, y1: 24 });
	});
});
