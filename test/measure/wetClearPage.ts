import { CameraState } from "../../src/camera/coordinates";
import { centerlineSmoothed, inkShapingEnabled, setInkShaping } from "../../src/ink/InkShape";
import { DEFAULT_PEN, HIGHLIGHTER_PEN, PenStyle } from "../../src/ink/PenStyle";
import { InkPoint } from "../../src/ink/Stroke";
import { WetInkRenderer } from "../../src/ink/WetInkRenderer";

export type Branch = "unsmoothed" | "raw" | "smoothed" | "shaped";
export type Shape = "straight" | "arc" | "loop" | "zigzag";
export type Tool = "pen" | "highlighter";

export interface WetCase {
	branch: Branch;
	shape: Shape;
	zoom: number;
	dpr: number;
	tool: Tool;
}

export interface WetResult {
	name: string;
	branchTaken: Branch;
	drawn: number;
	leftover: number;
	control: number;
	controlDegenerate: boolean;
	insetAxes: string;
	inkBox: readonly [number, number, number, number] | null;
}

const CSS_W = 320;
const CSS_H = 240;

function countAll(ctx: CanvasRenderingContext2D, deviceW: number, deviceH: number): number {
	const data = ctx.getImageData(0, 0, deviceW, deviceH).data;
	let n = 0;
	for (let i = 3; i < data.length; i += 4) {
		if (data[i]! > 0) n++;
	}
	return n;
}

function inkBoxOf(
	ctx: CanvasRenderingContext2D,
	deviceW: number,
	deviceH: number
): readonly [number, number, number, number] | null {
	const data = ctx.getImageData(0, 0, deviceW, deviceH).data;
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (let y = 0; y < deviceH; y++) {
		const row = y * deviceW * 4;
		for (let x = 0; x < deviceW; x++) {
			if (data[row + x * 4 + 3]! > 0) {
				if (x < x0) x0 = x;
				if (y < y0) y0 = y;
				if (x > x1) x1 = x;
				if (y > y1) y1 = y;
			}
		}
	}
	if (!Number.isFinite(x0)) return null;
	return [x0, y0, x1, y1] as const;
}

function pathFor(shape: Shape): InkPoint[] {
	const pts: InkPoint[] = [];
	const push = (x: number, y: number, i: number): void => {
		pts.push({ x, y, pressure: 0.2 + 0.7 * Math.abs(Math.sin(i * 0.7)), t: i * 8 });
	};
	if (shape === "straight") {
		for (let i = 0; i <= 24; i++) push((i / 24) * 100, 35, i);
	} else if (shape === "arc") {
		for (let i = 0; i <= 32; i++) {
			const a = Math.PI - (i / 32) * Math.PI;
			push(50 + 30 * Math.cos(a), 35 - 30 * Math.sin(a), i);
		}
	} else if (shape === "loop") {
		for (let i = 0; i <= 48; i++) {
			const t = (i / 48) * Math.PI * 2;
			push(50 + 35 * Math.sin(t), 35 + 25 * Math.sin(2 * t), i);
		}
	} else {
		for (let i = 0; i <= 33; i++) push(i * 3, 35 + (i % 2 === 0 ? -8 : 8), i);
	}
	return pts;
}

interface Config {
	smooth: boolean;
	shape: boolean;
	shaping: boolean;
	flat: boolean;
}

function configFor(branch: Branch, tool: Tool): Config {
	const flatTool = tool === "highlighter";
	if (branch === "unsmoothed") {
		return { smooth: false, shape: false, shaping: false, flat: flatTool };
	}
	if (branch === "raw") return { smooth: true, shape: false, shaping: false, flat: false };
	if (branch === "smoothed") {
		return { smooth: true, shape: false, shaping: true, flat: flatTool };
	}
	return { smooth: true, shape: true, shaping: true, flat: false };
}

function branchOf(cfg: Config): Branch {
	if (!cfg.smooth) return "unsmoothed";
	if (!centerlineSmoothed(cfg.flat)) return "raw";
	return cfg.shape && !cfg.flat && inkShapingEnabled() ? "shaped" : "smoothed";
}

interface Rig {
	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	renderer: WetInkRenderer;
	deviceW: number;
	deviceH: number;
}

function makeRig(cfg: Config, dpr: number): Rig {
	const canvas = document.createElement("canvas");
	const deviceW = Math.round(CSS_W * dpr);
	const deviceH = Math.round(CSS_H * dpr);
	canvas.width = deviceW;
	canvas.height = deviceH;
	canvas.style.width = `${CSS_W}px`;
	canvas.style.height = `${CSS_H}px`;
	document.body.appendChild(canvas);
	const renderer = new WetInkRenderer(canvas, false);
	renderer.applyDpr(dpr);
	renderer.smooth = cfg.smooth;
	renderer.shape = cfg.shape;
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("no 2d context for the instrument");
	return { canvas, ctx, renderer, deviceW, deviceH };
}

function drawStrokeOn(rig: Rig, cfg: Config, cam: CameraState, style: PenStyle, pts: InkPoint[]): void {
	const first = pts[0];
	if (!first) throw new Error("empty path");
	rig.renderer.beginStroke(first, style, cfg.flat);
	for (let i = 1; i < pts.length; i++) {
		rig.renderer.appendPoint(cam, style, pts[i]!);
	}
	rig.renderer.finishStroke(cam, style);
}

function runCase(c: WetCase): WetResult {
	const cfg = configFor(c.branch, c.tool);
	setInkShaping(cfg.shaping);
	const branchTaken = branchOf(cfg);
	const style = c.tool === "highlighter" ? HIGHLIGHTER_PEN : DEFAULT_PEN;
	const cam: CameraState = { x: -20, y: -20, zoom: c.zoom };
	const pts = pathFor(c.shape);
	const name = `${c.branch}/${c.shape}/z${c.zoom}/d${c.dpr}/${c.tool}`;

	const a = makeRig(cfg, c.dpr);
	drawStrokeOn(a, cfg, cam, style, pts);
	const drawn = countAll(a.ctx, a.deviceW, a.deviceH);
	a.renderer.clearStroke(CSS_W, CSS_H);
	const leftover = countAll(a.ctx, a.deviceW, a.deviceH);
	a.canvas.remove();

	const b = makeRig(cfg, c.dpr);
	drawStrokeOn(b, cfg, cam, style, pts);
	const box = inkBoxOf(b.ctx, b.deviceW, b.deviceH);
	let control = 0;
	let controlDegenerate = false;
	let insetAxes = "";
	if (!box) {
		controlDegenerate = true;
	} else {
		const cssX0 = box[0] / c.dpr;
		const cssY0 = box[1] / c.dpr;
		const cssX1 = (box[2] + 1) / c.dpr;
		const cssY1 = (box[3] + 1) / c.dpr;
		const insetX = cssX1 - cssX0 > 2 ? 1 : 0;
		const insetY = cssY1 - cssY0 > 2 ? 1 : 0;
		insetAxes = `${insetX ? "x" : ""}${insetY ? "y" : ""}`;
		const w = cssX1 - cssX0 - insetX * 2;
		const h = cssY1 - cssY0 - insetY * 2;
		if (w <= 0 || h <= 0 || insetAxes === "") {
			controlDegenerate = true;
		} else {
			b.ctx.clearRect(cssX0 + insetX, cssY0 + insetY, w, h);
			control = countAll(b.ctx, b.deviceW, b.deviceH);
		}
	}
	b.canvas.remove();

	return {
		name,
		branchTaken,
		drawn,
		leftover,
		control,
		controlDegenerate,
		insetAxes,
		inkBox: box,
	};
}

declare global {
	interface Window {
		__wet: { run(cases: readonly WetCase[]): WetResult[] };
	}
}

window.__wet = {
	run(cases: readonly WetCase[]): WetResult[] {
		return cases.map(runCase);
	},
};
