import { afterEach, describe, expect, it, vi } from "vitest";
import "./MobileToolsLayout";
import { MobileTools, type MobileToolsHost } from "./MobileTools";
import { toolbarCornerClass } from "./ToolbarCorner";
import { getInlineTool } from "./InkOverlay";
import { clearToolPicked } from "./MouseInk";
import { markPenHardwareSeen, resetPenToolsForTest } from "./PenToolsMode";
import { penInkEnabled, resetPenInkForTest } from "./PenInk";
import { FakeDoc, FakeEl } from "../testUtils/fakeDom";
import { ensureNoteZoomControls } from "./NoteZoomControls";
import buildRaw from "./MobileToolsBuild.ts?raw";
import buildRestRaw from "./MobileToolsBuildRest.ts?raw";

function bareStrip(fields: Record<string, unknown>): MobileTools {
	const strip = Object.create(MobileTools.prototype) as MobileTools;
	for (const [key, value] of Object.entries(fields)) {
		Object.defineProperty(strip, key, { value, writable: true, configurable: true });
	}
	return strip;
}

function classed(initial: string[] = []) {
	const classes = new Set<string>(initial);
	return {
		classes,
		isConnected: true,
		classList: {
			remove: (c: string) => void classes.delete(c),
			add: (c: string) => void classes.add(c),
			contains: (c: string) => classes.has(c),
		},
	};
}

function collapseButton() {
	return {
		empty: vi.fn(),
		querySelector: () => ({}),
		setText: vi.fn(),
		createSpan: vi.fn(),
		dataset: {} as Record<string, string>,
	};
}

class FakeObserver {
	static all: FakeObserver[] = [];
	observed: unknown[] = [];
	disconnected = false;
	constructor(readonly fire: () => void) {
		FakeObserver.all.push(this);
	}
	observe(el: unknown): void {
		this.observed.push(el);
	}
	disconnect(): void {
		this.disconnected = true;
	}
}

function strip(corner: string, extra: Record<string, unknown> = {}) {
	const el = classed(corner.endsWith("-edge") ? ["is-column"] : []);
	const pill = classed();
	const layoutOverflow = vi.fn();
	const applyHeaderClearance = vi.fn();
	const s = bareStrip({
		el,
		pill,
		collapseBtn: collapseButton(),
		corner,
		layoutOverflow,
		applyHeaderClearance,
		viewportControls: null,
		pane: { children: [] as unknown[] },
		zoomBarWatch: null,
		...extra,
	});
	return { s, el, pill, layoutOverflow, applyHeaderClearance };
}

function zoomBar(extra: string[] = []) {
	return classed(["handwriting-note-viewport-controls", ...extra]);
}

function paneOf(s: MobileTools): { children: unknown[] } {
	return (s as unknown as { pane: { children: unknown[] } }).pane;
}

afterEach(() => {
	vi.unstubAllGlobals();
	FakeObserver.all = [];
});

describe("setCorner to an edge", () => {
	it("puts is-column and its side on the strip and the pill, and re-plans the fold", () => {
		const { s, el, pill, layoutOverflow } = strip("top-right");
		s.setCorner("left-edge");
		for (const side of [el, pill]) {
			expect(side.classes.has("is-column")).toBe(true);
			expect(side.classes.has("is-column-left")).toBe(true);
			expect(side.classes.has("is-column-right")).toBe(false);
			expect(side.classes.has(toolbarCornerClass("left-edge"))).toBe(true);
			expect(side.classes.has(toolbarCornerClass("top-right"))).toBe(false);
		}
		expect(layoutOverflow).toHaveBeenCalledTimes(1);
	});

	it("back to a row takes the column classes off and re-plans", () => {
		const { s, el, pill, layoutOverflow } = strip("right-edge");
		el.classes.add("is-column-right");
		pill.classes.add("is-column");
		pill.classes.add("is-column-right");
		s.setCorner("bottom-left");
		for (const side of [el, pill]) {
			expect(side.classes.has("is-column")).toBe(false);
			expect(side.classes.has("is-column-right")).toBe(false);
		}
		expect(layoutOverflow).toHaveBeenCalledTimes(1);
	});

	it("edge to edge swaps the side and re-plans: the zoom bar and a board's controls stand on the right only", () => {
		const { s, el, layoutOverflow } = strip("left-edge");
		el.classes.add("is-column-left");
		s.setCorner("right-edge");
		expect(el.classes.has("is-column-left")).toBe(false);
		expect(el.classes.has("is-column-right")).toBe(true);
		expect(layoutOverflow).toHaveBeenCalledTimes(1);
	});

	it("the same edge again, as every bind sets it, does not re-plan", () => {
		const { s, el, layoutOverflow } = strip("right-edge");
		el.classes.add("is-column-right");
		s.setCorner("right-edge");
		expect(el.classes.has("is-column-right")).toBe(true);
		expect(layoutOverflow).not.toHaveBeenCalled();
	});
});

describe("the right-edge column follows the zoom bar", () => {
	function withBar(barClasses: string[] = []) {
		const bar = zoomBar(barClasses);
		const parts = strip("top-right");
		paneOf(parts.s).children.push(classed(), bar);
		Object.assign(parts.el, { ownerDocument: { defaultView: { ResizeObserver: FakeObserver } } });
		parts.s.setCorner("right-edge");
		parts.layoutOverflow.mockClear();
		parts.applyHeaderClearance.mockClear();
		const observer = FakeObserver.all[0]!;
		return { ...parts, bar, observer };
	}

	it("watches the bar only while on the right edge: leaving for the left edge disconnects", () => {
		const { s, bar, observer } = withBar();
		expect(observer.observed).toEqual([bar]);
		s.setCorner("left-edge");
		expect(observer.disconnected).toBe(true);
		expect((s as unknown as { zoomBarWatch: unknown }).zoomBarWatch).toBeNull();
	});

	it("leaving the right edge for a row disconnects", () => {
		const { s, observer } = withBar();
		s.setCorner("bottom-right");
		expect(observer.disconnected).toBe(true);
		expect((s as unknown as { zoomBarWatch: unknown }).zoomBarWatch).toBeNull();
	});

	it("the observer's first report, the bar as it was, moves nothing", () => {
		const { observer, layoutOverflow, applyHeaderClearance } = withBar();
		observer.fire();
		expect(layoutOverflow).not.toHaveBeenCalled();
		expect(applyHeaderClearance).not.toHaveBeenCalled();
	});

	it("a width-only fire (the zoom % readout widening) moves nothing", () => {
		const { observer, layoutOverflow, applyHeaderClearance } = withBar();
		observer.fire();
		observer.fire();
		expect(layoutOverflow).not.toHaveBeenCalled();
		expect(applyHeaderClearance).not.toHaveBeenCalled();
	});

	it("shown, hidden, shown again: re-plans and re-dodges at each flip only", () => {
		const { bar, observer, layoutOverflow, applyHeaderClearance } = withBar();
		bar.classes.add("is-hidden");
		observer.fire();
		expect(layoutOverflow).toHaveBeenCalledTimes(1);
		observer.fire();
		expect(layoutOverflow).toHaveBeenCalledTimes(1);
		bar.classes.delete("is-hidden");
		observer.fire();
		expect(layoutOverflow).toHaveBeenCalledTimes(2);
		expect(applyHeaderClearance).toHaveBeenCalledTimes(2);
	});

	it("a bar hidden when the watch starts: showing it re-plans", () => {
		const { bar, observer, layoutOverflow } = withBar(["is-hidden"]);
		observer.fire();
		expect(layoutOverflow).not.toHaveBeenCalled();
		bar.classes.delete("is-hidden");
		observer.fire();
		expect(layoutOverflow).toHaveBeenCalledTimes(1);
	});

	it("pen down and up with the bar showing does not move the column", () => {
		const { bar, observer, layoutOverflow, applyHeaderClearance } = withBar();
		bar.classes.add("is-inking");
		observer.fire();
		bar.classes.delete("is-inking");
		observer.fire();
		expect(layoutOverflow).not.toHaveBeenCalled();
		expect(applyHeaderClearance).not.toHaveBeenCalled();
	});

	it("a window with no ResizeObserver builds no watch and does not throw", () => {
		const parts = strip("top-right");
		paneOf(parts.s).children.push(zoomBar());
		Object.assign(parts.el, { ownerDocument: { defaultView: {} } });
		expect(() => parts.s.setCorner("right-edge")).not.toThrow();
		expect((parts.s as unknown as { zoomBarWatch: unknown }).zoomBarWatch).toBeNull();
	});

	it("an engine that refuses the element leaves no watch, does not throw, and is not retried for the same bar", () => {
		const parts = strip("top-right");
		paneOf(parts.s).children.push(zoomBar());
		class Refusing extends FakeObserver {
			override observe(): void {
				throw new Error("refused");
			}
		}
		Object.assign(parts.el, { ownerDocument: { defaultView: { ResizeObserver: Refusing } } });
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(() => parts.s.setCorner("right-edge")).not.toThrow();
		expect((parts.s as unknown as { zoomBarWatch: unknown }).zoomBarWatch).toBeNull();
		parts.s.watchZoomBar();
		parts.s.watchZoomBar();
		expect(logged).toHaveBeenCalledTimes(1);
		logged.mockRestore();
	});

	it("the overlay swaps its bar: the watch moves to the new one", () => {
		const { s, bar, observer } = withBar();
		const pane = paneOf(s);
		pane.children.splice(pane.children.indexOf(bar), 1);
		const fresh = zoomBar();
		pane.children.push(fresh);
		s.watchZoomBar();
		expect(observer.disconnected).toBe(true);
		const next = FakeObserver.all[FakeObserver.all.length - 1]!;
		expect(next).not.toBe(observer);
		expect(next.observed).toEqual([fresh]);
	});

	it("the same bar on the next pass keeps the one watch", () => {
		const { s, observer } = withBar();
		s.watchZoomBar();
		s.watchZoomBar();
		expect(FakeObserver.all).toHaveLength(1);
		expect(observer.disconnected).toBe(false);
	});

	it("a bar taken out of the pane counts as hidden: the column re-plans", () => {
		const { s, bar, observer, layoutOverflow, applyHeaderClearance } = withBar();
		const pane = paneOf(s);
		pane.children.splice(pane.children.indexOf(bar), 1);
		observer.fire();
		expect(layoutOverflow).toHaveBeenCalledTimes(1);
		expect(applyHeaderClearance).toHaveBeenCalledTimes(1);
	});

	it("a pane with no zoom bar builds no watch", () => {
		const parts = strip("top-right");
		Object.assign(parts.el, { ownerDocument: { defaultView: { ResizeObserver: FakeObserver } } });
		parts.s.setCorner("right-edge");
		expect(FakeObserver.all).toHaveLength(0);
	});
});

describe("a real strip saved on the right edge, with the zoom bar", () => {
	const host = (): MobileToolsHost => ({
		exec: () => {},
		activeTool: () => getInlineTool(),
		setPlacement: () => {},
		eraserOn: () => false,
		eraserWholeStroke: () => false,
		setEraserWholeStroke: () => {},
		lassoOn: () => false,
		spaceOn: () => false,
		panOn: () => false,
		toolColor: () => "#000000",
		eraserRadiusPx: () => 10,
		setEraserRadiusPx: () => {},
		inkSizeMult: () => 1,
		setInkSizeMult: () => {},
		canUndo: () => false,
		canRedo: () => false,
		canPasteInk: () => false,
		mouseInkOn: () => false,
		armMouseInkQuietly: () => {},
		disarmMouseInkQuietly: () => {},
		toast: () => {},
		recordingOn: () => false,
		hasInkSelection: () => false,
		paletteFor: () => [],
		pickColor: () => {},
		presetsFor: () => [],
		applyPreset: () => {},
		starPreset: () => {},
		forgetPreset: () => {},
		setEditorFocus: () => {},
		penInksHere: () => penInkEnabled(),
		hasTouch: () => true,
	});

	function built() {
		resetPenToolsForTest();
		resetPenInkForTest();
		clearToolPicked();
		markPenHardwareSeen();
		const doc = new FakeDoc();
		Object.assign(doc.defaultView, { ResizeObserver: FakeObserver });
		const pane = new FakeEl("div", doc);
		const zoom = ensureNoteZoomControls(null, pane as unknown as HTMLElement, () => pane as unknown as HTMLElement, {
			noteViewport: {
				getNoteViewportState: () => ({ zoom: 1, busy: false, fitAvailable: true }),
				zoomNoteBy: () => true,
				resetNoteZoom: () => true,
				fitHandwriting: () => "ok",
			},
			notePath: () => "note.md",
		})!;
		const s = new MobileTools(pane as unknown as HTMLElement, host());
		const layout = vi.spyOn(s as unknown as { layoutOverflow(): void }, "layoutOverflow").mockImplementation(() => {});
		const dodge = vi
			.spyOn(s as unknown as { applyHeaderClearance(): void }, "applyHeaderClearance")
			.mockImplementation(() => {});
		s.setCorner("right-edge");
		layout.mockClear();
		dodge.mockClear();
		expect(s.viewportControls, "a note's strip owns no zoom bar").toBeNull();
		const bar = zoom.element as unknown as FakeEl;
		const watch = FakeObserver.all.find((o) => o.observed.includes(bar));
		return { s, bar, watch, layout, dodge };
	}

	it("startup: the watch is on the bar; flipping the bar re-plans and re-dodges", () => {
		const { s, bar, watch, layout, dodge } = built();
		expect(watch, "a watch on the zoom bar after the saved right edge is applied").toBeDefined();
		watch!.fire();
		expect(layout).not.toHaveBeenCalled();
		bar.classList.toggle("is-hidden", !bar.classList.contains("is-hidden"));
		watch!.fire();
		expect(layout).toHaveBeenCalledTimes(1);
		expect(dodge).toHaveBeenCalledTimes(1);
		s.destroy();
	});

	it("destroy disconnects the zoom bar watch", () => {
		const { s, watch } = built();
		s.destroy();
		expect(watch!.disconnected).toBe(true);
	});
});

describe("a PDF leaf's actions row shortens a right-edge column's room", () => {
	function leafStrip(actions: { left: number; right: number; top: number; bottom: number } | null) {
		const classes = new Set<string>(["is-column"]);
		const actionsEl = actions ? { getBoundingClientRect: () => actions } : null;
		const pane = {
			children: [] as unknown[],
			clientHeight: 400,
			getBoundingClientRect: () => ({ left: 0, right: 1000, top: 0, bottom: 400 }),
			querySelector: (sel: string) => (sel === ".view-actions" ? actionsEl : null),
			closest: () => null,
		};
		const el = {
			parentElement: pane,
			classList: { contains: (c: string) => classes.has(c) },
			toggleClass: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)),
			getBoundingClientRect: () => ({ left: 952, right: 992, top: 40, bottom: 360 }),
			style: { setProperty: vi.fn() },
			setCssStyles: vi.fn(),
		};
		const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
		const buttons = ids.map((id) => ({ el: { offsetHeight: 30 }, spec: { commandId: id } }));
		const s = bareStrip({
			el,
			pane,
			corner: "right-edge",
			face: { offsetHeight: 100, clientHeight: 100, insertBefore: vi.fn() },
			collapseBtn: { offsetHeight: 30 },
			grip: { offsetHeight: 30 },
			recordingDot: { offsetHeight: 0 },
			rowOrder: buttons.map((b) => b.el),
			buttons,
			moreBtn: {},
			moreRow: { appendChild: vi.fn() },
			appliedGrid: "",
			appliedPlan: "",
			appliedOrder: "",
			setMoreOpen: vi.fn(),
			rehangPops: vi.fn(),
			paintTransform: vi.fn(),
		});
		(s as unknown as { layoutOverflow(): void }).layoutOverflow();
		return classes;
	}

	it("control: nothing in the way, one column", () => {
		expect(leafStrip(null).has("is-wrapped")).toBe(false);
	});

	it("an actions row across the column: two columns", () => {
		expect(leafStrip({ left: 900, right: 1000, top: 0, bottom: 100 }).has("is-wrapped")).toBe(true);
	});

	it("an actions row beside the column: one column", () => {
		expect(leafStrip({ left: 600, right: 900, top: 0, bottom: 100 }).has("is-wrapped")).toBe(false);
	});
});

describe("an edge placement builds the same buttons as a row", () => {
	it("the build never reads the placement", () => {
		for (const src of [buildRaw, buildRestRaw]) {
			expect(src).not.toMatch(/isColumnPlacement|left-edge|right-edge|is-column/);
		}
	});
});
