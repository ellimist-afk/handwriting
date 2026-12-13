/**
 * Copy and Highlight on a PDF text pick.
 *
 * The highlight: one highlighter stroke per visual line, per page, as tall as its line, in the store's page units,
 * written as one undo step, and read back with the same fields. The bar: under the last line, above the first at the
 * page bottom, stepping aside for anything that is not the page or the bar, never while ink takes the pointer, and
 * closed by Escape as one layer. The command: the bar's Highlight, listed on every PDF.
 *
 * The pane is a real controller on a stand-in page: elements with boxes, a document that answers elementsFromPoint
 * from those boxes, and a window whose timers run when the cell says so. The pick's client rects are handed in.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ notices: [] as string[] }));

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: string) {
				seen.notices.push(message);
			}
		},
	};
});

import { HandwritingPlugin } from "../main";
import { PdfInkController } from "./PdfInkController";
import { applyOp } from "./PdfInkHistory";
import type { InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { clearToolPicked, mouseInkEnabled, setMouseInk } from "../inline/MouseInk";
import { resetPenInkForTest, setPenInk } from "../inline/PenInk";
import { strokeWidthPolicy } from "../ink/StrokeWidth";
import { HIGHLIGHTER_PEN } from "../ink/PenStyle";
import { getInkColorHex } from "../ink/InkColor";
import { TEXT_BAR_CLASS, TEXT_PAGE_SELECTOR, type PdfTextBar } from "./PdfTextBar";
import { highlightStrokes, type TextRect } from "./PdfTextLines";
import { setPdfTextSource } from "./PdfTextHighlight";

const DOC = "pdf-doc-text-select";
const BAR_W = 150;
const BAR_H = 34;

type Box = { left: number; top: number; width: number; height: number };
type Listener = { type: string; fn: (ev: unknown) => void; capture: boolean };

const captureOf = (opts?: boolean | { capture?: boolean }): boolean =>
	typeof opts === "boolean" ? opts : opts?.capture === true;

/** An element with a box, a parent chain, listeners and the one selector the bar asks about. */
class El {
	readonly nodeType = 1;
	parentElement: El | null = null;
	children: El[] = [];
	style: Record<string, string> = {};
	attrs = new Map<string, string>();
	textContent = "";
	box: Box | null = null;
	listeners: Listener[] = [];
	constructor(
		readonly ownerDocument: Doc,
		readonly tagName: string,
		public className = ""
	) {}
	setCssStyles(s: Record<string, string>): void {
		Object.assign(this.style, s);
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}
	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}
	append(...els: El[]): void {
		for (const e of els) {
			e.parentElement = this;
			this.children.push(e);
		}
	}
	add(e: El): El {
		this.append(e);
		return e;
	}
	createDiv(o?: { cls?: string }): El {
		return this.add(new El(this.ownerDocument, "DIV", o?.cls ?? ""));
	}
	createEl(tag: string, o?: { cls?: string; text?: string }): El {
		const e = this.add(new El(this.ownerDocument, tag.toUpperCase(), o?.cls ?? ""));
		e.textContent = o?.text ?? "";
		return e;
	}
	remove(): void {
		const p = this.parentElement;
		if (p) p.children = p.children.filter((c) => c !== this);
		this.parentElement = null;
	}
	contains(n: unknown): boolean {
		return n === this || this.children.some((c) => c.contains(n));
	}
	matches(sel: string): boolean {
		const classes = this.className.split(" ");
		if (sel === TEXT_PAGE_SELECTOR) return this.tagName === "DIV" && classes.includes("page") && this.attrs.has("data-page-number");
		if (sel.startsWith(".")) return classes.includes(sel.slice(1));
		return false;
	}
	closest(sel: string): El | null {
		for (let e: El | null = this; e; e = e.parentElement) if (e.matches(sel)) return e;
		return null;
	}
	querySelectorAll(sel: string): El[] {
		const out: El[] = [];
		const walk = (e: El): void => {
			for (const c of e.children) {
				if (c.matches(sel)) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	querySelector(sel: string): El | null {
		return this.querySelectorAll(sel)[0] ?? null;
	}
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
		let b = this.style.display === "none" ? null : this.box;
		if (!b && this.style.display !== "none" && this.style.position === "fixed") {
			b = { left: parseFloat(this.style.left ?? "0"), top: parseFloat(this.style.top ?? "0"), width: BAR_W, height: BAR_H };
		}
		if (!b) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
		return { left: b.left, top: b.top, right: b.left + b.width, bottom: b.top + b.height, width: b.width, height: b.height };
	}
	addEventListener(type: string, fn: (ev: unknown) => void, opts?: boolean | { capture?: boolean }): void {
		this.listeners.push({ type, fn, capture: captureOf(opts) });
	}
	removeEventListener(type: string, fn: (ev: unknown) => void, opts?: boolean | { capture?: boolean }): void {
		const capture = captureOf(opts);
		this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
	}
	fire(type: string, ev: unknown): void {
		for (const l of this.listeners.filter((x) => x.type === type)) l.fn(ev);
	}
}

/** A document whose elementsFromPoint answers from the boxes, last painted first. */
class Doc {
	listeners: Listener[] = [];
	html: El;
	body: El;
	constructor() {
		this.html = new El(this, "HTML");
		this.body = this.html.add(new El(this, "BODY"));
		this.html.box = this.body.box = { left: 0, top: 0, width: 2000, height: 2000 };
	}
	createElement(tag: string): El {
		return new El(this, tag.toUpperCase());
	}
	elementsFromPoint(x: number, y: number): El[] {
		const order: El[] = [];
		const walk = (e: El): void => {
			order.push(e);
			for (const c of e.children) walk(c);
		};
		walk(this.html);
		return order.reverse().filter((e) => {
			if (e.style.pointerEvents === "none") return false;
			const r = e.getBoundingClientRect();
			return r.width > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
		});
	}
	addEventListener(type: string, fn: (ev: unknown) => void, opts?: boolean | { capture?: boolean }): void {
		this.listeners.push({ type, fn, capture: captureOf(opts) });
	}
	removeEventListener(type: string, fn: (ev: unknown) => void, opts?: boolean | { capture?: boolean }): void {
		const capture = captureOf(opts);
		this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
	}
	fire(type: string, ev: unknown): void {
		const mine = this.listeners.filter((l) => l.type === type);
		for (const l of mine.filter((x) => x.capture)) l.fn(ev);
		for (const l of mine.filter((x) => !x.capture)) l.fn(ev);
	}
}

/** Timers that run when the cell advances the clock. */
function clock() {
	let now = 0;
	let seq = 0;
	const due = new Map<number, { at: number; fn: () => void }>();
	return {
		setTimeout: (fn: () => void, ms = 0): number => {
			const id = ++seq;
			due.set(id, { at: now + ms, fn });
			return id;
		},
		clearTimeout: (id: number): void => void due.delete(id),
		advance(ms: number): void {
			now += ms;
			for (;;) {
				const next = [...due].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at)[0];
				if (!next) return;
				due.delete(next[0]);
				next[1].fn();
			}
		},
	};
}

/** The page in client px. */
const PAGE: Box = { left: 200, top: 50, width: 600, height: 800 };

/** The viewer as the controller's probe reads it: page 1 at PAGE, page 2 under it, 2 px per page unit, no scroll. */
const PROBED = {
	scroller: { getBoundingClientRect: () => ({ left: 0, top: 0 }), scrollLeft: 0, scrollTop: 0 },
	scaleFactor: 2,
	scaleSource: "test",
	pages: [
		{ pageNumber: 1, leftPx: 200, topPx: 50, widthPx: 600, heightPx: 800 },
		{ pageNumber: 2, leftPx: 200, topPx: 870, widthPx: 600, heightPx: 800 },
	],
};

const rect = (left: number, top: number, right: number, bottom: number): TextRect => ({ left, top, right, bottom });

/** Two lines in client px: three word rects on the first, two on the second. */
const TWO_LINES: TextRect[] = [
	rect(260, 100, 400, 120),
	rect(404, 100, 560, 120),
	rect(564, 100, 700, 120),
	rect(260, 124, 380, 144),
	rect(384, 124, 520, 144),
];

/** A pick across a column break: two lines at the foot of the left column... and the first of the right, level with the first. */
const COLUMN_BREAK: TextRect[] = [rect(220, 100, 480, 120), rect(220, 124, 470, 144), rect(520, 100, 780, 120)];

/** The last line of page 1 and the first of page 2. */
const TWO_PAGES: TextRect[] = [rect(260, 820, 700, 840), rect(260, 900, 500, 920)];

/** The same text near the foot of page 1. */
const AT_PAGE_FOOT: TextRect[] = [rect(260, 790, 700, 810), rect(260, 814, 520, 834)];

/** Two lines at the foot of a 700 px tall window, the page running on below it. */
const AT_WINDOW_FOOT: TextRect[] = [rect(260, 640, 700, 660), rect(260, 664, 520, 684)];

/** A pane on the stand-in page: a live pick of `rects`, its ink, its notices, its clock; `view` sizes the window. */
function textPane(rects: TextRect[] = TWO_LINES, view?: { width: number; height: number }) {
	const doc = new Doc();
	const root = doc.body.add(new El(doc, "DIV", "workspace-leaf-content"));
	root.box = { left: 0, top: 0, width: 1000, height: 1000 };
	const scroller = root.add(new El(doc, "DIV", "pdf-viewer-container"));
	scroller.box = root.box;
	const page = scroller.add(new El(doc, "DIV", "page"));
	page.setAttribute("data-page-number", "1");
	page.box = PAGE;
	const layer = page.add(new El(doc, "DIV", "textLayer"));
	layer.box = PAGE;
	const time = clock();
	const state = { live: true, rects, cleared: 0 };
	const selection = {
		get isCollapsed(): boolean {
			return !state.live;
		},
		anchorNode: layer,
		rangeCount: 0,
		removeAllRanges: (): void => {
			state.live = false;
			state.cleared++;
		},
		toString: (): string => (state.live ? "picked text" : ""),
	};
	const win = {
		devicePixelRatio: 1,
		setTimeout: time.setTimeout,
		clearTimeout: time.clearTimeout,
		requestAnimationFrame: () => 0,
		cancelAnimationFrame: () => {},
		getComputedStyle: () => ({ position: "relative", getPropertyValue: () => "" }),
		navigator: { maxTouchPoints: 0, userAgent: "test" },
		addEventListener: () => {},
		removeEventListener: () => {},
		getSelection: () => selection,
		...(view ? { innerWidth: view.width, innerHeight: view.height } : {}),
	};
	let ink: InkStroke[] = [];
	const ops: string[] = [];
	const controller = new PdfInkController(
		root as unknown as HTMLElement,
		win as unknown as Window,
		() => ink,
		() => DOC,
		() => ink,
		(op) => {
			ops.push(op.type);
			ink = applyOp(ink, op);
		},
		() => {},
		(message) => void seen.notices.push(message)
	);
	const o = controller as unknown as Record<string, unknown>;
	o.textPickClientRects = () => (state.live ? state.rects : []);
	o.probe = () => PROBED;
	o.refresh = () => {};
	o.refreshStrip = () => {};
	controller.mounted = true;
	const unmountBar = controller.mountTextBar();
	return { doc, root, page, layer, time, state, controller, unmountBar, ops, ink: () => ink };
}

type Pane = ReturnType<typeof textPane>;

const pointer = (pointerType: string, target: unknown) => ({ pointerType, target, button: 0, buttons: 1 });

/** A pick made by `pointerType`: down and up on the text layer, then the frame after the lift. */
function pickBy(p: Pane, pointerType = "mouse"): PdfTextBar {
	p.doc.fire("pointerdown", pointer(pointerType, p.layer));
	p.doc.fire("pointerup", pointer(pointerType, p.layer));
	p.time.advance(0);
	return p.controller.textBar()!;
}

const shownAt = (bar: PdfTextBar) => ({
	shown: bar.shown,
	side: bar.side,
	display: bar.el?.style.display ?? "absent",
	left: bar.el?.style.left,
	top: bar.el?.style.top,
});

/** Someone else's UI over the given client box. */
function foreignAt(p: Pane, box: Box): El {
	const el = p.doc.body.add(new El(p.doc, "DIV", "menu"));
	el.box = box;
	return el;
}

/** What a stroke looks like, without its id and time. */
const look = (s: InkStroke) => ({
	tool: s.tool,
	color: s.color,
	width: s.width,
	widthMode: s.widthMode,
	page: s.page,
	points: s.points.map((q) => [q.x, q.y]),
});

afterEach(() => {
	setMouseInk(false);
	resetPenInkForTest();
	clearToolPicked();
	seen.notices.length = 0;
});

describe("Highlight writes one highlighter stroke per selected line", () => {
	it("cell 1: two lines give two strokes, each as tall as its line and as long, on page 1 in page units", async () => {
		const p = textPane(TWO_LINES);
		expect(await p.controller.highlightTextSelection()).toBe(true);
		const strokes = p.ink();
		expect(strokes.map(look)).toEqual([
			{ tool: "highlighter", color: getInkColorHex("highlighter"), width: 10, widthMode: "uniform", page: 1, points: [[35, 30], [245, 30]] },
			{ tool: "highlighter", color: getInkColorHex("highlighter"), width: 10, widthMode: "uniform", page: 1, points: [[35, 42], [155, 42]] },
		]);
	});

	it("cell 1: three lines across a column break give three strokes, the right column's line apart from the left's", async () => {
		const p = textPane(COLUMN_BREAK);
		await p.controller.highlightTextSelection();
		expect(p.ink().map((s) => [s.points[0]!.x - s.width / 2, s.points[s.points.length - 1]!.x + s.width / 2, s.points[0]!.y])).toEqual([
			[10, 140, 30],
			[10, 135, 42],
			[160, 290, 30],
		]);
	});

	it("cell 2: a pick across two pages gives one stroke per line on its own page, in that page's units", async () => {
		const p = textPane(TWO_PAGES);
		await p.controller.highlightTextSelection();
		expect(p.ink().map((s) => ({ page: s.page, y: s.points[0]!.y, width: s.width }))).toEqual([
			{ page: 1, y: 390, width: 10 },
			{ page: 2, y: 20, width: 10 },
		]);
	});

	it("cell 3: undo takes the whole pick back in one step, and redo puts it all back", async () => {
		const p = textPane(COLUMN_BREAK);
		await p.controller.highlightTextSelection();
		expect(p.ops).toEqual(["add"]);
		expect(p.ink()).toHaveLength(3);
		expect(p.controller.historyStep(false)).toBe(true);
		expect(p.ink(), "one undo takes all three").toHaveLength(0);
		expect(p.controller.historyStep(false), "nothing else to undo").toBe(false);
		expect(p.controller.historyStep(true)).toBe(true);
		expect(p.ink()).toHaveLength(3);
	});

	it("cell 3: a second Highlight while the first waits for the page's text writes nothing, so the pick is ink once", async () => {
		const p = textPane([rect(260, 122, 660, 158)]);
		const item = { str: "L01 text", transform: [14, 0, 0, 14, 30, 350], width: 200, height: 14, fontName: "f1" };
		const toView = (x: number, y: number): number[] => [x, 400 - y];
		let release = (): void => undefined;
		const late = new Promise<void>((r) => (release = r));
		setPdfTextSource(p.controller, async () => {
			await late;
			return { items: [item], styles: { f1: { ascent: 0.9, descent: -0.2 } }, toView, width: 300 };
		});
		const first = p.controller.highlightTextSelection();
		const second = p.controller.highlightTextSelection();
		release();
		expect(await Promise.all([first, second])).toEqual([true, true]);
		expect(p.ops, "one write").toEqual(["add"]);
		expect(p.ink()).toHaveLength(1);
		expect(seen.notices, "no notice for the second press").toEqual([]);
		expect(p.controller.historyStep(false)).toBe(true);
		expect(p.ink(), "one undo takes it all").toHaveLength(0);
		expect(p.controller.historyStep(false), "nothing else to undo").toBe(false);
	});

	it.each(["closes", "moves to another PDF"])(
		"cell 3: the pane %s while Highlight waits for the page's text: that press writes nothing, and the next press writes once",
		async (how) => {
			const p = textPane([rect(260, 122, 660, 158)]);
			const item = { str: "L01 text", transform: [14, 0, 0, 14, 30, 350], width: 200, height: 14, fontName: "f1" };
			const toView = (x: number, y: number): number[] => [x, 400 - y];
			let release = (): void => undefined;
			const late = new Promise<void>((r) => (release = r));
			setPdfTextSource(p.controller, async () => {
				await late;
				return { items: [item], styles: { f1: { ascent: 0.9, descent: -0.2 } }, toView, width: 300 };
			});
			let doc = DOC;
			(p.controller as unknown as Record<string, unknown>).documentId = () => doc;
			const first = p.controller.highlightTextSelection();
			if (how === "closes") p.controller.mounted = false;
			else doc = "pdf-doc-text-select-other";
			release();
			expect(await first, "the press that waited").toBe(true);
			expect(p.ops, "nothing written for the press that waited").toEqual([]);
			if (how === "closes") p.controller.mounted = true;
			expect(await p.controller.highlightTextSelection(), "the next press").toBe(true);
			expect(p.ops, "the next press writes once").toEqual(["add"]);
			expect(p.ink()).toHaveLength(1);
		}
	);

	it("cell 8: saved highlight ink reads back with the same fields, so it paints the same after reopen", () => {
		const strokes = highlightStrokes([{ page: 3, left: 30, top: 36, right: 230, bottom: 54 }], "#ffd60a", 1234);
		expect(strokes.map(look)).toEqual([
			{ tool: "highlighter", color: "#ffd60a", width: 18, widthMode: "uniform", page: 3, points: [[39, 45], [221, 45]] },
		]);
		const back = parsePage(serializePage({ ...emptyPage(DOC), strokes }), DOC).data.strokes;
		expect(back.map(look)).toEqual(strokes.map(look));
		expect(strokes[0]!.widthMode).toBe("uniform");
		const policy = (s: InkStroke) => strokeWidthPolicy(HIGHLIGHTER_PEN, s.widthMode, s.pressureProfile);
		expect(policy(back[0]!)).toEqual(policy(strokes[0]!));
	});

	it("cell 10: with the page's pdf.js text, the band runs from the font's ascent to its descent, not the item's height", async () => {
		// Client rects 36..54 page units tall; the font box from ascent 0.9 and descent -0.2 at 14 pt is 37.4..52.8.
		const p = textPane([rect(260, 122, 660, 158)]);
		const item = { str: "L01 text", transform: [14, 0, 0, 14, 30, 350], width: 200, height: 14, fontName: "f1" };
		const toView = (x: number, y: number): number[] => [x, 400 - y];
		setPdfTextSource(p.controller, async () => ({ items: [item], styles: { f1: { ascent: 0.9, descent: -0.2 } }, toView, width: 300 }));
		await p.controller.highlightTextSelection();
		expect(p.ink()).toHaveLength(1);
		const [s] = p.ink();
		expect(s!.width).toBeCloseTo(15.4, 6);
		expect(s!.points[0]!.y).toBeCloseTo(45.1, 6);
		expect(s!.points[0]!.x - s!.width / 2, "the ends stay the picked characters'").toBeCloseTo(30, 6);
		// A font with no ascent or descent: the client rects as they are.
		const q = textPane([rect(260, 122, 660, 158)]);
		setPdfTextSource(q.controller, async () => ({ items: [item], styles: {}, toView, width: 300 }));
		await q.controller.highlightTextSelection();
		expect(q.ink()).toHaveLength(1);
		expect(q.ink()[0]!.width).toBeCloseTo(18, 6);
		expect(q.ink()[0]!.points[0]!.y).toBeCloseTo(45, 6);
	});

	it("cell 10: text squeezed to half width (Tz 50) gets the same band as the same font unsqueezed", async () => {
		const p = textPane([rect(260, 122, 660, 158)]);
		const item = { str: "L01 text", transform: [7, 0, 0, 14, 30, 350], width: 200, height: 14, fontName: "f1" };
		const toView = (x: number, y: number): number[] => [x, 400 - y];
		setPdfTextSource(p.controller, async () => ({ items: [item], styles: { f1: { ascent: 0.9, descent: -0.2 } }, toView, width: 300 }));
		await p.controller.highlightTextSelection();
		expect(p.ink()).toHaveLength(1);
		const [s] = p.ink();
		expect(s!.width, "band height from the font size, not the horizontal scale").toBeCloseTo(15.4, 6);
		expect(s!.points[0]!.y, "band centre as with transform [14, 0, 0, 14]").toBeCloseTo(45.1, 6);
	});
});

describe("the Copy and Highlight bar", () => {
	it("cell 4: the bar sits 8 px under the last line, centred on it", () => {
		const bar = pickBy(textPane(TWO_LINES));
		expect(shownAt(bar)).toEqual({ shown: true, side: "below", display: "flex", left: `${390 - BAR_W / 2}px`, top: `${144 + 8}px` });
		expect(bar.el!.className).toBe(TEXT_BAR_CLASS);
		expect(Array.from(bar.el!.children, (c) => (c as unknown as El).textContent).filter(Boolean)).toEqual(["Copy", "Highlight"]);
	});

	it("cell 4: at the page bottom the bar flips above the first line", () => {
		const bar = pickBy(textPane(AT_PAGE_FOOT));
		expect(shownAt(bar)).toEqual({ shown: true, side: "above", display: "flex", left: `${480 - BAR_W / 2}px`, top: `${790 - 8 - BAR_H}px` });
	});

	it("cell 5: someone else's UI where the bar would sit moves it to the other side", () => {
		const p = textPane(TWO_LINES);
		foreignAt(p, { left: 300, top: 150, width: 200, height: 40 });
		const bar = pickBy(p);
		expect(shownAt(bar)).toEqual({ shown: true, side: "above", display: "flex", left: `${480 - BAR_W / 2}px`, top: `${100 - 8 - BAR_H}px` });
	});

	it("cell 5: someone else's UI over both sides: no bar", () => {
		const p = textPane(TWO_LINES);
		foreignAt(p, { left: 250, top: 50, width: 500, height: 160 });
		const bar = pickBy(p);
		expect(shownAt(bar)).toMatchObject({ shown: false, side: null, display: "none" });
	});

	it("window edge: the last visible line at the window foot puts the bar above, inside the window", () => {
		const bar = pickBy(textPane(AT_WINDOW_FOOT, { width: 1000, height: 700 }));
		expect(shownAt(bar)).toEqual({ shown: true, side: "above", display: "flex", left: `${480 - BAR_W / 2}px`, top: `${640 - 8 - BAR_H}px` });
	});

	it("window edge: a pick from above the window top to below its foot shows no bar", () => {
		const p = textPane([rect(260, -60, 700, -40), rect(260, 740, 520, 760)], { width: 1000, height: 700 });
		p.page.box = p.layer.box = { left: 200, top: -400, width: 600, height: 2000 };
		const bar = pickBy(p);
		expect(shownAt(bar)).toMatchObject({ shown: false, side: null, display: "none" });
	});

	it("window edge: a spot where the document reports nothing, as past the window, counts as taken", () => {
		const p = textPane(AT_WINDOW_FOOT, { width: 1000, height: 2000 });
		const hitsAt = p.doc.elementsFromPoint.bind(p.doc);
		p.doc.elementsFromPoint = (x: number, y: number): El[] => (y > 690 ? [] : hitsAt(x, y));
		const bar = pickBy(p);
		expect(shownAt(bar)).toEqual({ shown: true, side: "above", display: "flex", left: `${480 - BAR_W / 2}px`, top: `${640 - 8 - BAR_H}px` });
	});

	it("cell 5: someone else's UI arriving within 300 ms moves the bar at the second look", () => {
		const p = textPane(TWO_LINES);
		const bar = pickBy(p);
		expect(bar.side).toBe("below");
		foreignAt(p, { left: 300, top: 150, width: 200, height: 40 });
		p.time.advance(300);
		expect(shownAt(bar)).toMatchObject({ shown: true, side: "above" });
	});

	it("cell 9: nothing foreign: the bar is still up after the 300 ms look again, its own body counted as ours", () => {
		const p = textPane(TWO_LINES);
		const bar = pickBy(p);
		p.time.advance(300);
		expect(shownAt(bar)).toEqual({ shown: true, side: "below", display: "flex", left: `${390 - BAR_W / 2}px`, top: `${144 + 8}px` });
		expect(p.doc.elementsFromPoint(390, 152 + BAR_H / 2), "premise: the bar is hit at its centre").toContain(bar.el);
	});

	it("cell 6: a scan gives no bar: an empty pick, and a pick with no text-layer text", () => {
		const p = textPane(TWO_LINES);
		expect(shownAt(pickBy(p)).shown, "premise: a text pick shows the bar").toBe(true);
		p.state.live = false;
		expect(shownAt(pickBy(p)).shown).toBe(false);
		const q = textPane([]);
		expect(shownAt(pickBy(q)).shown).toBe(false);
		expect(seen.notices, "no notice on a scan").toEqual([]);
	});

	it("cell 7: mouse ink on: no bar while inking; off, the same pick shows it", () => {
		setMouseInk(true);
		const p = textPane(TWO_LINES);
		expect(shownAt(pickBy(p, "mouse")).shown).toBe(false);
		setMouseInk(false);
		expect(shownAt(pickBy(p, "mouse")).shown).toBe(true);
	});

	it("a pen in Keyboard mode shows the bar, an inking pen does not; a lift that began outside the pane does not", () => {
		const p = textPane(TWO_LINES);
		expect(shownAt(pickBy(p, "pen")).shown, "pen ink on: the pen draws").toBe(false);
		setPenInk(false);
		expect(shownAt(pickBy(p, "pen")).shown, "Keyboard mode: the pen picks text").toBe(true);
		const outside = p.doc.body.add(new El(p.doc, "DIV", "ribbon"));
		p.doc.fire("pointerdown", pointer("mouse", outside));
		p.doc.fire("pointerup", pointer("mouse", outside));
		p.time.advance(0);
		expect(p.controller.textBar()!.shown).toBe(false);
	});

	it("touch: the bar waits for the pick to settle 150 ms, below the pick", () => {
		const p = textPane(TWO_LINES);
		p.doc.fire("pointerdown", pointer("touch", p.layer));
		p.doc.fire("pointerup", pointer("touch", p.layer));
		p.doc.fire("selectionchange", {});
		p.time.advance(149);
		expect(p.controller.textBar()!.shown).toBe(false);
		p.time.advance(1);
		expect(shownAt(p.controller.textBar()!)).toMatchObject({ shown: true, side: "below" });
	});

	it("a scroll, a collapsed pick or the pane closing puts the bar away; the next pick brings it back", () => {
		const p = textPane(TWO_LINES);
		const bar = pickBy(p);
		p.root.fire("scroll", {});
		expect(bar.shown).toBe(false);
		pickBy(p);
		expect(bar.shown).toBe(true);
		p.state.live = false;
		p.doc.fire("selectionchange", {});
		expect(bar.shown).toBe(false);
		p.state.live = true;
		pickBy(p);
		expect(bar.shown).toBe(true);
		p.unmountBar();
		expect(p.doc.body.children.some((c) => c.className === TEXT_BAR_CLASS), "the bar leaves with the pane").toBe(false);
		expect(p.doc.listeners, "and so do its listeners").toEqual([]);
	});

	it("Highlight on the bar writes the pick and clears it; Copy puts the picked text on the clipboard", async () => {
		const p = textPane(TWO_LINES);
		const writes: string[] = [];
		const win = p.controller.win as unknown as { navigator: { clipboard?: { writeText(t: string): Promise<void> } } };
		win.navigator.clipboard = { writeText: async (t) => void writes.push(t) };
		const button = (bar: PdfTextBar, label: string) => {
			expect(bar.shown, `premise: the bar is up for ${label}`).toBe(true);
			return Array.from(bar.el!.children).find((c) => (c as unknown as El).textContent === label) as unknown as El;
		};
		button(pickBy(p), "Copy").fire("click", { preventDefault: () => {} });
		expect(writes).toEqual(["picked text"]);
		button(pickBy(p), "Highlight").fire("click", { preventDefault: () => {} });
		await Promise.resolve();
		expect(p.ink()).toHaveLength(2);
		expect(p.state.cleared, "the pick is put away once written").toBe(1);
		expect(p.controller.textBar()!.shown).toBe(false);
	});

	it("cell 11: Escape closes the bar as one layer; the next Escape still reaches the floor", () => {
		const p = textPane(TWO_LINES);
		const bar = pickBy(p);
		setMouseInk(true);
		const key = () => {
			let prevented = false;
			return {
				key: "Escape",
				target: p.layer,
				get defaultPrevented(): boolean {
					return prevented;
				},
				preventDefault: () => {
					prevented = true;
				},
				stopPropagation: () => {},
				ctrlKey: false,
				metaKey: false,
				altKey: false,
				shiftKey: false,
			};
		};
		const first = key();
		p.controller.handleKeyDown(first as unknown as KeyboardEvent);
		expect(first.defaultPrevented).toBe(true);
		expect(bar.shown).toBe(false);
		expect(mouseInkEnabled(), "the first press took the bar only").toBe(true);
		p.controller.handleKeyDown(key() as unknown as KeyboardEvent);
		expect(mouseInkEnabled(), "the second press reached the floor").toBe(false);
	});
});

describe("the command Highlight selected PDF text", () => {
	type Command = { id: string; name: string; checkCallback: (checking: boolean) => boolean };

	function commandsFor(p: Pane, file: { path: string; extension: string }) {
		const commands = new Map<string, Command>();
		const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown> & {
			registerExportSelectionCommands(): void;
		};
		plugin.addCommand = (command: Command) => {
			commands.set(command.id, command);
			return command;
		};
		plugin.app = { workspace: { getActiveFile: () => file } };
		plugin.pdfFiles = new Map([[p.root, "a.pdf"]]);
		plugin.pdfInk = new Map([[p.root, p.controller]]);
		plugin.registerExportSelectionCommands();
		const command = commands.get("highlight-pdf-text-selection");
		expect(command, "the command is registered").toBeDefined();
		return command!;
	}

	it("a live pick, then the command: the same strokes as the bar's Highlight, as one undo step", async () => {
		const p = textPane(COLUMN_BREAK);
		const command = commandsFor(p, { path: "a.pdf", extension: "pdf" })!;
		expect(command.name).toBe("Highlight selected PDF text");
		await p.controller.highlightTextSelection();
		const byBar = p.ink().map(look);
		p.controller.historyStep(false);
		p.state.live = true;
		expect(command.checkCallback(true)).toBe(true);
		expect(command.checkCallback(false)).toBe(true);
		await Promise.resolve();
		expect(p.ink().map(look)).toEqual(byBar);
		expect(p.ops).toEqual(["add", "remove", "add"]);
		p.controller.historyStep(false);
		expect(p.ink()).toEqual([]);
	});

	it("no pick: the notice, and no ink", async () => {
		const p = textPane(TWO_LINES);
		p.state.live = false;
		const command = commandsFor(p, { path: "a.pdf", extension: "pdf" })!;
		expect(command.checkCallback(false)).toBe(true);
		await Promise.resolve();
		expect(seen.notices).toEqual(["Handwriting: select PDF text to highlight first"]);
		expect(p.ink()).toEqual([]);
	});

	it("not a PDF: the command is not listed", () => {
		const p = textPane(TWO_LINES);
		const command = commandsFor(p, { path: "a.md", extension: "md" })!;
		expect(command.checkCallback(true)).toBe(false);
	});
});

describe("the text pick methods on the pdf controller prototype", () => {
	it("each is a prototype method with a class method's descriptor", () => {
		for (const name of ["mountTextBar", "textBar", "peelTextBarEscape", "textInkTakes", "textPickRanges", "textPickClientRects", "hasTextPick", "textBarPick", "textPickLines", "highlightTextSelection", "copyTextSelection"]) {
			const d = Object.getOwnPropertyDescriptor(PdfInkController.prototype, name);
			expect(d, `${name} is not on the prototype`).toBeDefined();
			expect(typeof d!.value, name).toBe("function");
			expect({ writable: d!.writable, enumerable: d!.enumerable, configurable: d!.configurable }, name).toEqual({
				writable: true,
				enumerable: false,
				configurable: true,
			});
		}
	});
});
