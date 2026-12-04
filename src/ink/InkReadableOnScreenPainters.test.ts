// The readable-ink switch through the real painters: wet, head, tail, the unribboned and the committed paths.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as InkTheme from "./InkTheme";
import { resetInkTheme, withInkDestination } from "./InkTheme";
import { WetInkRenderer } from "./WetInkRenderer";
import { TailRenderer } from "./TailRenderer";
import { drawStroke } from "./StrokeRenderer";
import { DEFAULT_PEN, HIGHLIGHTER_PEN, PenStyle } from "./PenStyle";
import { setInkShaping } from "./InkShape";
import { InkPoint, InkStroke, InkTool, computeBBox } from "./Stroke";
import type { CameraState } from "../camera/coordinates";

const theme = InkTheme as unknown as { setInkReadableOnScreen?: (on: boolean) => void };

function switchTo(on: boolean): void {
	expect(typeof theme.setInkReadableOnScreen, "the switch has a setter").toBe("function");
	theme.setInkReadableOnScreen!(on);
}

/** The body's theme; `reads` counts every look at it. */
let reads = 0;
function bodyTheme(dark: boolean): void {
	vi.stubGlobal("document", {
		get body() {
			reads++;
			return { classList: { contains: (c: string) => c === (dark ? "theme-dark" : "theme-light") } };
		},
	});
}

const WHITE = "#f4f4f2";
const BLACK = "#000000";
const GREY = "#9e9e9e";
const LIGHT_INK = "#E6E6E6";
const CAM: CameraState = { x: 0, y: 0, zoom: 1 };

/** A canvas whose context keeps the colour of every fill and stroke, in order. */
function recorder(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; colours: string[] } {
	const colours: string[] = [];
	const state: Record<string, unknown> = { fillStyle: "", strokeStyle: "", globalAlpha: 1, lineWidth: 1 };
	const ctx = new Proxy({} as Record<string, unknown>, {
		get(_t, p) {
			const key = String(p);
			if (key in state) return state[key];
			if (key === "fill") return () => colours.push(String(state.fillStyle));
			if (key === "stroke") return () => colours.push(String(state.strokeStyle));
			if (key === "getContextAttributes") return () => ({ desynchronized: false });
			if (key === "getTransform") return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
			return () => undefined;
		},
		set(_t, p, v) {
			state[String(p)] = v;
			return true;
		},
	}) as unknown as CanvasRenderingContext2D;
	const canvas = { width: 4000, height: 4000, getContext: () => ctx } as unknown as HTMLCanvasElement;
	return { canvas, ctx, colours };
}

const POINTS: InkPoint[] = [0, 1, 2, 3, 4, 5].map((i) => ({ x: 100 + i * 12, y: 200 + i * 3, pressure: 0.5, t: i * 8 }));

function styleOf(color: string, tool: InkTool): PenStyle {
	return { ...(tool === "highlighter" ? HIGHLIGHTER_PEN : DEFAULT_PEN), color };
}

function strokeOf(color: string, tool: InkTool): InkStroke {
	return { id: `s-${tool}-${color}`, tool, color, width: 3, points: POINTS, bbox: computeBBox(POINTS, 3), createdAt: 0 };
}

/** Every colour one live stroke and its commit paint, by painter. */
function paintAll(color: string, tool: InkTool, opts: { asSaved?: boolean } = {}): Record<string, string[]> {
	const style = styleOf(color, tool);
	const flat = tool === "highlighter";
	const out: Record<string, string[]> = {};
	for (const smooth of [false, true]) {
		const r = recorder();
		const wet = new WetInkRenderer(r.canvas, false);
		wet.smooth = smooth;
		if (opts.asSaved) (wet as unknown as { asSaved: boolean }).asSaved = true;
		wet.beginStroke(POINTS[0]!, style, flat);
		for (const p of POINTS.slice(1)) wet.appendPoint(CAM, style, p);
		wet.finishStroke(CAM, style);
		out[smooth ? "wet smoothed" : "wet segments"] = r.colours;
	}
	const head = recorder();
	const tail = new TailRenderer(head.canvas);
	tail.drawHead(CAM, style, POINTS[4]!, POINTS[5]!, 0.5, 2);
	out.head = head.colours;
	const predicted = recorder();
	new TailRenderer(predicted.canvas).draw(160, 215, [{ x: 170, y: 218, pressure: 0.5, t: 50 } as never], color, 3);
	out.tail = predicted.colours;
	// No live stroke held as saved from here: a committed highlighter stays as saved by its own tool.
	InkTheme.setLiveInkAsSaved(false);
	const unribboned = recorder();
	drawStroke(unribboned.ctx, CAM, strokeOf(color, tool), undefined, false, false);
	out.unribboned = unribboned.colours;
	const committed = recorder();
	drawStroke(committed.ctx, CAM, strokeOf(color, tool), undefined, true, false);
	out.committed = committed.colours;
	return out;
}

function expectAll(painted: Record<string, string[]>, want: string, label: string): void {
	for (const [painter, colours] of Object.entries(painted)) {
		expect(colours.length, `${label}: ${painter} painted`).toBeGreaterThan(0);
		for (const c of colours) expect(c, `${label}: ${painter}`).toBe(want);
	}
}

beforeEach(() => {
	resetInkTheme();
	reads = 0;
});

afterEach(() => {
	vi.unstubAllGlobals();
	resetInkTheme();
	setInkShaping(true);
});

describe("a highlighter on a note paints as saved with the switch on", () => {
	it("a grey, white or black highlighter: wet, head, tail, unribboned and committed all paint the stored colour, both themes", () => {
		switchTo(true);
		for (const dark of [false, true]) {
			bodyTheme(dark);
			for (const c of [GREY, WHITE, BLACK]) expectAll(paintAll(c, "highlighter"), c, `${c} highlighter, ${dark ? "dark" : "light"}`);
		}
	});
});

describe("a pen on a note follows the switch on every painter", () => {
	it("the white pen on the light theme and the black pen on the dark theme paint readable on all of them, wet equal to committed", () => {
		switchTo(true);
		for (const shaping of [true, false]) {
			setInkShaping(shaping);
			bodyTheme(false);
			expectAll(paintAll(WHITE, "pen"), BLACK, `white pen, light, shaping ${shaping}`);
			bodyTheme(true);
			expectAll(paintAll(BLACK, "pen"), LIGHT_INK, `black pen, dark, shaping ${shaping}`);
		}
	});

	it("the pen stroke after a highlighter stroke follows the switch again", () => {
		switchTo(true);
		bodyTheme(false);
		paintAll(GREY, "highlighter");
		expectAll(paintAll(WHITE, "pen"), BLACK, "white pen after a highlighter");
	});

	it("a committed repaint while a highlighter is down still paints the pen readable", () => {
		switchTo(true);
		bodyTheme(false);
		const r = recorder();
		const wet = new WetInkRenderer(r.canvas, false);
		wet.beginStroke(POINTS[0]!, styleOf(GREY, "highlighter"), true);
		const committed = recorder();
		drawStroke(committed.ctx, CAM, strokeOf(WHITE, "pen"), undefined, true, false);
		expect(committed.colours).toEqual([BLACK]);
		wet.appendPoint(CAM, styleOf(GREY, "highlighter"), POINTS[1]!);
		for (const c of r.colours) expect(c, "the live highlighter").toBe(GREY);
	});

	it("an export destination comes before the switch on the live painters too", () => {
		switchTo(true);
		bodyTheme(true);
		const painted = withInkDestination("#ffffff", () => paintAll(WHITE, "pen"));
		expectAll(painted, BLACK, "white pen onto a white destination, dark theme");
	});
});

describe("a wet layer held as saved", () => {
	it("paints its stroke, head and tail as saved with the switch on", () => {
		switchTo(true);
		bodyTheme(false);
		const painted = paintAll(WHITE, "pen", { asSaved: true });
		for (const p of ["wet smoothed", "wet segments", "head", "tail"]) {
			for (const c of painted[p]!) expect(c, p).toBe(WHITE);
		}
	});
});

describe("switch off", () => {
	it("every painter paints the stored colour and nothing looks at the theme", () => {
		for (const dark of [false, true]) {
			bodyTheme(dark);
			for (const tool of ["pen", "highlighter"] as const) {
				for (const c of [WHITE, BLACK, GREY, "#ff3b30"]) expectAll(paintAll(c, tool), c, `${c} ${tool}, switch off, ${dark ? "dark" : "light"}`);
			}
		}
		expect(reads, "the switch-off path read the body's theme").toBe(0);
	});
});
