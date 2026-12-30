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

const probe = vi.hoisted(() => ({ byRoot: new Map<unknown, unknown>(), calls: 0 }));
vi.mock("./PdfViewerProbe", () => ({
	probeViewer: (root: unknown) => {
		probe.calls++;
		return probe.byRoot.get(root) ?? null;
	},
	viewerCanvasOf: () => null,
}));

import { PdfInkController } from "./PdfInkController";

const SCALE = 1;

class CapturingResizeObserver {
	static instances: CapturingResizeObserver[] = [];
	observed: Element[] = [];
	constructor(public readonly cb: () => void) {
		CapturingResizeObserver.instances.push(this);
	}
	observe(el: Element): void {
		this.observed.push(el);
	}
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

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

interface Rect {
	left: number;
	top: number;
	width: number;
	height: number;
}

function fakePane(rect: Rect) {
	const handlers = new Map<string, (ev: Event) => void>();
	const classes = new Set<string>();
	let cursorStyle: Record<string, unknown> = { display: "none" };
	let cursorEl: {
		setAttribute: () => void;
		remove: () => void;
		classList: { toggle: () => void; add: () => void; remove: () => void };
		setCssStyles: (styles: Record<string, unknown>) => void;
		parentElement: unknown;
	} | null = null;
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
		createDiv: cursorChildren(() => {
			cursorEl = {
				setAttribute: () => {},
				remove: () => {},
				classList: { add: () => {}, remove: () => {}, toggle: () => {} },
				setCssStyles: (styles: Record<string, unknown>) => {
					Object.assign(cursorStyle, styles);
				},
				parentElement: el,
			};
			return cursorEl;
		}),
	};
	el.contains = (n: unknown) => n === el;
	return {
		el,
		fire(ev: Event & { type: string }) {
			const h = handlers.get(ev.type);
			if (!h) throw new Error(`the router registered no handler for ${ev.type}`);
			h(ev);
		},
		hasHoverClass: () => classes.has("handwriting-pdf-hover"),
		cursorStyle: () => cursorStyle,
		cursorVisible: () => cursorStyle.display === "block",
		ringTopLeft(): { x: number; y: number } {
			const t = String(cursorStyle.transform ?? "");
			const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(t);
			if (!m) throw new Error(`no transform painted yet: ${t}`);
			return { x: Number(m[1]), y: Number(m[2]) };
		},
		ringSize(): number {
			return Number(String(cursorStyle.width ?? "0px").replace("px", ""));
		},
	};
}

function moveEvent(x: number, y: number, pointerType = "pen"): Event & Record<string, unknown> {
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

let frameQueue: (() => void)[] = [];

function drainFrames(): number {
	const queued = frameQueue;
	frameQueue = [];
	for (const f of queued) f();
	return queued.length;
}

function win() {
	return {
		devicePixelRatio: 1,
		navigator: { userAgent: "", platform: "", maxTouchPoints: 0 },
		setTimeout: () => 0,
		clearTimeout: () => {},
		requestAnimationFrame: (cb: () => void) => frameQueue.push(cb),
		getComputedStyle: () => ({ position: "relative" }),
	} as unknown as Window;
}

let liveControllers: PdfInkController[] = [];

function makeController(root: object, rect: Rect) {
	const pane = fakePane(rect);
	probe.byRoot.set(root, {
		scroller: pane.el,
		scaleFactor: SCALE,
		scaleSource: "test",
		pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: rect.width, heightPx: rect.height, hasCanvas: true }],
	});
	const controller = new PdfInkController(
		root as unknown as HTMLElement,
		win(),
		() => [],
		() => "doc-1",
		() => [],
		() => {}
	);
	(controller as unknown as { bindTo(el: unknown): void }).bindTo(pane.el);
	liveControllers.push(controller);
	return { controller, pane };
}

describe("PdfInkController: the router's rect on a resize", () => {
	let restoreRO: typeof globalThis.ResizeObserver;
	let restoreMO: typeof globalThis.MutationObserver;
	let uninstallWindow: () => void = () => {};

	beforeEach(() => {
		liveControllers = [];
		probe.calls = 0;
		frameQueue = [];
		uninstallWindow = installFakeWindow();
		CapturingResizeObserver.instances = [];
		restoreRO = globalThis.ResizeObserver;
		restoreMO = globalThis.MutationObserver;
		(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = CapturingResizeObserver;
		(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = NoopMutationObserver;
	});

	afterEach(() => {
		for (const c of liveControllers) {
			(c as unknown as { router: { dispose(): void } | null }).router?.dispose();
		}
		liveControllers = [];
		(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = restoreRO;
		(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = restoreMO;
		uninstallWindow();
	});

	it("keeps the reticle inside its own pane after the pane's origin moves", () => {
		const rect: Rect = { left: 0, top: 0, width: 350, height: 600 };
		const { pane } = makeController({}, rect);

		rect.left = 350;
		const ro = CapturingResizeObserver.instances[0]!;
		expect(ro.observed).toEqual([pane.el]);
		expect(ro.observed[0]).toBe(pane.el);
		ro.cb();

		pane.fire(moveEvent(400, 300));

		expect(pane.cursorVisible()).toBe(true);
		const ring = pane.ringTopLeft();
		const size = pane.ringSize();
		expect(ring.x).toBeCloseTo(50 - size / 2, 6);
		expect(ring.y).toBeCloseTo(300 - size / 2, 6);
		expect(ring.x).toBeGreaterThanOrEqual(0);
		expect(ring.x + size).toBeLessThanOrEqual(rect.width);
		expect(ring.y).toBeGreaterThanOrEqual(0);
		expect(ring.y + size).toBeLessThanOrEqual(rect.height);
	});

	it("drops handwriting-pdf-hover on a resize, before any fresh hover re-adds it", () => {
		const rect: Rect = { left: 0, top: 0, width: 350, height: 600 };
		const { pane } = makeController({}, rect);

		pane.fire(moveEvent(100, 100));
		expect(pane.hasHoverClass()).toBe(true);

		rect.left = 350;
		const ro = CapturingResizeObserver.instances[0]!;
		ro.cb();
		expect(pane.hasHoverClass()).toBe(false);
		expect(pane.cursorVisible()).toBe(false);

		pane.fire(moveEvent(400, 300));
		expect(pane.hasHoverClass()).toBe(true);
		expect(pane.cursorVisible()).toBe(true);
	});

	it("two open panes on the same document: a resize in one does not strand the other, and the resized one recovers", () => {
		const rootA = {};
		const rootB = {};
		const rectA: Rect = { left: 0, top: 0, width: 350, height: 600 };
		const rectB: Rect = { left: 0, top: 0, width: 350, height: 600 };
		const { pane: paneA } = makeController(rootA, rectA);
		const { pane: paneB } = makeController(rootB, rectB);
		expect(CapturingResizeObserver.instances).toHaveLength(2);
		expect(CapturingResizeObserver.instances[1]!.observed).toEqual([paneB.el]);
		expect(CapturingResizeObserver.instances[1]!.observed[0]).toBe(paneB.el);

		paneA.fire(moveEvent(120, 80));
		paneB.fire(moveEvent(120, 80));
		expect(paneA.cursorVisible()).toBe(true);
		expect(paneB.cursorVisible()).toBe(true);
		const ringABefore = paneA.ringTopLeft();

		rectB.left = 350;
		CapturingResizeObserver.instances[1]!.cb();

		expect(paneA.cursorVisible()).toBe(true);
		expect(paneA.ringTopLeft()).toEqual(ringABefore);

		expect(paneB.cursorVisible()).toBe(false);
		paneB.fire(moveEvent(400, 300));
		expect(paneB.cursorVisible()).toBe(true);
		const ringB = paneB.ringTopLeft();
		const sizeB = paneB.ringSize();
		expect(ringB.x).toBeCloseTo(50 - sizeB / 2, 6);
		expect(ringB.x).toBeGreaterThanOrEqual(0);
		expect(ringB.x + sizeB).toBeLessThanOrEqual(rectB.width);
	});

	it("showCursor still reports \"wrote\" for the stale-rect hover (the mechanism, not the device symptom)", () => {
		const rect: Rect = { left: 0, top: 0, width: 350, height: 600 };
		const { controller, pane } = makeController({}, rect);
		rect.left = 350;
		const priv = controller as unknown as {
			showCursor(s: PenSample, pointerType?: string): string;
		};
		const staleSample = sample(400 - 0, 300 - 0);
		const outcome = priv.showCursor(staleSample, "mouse");
		expect(outcome).toBe("wrote");
		const ring = pane.ringTopLeft();
		const size = pane.ringSize();
		expect(ring.x + size).toBeGreaterThan(rect.width);
	});

	describe("the resize callback takes no layout scan (item A)", () => {
		const rectOf = (): Rect => ({ left: 0, top: 0, width: 350, height: 600 });

		it("A(i) warm cache: a delivery runs no probeViewer at all", () => {
			const { pane } = makeController({}, rectOf());
			pane.fire(moveEvent(100, 100));
			expect(pane.hasHoverClass()).toBe(true);

			probe.calls = 0;
			CapturingResizeObserver.instances[0]!.cb();
			const synchronous = probe.calls;
			const deferred = (drainFrames(), probe.calls - synchronous);

			expect(synchronous).toBe(0);
			expect(deferred).toBe(0);
			expect(pane.hasHoverClass()).toBe(false);
		});

		it("A(ii) cold cache: a delivery still runs no probeViewer", () => {
			const { controller, pane } = makeController({}, rectOf());
			pane.fire(moveEvent(100, 100));
			(controller as unknown as { probedValid: boolean }).probedValid = false;

			probe.calls = 0;
			CapturingResizeObserver.instances[0]!.cb();
			const synchronous = probe.calls;
			const deferred = (drainFrames(), probe.calls - synchronous);

			expect(synchronous).toBe(0);
			expect(deferred).toBe(0);
		});

		it("A(iii) eight deliveries before a frame: zero synchronous probeViewer calls", () => {
			const { pane } = makeController({}, rectOf());
			pane.fire(moveEvent(100, 100));

			probe.calls = 0;
			const ro = CapturingResizeObserver.instances[0]!;
			for (let i = 0; i < 8; i++) ro.cb();
			const synchronous = probe.calls;
			const deferred = (drainFrames(), probe.calls - synchronous);

			expect(synchronous).toBe(0);
			expect(deferred).toBe(0);
		});

		it("A(2) viewer replacement: the class comes off the element that received it", () => {
			const root = {};
			const { controller, pane } = makeController(root, rectOf());
			const rebuilt = fakePane(rectOf());
			probe.byRoot.set(root, {
				scroller: rebuilt.el,
				scaleFactor: SCALE,
				scaleSource: "test",
				pages: [{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 350, heightPx: 600, hasCanvas: true }],
			});
			(controller as unknown as { invalidateProbe(): void }).invalidateProbe();

			pane.fire(moveEvent(100, 100));
			expect(rebuilt.hasHoverClass()).toBe(true);
			expect(pane.hasHoverClass()).toBe(false);

			(controller as unknown as { hideCursor(): void }).hideCursor();
			expect(rebuilt.hasHoverClass()).toBe(false);
		});
	});
});
