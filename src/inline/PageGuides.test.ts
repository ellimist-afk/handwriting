/**
 * Page guides: the page they mark and the pitch they draw at (PageGuides.ts), and the box the overlay keeps for them
 * (InkOverlayPaperPinch.ts syncPageGuideBox).
 *
 * Page: the Export to PDF dialog's saved page area when its settings read, else Letter portrait at the default margin.
 * Pitch: where an export of the column cuts its pages, the page area's height over the export's zoom (pageGuideFrame).
 *
 * Box: Infinite Canvas on with a measured column and column edge only; behind the text after the grid box and before
 * the content; the printed page's outline: left the print's padding (and any reach) out from the column's left edge,
 * one page wide at the export's zoom, cut at the area's edge with the right line dropped; top the padding (and any
 * reach) above the note origin; as tall as the pages, cut at the area's foot, never adding scroll room; nothing written on a preview
 * frame; gone with the canvas, the column or the release. Quiet while a preview lives by its own class, set where the
 * preview paper begins and cleared where it ends, on paper none as on any paper.
 */
import { describe, expect, it } from "vitest";

(globalThis as { window?: unknown }).window = globalThis;
if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === "undefined") {
	(globalThis as { HTMLElement?: unknown }).HTMLElement = class ProbeHTMLElement {};
}

import { InkOverlayPlugin } from "./InkOverlay";
import * as Guides from "./PageGuides";
import { guidePageArea, LETTER_PAGE_AREA } from "./PageGuides";
import * as Print from "./EmbedInkPrint";
import { initEmbedInkPrintPaper, paperHeightFor, paperWidthFor } from "./EmbedInkPrint";

const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;

describe("the page the guides mark", () => {
	it("no saved settings, or settings the dialog does not write: Letter portrait at the default margin", () => {
		expect(LETTER_PAGE_AREA.w).toBeCloseTo(739.2, 6);
		expect(LETTER_PAGE_AREA.h).toBeCloseTo(979.2, 6);
		for (const raw of [null, undefined, {}, { pageSize: "Folio", landscape: false, margin: "0", downscalePercent: 100 }, { pageSize: "A4", landscape: "no", margin: "0", downscalePercent: 100 }]) {
			expect(guidePageArea(raw), JSON.stringify(raw)).toEqual({ w: LETTER_PAGE_AREA.w, h: LETTER_PAGE_AREA.h });
		}
	});
	it("the dialog's saved page area: size, orientation, margin and downscale", () => {
		const a4 = guidePageArea({ pageSize: "A4", landscape: false, margin: "0", downscalePercent: 100 });
		expect(close(a4.w, (8.27 - 0.8) * 96) && close(a4.h, (11.69 - 0.8) * 96), JSON.stringify(a4)).toBe(true);
		const land = guidePageArea({ pageSize: "Letter", landscape: true, margin: "1", downscalePercent: 50 });
		expect(close(land.w, 11 * 96 / 0.5) && close(land.h, 8.5 * 96 / 0.5), JSON.stringify(land)).toBe(true);
	});
	it("the provider the export reads is the one the guides read", () => {
		initEmbedInkPrintPaper(() => ({ pageSize: "Legal", landscape: false, margin: "2", downscalePercent: 100 }));
		try {
			// Margin "2" prints with margins 0: the page is the whole sheet tall, the width keeps its margins.
			const page = { w: (8.5 - 0.32) * 96, h: 14 * 96 };
			const f = Guides.pageGuideFrameNow(600, [], 1, 0);
			expect(f !== null && close(f.pitch, page.h) && close(f.width, page.w), JSON.stringify(f)).toBe(true);
		} finally { initEmbedInkPrintPaper(null); }
		initEmbedInkPrintPaper(() => { throw new Error("config gone"); });
		try {
			const f = Guides.pageGuideFrameNow(600, [], 1, 0);
			expect(f !== null && close(f.pitch, LETTER_PAGE_AREA.h) && close(f.width, LETTER_PAGE_AREA.w), JSON.stringify(f)).toBe(true);
		} finally { initEmbedInkPrintPaper(null); }
	});
});

type Fields = Record<string, unknown>;
interface FakeEl { cls: string; classes: Set<string>; left: number; classList: { add(c: string): void; remove(c: string): void; toggle(c: string, on?: boolean): void; contains(c: string): boolean }; parentElement: unknown; w: number; h: number; top: number; props: Map<string, string>; readonly nextElementSibling: unknown; setCssStyles(st: Record<string, string>): void; style: { transform: string; setProperty(n: string, v: string): void; removeProperty(n: string): void }; remove(): void }

/** A `translate(xpx,ypx)` string's two numbers; zero for "". */
function translateOf(t: string): { x: number; y: number } {
	const m = /^translate\((-?[\d.e+-]+)px,(-?[\d.e+-]+)px\)$/.exec(t);
	return m ? { x: Number(m[1]), y: Number(m[2]) } : { x: 0, y: 0 };
}

function makeRig(opts: { canvas: boolean; column: number; contentH: number; origin: number | null; left?: number | null; contentW?: number }) {
	const state = { contentH: opts.contentH, writes: 0, classWrites: 0, transformWrites: 0, reads: 0 };
	const H = (globalThis as unknown as { HTMLElement: { prototype: object } }).HTMLElement;
	const sizer = Object.create(H.prototype) as Record<string, unknown>;
	Object.defineProperties(sizer, {
		offsetTop: { get: () => { state.reads++; return 0; } }, offsetLeft: { get: () => { state.reads++; return 0; } },
		offsetWidth: { get: () => { state.reads++; return opts.contentW ?? 700; } }, offsetHeight: { get: () => { state.reads++; return state.contentH; } },
		nextElementSibling: { get: () => null },
		style: { value: { transform: "" } },
	});
	const children: unknown[] = [sizer];
	const els: FakeEl[] = [];
	const makeEl = (cls: string): FakeEl => {
		const props = new Map<string, string>();
		const classes = new Set<string>([cls]);
		const el: FakeEl = {
			cls, classes, parentElement: null,
			classList: {
				add: c => { state.classWrites++; classes.add(c); },
				remove: c => { state.classWrites++; classes.delete(c); },
				toggle: (c, on) => { state.classWrites++; if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); },
				contains: c => classes.has(c),
			}, left: Number.NaN, w: 0, h: 0, top: Number.NaN, props,
			get nextElementSibling() { const i = children.indexOf(el); return i >= 0 ? children[i + 1] ?? null : null; },
			setCssStyles(st) {
				state.writes++;
				if (st.left !== undefined) el.left = Number.parseFloat(st.left);
				if (st.width !== undefined) el.w = Number.parseFloat(st.width);
				if (st.height !== undefined) el.h = Number.parseFloat(st.height);
				if (st.top !== undefined) el.top = Number.parseFloat(st.top);
			},
			style: {
				_t: "",
				get transform() { return (this as unknown as { _t: string })._t; },
				set transform(v: string) { state.writes++; state.transformWrites++; (this as unknown as { _t: string })._t = v; },
				setProperty: (n, v) => { state.writes++; props.set(n, v); }, removeProperty: n => { props.delete(n); },
			} as FakeEl["style"],
			remove() { const i = children.indexOf(el); if (i >= 0) children.splice(i, 1); el.parentElement = null; },
		};
		els.push(el);
		return el;
	};
	const live = (cls: string): FakeEl | undefined => els.find(e => e.cls === cls && e.parentElement);
	const scroller = {
		isConnected: true, scrollLeft: 0, scrollTop: 0, clientWidth: 800, clientHeight: 600, clientTop: 0, clientLeft: 0,
		get firstElementChild() { return children[0] ?? null; },
		get firstChild() { return children[0] ?? null; },
		// A transformed child counts toward scrollable overflow with its translate; past the origin is not scroll room.
		get scrollWidth() { const b = live("handwriting-page-guides"); return Math.max(800, opts.contentW ?? 700, b ? (Number.isFinite(b.left) ? b.left : 0) + translateOf(b.style.transform).x + b.w : 0); },
		get scrollHeight() { const b = live("handwriting-page-guides"); return Math.max(600, state.contentH, b ? b.top + translateOf(b.style.transform).y + b.h : 0); },
		classList: { add: () => undefined, remove: () => undefined, contains: () => false },
		style: { setProperty: () => undefined, removeProperty: () => undefined },
		setCssStyles: () => undefined,
		insertBefore(node: FakeEl, ref: unknown) {
			const at = children.indexOf(node); if (at >= 0) children.splice(at, 1);
			const i = ref ? children.indexOf(ref) : children.length;
			children.splice(i < 0 ? children.length : i, 0, node);
			node.parentElement = scroller;
		},
		createDiv({ cls }: { cls: string }) { const el = makeEl(cls); children.push(el); el.parentElement = scroller; return el; },
	};
	// Grid paper stated on the scroller, as the stylesheet does, so the grid box's own sync keeps its box.
	const win = { devicePixelRatio: 1, getComputedStyle: () => { state.reads++; return { position: "relative", getPropertyValue: (n: string) => (n === "--handwriting-paper-grid" ? "1" : "") }; } };
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	// No ink, and the text runs to the content's foot: the pages cover the content.
	o.view = {
		dom: { isConnected: true, ownerDocument: { defaultView: win, body: {} } }, scrollDOM: scroller, state: { doc: { length: 0 } },
		lineBlockAt: () => ({ from: 0, to: 0, top: 0, bottom: state.contentH - (opts.origin ?? 0), height: state.contentH - (opts.origin ?? 0) }),
	};
	o.filePath = () => null;
	o.fontZoom = 1;
	o.canvasMode = opts.canvas;
	o.viewportLayout = opts.column > 0 ? { columnBox: opts.column, externalScale: 1 } : null;
	o.pinchPreview = false;
	o.paperGridBox = null;
	o.paperGridBoxSize = null;
	o.paperKindWatch = [];
	o.pageGuideBox = null;
	o.pageGuideBoxKey = null;
	o.pageGuidesPreviewing = false;
	o.paperOriginLayout = opts.origin;
	o.paperOriginLeft = opts.left === undefined ? 0 : opts.left;
	o.spacerLeft = Number.NaN;
	o.spacerTop = Number.NaN;
	o.scrollPositionPatched = false;
	// The pan: writeViewportPan's own path, with the sizer, the paper and the ink layer it writes.
	o.cssScale = 1;
	o.viewportPan = { x: 0, y: 0 };
	o.bounceOffset = null;
	o.pageGuideArea = null;
	o.pageGuidePanWritten = null;
	o.panSizer = () => sizer;
	o.panGuttersEl = null;
	o.panGuttersMode = null;
	o.panGuttersWritten = "";
	o.previewPaperBoxDirty = false;
	o.previewPaperEl = null;
	o.paperWritten = null;
	o.paperPanWritten = null;
	o.paperGridBoxPanX = "";
	o.paperColumnDrift = 0;
	o.paperRewrapY = 0;
	o.paperSnapResidual = { x: 0, y: 0 };
	const inkLayer = { style: { transform: "" } };
	o.inkLayer = inkLayer;
	o.previewInkOffset = 0;
	o.previewInkOffsetY = 0;
	o.rasterPan = null;
	o.heldRaster = null;
	o.releaseWetIfIdle = () => undefined;
	const call =(name: string, ...args: unknown[]): unknown => (o[name] as (...a: unknown[]) => unknown).call(o, ...args);
	return { o, state, scroller, win, children, sizer: sizer as Record<string, unknown> & { style: { transform: string } }, inkLayer, call, box:() => live("handwriting-page-guides"), makeGrid: () => { const g = makeEl("handwriting-paper-grid-column"); scroller.insertBefore(g, scroller.firstChild); o.paperGridBox = g; return g; } };
}

describe("the guides' box", () => {
	it("Infinite Canvas on: one box behind the content, top the pad above the note origin, the pitch written, no scroll room added", () => {
		initEmbedInkPrintPaper(null);
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 40 });
		const rangeBefore = { w: r.scroller.scrollWidth, h: r.scroller.scrollHeight };
		r.call("syncPageGuideBox");
		const b = r.box();
		const want = printedPage(LETTER, 700, null, 2960);
		expect(b, "the box was made").toBeDefined();
		expect(r.children.indexOf(b), "before the content").toBeLessThan(r.children.indexOf(r.sizer));
		expect(b!.top, "page 1 starts at the printed page's top, the pad above the note origin").toBe(40 - PAD_T);
		expect(b!.props.get("--handwriting-page-guide-pitch"), "Letter at a 700 px column and the pad (764 px) shrinks to the page").toBe(`${px3(want.pitch)}px`);
		expect(b!.left, "the pad left of the column's left edge").toBe(-PAD_L);
		expect(b!.w, "one page wide at the export's zoom: the column and the pad").toBeCloseTo(700 + PAD_L + PAD_R, 6);
		expect(b!.top + b!.h, "covers the content").toBe(3000);
		expect({ w: r.scroller.scrollWidth, h: r.scroller.scrollHeight }, "no scroll room added").toEqual(rangeBefore);
	});
	it("after the grid's box, so the guides paint over its vertical rules; the grid box still reads the content under it", () => {
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0 });
		const g = r.makeGrid();
		r.call("syncPageGuideBox");
		expect(r.children.slice(0, 3)).toEqual([g, r.box(), r.sizer]);
		r.call("syncGridPaperBox");
		expect((g as unknown as FakeEl).h, "grid box sized from the content, not from the guide box").toBe(3000);
	});
	it("Infinite Canvas off: no box, and a box already up goes", () => {
		const off = makeRig({ canvas: false, column: 700, contentH: 3000, origin: 0 });
		off.call("syncPageGuideBox");
		expect(off.box()).toBeUndefined();
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0 });
		r.call("syncPageGuideBox");
		expect(r.box()).toBeDefined();
		r.o.canvasMode = false;
		r.call("syncPageGuideBox");
		expect(r.box(), "the canvas went: so did the guides").toBeUndefined();
		expect(r.o.pageGuideBox).toBeNull();
	});
	it("no column measured: no box", () => {
		const r = makeRig({ canvas: true, column: 0, contentH: 3000, origin: 0 });
		r.call("syncPageGuideBox");
		expect(r.box()).toBeUndefined();
	});
	it("a preview frame reads and writes nothing; unchanged geometry writes nothing again", () => {
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0 });
		r.call("syncPageGuideBox");
		const writes = r.state.writes;
		r.call("syncPageGuideBox");
		expect(r.state.writes, "nothing changed: no write").toBe(writes);
		r.o.pinchPreview = true;
		r.state.contentH = 5000;
		r.call("syncPageGuideBox");
		expect(r.state.writes, "preview frame: no write").toBe(writes);
		r.o.pinchPreview = false;
		r.call("syncPageGuideBox");
		expect(r.box()!.top + r.box()!.h, "at rest again it follows the content").toBe(5000);
	});
	it("the release takes the box with it", () => {
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0 });
		r.call("syncPageGuideBox");
		r.call("removePageGuideBox");
		expect(r.box()).toBeUndefined();
		expect(r.o.pageGuideBox).toBeNull();
	});
});

const OPEN = "handwriting-page-guides-open";

describe("the outline: two side lines one page apart, the page ends between them", () => {
	it("a narrow column (600 px and the pad under the page): the left line the pad out from the column's left edge, the right one Letter page width away", () => {
		initEmbedInkPrintPaper(null);
		const r = makeRig({ canvas: true, column: 600, contentH: 3000, origin: 0, left: 30 });
		r.call("syncPageGuideBox");
		const b = r.box()!;
		expect(b.left, "left side line the pad out from the column's left edge").toBe(30 - PAD_L);
		expect(b.left + b.w, "right side line one page width (739.2 px) from it").toBeCloseTo(30 - PAD_L + 739.2, 6);
		expect(b.classes.has(OPEN), "the right line is drawn").toBe(false);
	});
	it("a wide column: the export shrinks it and the pad to the page, so the right line is the pad out from the column's right edge", () => {
		initEmbedInkPrintPaper(null);
		const r = makeRig({ canvas: true, column: 1478.4, contentH: 3000, origin: 0, left: 30, contentW: 30 + 1478.4 + PAD_R });
		r.call("syncPageGuideBox");
		const b = r.box()!;
		expect(b.left, "left side line the pad out from the column's left edge").toBe(30 - PAD_L);
		expect(b.left + b.w, "right side line the pad out from the column's right edge").toBeCloseTo(30 + 1478.4 + PAD_R, 6);
		expect(b.classes.has(OPEN), "the right line is drawn").toBe(false);
		expect(b.props.get("--handwriting-page-guide-pitch"), "pitch: the page height at the column and the pad's shrink").toBe(`${px3(printedPage(LETTER, 1478.4, null, 3000).pitch)}px`);
	});
	it("the saved page sets the width: A4 portrait, no margin", () => {
		initEmbedInkPrintPaper(() => ({ pageSize: "A4", landscape: false, margin: "0", downscalePercent: 100 }));
		try {
			const r = makeRig({ canvas: true, column: 600, contentH: 3000, origin: 0, left: 10 });
			r.call("syncPageGuideBox");
			expect(r.box()!.w).toBeCloseTo((8.27 - 0.8) * 96, 6);
		} finally { initEmbedInkPrintPaper(null); }
	});
	it("an outline wider than the note's area is cut at its edge: no scroll room, and no right line past the box", () => {
		initEmbedInkPrintPaper(null);
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0, left: 100 });
		const before = r.scroller.scrollWidth;
		r.call("syncPageGuideBox");
		const b = r.box()!;
		expect(b.left + b.w, "stops at the area's right edge").toBe(800);
		expect(b.classes.has(OPEN), "the right line, past the box, is not drawn").toBe(true);
		expect(r.scroller.scrollWidth, "no scroll room added").toBe(before);
		r.o.paperOriginLeft = 30;
		r.call("syncPageGuideBox");
		expect(b.classes.has(OPEN), "the column moved left: the whole outline fits, the right line is back").toBe(false);
		expect(b.left).toBe(30 - PAD_L);
	});
	it("the area ending at the column's right edge: the box cut at the area's edge, the right line not drawn, no scroll room", () => {
		initEmbedInkPrintPaper(null);
		const r = makeRig({ canvas: true, column: 1478.4, contentH: 3000, origin: 0, left: 30, contentW: 30 + 1478.4 });
		const before = { w: r.scroller.scrollWidth, h: r.scroller.scrollHeight };
		r.call("syncPageGuideBox");
		const b = r.box()!;
		expect(b.left, "left side line the pad out from the column's left edge").toBe(30 - PAD_L);
		expect(b.left + b.w, "cut at the area's right edge, the column's right").toBeCloseTo(30 + 1478.4, 6);
		expect(b.classes.has(OPEN), "the right line, the pad past the area's edge, is not drawn").toBe(true);
		expect({ w: r.scroller.scrollWidth, h: r.scroller.scrollHeight }, "no scroll room added").toEqual(before);
	});
	it("a column under the pad from the area's left: the box starts left of the area, its width unchanged, no scroll room", () => {
		initEmbedInkPrintPaper(null);
		const clear = makeRig({ canvas: true, column: 600, contentH: 3000, origin: 0, left: 40 });
		clear.call("syncPageGuideBox");
		const r = makeRig({ canvas: true, column: 600, contentH: 3000, origin: 0, left: 10 });
		const before = { w: r.scroller.scrollWidth, h: r.scroller.scrollHeight };
		r.call("syncPageGuideBox");
		const b = r.box()!;
		expect(b.left, "the pad out from the column's left edge, left of the area: not moved in").toBe(10 - PAD_L);
		expect(b.left, "premise: the box starts left of the area").toBeLessThan(0);
		expect(clear.box()!.left, "premise: the column 40 px in clears the pad").toBe(40 - PAD_L);
		expect(b.w, "width unchanged: one Letter page, as for the column clear of the edge").toBe(clear.box()!.w);
		expect(b.w, "one Letter page wide").toBeCloseTo(739.2, 6);
		expect({ w: r.scroller.scrollWidth, h: r.scroller.scrollHeight }, "no scroll room added").toEqual(before);
	});
	it("the column's left edge not yet measured: no box", () => {
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0, left: null });
		r.call("syncPageGuideBox");
		expect(r.box()).toBeUndefined();
	});
	it("a column move rewrites the box; nothing else changed writes nothing", () => {
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0, left: 30 });
		r.call("syncPageGuideBox");
		const writes = r.state.writes;
		r.call("syncPageGuideBox");
		expect(r.state.writes).toBe(writes);
		r.o.paperOriginLeft = 50;
		r.call("syncPageGuideBox");
		expect(r.box()!.left).toBe(50 - PAD_L);
	});
});

describe("the dash and the gap are screen px at every zoom", () => {
	const DASH = "--handwriting-page-guide-dash", GAP = "--handwriting-page-guide-gap";
	it("zoom 1: 4 px each; zoom 0.25: 16 layout px each, 4 on the glass", () => {
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0, left: 30 });
		r.o.cssScale = 1;
		r.call("syncPageGuideBox");
		expect(r.box()!.props.get(DASH), "zoom 1 dash").toBe("4px");
		expect(r.box()!.props.get(GAP), "zoom 1 gap").toBe("4px");
		r.o.cssScale = 0.25;
		r.call("syncPageGuideBox");
		expect(r.box()!.props.get(DASH), "zoom 0.25 dash: 4 / 0.25").toBe("16px");
		expect(r.box()!.props.get(GAP), "zoom 0.25 gap: 4 / 0.25").toBe("16px");
	});
	it("a zoom that does not divide evenly rounds to a thousandth; an unchanged zoom writes nothing", () => {
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0, left: 30 });
		r.o.cssScale = 0.3;
		r.call("syncPageGuideBox");
		expect(r.box()!.props.get(DASH)).toBe("13.333px");
		const writes = r.state.writes;
		r.call("syncPageGuideBox");
		expect(r.state.writes, "same zoom: no write").toBe(writes);
	});
	it("a scale not measured yet falls back to zoom 1, never a NaN or infinite length", () => {
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0, left: 30 });
		r.o.cssScale = 0;
		r.call("syncPageGuideBox");
		expect(r.box()!.props.get(DASH)).toBe("4px");
		r.o.cssScale = Number.NaN;
		r.call("syncPageGuideBox");
		expect(r.box()!.props.get(GAP)).toBe("4px");
	});
});

describe("the guides follow a standing pan", () => {
	type Rig = ReturnType<typeof makeRig>;
	/** A rest pan (painted px) written the way every pan change writes it. */
	const pan = (r: Rig, x: number, y: number, deferPaper = false) => { r.o.viewportPan = { x, y }; r.call("writeViewportPan", deferPaper); };
	/** Where the box's left edge and top sit on the text's frame: its place plus its translate. */
	const placed = (r: Rig) => { const b = r.box()!, t = translateOf(b.style.transform); return { left: b.left + t.x, top: b.top + t.y }; };
	/** A wide area, so no cut: the box is one page wide whatever the pan. */
	const wide = () => makeRig({ canvas: true, column: 700, contentH: 3000, origin: 40, left: 30, contentW: 2000 });

	it("panned side x and page top: the box takes the sizer's translate, at two pans and two zooms", () => {
		initEmbedInkPrintPaper(null);
		for (const k of [1, 0.5]) for (const [px, py] of [[120, 80], [-60, -40]] as const) {
			const r = wide();
			r.o.cssScale = k;
			r.call("syncPageGuideBox");
			pan(r, px, py);
			const label = `k ${k} pan ${px},${py}`;
			expect(r.box()!.style.transform, `the sizer's own translate ${label}`).toBe(r.sizer.style.transform);
			expect(placed(r).left, `left side line the pad out from the column ${label}`).toBeCloseTo(30 - PAD_L + px / k, 6);
			expect(placed(r).left + r.box()!.w, `right side line one page on ${label}`).toBeCloseTo(30 - PAD_L + px / k + 700 + PAD_L + PAD_R, 6);
			expect(placed(r).top, `page 1 starts the pad above the note top ${label}`).toBeCloseTo(40 - PAD_T + py / k, 6);
		}
	});
	it("the exact pan, unfolded: pans of one paper pitch, two, and three pitches and a px each move the lines", () => {
		const r = wide();
		r.o.paperWritten = new Map([["--handwriting-paper-pitch", "24px"]]);
		r.call("syncPageGuideBox");
		for (const x of [24, 48, 73]) {
			pan(r, x, x);
			expect(placed(r).left, `pan ${x}: left side line the pad out from the column`).toBeCloseTo(30 - PAD_L + x, 6);
			expect(placed(r).top, `pan ${x}: page 1 the pad above the note top`).toBeCloseTo(40 - PAD_T + x, 6);
		}
	});
	it("the preview's live frames carry the box on the pan and the paper's own shifts, and its end leaves it on the pan in force", () => {
		const r = wide();
		r.call("syncPageGuideBox");
		pan(r, 50, 20);
		r.call("markPageGuidesPreview", true);
		// Live frames: a new scale and pan, the paper deferred; the box paints its preview look and takes the pan.
		r.o.cssScale = 0.5;
		pan(r, 90, 30, true);
		expect(r.box()!.style.transform, "under the preview: on the sizer's translate").toBe(r.sizer.style.transform);
		expect(placed(r).left, "the left side line the pad out from the column, at the live scale").toBeCloseTo(30 - PAD_L + 90 / 0.5, 6);
		// The column re-centres and a block above rewraps: the paper's write moves the box by the same shifts as the paper.
		r.o.paperColumnDrift = 12;
		r.o.paperRewrapY = 7;
		r.call("writePaperPan");
		expect(placed(r).left, "the column's drift, painted px over the scale").toBeCloseTo(30 - PAD_L + (90 + 12) / 0.5, 6);
		expect(placed(r).top, "the rewrap, layout px").toBeCloseTo(40 - PAD_T + 30 / 0.5 + 7, 6);
		// The settle re-measures the origin and spends both shifts in the paper's write (capturePaperOrigin).
		r.o.paperColumnDrift = 0;
		r.o.paperRewrapY = 0;
		r.call("writePaperPan");
		r.o.previewPaperBoxDirty = false;
		r.call("markPageGuidesPreview", false);
		expect(r.box()!.style.transform, "after the end, on the sizer's translate").toBe(r.sizer.style.transform);
		expect(placed(r).left).toBeCloseTo(30 - PAD_L + 90 / 0.5, 6);
	});
	it("a box made while a pan stands carries it at once: canvas off and on again under a pan", () => {
		const r = wide();
		r.call("syncPageGuideBox");
		pan(r, 70, 25);
		r.o.canvasMode = false;
		r.call("syncPageGuideBox");
		expect(r.box(), "premise: the box went with the canvas").toBeUndefined();
		r.o.canvasMode = true;
		r.call("syncPageGuideBox");
		expect(r.box()!.style.transform, "the remade box on the sizer's translate, no pan write since").toBe(r.sizer.style.transform);
		expect(placed(r).left).toBeCloseTo(30 - PAD_L + 70, 6);
	});
	it("no scroll room at a pan right, down, left or up, the cut using the translate's own pan", () => {
		initEmbedInkPrintPaper(null);
		// Area 800 wide, the outline 764 from x -2 (the pad out from 30): 38 px of gap, which a pan of 120 overruns.
		for (const [px, py] of [[120, 0], [0, 80], [-60, 0], [0, -40], [120, 80]] as const) {
			const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 40, left: 30 });
			r.o.viewportPan = { x: px, y: py };
			r.call("writeViewportPan");
			const off = { w: r.scroller.scrollWidth, h: r.scroller.scrollHeight };
			r.call("syncPageGuideBox");
			r.call("writePageGuidePan");
			const label = `pan ${px},${py} (gap box to area edge 38 px${px > 38 ? ", overrun" : ""})`;
			expect({ w: r.scroller.scrollWidth, h: r.scroller.scrollHeight }, `scroll range equal, guides on vs off ${label}`).toEqual(off);
			const b = r.box()!, t = translateOf(b.style.transform);
			expect(t.x, `the cut and the translate read one pan ${label}`).toBeCloseTo(px, 6);
			expect(b.left + t.x + b.w, `right edge inside the area ${label}`).toBeLessThanOrEqual(800 + 1e-6);
			expect(b.top + t.y + b.h, `bottom inside the area ${label}`).toBeLessThanOrEqual(3000 + 1e-6);
			expect(b.classes.has(OPEN), `cut: the right line past the box is not drawn ${label}`).toBe(b.w < 700 + PAD_L + PAD_R - 1e-6);
		}
	});
	it("a pan up and left, the canvas's common rest: the lines reach the area's bottom, and the right line comes back once it fits", () => {
		initEmbedInkPrintPaper(null);
		// A short note: the area is the scroller's 800 x 600. The outline from x 68 (the pad out from 100) reaches 832, cut at rest.
		for (const k of [1, 0.5]) {
			const r = makeRig({ canvas: true, column: 700, contentH: 400, origin: 40, left: 100 });
			r.o.cssScale = k;
			r.call("syncPageGuideBox");
			expect(r.box()!.classes.has(OPEN), `premise: cut at rest, k ${k}`).toBe(true);
			r.call("removePageGuideBox");
			const off = { w: r.scroller.scrollWidth, h: r.scroller.scrollHeight };
			// -200, -300 layout px: the pan in painted px is that times the scale.
			r.o.viewportPan = { x: -200 * k, y: -300 * k };
			r.call("writeViewportPan");
			const offPanned = { w: r.scroller.scrollWidth, h: r.scroller.scrollHeight };
			r.call("syncPageGuideBox");
			const b = r.box()!, t = translateOf(b.style.transform);
			const label = `k ${k} ${JSON.stringify({ left: b.left, w: b.w, top: b.top, h: b.h, t })}`;
			expect(t.x, `premise: the translate is the pan ${label}`).toBeCloseTo(-200, 6);
			expect(b.top + t.y + b.h, `the side lines and page ends reach the area's bottom in the band the pan shows ${label}`).toBeCloseTo(600, 3);
			expect(b.left + t.x + b.w, `the right line one page on, inside the area ${label}`).toBeCloseTo(Math.min(100 - PAD_L - 200 + 700 + PAD_L + PAD_R, 800), 3);
			expect(b.classes.has(OPEN), `the outline fits after the pan: the right line is drawn ${label}`).toBe(false);
			expect({ w: r.scroller.scrollWidth, h: r.scroller.scrollHeight }, `no scroll room, guides on vs off ${label}`).toEqual(offPanned);
			expect(offPanned, `premise: the pan itself changed no range ${label}`).toEqual(off);
		}
	});
	it("the cut never rounds past the area's edge: a remainder with a fourth decimal of 5 or more", () => {
		initEmbedInkPrintPaper(null);
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 40, left: 100 });
		r.call("syncPageGuideBox");
		// 800 - 100 - 0.0004 = 699.9996 and 3000 - 40 - 0.0004 = 2959.9996: a round to the 0.001 lands 0.0004 past.
		r.o.viewportPan = { x: 0.0004, y: 0.0004 };
		r.call("writeViewportPan");
		const b = r.box()!, t = translateOf(b.style.transform);
		const label = JSON.stringify({ left: b.left, w: b.w, top: b.top, h: b.h, t });
		expect(t.x, `premise: the translate carries the pan ${label}`).toBe(0.0004);
		// A 1e-9 slack for float sums only: the floored edge sits 0.0006 inside, the rounded one 0.0004 past.
		expect(b.left + t.x + b.w, `right edge at or inside the area ${label}`).toBeLessThanOrEqual(800 + 1e-9);
		expect(b.top + t.y + b.h, `bottom at or inside the area ${label}`).toBeLessThanOrEqual(3000 + 1e-9);
	});
	it("a pan drag writes only what changed and reads nothing, under the preview's class too; the hook never re-measures", () => {
		const r = wide();
		r.call("syncPageGuideBox");
		const reads = r.state.reads, transforms = r.state.transformWrites;
		for (let i = 1; i <= 10; i++) pan(r, i * 3, i);
		pan(r, 30, 10);
		expect(r.state.reads, "no read on any pan write").toBe(reads);
		expect(r.state.transformWrites - transforms, "at most one transform write per changed sample").toBeLessThanOrEqual(10);
		r.call("markPageGuidesPreview", true);
		const during = r.state.transformWrites;
		pan(r, 99, 99, true);
		pan(r, 98, 98);
		expect(r.state.transformWrites - during, "under the class: one transform write per changed sample").toBe(2);
		expect(r.state.reads, "under the class: no read").toBe(reads);
		expect(r.box()!.style.transform, "under the class: on the sizer's translate").toBe(r.sizer.style.transform);
	});
	it("a pull and its bounce: the box rides every frame under the preview's class, reads nothing, and the end writes nothing more", () => {
		// Every pull and bounce puts the preview paper up first, which sets the guides' previewing class; the cut rig, so
		// a pan past the 38 px gap changes the size too.
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 40, left: 30 });
		r.call("syncPageGuideBox");
		r.call("markPageGuidesPreview", true);
		const transforms = r.state.transformWrites, reads = r.state.reads;
		for (let i = 1; i <= 12; i++) {
			r.o.bounceOffset = { x: 120 - i * 10, y: 60 - i * 5 };
			pan(r, 0, 0, i % 2 === 0);
			expect(r.box()!.style.transform, `bounce frame ${i}: on the sizer's translate`).toBe(r.sizer.style.transform);
		}
		expect(r.state.transformWrites - transforms, "one transform write per bounce frame").toBe(12);
		// The last frame: the pan write, then the preview's end, which finds the box current.
		r.o.bounceOffset = null;
		pan(r, -50, -20);
		const last = r.state.writes;
		r.call("markPageGuidesPreview", false);
		expect(r.state.transformWrites - transforms, "one more on the last frame").toBe(13);
		expect(r.state.writes, "the end writes nothing on a current box").toBe(last);
		expect(r.state.reads, "no read").toBe(reads);
		expect(r.box()!.style.transform).toBe(r.sizer.style.transform);
	});
	it("guides off: the pan writes, the paper's flag and every other transform are as with no guides at all", () => {
		const run = (stub: boolean) => {
			const r = makeRig({ canvas: false, column: 700, contentH: 3000, origin: 40, left: 30 });
			if (stub) r.o.writePageGuidePan = () => undefined;
			r.call("syncPageGuideBox");
			const seen: unknown[] = [];
			for (const [x, y, d] of [[40, 10, true], [40, 10, false], [-20, 5, true], [0, 0, false]] as const) {
				pan(r, x, y, d);
				// The paper's deferred flag stands after a deferred write, whatever the guides do: the live pinch frame's
				// paper waits on it. Pinned on its own, since both arms here run the same writeViewportPan.
				expect(r.o.previewPaperBoxDirty, `the paper's flag after a ${d ? "deferred" : "plain"} pan write, stub ${stub}`).toBe(d);
				r.o.previewPaperBoxDirty = false;
				seen.push([r.sizer.style.transform, r.inkLayer.style.transform, r.o.previewPaperBoxDirty, r.o.paperPanWritten]);
			}
			expect(r.box(), "no box with the canvas off").toBeUndefined();
			return seen;
		};
		expect(run(false)).toEqual(run(true));
	});
	it("a pan back to zero takes the translate off", () => {
		const r = wide();
		r.call("syncPageGuideBox");
		r.o.viewportPan = { x: 40, y: 15 };
		r.call("writePageGuidePan");
		expect(r.box()!.style.transform).not.toBe("");
		r.o.viewportPan = { x: 0, y: 0 };
		r.call("writePageGuidePan");
		expect(r.box()!.style.transform, "no stale translate").toBe("");
		expect(placed(r).left).toBe(30 - PAD_L);
	});
	it("the ink layer and the sizer move exactly as they do with the guides off", () => {
		const run = (canvas: boolean) => {
			const r = makeRig({ canvas, column: 700, contentH: 3000, origin: 40, left: 30 });
			r.call("syncPageGuideBox");
			const seen: string[] = [];
			for (const k of [1, 0.5]) {
				r.o.cssScale = k;
				for (const [x, y] of [[120, 80], [-60, -40], [0, 0]]) { pan(r, x!, y!); seen.push(r.sizer.style.transform, r.inkLayer.style.transform); }
			}
			return seen;
		};
		expect(run(true)).toEqual(run(false));
	});
});

const PREVIEWING = "handwriting-page-guides-previewing";

describe("the guides go quiet by their own class while a preview lives", () => {
	/** Paper none: the scroller resolves no paper pitch, so the preview paper never goes up and the scroller's class never comes on. */
	function noPaperPreviewRig() {
		const r = makeRig({ canvas: true, column: 700, contentH: 3000, origin: 0 });
		const host = { isConnected: true, style: {}, ownerDocument: { defaultView: r.win, body: {} } };
		(r.o.view as Fields).dom = host;
		(r.scroller as unknown as Fields).parentElement = host;
		return r;
	}
	it("paper none: the preview's begin sets the box's class with no preview paper up, and its end clears it", () => {
		const r = noPaperPreviewRig();
		r.call("syncPageGuideBox");
		expect(r.box()!.classes.has(PREVIEWING), "at rest: painted").toBe(false);
		r.call("beginPreviewPaper");
		expect(r.o.previewPaperEl ?? null, "premise: paper none puts no preview paper up").toBeNull();
		expect(r.box()!.classes.has(PREVIEWING), "the preview began: the box carries its own quiet class").toBe(true);
		r.call("endPreviewPaper", "settle");
		expect(r.box()!.classes.has(PREVIEWING), "the settle: painted again").toBe(false);
		expect(r.o.pageGuidesPreviewing).toBe(false);
	});
	it("every end clears it: cancel, commit, input, note switch, unmount", () => {
		for (const reason of ["cancel", "commit", "input", "note-switch", "unmount"]) {
			const r = noPaperPreviewRig();
			r.call("syncPageGuideBox");
			r.call("beginPreviewPaper");
			r.call("endPreviewPaper", reason);
			expect(r.box()!.classes.has(PREVIEWING), reason).toBe(false);
		}
	});
	it("written only when it changes", () => {
		const r = noPaperPreviewRig();
		r.call("syncPageGuideBox");
		r.call("markPageGuidesPreview", true);
		r.call("markPageGuidesPreview", true);
		expect(r.state.classWrites, "one write for two marks").toBe(1);
		r.call("markPageGuidesPreview", false);
		r.call("markPageGuidesPreview", false);
		expect(r.state.classWrites, "one more for two clears").toBe(2);
	});
	it("a box made while a preview lives starts quiet; one made after it ends paints", () => {
		const r = noPaperPreviewRig();
		r.call("markPageGuidesPreview", true);
		r.call("syncPageGuideBox");
		expect(r.box()!.classes.has(PREVIEWING)).toBe(true);
		r.call("removePageGuideBox");
		r.call("markPageGuidesPreview", false);
		r.call("syncPageGuideBox");
		expect(r.box()!.classes.has(PREVIEWING)).toBe(false);
	});
});

/** The print container's own padding, css px, as read from an export's print window. */
const PAD_L = 32, PAD_R = 32, PAD_T = 32;

type InkBox = { x: number; y: number; w: number; h: number };

/** The page the export prints for a canvas note (EmbedInkPrint wantsOnePage, holdScreenZoom): offsets from the column's left and the note origin. */
function printedPage(paperSettings: unknown, column: number, ink: InkBox | null, textFoot: number) {
	const P = paperWidthFor(paperSettings)!, H = paperHeightFor(paperSettings)!, pad = PAD_L + PAD_R;
	const right = ink ? ink.x + ink.w : Number.NEGATIVE_INFINITY, inkFoot = ink ? ink.y + ink.h : 0;
	const widthZoom = Math.min(1, P / (pad + Math.max(column, right + 16)));
	const onePage = ink !== null && (ink.x < -16 || ink.y < -16 || inkFoot > textFoot + H / widthZoom);
	const reachL = onePage ? Math.max(0, -ink!.x) : 0, reachT = onePage ? Math.max(0, -ink!.y) : 0;
	let zoom = Math.min(1, P / (pad + reachL + (reachL > 0 ? 16 : 0) + Math.max(column, right + 16)));
	if (onePage) zoom = Math.min(zoom, H / (PAD_T + reachT + Math.max(textFoot, inkFoot + 16) + (reachT > 0 ? 16 : 0)));
	// The PDF page: margin "2" prints with margins 0, the whole sheet tall; the fit above keeps the export's height.
	const s = paperSettings as { margin?: unknown; downscalePercent?: number };
	const pitch = (s.margin === "2" ? H + 2 * 0.16 * 96 / (s.downscalePercent! / 100) : H) / zoom;
	const pages = onePage ? 1 : Math.max(1, Math.ceil((PAD_T + Math.max(textFoot, inkFoot)) / pitch));
	return { onePage, zoom, pitch, width: P / zoom, pages, left: -PAD_L - reachL, top: -PAD_T - reachT };
}

/** The rig's note: its strokes as the surface shows them (noteStrokes) and its last line's bottom (lineBlockAt), layout px at font zoom 1. */
function feedNote(o: Fields, ink: InkBox | null, textFoot: number, fontZoom = 1): void {
	const strokes = ink ? [{
		id: "g1", tool: "pen", width: 2, color: "#000", createdAt: 0,
		points: [{ x: ink.x, y: ink.y, pressure: 0.5 }, { x: ink.x + ink.w, y: ink.y + ink.h, pressure: 0.5 }],
		bbox: { x: ink.x, y: ink.y, width: ink.w, height: ink.h },
	}] : [];
	o.filePath = () => "guides.md";
	o.noteStrokes = () => strokes;
	o.fontZoom = fontZoom;
	const view = o.view as Fields;
	view.state = { doc: { length: 1 } };
	view.contentHeight = textFoot + 40;
	view.lineBlockAt = () => ({ from: 0, to: 1, top: textFoot - 20, bottom: textFoot, height: 20 });
}

const LETTER = { pageSize: "Letter", landscape: false, margin: "0", downscalePercent: 100 };
const ORIGIN = 40, COLUMN_LEFT = 300;
const px3 = (n: number) => Math.round(n * 1000) / 1000;

/** The box for one note under one saved page; the content tall and wide enough that the page count and width decide. */
function guideFor(settings: unknown, column: number, ink: InkBox | null, textFoot: number, contentH = 40000, fontZoom = 1) {
	initEmbedInkPrintPaper(() => settings);
	const r = makeRig({ canvas: true, column, contentH, origin: ORIGIN, left: COLUMN_LEFT, contentW: 6000 });
	feedNote(r.o, ink, textFoot, fontZoom);
	try { r.call("syncPageGuideBox"); } finally { initEmbedInkPrintPaper(null); }
	const b = r.box()!;
	return { b, pitch: Number.parseFloat(b.props.get("--handwriting-page-guide-pitch") ?? ""), want: printedPage(settings, column, ink, textFoot) };
}

describe("the guides show the printed page: the export's own fit", () => {
	it("the print container's padding is the one an export's print window has", () => {
		expect((Guides as Record<string, unknown>).PRINT_CONTAINER_PAD, "named constant, the print window's padding").toEqual({ left: PAD_L, right: PAD_R, top: PAD_T });
	});
	it("1. column under the paper, no ink: pitch, width and pages as today; the left and top edges at the page's, the pad out from the text", () => {
		const want = printedPage(LETTER, 600, null, 2000);
		const { b, pitch } = guideFor(LETTER, 600, null, 2000, ORIGIN + want.pages * want.pitch);
		expect(pitch, "pitch").toBeCloseTo(px3(want.pitch), 3);
		expect(b.w, "one page wide").toBeCloseTo(px3(want.width), 3);
		expect(b.h, "pages").toBeCloseTo(want.pages * want.pitch, 2);
		expect(b.left, "left edge: the printed page's, the pad left of the column").toBeCloseTo(COLUMN_LEFT + want.left, 3);
		expect(b.top, "top edge: the printed page's, the pad above the note origin").toBeCloseTo(ORIGIN + want.top, 3);
	});
	it("2. column over the paper, no ink: the pad counts in the width fit", () => {
		const { b, pitch, want } = guideFor(LETTER, 900, null, 2000);
		expect(pitch, "pitch").toBeCloseTo(px3(want.pitch), 3);
		expect(b.w, "the page's width at the export's zoom").toBeCloseTo(px3(want.width), 3);
		expect(b.left, "left edge").toBeCloseTo(COLUMN_LEFT + want.left, 3);
		expect(b.top, "top edge").toBeCloseTo(ORIGIN + want.top, 3);
		expect(b.h, "pages to the text's foot").toBeCloseTo(want.pages * want.pitch, 2);
	});
	it("3. ink right of the column: a smaller zoom, a longer pitch, a wider page", () => {
		const ink = { x: 500, y: 100, w: 600, h: 200 };
		const { b, pitch, want } = guideFor(LETTER, 600, ink, 2000);
		expect(want.onePage, "the export keeps the text's pages").toBe(false);
		expect(pitch, "pitch").toBeCloseTo(px3(want.pitch), 3);
		expect(b.w, "width").toBeCloseTo(px3(want.width), 3);
		expect(b.left, "left edge").toBeCloseTo(COLUMN_LEFT + want.left, 3);
		expect(b.top, "top edge").toBeCloseTo(ORIGIN + want.top, 3);
		expect(b.h, "pages").toBeCloseTo(want.pages * want.pitch, 2);
	});
	it("4. ink above the text: one page, one page tall, starting at the reach", () => {
		const ink = { x: 40, y: -220, w: 400, h: 300 };
		const { b, pitch, want } = guideFor(LETTER, 600, ink, 1500);
		expect(want.onePage, "the export prints one page").toBe(true);
		expect(pitch, "pitch").toBeCloseTo(px3(want.pitch), 3);
		expect(b.h, "one page").toBeCloseTo(want.pitch, 2);
		expect(b.top, "top at the pad and the reach above the text").toBeCloseTo(ORIGIN + want.top, 3);
		expect(b.left, "left edge").toBeCloseTo(COLUMN_LEFT + want.left, 3);
		expect(b.w, "width").toBeCloseTo(px3(want.width), 3);
	});
	it("5. ink left of the column: one page, the box starts left of the column by the pad and the reach", () => {
		const ink = { x: -150, y: 300, w: 300, h: 100 };
		const { b, pitch, want } = guideFor(LETTER, 600, ink, 1500);
		expect(want.onePage, "the export prints one page").toBe(true);
		expect(b.left, "left edge at the reach").toBeCloseTo(COLUMN_LEFT + want.left, 3);
		expect(b.top, "no reach above: top the pad above the note origin").toBeCloseTo(ORIGIN + want.top, 3);
		expect(pitch, "pitch").toBeCloseTo(px3(want.pitch), 3);
		expect(b.w, "width").toBeCloseTo(px3(want.width), 3);
		expect(b.h, "one page").toBeCloseTo(want.pitch, 2);
	});
	it("6. ink far below the text: one page, the height decides the zoom", () => {
		const ink = { x: 50, y: 4000, w: 300, h: 200 };
		const { b, pitch, want } = guideFor(LETTER, 600, ink, 800);
		expect(want.onePage, "the export prints one page").toBe(true);
		expect(want.zoom, "height decides").toBeLessThan(Math.min(1, 739.2 / (PAD_L + PAD_R + 600)));
		expect(pitch, "pitch").toBeCloseTo(px3(want.pitch), 3);
		expect(b.w, "width").toBeCloseTo(px3(want.width), 3);
		expect(b.h, "one page").toBeCloseTo(want.pitch, 2);
		expect(b.left, "left edge").toBeCloseTo(COLUMN_LEFT + want.left, 3);
		expect(b.top, "top edge").toBeCloseTo(ORIGIN + want.top, 3);
	});
	it("7. landscape, each margin, a downscale: pitch and width from the saved page, the pad counted", () => {
		for (const settings of [
			{ pageSize: "Letter", landscape: true, margin: "2", downscalePercent: 80 },
			{ pageSize: "A4", landscape: false, margin: "1", downscalePercent: 100 },
			{ pageSize: "Legal", landscape: false, margin: "0", downscalePercent: 125 },
		]) {
			for (const column of [500, 1000]) {
				const { b, pitch, want } = guideFor(settings, column, null, 1200);
				const at = `${JSON.stringify(settings)} column ${column}`;
				expect(pitch, `pitch ${at}`).toBeCloseTo(px3(want.pitch), 3);
				expect(b.w, `width ${at}`).toBeCloseTo(px3(want.width), 3);
				expect(b.left, `left edge ${at}`).toBeCloseTo(COLUMN_LEFT + want.left, 3);
				expect(b.top, `top edge ${at}`).toBeCloseTo(ORIGIN + want.top, 3);
			}
		}
	});
	it("8. one fit: printPageFit gives the export's one-page choice, zoom and page height", () => {
		const fit = (Print as Record<string, unknown>).printPageFit as ((g: Record<string, number>) => { onePage: boolean; zoom: number }) | undefined;
		expect(typeof fit, "EmbedInkPrint exports printPageFit").toBe("function");
		const P = 739.2, H = 979.2;
		for (const [column, ink, textFoot] of [[600, null, 2000], [600, { x: 500, y: 100, w: 600, h: 200 }, 2000], [600, { x: 40, y: -220, w: 400, h: 300 }, 1500], [600, { x: 50, y: 4000, w: 300, h: 200 }, 800]] as const) {
			const want = printedPage(LETTER, column, ink, textFoot);
			const got = fit!({
				column, padLeft: PAD_L, padRight: PAD_R, textTop: PAD_T, paper: P, page: H,
				inkRight: ink ? ink.x + ink.w : Number.NEGATIVE_INFINITY, drawnLeft: ink ? Math.min(0, ink.x) : 0, drawnTop: ink ? Math.min(0, ink.y) : 0,
				placedLeft: ink ? Math.min(0, ink.x) : 0, placedTop: ink ? Math.min(0, ink.y) : 0, inkFoot: ink ? ink.y + ink.h : 0, textFoot,
			});
			expect(got.onePage, JSON.stringify(ink)).toBe(want.onePage);
			expect(got.zoom, JSON.stringify(ink)).toBeCloseTo(want.zoom, 9);
		}
	});
	it("9. a font size off the reference: the ink's right edge counts at the font zoom", () => {
		const zoom = 1.5, ink = { x: 500, y: 100, w: 600, h: 200 };
		const shown = { x: ink.x * zoom, y: ink.y * zoom, w: ink.w * zoom, h: ink.h * zoom };
		const { b, pitch } = guideFor(LETTER, 600, ink, 2000, 40000, zoom);
		const want = printedPage(LETTER, 600, shown, 2000);
		expect(want.onePage, "the export keeps the text's pages").toBe(false);
		expect(want.zoom, "the shown right edge decides the zoom").toBeLessThan(printedPage(LETTER, 600, ink, 2000).zoom);
		expect(pitch, "pitch at the shown right edge").toBeCloseTo(px3(want.pitch), 3);
		expect(b.w, "width at the shown right edge").toBeCloseTo(px3(want.width), 3);
		expect(b.h, "pages").toBeCloseTo(want.pages * want.pitch, 2);
	});
	it("10. the text's foot within the pad of a page end: the pad above the text counts toward the pages", () => {
		const want0 = printedPage(LETTER, 600, null, 0);
		const textFoot = want0.pitch - 10;
		const want = printedPage(LETTER, 600, null, textFoot);
		expect(Math.ceil(textFoot / want.pitch), "the text alone fits one page").toBe(1);
		expect(want.pages, "with the pad above it, the export prints two").toBe(2);
		const { b, pitch } = guideFor(LETTER, 600, null, textFoot);
		expect(pitch, "pitch").toBeCloseTo(px3(want.pitch), 3);
		expect(b.h, "two pages").toBeCloseTo(2 * want.pitch, 2);
	});
	it("11. margin \"2\" prints the whole sheet tall: the pitch is the PDF's page, measured 1457.5 at a 1084 px box; \"0\" and \"1\" do not move", () => {
		const at = (margin: string) => guideFor({ pageSize: "Letter", landscape: false, margin, downscalePercent: 100 }, 1020, null, 2000);
		const two = at("2");
		expect.soft(Math.abs(two.pitch - 1457.5), `"2" pitch ${two.pitch} against the PDF's page, 1457.5`).toBeLessThanOrEqual(1);
		expect.soft(two.pitch, `"2" pitch: 1084 x 11 / 8.18`).toBeCloseTo(px3(1084 * 11 / 8.18), 3);
		expect.soft(two.b.w, `"2" width: the 1084 px box`).toBeCloseTo(1084, 3);
		expect.soft(at("0").pitch, `"0" pitch`).toBeCloseTo(1435.948, 3);
		expect.soft(at("1").pitch, `"1" pitch`).toBeCloseTo(1402.824, 3);
	});
});
