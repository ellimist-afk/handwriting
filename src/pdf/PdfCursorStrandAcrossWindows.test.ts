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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PenSample } from "../input/PointerRouter";
import { installFakeWindow } from "../../test/routerHarness";

const probe = vi.hoisted(() => ({ byRoot: new Map<unknown, unknown>() }));
vi.mock("./PdfViewerProbe", () => ({
	probeViewer: (root: unknown) => probe.byRoot.get(root) ?? null,
	viewerCanvasOf: () => null,
}));

import { PdfInkController } from "./PdfInkController";

const HOVER = "handwriting-pdf-hover";
const SCALE = 1;

class CapturingResizeObserver {
	constructor(public readonly cb: () => void) {}
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
class NoopMutationObserver {
	observe(): void {}
	disconnect(): void {}
	takeRecords(): [] {
		return [];
	}
}

interface Rect {
	left: number;
	top: number;
	width: number;
	height: number;
}

const RECT: Rect = { left: 0, top: 0, width: 300, height: 300 };

function fakePane(rect: Rect = RECT) {
	const handlers = new Map<string, (ev: Event) => void>();
	const classes = new Set<string>();
	const cursorStyle: Record<string, unknown> = { display: "none" };
	const el = {
		rect,
		handlers,
		scrollLeft: 0,
		scrollTop: 0,
		contains: (_n: unknown) => false,
		style: { touchAction: "" },
		setCssStyles(styles: { touchAction?: string; position?: string }) {
			if (styles.touchAction !== undefined) this.style.touchAction = styles.touchAction;
		},
		classList: {
			add: (c: string) => void classes.add(c),
			remove: (c: string) => void classes.delete(c),
			contains: (c: string) => classes.has(c),
			toggle: (c: string, on?: boolean) => {
				const want = on ?? !classes.has(c);
				if (want) classes.add(c);
				else classes.delete(c);
				return want;
			},
		},
		addEventListener(type: string, h: (ev: Event) => void) {
			handlers.set(type, h);
		},
		removeEventListener() {},
		getBoundingClientRect: () => ({
			left: rect.left,
			top: rect.top,
			right: rect.left + rect.width,
			bottom: rect.top + rect.height,
			width: rect.width,
			height: rect.height,
			x: rect.left,
			y: rect.top,
		}),
		setPointerCapture() {},
		releasePointerCapture() {},
		querySelector: () => null,
		createDiv: cursorChildren(() => ({
			setAttribute: () => {},
			remove: () => {},
			classList: { add: () => {}, remove: () => {}, toggle: () => {} },
			setCssStyles: (styles: Record<string, unknown>) => void Object.assign(cursorStyle, styles),
			parentElement: el,
		})),
	};
	el.contains = (n: unknown) => n === el;
	return {
		el,
		fire(ev: Event & { type: string }) {
			const h = handlers.get(ev.type);
			if (!h) throw new Error(`the router registered no handler for ${ev.type}`);
			h(ev);
		},
		hidesCursor: () => classes.has(HOVER),
		ringVisible: () => cursorStyle.display === "block",
	};
}

function hoverEvent(x: number, y: number, pointerType = "pen"): Event & Record<string, unknown> {
	return {
		type: "pointermove",
		pointerType,
		pointerId: 3,
		isPrimary: true,
		clientX: x,
		clientY: y,
		pressure: 0,
		buttons: 0,
		button: -1,
		timeStamp: performance.now(),
		tiltX: 0,
		tiltY: 0,
		width: 0,
		height: 0,
		preventDefault: () => {},
		stopPropagation: () => {},
	} as unknown as Event & Record<string, unknown>;
}

function win() {
	return {
		devicePixelRatio: 1,
		navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
		setTimeout: () => 0,
		clearTimeout: () => {},
		requestAnimationFrame: (cb: () => void) => void cb(),
		getComputedStyle: () => ({ position: "relative" }),
	} as unknown as Window;
}

function probeResult(pane: ReturnType<typeof fakePane>) {
	return {
		scroller: pane.el,
		scaleFactor: SCALE,
		scaleSource: "test",
		pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: RECT.width, heightPx: RECT.height, hasCanvas: true }],
	};
}

type Ctl = PdfInkController & { hideCursor(): void; unmount(): void };

describe("the pdf cursor class must not outlive its reason", () => {
	let restoreRO: typeof globalThis.ResizeObserver;
	let restoreMO: typeof globalThis.MutationObserver;
	let uninstallWindow: () => void = () => {};
	let live: Ctl[] = [];

	beforeEach(() => {
		live = [];
		probe.byRoot = new Map();
		uninstallWindow = installFakeWindow();
		restoreRO = globalThis.ResizeObserver;
		restoreMO = globalThis.MutationObserver;
		(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = CapturingResizeObserver;
		(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = NoopMutationObserver;
	});

	afterEach(() => {
		for (const c of live) {
			(c as unknown as { router: { dispose(): void } | null }).router?.dispose();
		}
		live = [];
		(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = restoreRO;
		(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = restoreMO;
		uninstallWindow();
	});

	function controllerOn(pane: ReturnType<typeof fakePane>): { controller: Ctl; root: object } {
		const root = {};
		probe.byRoot.set(root, probeResult(pane));
		const controller = new PdfInkController(
			root as unknown as HTMLElement,
			win(),
			() => [],
			() => "doc-1",
			() => [],
			() => {}
		) as Ctl;
		(controller as unknown as { bindTo(el: unknown): void }).bindTo(pane.el);
		live.push(controller);
		return { controller, root };
	}

	function rebuildViewer(root: object, pane: ReturnType<typeof fakePane>): void {
		probe.byRoot.set(root, probeResult(pane));
	}

	it("CONTROL: the ordinary single-window path still hides the cursor and un-hides it", () => {
		const pane = fakePane();
		const { controller } = controllerOn(pane);

		pane.fire(hoverEvent(150, 150));
		expect(pane.hidesCursor(), "the hover must hide the system cursor").toBe(true);

		controller.hideCursor();
		expect(pane.hidesCursor(), "the hide must give it back").toBe(false);
	});

	it("CONTROL: a hover after a hide hides it again", () => {
		const pane = fakePane();
		const { controller } = controllerOn(pane);
		pane.fire(hoverEvent(150, 150));
		controller.hideCursor();

		pane.fire(hoverEvent(151, 151));

		expect(pane.hidesCursor()).toBe(true);
	});

	it("a viewer rebuild then a teardown must not stranded-hide the cursor forever", () => {
		const bound = fakePane();
		const rebuilt = fakePane();
		const { controller, root } = controllerOn(bound);
		rebuildViewer(root, rebuilt);

		pane_hover(rebuilt, bound);
		expect(rebuilt.hidesCursor(), "the rebuilt scroller is the one that got painted").toBe(true);

		controller.unmount();

		expect(rebuilt.hidesCursor(), "the teardown must take the class off whatever wore it").toBe(false);
	});

	it("a second controller's hide clears what the first controller painted", () => {
		const paneA = fakePane();
		const paneB = fakePane();
		const { controller: a } = controllerOn(paneA);
		const { controller: b } = controllerOn(paneB);
		void a;

		paneA.fire(hoverEvent(150, 150));
		expect(paneA.hidesCursor(), "A painted its own pane").toBe(true);

		b.hideCursor();

		expect(paneA.hidesCursor(), "B's hide must reach the class A left behind").toBe(false);
	});

	function pane_hover(_painted: ReturnType<typeof fakePane>, bound: ReturnType<typeof fakePane>): void {
		bound.fire(hoverEvent(150, 150));
	}
});
