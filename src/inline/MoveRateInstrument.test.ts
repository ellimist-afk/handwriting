import { beforeEach, describe, expect, it, vi } from "vitest";
import { PenSample } from "../input/PointerRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { StrokeMetrics } from "../ink/StrokeMetrics";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const captured = vi.hoisted(() => ({ cb: null as unknown }));

vi.mock("./InlinePenRouter", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./InlinePenRouter")>();
	class CapturingRouter {
		isStroking = false;
		constructor(_scrollEl: unknown, _rectEl: unknown, cb: unknown) {
			captured.cb = cb;
		}
		dispose(): void {}
		refreshRect(): void {}
	}
	return { ...actual, InlinePenRouter: CapturingRouter };
});

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../pdf/PdfViewerProbe", () => ({ probeViewer: () => probe.current }));

import { InkOverlayPlugin } from "./InkOverlay";
import { PdfInkController } from "../pdf/PdfInkController";

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

function fakeEl(ownerDocument?: Record<string, unknown>): Record<string, unknown> {
	const el: Record<string, unknown> = {
		ownerDocument,
		setCssStyles: () => {},
		setAttribute: () => {},
		createDiv: () => fakeEl(ownerDocument),
		createEl: () => fakeEl(ownerDocument),
		getContext: () => ({}),
	};
	return el;
}

function fakeNoteEditorDom(ownerDocument: Record<string, unknown>): Record<string, unknown> {
	const dom = fakeEl(ownerDocument);
	const root = fakeEl(ownerDocument);
	root.querySelector = (selector: string) => (selector === ".cm-editor" ? dom : null);
	dom.closest = (selector: string) => (selector === ".markdown-source-view" ? root : null);
	dom.querySelector = () => null;
	dom.parentElement = { closest: () => null };
	return dom;
}

describe("note: onPenMove really calls StrokeMetrics.recordEvent", () => {
	beforeEach(() => {
		captured.cb = null;
		resetPenToolsForTest();
	});

	function mountFake(): void {
		const win = { getComputedStyle: () => ({ position: "relative" }) };
		const doc = { defaultView: win, body: fakeEl() };
		const dom = fakeNoteEditorDom(doc);
		const view = {
			state: { field: () => ({ file: { path: "note.md" } }) },
			dom,
			scrollDOM: fakeEl(doc),
		};
		const plugin = Object.create(InkOverlayPlugin.prototype) as Record<string, unknown>;
		plugin.view = view;
		try {
			(plugin as unknown as { mount(): void }).mount();
		} catch (error) {
			if (!captured.cb) throw error;
		}
	}

	it("wires a real onPenMove callback, not a no-op", () => {
		mountFake();
		const cb = captured.cb as { onPenMove?: unknown } | null;
		expect(cb?.onPenMove).toBeTypeOf("function");
	});

	it("records a move event through the module's shared StrokeMetrics", () => {
		const recordEvent = vi.spyOn(StrokeMetrics.prototype, "recordEvent");
		mountFake();
		const cb = captured.cb as { onPenMove: (ev: unknown, count: number) => void };
		cb.onPenMove(undefined, 7);
		expect(recordEvent).toHaveBeenCalledWith("move", 7, 0, false);
		recordEvent.mockRestore();
	});
});

describe("pdf: onPenMove really calls StrokeMetrics.recordEvent", () => {
	let controller: PdfInkController;

	beforeEach(() => {
		captured.cb = null;
		resetPenToolsForTest();
		const scroller = {
			scrollLeft: 0,
			scrollTop: 0,
			classList: { add: () => {}, remove: () => {} },
			querySelector: () => null,
			addEventListener: () => {},
			removeEventListener: () => {},
		};
		probe.current = {
			scroller,
			scaleFactor: 2,
			scaleSource: "test",
			pages: [
				{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
			],
		};
		const win = {
			devicePixelRatio: 1,
			navigator: {},
			clearTimeout: () => {},
			setTimeout: () => 0,
			requestAnimationFrame: () => 0,
		};
		controller = new PdfInkController(
			{} as HTMLElement,
			win as unknown as Window,
			() => [],
			() => "doc-1",
			() => [],
			() => {}
		);
		(controller as unknown as { bindTo(el: unknown): void }).bindTo(scroller);
	});

	it("wires a real onPenMove callback, not a no-op", () => {
		const cb = captured.cb as { onPenMove?: unknown } | null;
		expect(cb?.onPenMove).toBeTypeOf("function");
	});

	it("recordEvent runs and the stroke's own move count advances", () => {
		const cb = captured.cb as { onPenMove: (ev: unknown, count: number) => void };
		const pen = controller as unknown as { penDown(s: PenSample): void };
		pen.penDown(sample(200, 200));
		cb.onPenMove(undefined, 4);
		cb.onPenMove(undefined, 3);
		const metrics = (controller as unknown as { metrics: StrokeMetrics }).metrics;
		const summary = metrics.end(performance.now());
		expect(summary.moveEvents).toBe(2);
	});
});
