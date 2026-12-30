import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeEl, installFakeWindow, penEvent } from "../../test/routerHarness";
import type { InlinePenRouter } from "../inline/InlinePenRouter";
import { resetPenInkForTest } from "../inline/PenInk";
import { resetTipModeForTest, setTipMode } from "../inline/TipMode";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current, viewerCanvasOf: () => null }));

import { PdfInkController } from "./PdfInkController";

describe("a pen whose touch ends and whose lift never comes, on a PDF", () => {
	let undoWindow: () => void = () => {};
	let clock = 1000;
	let listeners: Array<{ type: string; fn: (ev: Event) => void }>;
	let addWas: unknown;
	let el: ReturnType<typeof fakeEl> & Record<string, unknown>;
	let router: InlinePenRouter;
	const w = (): { addEventListener: unknown } => window as unknown as { addEventListener: unknown };
	const tick = (ms: number): void => {
		clock += ms;
		vi.advanceTimersByTime(ms);
	};
	const fire = (ev: Event): void => {
		for (const l of listeners.filter((x) => x.type === ev.type)) l.fn(ev);
	};
	const down = (id: number): void => {
		const ev = Object.assign(penEvent("pointerdown", clock, { pointerId: id, x: 120, y: 300 }), { target: el, composedPath: () => [el] });
		fire(ev);
		el.handlers.get("pointerdown")!(ev);
	};
	const touchEnd = (id: number): void =>
		fire({
			type: "touchend", target: el, cancelable: true, touches: [], preventDefault() {}, stopPropagation() {},
			changedTouches: [{ identifier: id, touchType: "stylus", clientX: 120, clientY: 300, radiusX: 1, radiusY: 1 }],
		} as unknown as Event);

	beforeAll(() => {
		undoWindow = installFakeWindow();
	});
	afterAll(() => undoWindow());
	beforeEach(() => {
		clock = 1000;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		listeners = [];
		addWas = w().addEventListener;
		w().addEventListener = (type: string, fn: (ev: Event) => void) => void listeners.push({ type, fn });
		resetPenInkForTest();
		setTipMode("eraser");
		el = fakeEl() as typeof el;
		const part: Record<string, unknown> = {
			setAttribute() {}, remove() {}, setCssStyles() {}, parentElement: el,
			classList: { add() {}, remove() {}, toggle() {}, contains: () => true },
		};
		part.createDiv = () => part;
		el.querySelector = () => null;
		el.createDiv = () => part;
		probe.current = {
			scroller: el, scaleFactor: 2, scaleSource: "test",
			pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true }],
		};
		const win = {
			devicePixelRatio: 1,
			navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
			setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
			clearTimeout: (id: number) => clearTimeout(id),
			requestAnimationFrame: () => 0,
			getComputedStyle: () => ({ position: "relative" }),
		};
		const controller = new PdfInkController({} as HTMLElement, win as unknown as Window, () => [], () => "doc-1", () => [], () => {});
		(controller as unknown as { bindTo(scroller: unknown): void }).bindTo(el);
		router = (controller as unknown as { router: InlinePenRouter }).router;
	});
	afterEach(() => {
		router.dispose();
		w().addEventListener = addWas;
		resetTipModeForTest();
		resetPenInkForTest();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("the stroke ends 100 ms after the touch end, and the next pen is taken", () => {
		down(203);
		tick(60);
		touchEnd(203);
		expect(router.activePenId, "the touch end alone ends nothing").toBe(203);
		tick(100);
		expect(router.activePenId).toBeNull();
		tick(500);
		down(204);
		expect(router.activePenId).toBe(204);
	});

	it("a pen that lands in the ms of the touch end is taken", () => {
		down(203);
		tick(60);
		touchEnd(203);
		down(204);
		expect(router.activePenId).toBe(204);
	});
});
