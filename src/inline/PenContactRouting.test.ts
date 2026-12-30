import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PenContactIntent, TipMode as TipModeName } from "./TipMode";
import { PenSample } from "../input/PointerRouter";
import { SelectionModel } from "../objects/SelectionModel";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { InkStroke } from "../ink/Stroke";

const shared = vi.hoisted(() => ({
	forced: null as PenContactIntent | null,
	calls: [] as Array<{ buttons: number; button: number; mode: string }>,
}));

vi.mock("./TipMode", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./TipMode")>();
	return {
		...actual,
		penContactIntent: (buttons: number, button: number, mode: TipModeName) => {
			shared.calls.push({ buttons, button, mode });
			return shared.forced ?? actual.penContactIntent(buttons, button, mode);
		},
	};
});

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../pdf/PdfViewerProbe", () => ({ probeViewer: () => probe.current }));

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

import { InkOverlayPlugin } from "./InkOverlay";
import { resetTipModeForTest, setTipMode } from "./TipMode";
import { PdfInkController } from "../pdf/PdfInkController";
import { applyOp } from "../pdf/PdfInkHistory";

const SCALE = 2;

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

const TIP = { buttons: 1, button: 0, clientX: 200, clientY: 200, timeStamp: 0 };
const ERASER_END = { buttons: 32, button: 5, clientX: 200, clientY: 200, timeStamp: 0 };

type Gesture = "erase" | "lasso" | "pan" | "space" | "ink";

interface Surface {
	contact(ev: Record<string, number>): void;
	gesture(): Gesture | "none";
}

function noteSurface(): Surface {
	const view = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
	let gesture: Gesture | "none" = "none";

	const wet = {
		shape: true,
		beginStroke: () => undefined,
		appendPoint: () => undefined,
		head: () => undefined,
		liveHalfWidth: () => 1,
		contactHalfWidth: () => 1,
		liveWidthPx: () => 1,
	};

	view.mode = "ink";
	view.scale = 1;
	view.erased = [];
	view.eraseFrom = [];
	view.eraseWhole = true;
	view.penCursorEl = null;
	view.router = null;
	view.mobileTools = null;
	view.penStyle = { ...DEFAULT_PEN };
	view.highlighterStyle = { ...DEFAULT_PEN };
	view.wet = wet;
	view.highlightWet = wet;
	view.predReal = [];
	view.predLastTail = [];
	view.view = { hasFocus: true, focus: () => undefined };
	view.frame = {
		locked: false,
		begin: () => undefined,
		end: () => undefined,
		cancel: () => undefined,
	};
	view.camera = {
		snapshot: { x: 0, y: 0, zoom: 1 },
		screenToWorld: (x: number, y: number) => ({ x, y }),
	};
	view.selection = new SelectionModel();
	view.tail = {
		clear: () => undefined, drawHead: () => undefined, draw: () => undefined,
		configureInlineBacking: () => undefined,
		placeInline: () => undefined,
		restoreFullSurface: () => undefined,
		prepareLive: () => undefined,
	};

	view.syncCamera = () => undefined;
	view.captureProbeGeometry = () => undefined;
	view.recordPenDownState = () => undefined;
	view.redrawSelectionUI = () => undefined;
	view.ensurePenTools = () => undefined;
	view.startFrameTicker = () => undefined;
	view.probeSample = () => undefined;
	view.schedulePresentProbe = () => undefined;
	view.drawPredictedTail = () => undefined;
	view.showEraserCursor = () => undefined;
	view.beginPanDragCursor = () => undefined;
	view.filePath = () => "";
	view.lassoDown = () => {
		gesture = "lasso";
	};
	view.spaceDown = () => {
		gesture = "space";
	};
	view.eraseAt = () => {
		gesture = "erase";
	};

	const proto = InkOverlayPlugin.prototype as unknown as {
		penDown(this: unknown, s: PenSample, ev: unknown): void;
	};
	return {
		contact(ev) {
			gesture = "none";
			proto.penDown.call(view, sample(200, 200), ev);
			if (gesture === "none" && typeof view.mode === "string") {
				gesture = view.mode as Gesture;
			}
		},
		gesture: () => gesture,
	};
}

function pdfSurface(): Surface {
	const scroller = {
		scrollLeft: 0,
		scrollTop: 0,
		classList: { add: () => {}, remove: () => {} },
		querySelector: () => null,
	};
	probe.current = {
		scroller,
		scaleFactor: SCALE,
		scaleSource: "test",
		pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
	};
	const win = {
		devicePixelRatio: 1,
		clearTimeout: () => {},
		setTimeout: () => 0,
		requestAnimationFrame: () => 0,
	};
	let strokes: InkStroke[] = [];
	const controller = new PdfInkController(
		{} as HTMLElement,
		win as unknown as Window,
		() => strokes,
		() => "doc-1",
		() => strokes,
		(op) => {
			strokes = applyOp(strokes, op);
		}
	);
	let gesture: Gesture | "none" = "none";

	const priv = controller as unknown as {
		pair: unknown;
		wetHostPage: number;
		pageSize: Map<number, { wPt: number; hPt: number }>;
		panLast: unknown;
		erasing: boolean;
		builder: unknown;
		lassoDown: unknown;
		eraseAt: unknown;
		notify: unknown;
		startFrameTicker: unknown;
	};
	priv.pageSize.set(1, { wPt: 300, hPt: 400 });
	priv.pair = {
		wetCanvas: { setCssProps: () => {} },
		headCanvas: { setCssProps: () => {} },
		wet: {
			clear: () => {},
			shape: true,
			beginStroke: () => {},
			appendPoint: () => {},
			finishStroke: () => {},
			head: () => undefined,
			liveHalfWidth: () => 1,
			contactHalfWidth: () => 1,
			liveWidthPx: () => 1,
		},
		tail: { clear: () => {}, clearAll: () => {}, draw: () => {}, drawHead: () => {} },
	};
	priv.wetHostPage = 1;
	priv.startFrameTicker = () => undefined;
	priv.lassoDown = () => {
		gesture = "lasso";
	};
	priv.eraseAt = () => {
		gesture = "erase";
	};
	priv.notify = (msg: string) => {
		if (msg.includes("no ink below the line")) gesture = "space";
	};

	const pen = controller as unknown as {
		penDown(this: unknown, s: PenSample, ev: unknown): void;
	};
	return {
		contact(ev) {
			gesture = "none";
			priv.builder = undefined;
			priv.panLast = null;
			pen.penDown(sample(200, 200), ev);
			if (gesture !== "none") return;
			if (priv.panLast) gesture = "pan";
			else if (priv.builder) gesture = "ink";
		},
		gesture: () => gesture,
	};
}

const SURFACES: Array<[string, () => Surface]> = [
	["note", noteSurface],
	["pdf", pdfSurface],
];

describe("both ink surfaces route their contact decision through penContactIntent", () => {
	beforeEach(() => {
		resetTipModeForTest();
		shared.forced = null;
		shared.calls.length = 0;
	});
	afterEach(() => {
		shared.forced = null;
		resetTipModeForTest();
	});

	for (const [name, make] of SURFACES) {
		describe(name, () => {
			it("hands the shared function this event's own buttons and the live tip mode", () => {
				setTipMode("pan");
				const surface = make();
				shared.calls.length = 0;

				surface.contact(ERASER_END);

				expect(shared.calls).toHaveLength(1);
				expect(shared.calls[0]).toEqual({ buttons: 32, button: 5, mode: "pan" });
			});

			for (const forced of ["erase", "lasso", "pan", "space"] as const) {
				it(`follows the shared function into ${forced} on a bare tip`, () => {
					const surface = make();
					shared.forced = forced;

					surface.contact(TIP);

					expect(surface.gesture()).toBe(forced);
				});
			}

			it("inks on the eraser end when the shared function says ink", () => {
				const surface = make();
				shared.forced = "ink";

				surface.contact(ERASER_END);

				expect(surface.gesture()).toBe("ink");
			});
		});
	}
});
