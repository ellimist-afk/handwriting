/** No exact grid under a pinch transform: no wet tile, live strips draw into the full wet canvas; controls keep the tile. */
import { describe, expect, it } from "vitest";
import { WetInkRenderer } from "./WetInkRenderer";
import type { CameraState } from "../camera/coordinates";
import { DEFAULT_PEN } from "./PenStyle";

const DRAWS = new Set(["stroke", "fill", "fillRect", "strokeRect", "drawImage", "putImageData"]);

function recordingCanvas(dpr: number, width: number, height: number) {
	const calls: string[] = [];
	const ctx = new Proxy({} as CanvasRenderingContext2D, {
		get(_t, prop) {
			if (prop === "getContextAttributes") return () => ({ desynchronized: false });
			return () => { calls.push(String(prop)); };
		},
		set() { return true; },
	});
	let w = width, h = height;
	const canvas = {
		get width() { return w; }, set width(v: number) { w = v; },
		get height() { return h; }, set height(v: number) { h = v; },
		style: {} as Record<string, string>,
		getContext: () => ctx,
		ownerDocument: { defaultView: { devicePixelRatio: dpr } },
	} as unknown as HTMLCanvasElement;
	return { canvas, calls, draws: () => calls.filter(op => DRAWS.has(op)) };
}

type Arm = { name: string; dpr: number; scale: number; backing: number; cssW: number; cssH: number; hostZoom: boolean; smooth: boolean };

function rig(a: Arm) {
	const full = recordingCanvas(a.dpr, Math.round(a.cssW * a.backing), Math.round(a.cssH * a.backing));
	const tile = recordingCanvas(a.dpr, 1, 1);
	const wet = new WetInkRenderer(full.canvas, false);
	wet.tileTranslate = true;
	wet.smooth = a.smooth;
	wet.applyDpr(a.backing);
	wet.configureWetTile(tile.canvas, a.cssW, a.cssH, a.backing, a.scale, a.hostZoom);
	return { wet, full, tile };
}

const cam: CameraState = { x: 0, y: 0, zoom: 1 };

/** A 25-event stroke of 72 x 48 css px from (100, 100), then the close a lift makes. */
function stroke(wet: WetInkRenderer): void {
	wet.beginStroke({ x: 100, y: 100, pressure: 0.6, t: 0 }, DEFAULT_PEN);
	for (let i = 1; i < 25; i++) wet.appendPoint(cam, DEFAULT_PEN, { x: 100 + i * 3, y: 100 + i * 2, pressure: 0.6, t: i * 4 });
	wet.finishStroke(cam, DEFAULT_PEN);
}

// His page: pinch 2.205 (and 2.20452) at ratio 2, the band of a 1440 and an 885 wide window.
const PINCHED: Omit<Arm, "smooth">[] = [
	{ name: "pinch 2.205, 1440 wide", dpr: 2, scale: 2.205, backing: 4.41, cssW: 798, cssH: 511, hostZoom: false },
	{ name: "pinch 2.205, 885 wide", dpr: 2, scale: 2.205, backing: 4.41, cssW: 490, cssH: 511, hostZoom: false },
	{ name: "pinch 2.20452, 1440 wide", dpr: 2, scale: 2.20452, backing: 2 * 2.20452, cssW: 798, cssH: 511, hostZoom: false },
];

describe("no exact grid under a pinch transform: no wet tile", () => {
	for (const p of PINCHED) for (const smooth of [false, true]) it(`${p.name}, ${smooth ? "smoothed" : "raw"}: strips draw into the full wet canvas`, () => {
		const { wet, full, tile } = rig({ ...p, smooth });
		expect(wet.tileGrid, "a grid was taken with no exact grid under the pinch transform").toBeNull();
		expect([tile.canvas.width, tile.canvas.height], "the wet tile was sized under the pinch transform").toEqual([1, 1]);
		full.calls.length = 0;
		tile.calls.length = 0;
		stroke(wet);
		expect(tile.draws(), "live strips drew into the translated tile").toEqual([]);
		expect(wet.tileOrigin, "the tile was placed under the pinch transform").toBeNull();
		expect(full.draws().length, "live strips did not reach the full wet canvas").toBeGreaterThan(0);
	});
});

describe("controls: the tile stays where the box is not transform-scaled or the grid is exact", () => {
	const KEEP: (Omit<Arm, "smooth"> & { grid: number })[] = [
		{ name: "ratio 1.8257, scale 1, transform host (fallback)", dpr: 1.8257418870925903, scale: 1, backing: 1.8257418870925903, cssW: 798, cssH: 511, hostZoom: false, grid: 1 },
		{ name: "ratio 1.8257, scale 1, zoom host (fallback)", dpr: 1.8257418870925903, scale: 1, backing: 1.8257418870925903, cssW: 798, cssH: 511, hostZoom: true, grid: 1 },
		{ name: "ratio 2, pinch 2, transform host (exact grid)", dpr: 2, scale: 2, backing: 4, cssW: 798, cssH: 511, hostZoom: false, grid: 1 },
	];
	for (const k of KEEP) it(`${k.name}: tile on at grid ${k.grid}, strips on the tile`, () => {
		const { wet, full, tile } = rig({ ...k, smooth: true });
		expect(wet.tileGrid, "the tile lost its grid").toBe(k.grid);
		expect(tile.canvas.width * tile.canvas.height, "the tile is off").toBeGreaterThan(1);
		full.calls.length = 0;
		tile.calls.length = 0;
		stroke(wet);
		expect(tile.draws().length, "live strips did not reach the tile").toBeGreaterThan(0);
		expect(wet.tileOrigin, "the tile was never placed").not.toBeNull();
		expect(full.draws(), "strips inside the tile wrote the full wet canvas").toEqual([]);
	});
});
