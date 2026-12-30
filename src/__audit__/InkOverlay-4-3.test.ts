import { describe, expect, it, vi } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin } from "../inline/InkOverlay";
import { MIN_PINCH_SCALE } from "../inline/PinchScale";

type Fields = Record<string, any>;

const PANE = 1400;
const HEIGHT = 900;
const SCROLLBAR = 17;
const LINE = 700;
const COLUMN_LOCAL = (PANE - SCROLLBAR - LINE) / 2;
const GRANT = PANE - SCROLLBAR;

function makeRig() {
	const styles: Record<string, string> = {};
	const win: Fields = {
		requestAnimationFrame: vi.fn(() => 1),
		cancelAnimationFrame: vi.fn(),
		setTimeout: vi.fn(() => 0),
		clearTimeout: vi.fn(),
		CSS: { supports: () => true },
		getComputedStyle: (el: unknown) => (el === host
			? { zoom: styles.zoom ?? "1", transform: "none", width: `${PANE}px`, height: `${HEIGHT}px`, borderLeftWidth: "0", borderRightWidth: "0" }
			: { borderLeftWidth: "0", borderRightWidth: "0" }),
	};
	const classes = new Set<string>();
	const classList = (set: Set<string>) => ({
		contains: (c: string) => set.has(c),
		add: (c: string) => { set.add(c); },
		remove: (c: string) => { set.delete(c); },
		toggle: (c: string, on?: boolean) => { if (on ?? !set.has(c)) set.add(c); else set.delete(c); },
	});
	const parent: Fields = { clientWidth: PANE, clientHeight: HEIGHT, scrollLeft: 0, scrollTop: 0, classList: classList(new Set()) };
	const host: Fields = {
		clientWidth: PANE, clientHeight: HEIGHT, isConnected: true, parentElement: parent,
		ownerDocument: { defaultView: win },
		classList: classList(classes),
		getBoundingClientRect: () => ({ left: 0, top: 0, width: PANE, height: HEIGHT }),
		style: {
			getPropertyValue: (n: string) => styles[n] ?? "",
			getPropertyPriority: () => "",
			setProperty: (n: string, v: string) => { styles[n] = v; },
			removeProperty: (n: string) => { delete styles[n]; },
		},
		setCssStyles: (s: Record<string, string>) => { Object.assign(styles, s); },
	};

	const overlay = Object.create(InkOverlayPlugin.prototype) as Fields;
	const k = (): number => overlay.pinchScaleNow as number;
	let scrollLeft = 0, scrollTop = 0;
	const clientWidth = (): number => (PANE - SCROLLBAR) / k();
	const scroller: Fields = {
		get scrollLeft() { return scrollLeft; },
		set scrollLeft(v: number) { scrollLeft = Math.max(0, Math.min(v, this.scrollWidth - this.clientWidth)); },
		get scrollTop() { return scrollTop; },
		set scrollTop(v: number) { scrollTop = Math.max(0, v); },
		get clientWidth() { return clientWidth(); },
		get offsetWidth() { return PANE / k(); },
		get scrollWidth() { return Math.max(clientWidth(), PANE - SCROLLBAR) + GRANT; },
		scrollHeight: 48000, clientHeight: HEIGHT,
		getBoundingClientRect: () => ({ left: 0, top: 0, width: PANE, height: HEIGHT }),
	};

	const measures: Array<{ read: () => unknown; write: (v: unknown) => void }> = [];
	overlay.view = { dom: host, scrollDOM: scroller, contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0 }), children: [] }, requestMeasure: (m: any) => { measures.push(m); }, measure: vi.fn(), viewport: { from: 0, to: 0 } };
	overlay.container = { setCssStyles: vi.fn() };
	overlay.frame = { locked: false };
	overlay.canvasMode = true;
	overlay.cssScale = 1; overlay.fontZoom = 1; overlay.scale = 1;
	overlay.pinchScaleNow = 1;
	overlay.zoomFloor = MIN_PINCH_SCALE;
	overlay.pinchRefScale = null;
	overlay.pinchPreview = false;
	overlay.viewportGeneration = 0;
	overlay.retiring = false;
	overlay.panAnchorHold = null;
	overlay.scrollExpansion = null;
	overlay.hostZoomSupport = null;
	overlay.columnRestMargin = null;
	overlay.restingColumnMargin = null;
	overlay.columnMarginDebt = 0;
	overlay.viewportLayout = null;
	overlay.getNoteViewportState = () => ({ zoom: overlay.pinchScaleNow, busy: false, fitAvailable: true });
	overlay.prepareViewportLayout = () => {
		if (!overlay.viewportLayout) overlay.viewportLayout = {
			parent, paneWidth: PANE, paneHeight: HEIGHT, externalScale: 1, baseTransform: "none", baseZoom: 1,
			width: PANE, height: HEIGHT, column: LINE, columnBox: LINE, gutterX: SCROLLBAR, gutterScreen: SCROLLBAR,
			sizerColumn: true, columnInset: true, ownLines: false, left: "0px", right: "0px",
			columnLocal: COLUMN_LOCAL, columnAuto: { lineWidth: LINE, fixed: 0, scrollbar: SCROLLBAR },
			styles: new Map([["zoom", { value: "", priority: "" }]]),
		};
		return true;
	};
	overlay.filePath = () => "note.md";
	overlay.panX = () => 0;
	overlay.panY = () => 0;
	for (const name of ["restorePinchLayers", "retirePanSettle", "releaseMeasures", "clearViewportPan", "updatePaperSpacing", "refreshPenCursor", "updateExtent", "scheduleRepaint", "handleResize", "endPreviewPaper", "placeCanvasLayers"]) overlay[name] = vi.fn();
	overlay.syncBand = () => "none";
	overlay.firstSettleConsumer = () => false;

	const margin = (): number => {
		if (!classes.has("handwriting-note-viewport")) return COLUMN_LOCAL;
		const auto = Number.parseFloat(styles["--handwriting-column-auto-left"] ?? "NaN");
		const frozen = Number.parseFloat(styles["--handwriting-column-margin-left"] ?? "NaN");
		return Math.max(0, Math.min(auto, frozen));
	};
	const screenX = (c: number): number => (margin() + c - scrollLeft) * k();
	const columnAt = (x: number): number => x / k() + scrollLeft - margin();

	const flush = async (): Promise<void> => {
		while (measures.length) { const m = measures.shift()!; m.write(m.read()); }
		await Promise.resolve(); await Promise.resolve();
	};
	const plus = async (): Promise<boolean> => { const r = (InkOverlayPlugin.prototype as any).zoomNoteBy.call(overlay, 2); await flush(); return r; };
	const reset = async (): Promise<boolean> => { const r = (InkOverlayPlugin.prototype as any).resetNoteZoom.call(overlay); await flush(); return r; };
	return { overlay, k, margin, screenX, columnAt, plus, reset, scroll: () => scrollLeft, room: () => scroller.scrollWidth - scroller.clientWidth };
}

const CENTRE = PANE / 2;

describe("InkOverlay-4-3: zoom buttons keep the page anchored across the column-margin change", () => {
	it("fresh editor: '+' holds the text under the pane centre, and '+' then '100%' returns the page to where it started", async () => {
		const rig = makeRig();
		expect(rig.scroll()).toBe(0);
		const c0 = rig.columnAt(CENTRE);
		expect(c0).toBeCloseTo(CENTRE - COLUMN_LOCAL, 6);

		expect(await rig.plus()).toBe(true);
		expect(rig.k()).toBe(2);
		expect(rig.margin(), "precondition: at 200% the auto term wins and the margin drops to 0").toBe(0);
		expect(COLUMN_LOCAL - rig.margin()).toBeGreaterThan(300);
		expect(rig.room(), "precondition: the canvas grant leaves sideways room").toBeGreaterThan(COLUMN_LOCAL);
		const afterPlus = rig.screenX(c0);

		expect(await rig.reset()).toBe(true);
		expect(rig.k()).toBe(1);
		const afterReset = rig.screenX(c0);
		const endScroll = rig.scroll();

		const report = `'+': text from the centre at ${afterPlus.toFixed(2)} (want ${CENTRE}); '100%': at ${afterReset.toFixed(2)} (want ${CENTRE}), scrollLeft ${endScroll.toFixed(2)} (want 0)`;
		expect(afterPlus, `first '+' left the anchor: ${report}`).toBeCloseTo(CENTRE, 0);
		expect(endScroll, `round trip left the page shifted: ${report}`).toBeCloseTo(0, 0);
		expect(afterReset, `round trip left the page shifted: ${report}`).toBeCloseTo(CENTRE, 0);
	});

	it("with a baseline ('100%' pressed at 100% first): '+' is compensated, but '100%' nets the debt after anchoredScroll clamped to 0", async () => {
		const rig = makeRig();
		const c0 = rig.columnAt(CENTRE);
		expect(await rig.reset()).toBe(true);
		expect(rig.k()).toBe(1);
		expect(rig.scroll()).toBeCloseTo(0, 6);
		expect(rig.screenX(c0)).toBeCloseTo(CENTRE, 6);

		expect(await rig.plus()).toBe(true);
		expect(rig.k()).toBe(2);
		expect(rig.margin()).toBe(0);
		expect(rig.screenX(c0), "precondition: with a baseline the debt keeps '+' anchored").toBeCloseTo(CENTRE, 6);
		const scrollAt200 = rig.scroll();
		expect(scrollAt200 + CENTRE * (1 / 2 - 1), "precondition: the true anchored target is below 0").toBeLessThan(-300);

		expect(await rig.reset()).toBe(true);
		expect(rig.k()).toBe(1);
		const report = `scrollLeft at 200% ${scrollAt200.toFixed(2)}; after '100%' scrollLeft ${rig.scroll().toFixed(2)} (want 0), text from the centre at ${rig.screenX(c0).toFixed(2)} (want ${CENTRE})`;
		expect(rig.scroll(), `round trip left the page shifted: ${report}`).toBeCloseTo(0, 0);
		expect(rig.screenX(c0), `round trip left the page shifted: ${report}`).toBeCloseTo(CENTRE, 0);
	});
});
