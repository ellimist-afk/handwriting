import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachEmbedInk, disarmPrintSwaps, initEmbedInkColumnWidth, initEmbedInkRefresh, teardownEmbedInk } from "./EmbedInk";
import { shiftedStroke } from "./LineAnchor";
import { inkSvgLayers } from "../ink/SvgExport";
import type { InkStroke } from "../ink/Stroke";

// A desktop PDF export of a note whose print font is unlike the screen's (a snippet sets it): the block's text wraps
// into another count of rows at print, each row of another height that keeps its middle. The print runs at 1.

function tall(id: string, y0: number, y1: number): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 40, y: y0, pressure: 0.5, t: 0 },
			{ x: 40, y: y1, pressure: 0.5, t: 8 },
		],
		bbox: { x: 40, y: y0, width: 2, height: y1 - y0 },
		createdAt: 0,
	} as InkStroke;
}

type Style = Record<string, string | undefined> & {
	removeProperty(p: string): void;
	getPropertyValue(p: string): string;
	getPropertyPriority(p: string): string;
	setProperty(p: string, v: string, priority?: string): void;
};

type Rect = { left: number; top: number; width: number; height: number; bottom: number };

class FEl {
	readonly attrs = new Map<string, string>();
	readonly children: FEl[] = [];
	readonly style: Style = Object.assign({} as Record<string, string | undefined>, {
		removeProperty(this: Record<string, string | undefined>, p: string): void {
			delete this[p.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())];
		},
		getPropertyValue(this: Record<string, string | undefined>, p: string): string {
			return this[p.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())] ?? "";
		},
		getPropertyPriority(): string {
			return "";
		},
		setProperty(this: Record<string, string | undefined>, p: string, v: string): void {
			this[p.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())] = v;
		},
	});
	parentElement: FEl | null = null;
	isConnected = true;
	offsetParent: unknown = null;
	offsetTop = 0;
	offsetLeft = 0;
	offsetHeight = 24;
	offsetWidth = 0;
	constructor(readonly tag: string, readonly ownerDocument: FDoc) {}
	get firstChild(): FEl | null {
		return this.children[0] ?? null;
	}
	get classList() {
		const names = (): string[] => (this.attrs.get("class") ?? "").split(" ").filter(Boolean);
		return {
			contains: (c: string) => names().includes(c),
			add: (c: string) => {
				if (!names().includes(c)) this.attrs.set("class", [...names(), c].join(" "));
			},
			remove: (c: string) => this.attrs.set("class", names().filter((n) => n !== c).join(" ")),
		};
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}
	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}
	removeAttribute(k: string): void {
		this.attrs.delete(k);
	}
	appendChild(c: FEl): FEl {
		c.parentElement?.removeChild(c);
		this.children.push(c);
		c.parentElement = this;
		return c;
	}
	removeChild(c: FEl): FEl {
		const i = this.children.indexOf(c);
		if (i >= 0) this.children.splice(i, 1);
		c.parentElement = null;
		return c;
	}
	remove(): void {
		this.parentElement?.removeChild(this);
	}
	querySelector(sel: string): FEl | null {
		const m = /^:scope > ([a-z]+)\.([a-zA-Z0-9_-]+)$/.exec(sel);
		if (!m) return null;
		return this.children.find((k) => k.tag === m[1] && (k.attrs.get("class") ?? "").split(" ").includes(m[2]!)) ?? null;
	}
	createEl(tag: string, opts: { cls?: string } = {}): FEl {
		const el = new FEl(tag, this.ownerDocument);
		if (opts.cls) el.attrs.set("class", opts.cls);
		return this.appendChild(el);
	}
	setCssStyles(s: Record<string, string>): void {
		Object.assign(this.style, s);
	}
	getBoundingClientRect(): Rect {
		return { left: 0, top: 0, width: 300, height: 300, bottom: 300 };
	}
	getContext() {
		return new Proxy({} as Record<string, unknown>, {
			get: (t, k) => (k in t ? t[k as string] : () => {}),
			set: (t, k, v) => ((t[k as string] = v), true),
		});
	}
	closest(): null {
		return null;
	}
}

/** A text node of a block: one rect per line it lays out on, read in the screen layout or the paged print layout. */
interface FText {
	nodeType: 3;
	rects(print: boolean): Rect[];
}

class FDoc {
	readonly listeners = new Map<string, Array<() => void>>();
	readonly documentElement = { clientHeight: 0 };
	printMedia = true;
	computed: Record<string, string> = { position: "relative", paddingLeft: "32px", paddingRight: "32px", boxSizing: "border-box" };
	/** Each block's text nodes in text order (document order), as a tree walk meets them. */
	readonly texts = new Map<FEl, FText[]>();
	readonly defaultView = {
		devicePixelRatio: 1,
		getComputedStyle: () => this.computed,
		addEventListener: (type: string, fn: () => void): void => {
			this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
		},
		removeEventListener: (type: string, fn: () => void): void => {
			this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
		},
		matchMedia: () => ({ matches: this.printMedia, addEventListener: () => {}, removeEventListener: () => {} }),
		setTimeout: (): number => 0,
		clearTimeout: (): void => {},
	};
	createElementNS(_ns: string, tag: string): FEl {
		const el = new FEl(tag, this);
		if (tag === "div") el.offsetParent = {};
		return el;
	}
	createTreeWalker(root: FEl): { nextNode(): FText | null } {
		const list = this.texts.get(root) ?? [];
		let i = 0;
		return { nextNode: () => list[i++] ?? null };
	}
	createRange(): { selectNodeContents(n: FText): void; getClientRects(): Rect[] } {
		let node: FText | null = null;
		return {
			selectNodeContents: (n: FText) => {
				node = n;
			},
			getClientRects: () => (node ? node.rects(this.printMedia) : []),
		};
	}
	fire(type: string): void {
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
	}
}

const FIRST_TOP = 100;
/** A paragraph 100 px tall, then the block: its lines 24 px apart. */
const BLOCK_TOP = 100;
const LINE = 24;
/** The rows at the screen call: 20 lines, each row 2 px under its line's top and 20 px tall. */
const SCREEN_ROWS = 20;
/** At print the font is another: each row 3 px under its line's top and 18 px tall, so its middle stays where it was. */
const PRINT_DOWN = 3;
const PRINT_H = 18;
const SCREEN_DOWN = 2;
const SCREEN_H = 20;
/** With a page end, it falls above print line 15 (0-based): from there down the block prints GAP lower. */
const CUT_LINE = 15;
const GAP = 40;
const STRIP_CLS = "handwriting-embed-ink-strip";

function rect(top: number, height: number): Rect {
	return { left: 0, top, width: 100, height, bottom: top + height };
}

let doc: FDoc;
let ink: InkStroke[];
/** One stroke near the block's foot (410 to 428 from its top), below where a page end falls in every layout here. */
const LOW = (): InkStroke => tall("low", BLOCK_TOP + 410, BLOCK_TOP + 428);
/** One stroke on the block's third line (50 to 68 from its top), above where a page end falls. */
const HIGH = (): InkStroke => tall("high", BLOCK_TOP + 50, BLOCK_TOP + 68);

beforeEach(() => {
	doc = new FDoc();
	ink = [HIGH(), LOW()];
	initEmbedInkRefresh(() => ink);
	initEmbedInkColumnWidth(() => 700);
});
afterEach(() => {
	disarmPrintSwaps();
	teardownEmbedInk();
});

/** The tops of `n` lines from 0, `steps[k]` apart below line k (LINE past the list). */
const lineTops = (n: number, steps: readonly number[] = []): number[] => {
	const out = [0];
	for (let k = 1; k < n; k++) out.push(out[k - 1]! + (steps[k - 1] ?? LINE));
	return out;
};

interface Layout {
	/** The lines' tops at the screen call, from the block's top. */
	screen: number[];
	/** The lines' tops at print before paging. */
	print: number[];
	/** A page end above print line CUT_LINE: that line and the ones below print GAP lower. */
	pageEnd: boolean;
	/** The page end above the block's first line: every line prints GAP lower, the block's box stays. */
	pushed?: boolean;
	/** A row read after print line 5 that lies above it (as a table's next cell does): rows out of text order. */
	backRow?: boolean;
}

/** A paragraph, then the block, its text one node whose rows are `layout`'s lines. */
function note(layout: Layout): { root: FEl; blocks: FEl[]; block: FEl } {
	const root = new FEl("div", doc);
	root.attrs.set("class", "markdown-preview-view markdown-rendered");
	root.offsetParent = {};
	root.offsetWidth = 816;
	const pagedTop = (k: number, t: number): number => t + (layout.pushed || (layout.pageEnd && k >= CUT_LINE) ? GAP : 0);
	const screenH = layout.screen[layout.screen.length - 1]! + LINE;
	const printH = layout.print[layout.print.length - 1]! + LINE + (layout.pageEnd || layout.pushed ? GAP : 0);
	const tops = [0, BLOCK_TOP];
	const blocks = tops.map((top, i) => {
		const b = root.appendChild(new FEl("div", doc));
		b.offsetParent = root;
		b.offsetLeft = 32;
		const h = (): number => (i === 0 ? 100 : doc.printMedia ? printH : screenH);
		Object.defineProperty(b, "offsetTop", { get: () => FIRST_TOP + top });
		Object.defineProperty(b, "offsetHeight", { get: h });
		b.getBoundingClientRect = () => ({ left: 0, top: FIRST_TOP + top, width: 700, height: h(), bottom: FIRST_TOP + top + h() });
		return b;
	});
	const block = blocks[1]!;
	const at = FIRST_TOP + BLOCK_TOP;
	const text: FText = {
		nodeType: 3,
		rects: (print) => {
			if (!print) return layout.screen.map((t) => rect(at + t + SCREEN_DOWN, SCREEN_H));
			const rows = layout.print.map((t, k) => rect(at + pagedTop(k, t) + PRINT_DOWN, PRINT_H));
			if (layout.backRow) rows.splice(6, 0, rect(at + PRINT_DOWN, PRINT_H));
			return rows;
		},
	};
	doc.texts.set(block, [text]);
	return { root, blocks, block };
}

/** The screen call, then the print-media call, as Chromium makes them for one export. */
function exportCalls(): void {
	doc.printMedia = false;
	doc.fire("beforeprint");
	doc.printMedia = true;
	doc.fire("beforeprint");
}

const strips = (block: FEl): FEl[] => block.children.filter((c) => c.attrs.get("class") === STRIP_CLS);

/** Each strip in the block that draws a stroke: its paths and whether its top matches its viewBox. */
function drawnStrips(block: FEl): Array<{ d: string[]; placed: boolean }> {
	return strips(block)
		.filter((s) => s.children.some((p) => p.tag === "path"))
		.map((s) => {
			const vbTop = Number((s.getAttribute("viewBox") ?? "").split(" ")[1]);
			return {
				d: s.children.filter((p) => p.tag === "path").map((p) => p.getAttribute("d")!),
				placed: parseFloat(s.style.top ?? "") + BLOCK_TOP === vbTop,
			};
		});
}

const pathOf = (s: InkStroke, dy: number): string => inkSvgLayers([shiftedStroke(s, dy)], "#ffffff", { penPerStroke: true }).pen[0]!.d;

/** Run the export over `layout` and return the block's drawn strips. */
function exported(layout: Layout): Array<{ d: string[]; placed: boolean }> {
	const { root, block } = note(layout);
	attachEmbedInk(root as unknown as HTMLElement, "a.md", ink);
	exportCalls();
	return drawnStrips(block);
}

/** The stroke above the page end where it stood, the one below GAP lower: two strips. */
const cutAtPageEnd = (): Array<{ d: string[]; placed: boolean }> => [
	{ d: [pathOf(ink[0]!, 0)], placed: true },
	{ d: [pathOf(ink[1]!, GAP)], placed: true },
];
/** No cut: one strip, both strokes where they stood. */
const oneStrip = (): Array<{ d: string[]; placed: boolean }> => [{ d: [pathOf(ink[0]!, 0), pathOf(ink[1]!, 0)], placed: true }];

/** A list: its first item the long one, then items whose gaps are not one line height. */
const LIST_STEPS = [26, 25, 27, 24, 26, 25, 27, 24, 26, 25, 27, 24, 26, 25];
const list = (firstItem: number): number[] => lineTops(firstItem + LIST_STEPS.length, [...Array<number>(firstItem - 1).fill(LINE), ...LIST_STEPS]);

const WRAPS = [
	["the print font wraps the block into a row fewer", SCREEN_ROWS - 1],
	["the print font wraps the block into a row more", SCREEN_ROWS + 1],
] as const;

describe("a print font unlike the screen's, a page end in the block", () => {
	it("premise: a GAP shift changes the path", () => {
		expect(pathOf(ink[1]!, GAP)).not.toBe(pathOf(ink[1]!, 0));
	});

	it.each(WRAPS)("%s: the stroke below the page end prints GAP lower, the one above where it stood", (_name, rows) => {
		expect(exported({ screen: lineTops(SCREEN_ROWS), print: lineTops(rows), pageEnd: true })).toEqual(cutAtPageEnd());
	});

	it("a list whose first item wraps into a row fewer, the page end between items: the stroke below it prints GAP lower", () => {
		expect(exported({ screen: list(6), print: list(5), pageEnd: true })).toEqual(cutAtPageEnd());
	});

	it("a list whose first item wraps into a row more, the page end between items: the stroke below it prints GAP lower", () => {
		expect(exported({ screen: list(6), print: list(7), pageEnd: true })).toEqual(cutAtPageEnd());
	});

	it("the page end above the block's first line, a row fewer: every stroke prints GAP lower, with its lines", () => {
		expect(exported({ screen: lineTops(SCREEN_ROWS), print: lineTops(SCREEN_ROWS - 1), pageEnd: false, pushed: true })).toEqual([
			{ d: [pathOf(ink[0]!, GAP), pathOf(ink[1]!, GAP)], placed: true },
		]);
	});
});

describe("a print font unlike the screen's, no page end in the block", () => {
	it.each(WRAPS)("%s: no cut, one strip, both strokes where they stood", (_name, rows) => {
		expect(exported({ screen: lineTops(SCREEN_ROWS), print: lineTops(rows), pageEnd: false })).toEqual(oneStrip());
	});

	it("a list whose first item wraps into a row fewer: no cut, one strip", () => {
		expect(exported({ screen: list(6), print: list(5), pageEnd: false })).toEqual(oneStrip());
	});
});

describe("a print font unlike the screen's, lines that do not read in order: one strip, as before", () => {
	it("a row above its line (rows out of text order), a page end: no cut, one strip", () => {
		expect(exported({ screen: lineTops(SCREEN_ROWS), print: lineTops(SCREEN_ROWS - 2), pageEnd: true, backRow: true })).toEqual(oneStrip());
	});

	it("lines nearer at print than at the screen call (another line height), a page end: no cut, one strip", () => {
		expect(exported({ screen: lineTops(SCREEN_ROWS), print: lineTops(SCREEN_ROWS - 1, Array<number>(SCREEN_ROWS).fill(LINE - 2)), pageEnd: true })).toEqual(oneStrip());
	});
});

describe("a note with no ink, a print font unlike the screen's", () => {
	it.each(WRAPS)("%s, a page end: no strip in any block", (_name, rows) => {
		ink = [];
		const { root, blocks } = note({ screen: lineTops(SCREEN_ROWS), print: lineTops(rows), pageEnd: true });
		attachEmbedInk(root as unknown as HTMLElement, "a.md", ink);
		exportCalls();
		expect(blocks.flatMap((b) => strips(b))).toEqual([]);
	});
});
