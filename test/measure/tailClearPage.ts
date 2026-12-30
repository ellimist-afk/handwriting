import { CameraState } from "../../src/camera/coordinates";
import { PenSample } from "../../src/input/PointerRouter";
import { DEFAULT_PEN } from "../../src/ink/PenStyle";
import { TailRenderer } from "../../src/ink/TailRenderer";

export type TailState = "head" | "head-plus-prediction" | "dirty-null";
export type Arm = "clear" | "clearAll";

export interface TailCase {
	state: TailState;
	zoom: number;
	dpr: number;
	arm: Arm;
	withSize: boolean;
}

export interface TailResult {
	name: string;
	drawn: number;
	leftover: number;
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

interface Rig {
	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	tail: TailRenderer;
	deviceW: number;
	deviceH: number;
}

function makeRig(dpr: number): Rig {
	const canvas = document.createElement("canvas");
	const deviceW = Math.round(CSS_W * dpr);
	const deviceH = Math.round(CSS_H * dpr);
	canvas.width = deviceW;
	canvas.height = deviceH;
	canvas.style.width = `${CSS_W}px`;
	canvas.style.height = `${CSS_H}px`;
	document.body.appendChild(canvas);
	const tail = new TailRenderer(canvas);
	tail.applyDpr(dpr);
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("no 2d context for the tail instrument");
	return { canvas, ctx, tail, deviceW, deviceH };
}

function predicted(cam: CameraState): PenSample[] {
	const out: PenSample[] = [];
	for (let i = 1; i <= 6; i++) {
		out.push({
			x: (60 + i * 6 - cam.x) * cam.zoom,
			y: (40 + i * 3 - cam.y) * cam.zoom,
			pressure: 0.6,
			timestamp: i * 8,
			tiltX: 0,
			tiltY: 0,
		});
	}
	return out;
}

function runCase(c: TailCase): TailResult {
	const rig = makeRig(c.dpr);
	const cam: CameraState = { x: -20, y: -20, zoom: c.zoom };
	const name = `${c.state}/z${c.zoom}/d${c.dpr}/${c.arm}${c.withSize ? "+size" : ""}`;

	if (c.state === "dirty-null") {
		rig.tail.drawLasso(
			cam,
			[
				{ x: 20, y: 20 },
				{ x: 90, y: 25 },
				{ x: 85, y: 70 },
				{ x: 25, y: 65 },
			],
			"#c81e1e"
		);
		rig.tail.drawSelectionBox(cam, { x: 30, y: 30, width: 40, height: 25 }, "#1e6ec8");
		rig.tail.drawSpaceDivider(cam, 90, "#1e9e5e", CSS_W);
	} else {
		rig.tail.drawHead(
			cam,
			DEFAULT_PEN,
			{ x: 30, y: 40 },
			{ x: 60, y: 55 },
			0.7,
			DEFAULT_PEN.baseWidth / 2
		);
		if (c.state === "head-plus-prediction") {
			const pts = predicted(cam);
			const first = pts[0]!;
			rig.tail.draw(
				(60 - cam.x) * cam.zoom,
				(55 - cam.y) * cam.zoom,
				pts,
				DEFAULT_PEN.color,
				DEFAULT_PEN.baseWidth * cam.zoom
			);
			if (!Number.isFinite(first.x)) throw new Error("bad predicted sample");
		}
	}

	const drawn = countAll(rig.ctx, rig.deviceW, rig.deviceH);
	if (c.arm === "clearAll") rig.tail.clearAll(CSS_W, CSS_H);
	else if (c.withSize) rig.tail.clear(CSS_W, CSS_H);
	else rig.tail.clear();
	const leftover = countAll(rig.ctx, rig.deviceW, rig.deviceH);
	rig.canvas.remove();

	return { name, drawn, leftover };
}

declare global {
	interface Window {
		__tail: { run(cases: readonly TailCase[]): TailResult[] };
	}
}

window.__tail = {
	run(cases: readonly TailCase[]): TailResult[] {
		return cases.map(runCase);
	},
};
