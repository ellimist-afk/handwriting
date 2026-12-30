function cursorChildren(createCursor: () => any): (options?: { cls?: string }) => any {
	return (options) => {
		const cursor = createCursor();
		if (options?.cls !== "handwriting-pdf-cursor-viewport") return cursor;
		const viewport = {
			parentElement: cursor.parentElement,
			classList: { contains: (cls: string) => cls === "handwriting-pdf-cursor-viewport" },
			setCssStyles() {},
			createDiv: () => cursor,
			remove() { cursor.remove(); viewport.parentElement = null; },
		};
		cursor.parentElement = viewport;
		return viewport;
	};
}

import { describe, expect, it, vi } from "vitest";
import { InkOp } from "../inline/InkHistory";
import { InkStroke } from "../ink/Stroke";
import { PenSample } from "../input/PointerRouter";
import { resetTipModeForTest } from "../inline/TipMode";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current }));

import { PdfInkController } from "./PdfInkController";

const SCALE = 2;

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

type Pen = {
	penDown(s: PenSample, ev?: PointerEvent): void;
	penRaw(s: PenSample[]): void;
	penUp(): void;
};

function drawWith(pointerType: string | undefined): InkStroke[] {
	resetTipModeForTest();
	const ops: InkOp[] = [];
	const el = () => ({
		parentElement: null as unknown,
		classList: { add: () => {}, remove: () => {}, toggle: () => {} },
		setAttribute: () => {},
		setCssStyles: () => {},
		remove: () => {},
	});
	const scroller = {
		scrollLeft: 0,
		scrollTop: 0,
		classList: { add: () => {}, remove: () => {} },
		querySelector: () => null,
		setCssStyles: () => {},
		createDiv: cursorChildren(() => ({ ...el(), parentElement: scroller })),
	};
	probe.current = {
		scroller,
		scaleFactor: SCALE,
		scaleSource: "test",
		pages: [
			{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
		],
	};
	const win = {
		devicePixelRatio: 1,
		clearTimeout: () => {},
		setTimeout: () => 0,
		requestAnimationFrame: () => 0,
		getComputedStyle: () => ({ position: "relative" }),
	};
	const strokes: InkStroke[] = [];
	const controller = new PdfInkController(
		{} as HTMLElement,
		win as unknown as Window,
		() => strokes,
		() => "doc-1",
		() => strokes,
		(op) => ops.push(op)
	);
	const pen = controller as unknown as Pen;
	const ev = pointerType === undefined ? undefined : ({ pointerType } as PointerEvent);
	pen.penDown(sample(200, 200), ev);
	pen.penRaw([sample(210, 210)]);
	pen.penRaw([sample(220, 215)]);
	pen.penUp();
	const added = ops.filter((op) => op.type === "add") as Extract<InkOp, { type: "add" }>[];
	return added.flatMap((op) => op.strokes);
}

describe("PdfInkController stamps the drawing device", () => {
	it("marks a mouse-drawn stroke so shaping is suppressed", () => {
		const drawn = drawWith("mouse");
		expect(drawn).toHaveLength(1);
		expect(drawn[0]!.device).toBe("mouse");
	});

	it("leaves a pen-drawn stroke unmarked, so it is still shaped", () => {
		const drawn = drawWith("pen");
		expect(drawn).toHaveLength(1);
		expect(drawn[0]!.device).toBeUndefined();
	});

	it("leaves a stroke with no originating event unmarked", () => {
		const drawn = drawWith(undefined);
		expect(drawn).toHaveLength(1);
		expect(drawn[0]!.device).toBeUndefined();
	});
});
