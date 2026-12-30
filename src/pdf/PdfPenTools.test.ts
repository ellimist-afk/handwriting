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

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";

const platform = vi.hoisted(() => ({ isMobileApp: false }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Platform: {
			...(actual.Platform as Record<string, unknown>),
			get isMobileApp(): boolean {
				return platform.isMobileApp;
			},
		},
	};
});

const strips = vi.hoisted(() => ({ built: 0, destroyed: 0, live: 0 }));
vi.mock("../inline/MobileTools", () => {
	class MobileTools {
		constructor() {
			strips.built++;
			strips.live++;
		}
		setCorner(): void {}
		refresh(): void {}
		setInking(): void {}
		closeInkSliders(): void {}
		destroy(): void {
			strips.destroyed++;
			strips.live--;
		}
	}
	return { MobileTools };
});

const probe = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./PdfViewerProbe", () => ({ probeViewer: () => probe.current }));

import { PdfInkController } from "./PdfInkController";
import { PenSample } from "../input/PointerRouter";
import {
	markPenSeen,
	penHardwareSeen,
	penSeenThisSession,
	penToolsListenerCountForTest,
	resetPenToolsForTest,
	setPenToolsMode,
} from "../inline/PenToolsMode";
import { setMouseInk } from "../inline/MouseInk";

class NoopObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= NoopObserver;
g.MutationObserver ??= NoopObserver;

const SCALE = 2;

function sample(x: number, y: number): PenSample {
	return { x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 };
}

function fakeEl(): Record<string, unknown> {
	return {
		classList: { add: () => {}, remove: () => {}, toggle: () => {} },
		setAttribute: () => {},
		setCssStyles: () => {},
		remove: () => {},
		parentElement: null as unknown,
	};
}

type Pen = {
	penDown(s: PenSample, ev?: { pointerType?: string; buttons?: number }): void;
	showCursor(s: PenSample, kind?: string): void;
};

function makeController() {
	const scroller: Record<string, unknown> = {
		scrollLeft: 0,
		scrollTop: 0,
		classList: { add: () => {}, remove: () => {} },
		querySelector: () => null,
		setCssStyles: () => {},
	};
	scroller.createDiv = cursorChildren((): Record<string, unknown> => {
		const el = fakeEl();
		el.parentElement = scroller;
		return el;
	});
	probe.current = {
		scroller,
		scaleFactor: SCALE,
		scaleSource: "test",
		pages: [
			{ pageNumber: 1, leftPx: 0, topPx: 0, widthPx: 600, heightPx: 800, hasCanvas: true },
		],
	};
	const root = {
		addEventListener: () => {},
		removeEventListener: () => {},
		setAttribute: () => {},
		hasAttribute: () => false,
	} as unknown as HTMLElement;
	const win = {
		devicePixelRatio: 1,
		clearTimeout: () => {},
		setTimeout: () => 0,
		requestAnimationFrame: () => 0,
		getComputedStyle: () => ({ position: "relative" }),
		navigator: { maxTouchPoints: 0, userAgent: "test" },
	};
	const controller = new PdfInkController(
		root,
		win as unknown as Window,
		() => [],
		() => "doc-1",
		() => []
	);
	return { controller, pen: controller as unknown as Pen };
}

describe("the pdf pen strip obeys the Pen toolbar setting", () => {
	let open: PdfInkController[] = [];

	beforeEach(() => {
		resetPenToolsForTest();
		platform.isMobileApp = false;
		strips.built = 0;
		strips.destroyed = 0;
		strips.live = 0;
		open = [];
	});

	afterEach(() => {
		for (const c of open) c.unmount();
	});

	function mounted(): { controller: PdfInkController; pen: Pen } {
		const made = makeController();
		made.controller.mount();
		open.push(made.controller);
		return made;
	}

	it("hide leaves no strip on a pdf, pen on the glass or not", () => {
		setPenToolsMode("hide");
		const { pen } = mounted();
		expect(strips.live).toBe(0);
		pen.penDown(sample(200, 200));
		expect(strips.built).toBe(0);
		expect(strips.live).toBe(0);
	});

	it("show gives a pdf pane a strip at mount, with no pen anywhere", () => {
		setPenToolsMode("show");
		mounted();
		expect(strips.live).toBe(1);
	});

	it("auto on a desktop with no pen seen raises no strip for a hovering mouse", () => {
		const { pen } = mounted();
		pen.showCursor(sample(200, 200), "mouse");
		expect(strips.built).toBe(0);
		expect(strips.live).toBe(0);
	});

	it("auto on mobile has a strip from the moment the pane mounts", () => {
		platform.isMobileApp = true;
		mounted();
		expect(strips.live).toBe(1);
	});

	it("auto on a desktop grows one the moment a pen is actually seen", () => {
		mounted();
		expect(strips.live).toBe(0);
		markPenSeen();
		expect(strips.live).toBe(1);
	});

	it("switching show to hide takes away the strip a pdf already has", () => {
		setPenToolsMode("show");
		mounted();
		expect(strips.live).toBe(1);
		setPenToolsMode("hide");
		expect(strips.live).toBe(0);
		expect(strips.destroyed).toBe(1);
	});

	it("switching show to auto takes it away too, on a desktop with no pen", () => {
		setPenToolsMode("show");
		mounted();
		expect(strips.live).toBe(1);
		setPenToolsMode("auto");
		expect(strips.live).toBe(0);
	});

	it("two open pdf panes both hear the change", () => {
		setPenToolsMode("show");
		mounted();
		mounted();
		expect(strips.live).toBe(2);
		setPenToolsMode("hide");
		expect(strips.live).toBe(0);
	});

	it("unmount drops the subscription rather than leaking one per pane", () => {
		expect(penToolsListenerCountForTest()).toBe(0);
		const a = mounted().controller;
		const b = mounted().controller;
		expect(penToolsListenerCountForTest()).toBe(2);
		a.unmount();
		expect(penToolsListenerCountForTest()).toBe(1);
		b.unmount();
		expect(penToolsListenerCountForTest()).toBe(0);
	});

	it("a mode change after unmount builds nothing on the closed pane", () => {
		setPenToolsMode("hide");
		const c = mounted().controller;
		c.unmount();
		setPenToolsMode("show");
		expect(strips.built).toBe(0);
	});
});

describe("a pdf tells a real pen from a mouse, without moving the strip", () => {
	let open: PdfInkController[] = [];

	beforeEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
		platform.isMobileApp = false;
		strips.built = 0;
		strips.destroyed = 0;
		strips.live = 0;
		open = [];
	});

	afterEach(() => {
		setMouseInk(false);
		for (const c of open) c.unmount();
	});

	function mounted(): { controller: PdfInkController; pen: Pen } {
		const made = makeController();
		made.controller.mount();
		open.push(made.controller);
		return made;
	}

	it("a real pen on the glass claims the hardware, and raises the strip", () => {
		const { pen } = mounted();
		expect(penHardwareSeen()).toBe(false);
		pen.penDown(sample(200, 200), { pointerType: "pen", buttons: 1 });
		expect(penHardwareSeen()).toBe(true);
		expect(penSeenThisSession()).toBe(true);
		expect(strips.live).toBe(1);
	});

	it("a mouse stroke raises the strip and claims no hardware", () => {
		const { pen } = mounted();
		pen.penDown(sample(200, 200), { pointerType: "mouse", buttons: 1 });
		expect(penSeenThisSession()).toBe(true);
		expect(strips.live).toBe(1);
		expect(penHardwareSeen()).toBe(false);
	});

	it("a contact with no event at all still raises the strip", () => {
		const { pen } = mounted();
		pen.penDown(sample(200, 200));
		expect(penSeenThisSession()).toBe(true);
		expect(strips.live).toBe(1);
		expect(penHardwareSeen()).toBe(false);
	});

	it("a pen hover claims the hardware without touching the glass", () => {
		const { pen } = mounted();
		pen.showCursor(sample(200, 200), "pen");
		expect(penHardwareSeen()).toBe(true);
		expect(penSeenThisSession()).toBe(true);
		expect(strips.live).toBe(1);
	});

	it("a hovering mouse still claims nothing at all", () => {
		const { pen } = mounted();
		pen.showCursor(sample(200, 200), "mouse");
		expect(penSeenThisSession()).toBe(false);
		expect(penHardwareSeen()).toBe(false);
		expect(strips.live).toBe(0);
	});

	it("a mouse with ink ARMED raises the toolbar, and claims no hardware", () => {
		setMouseInk(true);
		const { pen } = mounted();
		pen.showCursor(sample(200, 200), "mouse");
		expect(penSeenThisSession()).toBe(true);
		expect(strips.live).toBe(1);
		expect(penHardwareSeen()).toBe(false);
	});

	it("touch raises nothing on either flag", () => {
		setMouseInk(true);
		const { pen } = mounted();
		pen.showCursor(sample(200, 200), "touch");
		expect(penSeenThisSession()).toBe(false);
		expect(penHardwareSeen()).toBe(false);
		expect(strips.live).toBe(0);
	});
});
