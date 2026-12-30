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
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { TailRenderer } from "../ink/TailRenderer";
import { inkShapingEnabled, setInkShaping } from "../ink/InkShape";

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

function fakeCanvas(): HTMLCanvasElement {
	const ctx = new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "getContextAttributes") return () => ({ desynchronized: false });
				return () => undefined;
			},
			set() {
				return true;
			},
		}
	);
	return {
		getContext: () => ctx,
		setCssProps: () => {},
		setCssStyles: () => {},
	} as unknown as HTMLCanvasElement;
}

function sample(x: number, y: number, t: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: t, tiltX: 0, tiltY: 0 };
}

type Pen = {
	penDown(s: PenSample, ev?: PointerEvent): void;
	penRaw(s: PenSample[]): void;
	penUp(): void;
};

type Latch = { shapingThisStroke: boolean };

interface Drawn {
	shapeAtLatch: boolean | undefined;
	wetShaped: boolean | undefined;
	commitShaped: boolean;
	strokes: InkStroke[];
}

function drawWith(pointerType: string | undefined): Drawn {
	resetTipModeForTest();
	setInkShaping(true);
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

	const wet = new WetInkRenderer(fakeCanvas(), false);
	wet.smooth = true;
	wet.shape = true;
	const pair = {
		wetCanvas: fakeCanvas(),
		headCanvas: fakeCanvas(),
		wet,
		tail: new TailRenderer(fakeCanvas()),
	};
	const priv = controller as unknown as {
		pair: unknown;
		wetHostPage: number;
		pageSize: Map<number, { wPt: number; hPt: number }>;
	};
	priv.pair = pair;
	priv.wetHostPage = 1;
	priv.pageSize.set(1, { wPt: 300, hPt: 400 });

	let shapeAtLatch: boolean | undefined;
	const realBegin = wet.beginStroke.bind(wet);
	wet.beginStroke = (...args: Parameters<WetInkRenderer["beginStroke"]>) => {
		shapeAtLatch = wet.shape;
		realBegin(...args);
	};

	const pen = controller as unknown as Pen;
	const ev = pointerType === undefined ? undefined : ({ pointerType } as PointerEvent);
	pen.penDown(sample(200, 200, 0), ev);
	pen.penRaw([sample(240, 250, 16)]);
	pen.penRaw([sample(290, 300, 32)]);
	pen.penUp();

	const added = ops.filter((op) => op.type === "add") as Extract<InkOp, { type: "add" }>[];
	const drawnStrokes = added.flatMap((op) => op.strokes);
	const stroke = drawnStrokes[0];
	const commitShaped =
		!!stroke && stroke.tool !== "highlighter" && stroke.device !== "mouse" && inkShapingEnabled();
	return {
		shapeAtLatch,
		wetShaped: (wet as unknown as Latch).shapingThisStroke,
		commitShaped,
		strokes: drawnStrokes,
	};
}

describe("the pdf wet layer agrees with the commit about shaping", () => {
	it("does not shape a mouse stroke live, because it will not shape it at pen-up", () => {
		const drawn = drawWith("mouse");
		expect(drawn.strokes).toHaveLength(1);
		expect(drawn.strokes[0]!.device).toBe("mouse");
		expect(drawn.commitShaped).toBe(false);
		expect(drawn.shapeAtLatch).toBe(false);
		expect(drawn.wetShaped).toBe(false);
		expect(drawn.wetShaped).toBe(drawn.commitShaped);
	});

	it("still shapes a pen stroke live, exactly as it commits it", () => {
		const drawn = drawWith("pen");
		expect(drawn.strokes).toHaveLength(1);
		expect(drawn.strokes[0]!.device).toBeUndefined();
		expect(drawn.commitShaped).toBe(true);
		expect(drawn.shapeAtLatch).toBe(true);
		expect(drawn.wetShaped).toBe(true);
		expect(drawn.wetShaped).toBe(drawn.commitShaped);
	});

	it("shapes a stroke with no originating event, matching its commit", () => {
		const drawn = drawWith(undefined);
		expect(drawn.strokes).toHaveLength(1);
		expect(drawn.wetShaped).toBe(true);
		expect(drawn.wetShaped).toBe(drawn.commitShaped);
	});
});
