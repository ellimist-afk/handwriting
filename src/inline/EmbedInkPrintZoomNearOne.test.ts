import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachEmbedInk, disarmPrintSwaps, initEmbedInkColumnWidth, initEmbedInkRefresh, teardownEmbedInk } from "./EmbedInk";
import { shiftedStroke } from "./LineAnchor";
import { inkSvgLayers } from "../ink/SvgExport";
import type { InkStroke } from "../ink/Stroke";

// A desktop PDF export of a note whose screen call ran under a zoom within 1 px of the block's own height, above or
// below 100%. The zoom is modelled on the block's own box and rows only, about the block's top; the print runs at 1.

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
/** A paragraph 100 px tall, then the long block: 20 lines of 24 px, 480 px in layout. */
const BLOCK_TOP = 100;
const LINES = 20;
const LINE = 24;
const BLOCK_H = LINES * LINE;
/** With a page end, it falls between line 14 and line 15 (0-based): from line 15 down the block prints GAP lower. */
const CUT_LINE = 15;
const GAP = 40;
const STRIP_CLS = "handwriting-embed-ink-strip";

function rect(top: number, height = LINE): Rect {
	return { left: 0, top, width: 100, height, bottom: top + height };
}

let doc: FDoc;
let ink: InkStroke[];
/** The zoom the screen call runs under; the print runs at 1. */
let zoom = 1;
/** One stroke on line 17 (408 to 432 from the block's top), below where a page end falls. */
const LOW = (): InkStroke => tall("low", BLOCK_TOP + 410, BLOCK_TOP + 428);
/** One stroke on line 2 (48 to 72 from the block's top), above every row a zoom near 100% reads off its line. */
const HIGH = (): InkStroke => tall("high", BLOCK_TOP + 50, BLOCK_TOP + 68);

beforeEach(() => {
	doc = new FDoc();
	zoom = 1;
	ink = [LOW()];
	initEmbedInkRefresh(() => ink);
	initEmbedInkColumnWidth(() => 700);
});
afterEach(() => {
	disarmPrintSwaps();
	teardownEmbedInk();
});

/** A paragraph, then the long block, with or without a page end in it. On screen the block's box and rows are drawn `zoom` times their layout size about its top. */
function longNote(pageEnd: boolean): { root: FEl; blocks: FEl[]; block: FEl } {
	const root = new FEl("div", doc);
	root.attrs.set("class", "markdown-preview-view markdown-rendered");
	root.offsetParent = {};
	root.offsetWidth = 816;
	const tops = [0, BLOCK_TOP];
	const heights = [100, BLOCK_H];
	const blocks = tops.map((top, i) => {
		const b = root.appendChild(new FEl("div", doc));
		b.offsetParent = root;
		b.offsetLeft = 32;
		const h = (): number => heights[i]! + (i === 1 && pageEnd && doc.printMedia ? GAP : 0);
		const drawn = (): number => (doc.printMedia ? h() : h() * zoom);
		Object.defineProperty(b, "offsetTop", { get: () => FIRST_TOP + top });
		Object.defineProperty(b, "offsetHeight", { get: h });
		b.getBoundingClientRect = () => ({ left: 0, top: FIRST_TOP + top, width: 700, height: drawn(), bottom: FIRST_TOP + top + drawn() });
		return b;
	});
	const block = blocks[1]!;
	const at = FIRST_TOP + BLOCK_TOP;
	const text: FText = {
		nodeType: 3,
		rects: (print) =>
			Array.from({ length: LINES }, (_, k) => (print ? rect(at + k * LINE + (pageEnd && k >= CUT_LINE ? GAP : 0)) : rect(at + k * LINE * zoom, LINE * zoom))),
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

const ZOOMS = [
	["no zoom", 1],
	["zoom 105%", 1.05],
	["zoom 100.19%, 0.91 px drawn over the block's 480 px", 1.0019],
	["zoom 99.8%, 0.96 px drawn under the block's 480 px", 0.998],
] as const;

describe("a page end in a long block, the screen call under a zoom near 100%", () => {
	it.each(ZOOMS)("%s: the stroke below the page end prints GAP lower, with its line", (_name, z) => {
		zoom = z;
		const { root, block } = longNote(true);
		attachEmbedInk(root as unknown as HTMLElement, "a.md", ink);
		exportCalls();
		expect(pathOf(ink[0]!, GAP), "premise: a GAP shift changes the path").not.toBe(pathOf(ink[0]!, 0));
		expect(drawnStrips(block)).toEqual([{ d: [pathOf(ink[0]!, GAP)], placed: true }]);
	});
});

describe("a long block with no page end, the screen call under a zoom near 100%", () => {
	it.each(ZOOMS)("%s: no cut, one strip, both strokes on their lines", (_name, z) => {
		zoom = z;
		ink = [HIGH(), LOW()];
		const { root, block } = longNote(false);
		attachEmbedInk(root as unknown as HTMLElement, "a.md", ink);
		exportCalls();
		expect(pathOf(ink[1]!, 1), "premise: a 1 px shift changes the path").not.toBe(pathOf(ink[1]!, 0));
		expect(drawnStrips(block)).toEqual([{ d: [pathOf(ink[0]!, 0), pathOf(ink[1]!, 0)], placed: true }]);
	});
});

describe("a note with no ink, the screen call under a zoom near 100%", () => {
	it.each(ZOOMS)("%s: no strip in any block", (_name, z) => {
		zoom = z;
		ink = [];
		const { root, blocks } = longNote(true);
		attachEmbedInk(root as unknown as HTMLElement, "a.md", ink);
		exportCalls();
		const children = blocks.map((b) => b.children.map((c) => `${c.tag}.${c.attrs.get("class") ?? ""}`));
		console.log(`[no-ink zoom ${z}] block children: ${JSON.stringify(children)}; block styles: ${JSON.stringify(blocks.map((b) => ({ ...b.style })))}`);
		expect(blocks.flatMap((b) => strips(b))).toEqual([]);
	});
});
