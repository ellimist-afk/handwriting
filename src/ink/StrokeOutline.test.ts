import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const capturedRibbons: unknown[] = [];

vi.mock("./RibbonRenderer", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./RibbonRenderer")>();
	return {
		...actual,
		fillRibbon: (_ctx: unknown, _cam: unknown, pts: unknown) => {
			capturedRibbons.push(pts);
		},
	};
});

import { CameraState } from "../camera/coordinates";
import { setInkShaping } from "./InkShape";
import { EXPORT_PX_PER_WORLD, ribbonOf } from "./StrokeOutline";
import { drawStroke } from "./StrokeRenderer";
import { computeBBox, InkPoint, InkStroke } from "./Stroke";

function fakeCtx(): CanvasRenderingContext2D {
	return {
		fillStyle: "",
		strokeStyle: "",
		lineWidth: 0,
		lineCap: "",
		lineJoin: "",
		beginPath() {},
		moveTo() {},
		lineTo() {},
		closePath() {},
		arc() {},
		fill() {},
		stroke() {},
		save() {},
		restore() {},
	} as unknown as CanvasRenderingContext2D;
}

function makeStroke(tool: InkStroke["tool"]): InkStroke {
	const points: InkPoint[] = [
		{ x: 0, y: 0, pressure: 1, t: 0 },
		{ x: 12, y: 6, pressure: 0.06, t: 10 },
		{ x: 26, y: 4, pressure: 0.959, t: 22 },
		{ x: 40, y: 18, pressure: 0.25, t: 34 },
	];
	const width = tool === "highlighter" ? 16 : 2.2;
	return {
		id: "s1",
		tool,
		color: tool === "highlighter" ? "#ffd60a" : "#2f6de0",
		width,
		points,
		bbox: computeBBox(points, width),
		createdAt: 0,
	};
}

const EXPORT_CAM: CameraState = { x: 0, y: 0, zoom: EXPORT_PX_PER_WORLD };

function renderedRibbonFor(stroke: InkStroke): unknown {
	capturedRibbons.length = 0;
	drawStroke(fakeCtx(), EXPORT_CAM, stroke, undefined, true, false);
	expect(capturedRibbons).toHaveLength(1);
	return capturedRibbons[0];
}

describe("StrokeRenderer and StrokeOutline agree on a stroke's geometry", () => {
	beforeEach(() => {
		setInkShaping(true);
	});

	afterEach(() => {
		setInkShaping(true);
	});

	it("flattens a pen stroke identically on screen and on export", () => {
		const stroke = makeStroke("pen");
		expect(renderedRibbonFor(stroke)).toEqual(ribbonOf(stroke));
	});

	it("flattens a highlighter stroke identically on screen and on export", () => {
		const stroke = makeStroke("highlighter");
		expect(renderedRibbonFor(stroke)).toEqual(ribbonOf(stroke));
	});

	it("parts company with the export when smoothing is off, for the pen only", () => {
		setInkShaping(false);
		const pen = makeStroke("pen");
		const exported = ribbonOf(pen);
		expect(renderedRibbonFor(pen)).not.toEqual(exported);
		setInkShaping(true);
		expect(ribbonOf(pen)).toEqual(exported);
		setInkShaping(false);
		const hl = makeStroke("highlighter");
		expect(renderedRibbonFor(hl)).toEqual(ribbonOf(hl));
	});
});
