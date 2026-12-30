import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { InkOp } from "../inline/InkHistory";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";
import { setPenReticle } from "../inline/InkOverlay";
import { setMouseInk } from "../inline/MouseInk";
import type { InlinePenRouter } from "../inline/InlinePenRouter";
import { fakeEl, installFakeWindow, penEvent } from "../../test/routerHarness";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../pdf/PdfViewerProbe", () => ({
	probeViewer: () => probe.current,
	viewerCanvasOf: () => null,
}));

import { PdfInkController } from "../pdf/PdfInkController";

const SCALE = 2;
const LEFT = 300;
const TOP = 80;
const AT = { x: 400, y: 180 };

describe("a PDF pane closed in a pen lift's wait", () => {
	let uninstallWindow: () => void = () => {};
	beforeAll(() => {
		uninstallWindow = installFakeWindow();
	});
	afterAll(() => {
		uninstallWindow();
	});

	let clock = 0;
	let controller: PdfInkController;
	let ops: InkOp[];

	const routerOf = (): InlinePenRouter => {
		const router = (controller as unknown as { router: InlinePenRouter | null }).router;
		if (!router) throw new Error("the bind built no router");
		return router;
	};

	function dot(): void {
		setTipMode("nib");
		const router = routerOf();
		clock = 1000;
		router.pointerDown(penEvent("pointerdown", 1000, AT));
		clock = 1012;
		router.pointerRawUpdate(
			penEvent("pointerrawupdate", 1012, {
				...AT,
				pressure: 0,
				buttons: 0,
				coalescedSamples: [
					{ t: 1004, ...AT, pressure: 0.4 },
					{ t: 1012, ...AT, pressure: 0 },
				],
			})
		);
	}

	const adds = () => ops.filter((op): op is Extract<InkOp, { type: "add" }> => op.type === "add");
	const pointsOfAdds = () => adds().map((op) => op.strokes.map((s) => s.points.map((p) => [p.x, p.y])));

	beforeEach(() => {
		clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		resetTipModeForTest();
		setPenReticle(true);
		setMouseInk(false);
		const el = fakeEl() as ReturnType<typeof fakeEl> & Record<string, unknown>;
		el.getBoundingClientRect = () => ({ left: LEFT, top: TOP, right: LEFT + 800, bottom: TOP + 600, width: 800, height: 600, x: LEFT, y: TOP });
		el.querySelector = () => null;
		el.createDiv = () => ({
			setAttribute: () => {},
			remove: () => {},
			classList: { add: () => {}, remove: () => {}, toggle: () => {} },
			setCssStyles: () => {},
			parentElement: el,
		});
		probe.current = {
			scroller: el,
			scaleFactor: SCALE,
			scaleSource: "test",
			pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
		};
		const win = {
			devicePixelRatio: 1,
			navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
			setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
			clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
			requestAnimationFrame: () => 0,
			getComputedStyle: () => ({ position: "relative" }),
		};
		ops = [];
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			(op) => void ops.push(op)
		);
		(controller as unknown as { bindTo(el: unknown): void }).bindTo(el);
	});

	afterEach(() => {
		(controller as unknown as { router: { dispose(): void } | null }).router?.dispose();
		resetTipModeForTest();
		setPenReticle(true);
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	function dotKeptByTheWait(): number[][][][] {
		dot();
		vi.advanceTimersByTime(200);
		const kept = pointsOfAdds();
		ops = [];
		return kept;
	}

	it("guard: a PDF dot, then the pane closed in the wait: the PDF is given the one stroke, same points, once", () => {
		const want = dotKeptByTheWait();
		expect(want, "premise: the wait running out saved the dot once").toHaveLength(1);
		dot();
		controller.unmount();
		vi.advanceTimersByTime(200);
		expect(pointsOfAdds(), "the close lost or doubled the dot").toEqual(want);
	});
});
