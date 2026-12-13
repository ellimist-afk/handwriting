/**
 * A desktop PDF export where the print lays a block out taller than the screen call did and another block follows it:
 * every stroke is drawn once, whole, where the print placed it, by the strips and room boxes together.
 * The rig is EmbedInkPrintGrownBlock.test.ts's.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachEmbedInk, disarmPrintSwaps, initEmbedInkColumnWidth, initEmbedInkRefresh, teardownEmbedInk } from "./EmbedInk";
import { recordLines } from "./EmbedInkMeasure";
import { aboveOf, lineKey, newAboveRun } from "./LineAnchor";
import type { InkStroke } from "../ink/Stroke";

const LINE = 24;
const FIRST_TOP = 100;
const ROOM = "handwriting-embed-ink-room";
const STRIP = "handwriting-embed-ink-strip";

type Css = Record<string, string | undefined> & { getPropertyValue(p: string): string; setProperty(p: string, v: string): void; removeProperty(p: string): void };
const camel = (p: string): string => p.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());

class FEl {
	readonly attrs = new Map<string, string>();
	readonly children: FEl[] = [];
	private styleText: string | null = null;
	private readonly props: Record<string, string> = {};
	readonly style: Css = new Proxy(this.props, {
		get: (t, k) => {
			if (k === "getPropertyValue") return (p: string) => t[camel(p)] ?? "";
			if (k === "getPropertyPriority") return () => "";
			if (k === "setProperty") return (p: string, v: string) => this.put(camel(p), v);
			if (k === "removeProperty") return (p: string) => this.put(camel(p), "");
			return typeof k === "string" ? t[k] : undefined;
		},
		set: (_t, k, v: unknown) => {
			if (typeof k === "string") this.put(k, v === undefined || v === null ? "" : String(v));
			return true;
		},
	}) as unknown as Css;
	parentElement: FEl | null = null;
	isConnected = true;
	offsetParent: unknown = null;
	offsetTop = 0;
	offsetLeft = 0;
	offsetHeight = 24;
	offsetWidth = 0;
	constructor(readonly tag: string, readonly ownerDocument: FDoc) {}
	private put(k: string, v: string): void {
		if (v === "") delete this.props[k];
		else this.props[k] = v;
		const keys = Object.keys(this.props);
		this.styleText = keys.length > 0 ? keys.map((p) => `${p}: ${this.props[p]};`).join(" ") : this.styleText === null ? null : "";
	}
	get tagName(): string {
		return this.tag.toUpperCase();
	}
	get firstChild(): FEl | null {
		return this.children[0] ?? null;
	}
	get firstElementChild(): FEl | null {
		return this.children[0] ?? null;
	}
	get lastElementChild(): FEl | null {
		return this.children[this.children.length - 1] ?? null;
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
		return k === "style" ? this.styleText : this.attrs.get(k) ?? null;
	}
	removeAttribute(k: string): void {
		if (k !== "style") {
			this.attrs.delete(k);
			return;
		}
		for (const p of Object.keys(this.props)) delete this.props[p];
		this.styleText = null;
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
		for (const [k, v] of Object.entries(s)) this.style[k] = v;
	}
	getBoundingClientRect() {
		const room = this.classList.contains(ROOM);
		return { left: 0, top: 0, width: 300, height: room ? parseFloat(this.attrs.get("height") ?? "") || 0 : 300 };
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

class FDoc {
	readonly listeners = new Map<string, Array<() => void>>();
	readonly documentElement = { clientHeight: 0 };
	printMedia = false;
	computed: Record<string, unknown> = {
		position: "relative",
		paddingLeft: "32px",
		paddingRight: "32px",
		boxSizing: "border-box",
		lineHeight: `${LINE}px`,
		getPropertyValue: (p: string) => (p.startsWith("margin") ? "0px" : ""),
	};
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
	fire(type: string): void {
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
	}
}

let doc: FDoc;
let ink: InkStroke[];

beforeEach(() => {
	doc = new FDoc();
	ink = [];
	initEmbedInkRefresh(() => ink);
	initEmbedInkColumnWidth(() => 700);
});
afterEach(() => {
	disarmPrintSwaps();
	teardownEmbedInk();
});

/** One block: its source lines, and how many 24 px rows it lays out on at the screen call and at print. */
interface Span {
	start: number;
	end: number;
	screenRows: number;
	printRows: number;
}

/** Blocks stacked as a browser stacks them, the 16 px paragraph margins between two blocks collapsed. */
function column(note: readonly string[], spans: readonly Span[]): { root: FEl; blocks: FEl[] } {
	const root = new FEl("div", doc);
	root.attrs.set("class", "markdown-preview-view markdown-rendered");
	root.offsetParent = {};
	root.offsetWidth = 816;
	const blocks: FEl[] = [], ps: FEl[] = [];
	const own = (el: FEl, p: string): number => parseFloat(el.style.getPropertyValue(p)) || 0;
	const para = (p: FEl, side: "top" | "bottom"): number => {
		const v = p.style.getPropertyValue(`margin-${side}`);
		return v === "" ? 16 : parseFloat(v) || 0;
	};
	const height = (k: number): number => (doc.printMedia ? spans[k]!.printRows : spans[k]!.screenRows) * LINE;
	const outBottom = (k: number): number => Math.max(own(blocks[k]!, "margin-bottom"), para(ps[k]!, "bottom"));
	const inTop = (k: number): number => Math.max(own(blocks[k]!, "margin-top"), para(ps[k]!, "top"));
	const tops = (): number[] => {
		const out: number[] = [];
		for (let k = 0; k < blocks.length; k++) out.push(k === 0 ? FIRST_TOP + inTop(0) - 16 : out[k - 1]! + height(k - 1) + Math.max(outBottom(k - 1), inTop(k)));
		return out;
	};
	spans.forEach((s, k) => {
		const block = root.appendChild(new FEl("div", doc));
		block.offsetParent = root;
		block.offsetLeft = 32;
		Object.defineProperty(block, "offsetTop", { get: () => tops()[k]! });
		Object.defineProperty(block, "offsetHeight", { get: () => height(k) });
		block.getBoundingClientRect = () => {
			const top = tops()[k]!, tall = height(k);
			return { left: 0, top, width: 700, height: tall, bottom: top + tall } as ReturnType<FEl["getBoundingClientRect"]>;
		};
		// A block of several source lines holds a div, not a p: its rows are not read (rowsOf null), so its lines take an
		// even share of its height, as a paragraph whose source lines join without hard breaks does (rowTopIn null).
		const p = block.appendChild(new FEl(s.end > s.start ? "div" : "p", doc));
		blocks.push(block);
		ps.push(p);
		recordLines(root as unknown as HTMLElement, block as unknown as HTMLElement, {
			section: () => ({ text: note.join("\n"), lineStart: s.start, lineEnd: s.end }),
			cached: () => null,
		});
	});
	return { root, blocks };
}

/** A stroke anchored on 0-based line i of `lines`, whose top is `top` at the screen call, drawn 4 px under it, `tall` px down at `x`. */
function onLine(lines: readonly string[], i: number, top: number, x: number, tall = 8): InkStroke {
	const y = top + 4;
	const above = aboveOf(newAboveRun(), i + 1, (k) => lineKey(lines[k - 1]!));
	return {
		id: `k${i}x${x}`,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x, y, pressure: 0.5, t: 0 },
			{ x, y: y + tall, pressure: 0.5, t: 8 },
		],
		bbox: { x, y, width: 2, height: tall },
		createdAt: 0,
		lineAnchor: { line: i + 1, top, y, key: lineKey(lines[i]!), width: 700, fontPx: 16, above },
	} as InkStroke;
}

const viewBoxOf = (el: FEl): number[] => (el.getAttribute("viewBox") ?? "").split(" ").map(Number);
const hasPath = (el: FEl): boolean => el.children.some((ch) => ch.tag === "path" || ch.children.some((g) => g.tag === "path"));

/** Each path a strip or room box shows: its x and y middles, and the rows [from, to) of the layer's frame it shows. */
function shown(blocks: readonly FEl[]): Array<{ x: number; y: number; from: number; to: number }> {
	const out: Array<{ x: number; y: number; from: number; to: number }> = [];
	for (const b of blocks) {
		for (const el of b.children) {
			const cls = el.getAttribute("class") ?? "";
			if ((cls !== STRIP && !cls.includes(ROOM)) || !hasPath(el)) continue;
			const [, vy, , vh] = viewBoxOf(el);
			for (const p of el.children.flatMap((ch) => (ch.tag === "path" ? [ch] : ch.children.filter((g) => g.tag === "path")))) {
				const xs: number[] = [], ys: number[] = [];
				for (const m of (p.getAttribute("d") ?? "").matchAll(/[ML] (-?\d*\.?\d+(?:e-?\d+)?) (-?\d*\.?\d+(?:e-?\d+)?)/g)) {
					xs.push(Number(m[1]));
					ys.push(Number(m[2]));
				}
				const top = Math.min(...ys), foot = Math.max(...ys);
				const from = Math.max(top, vy!), to = Math.min(foot, vy! + vh!);
				if (to - from > 0.01) out.push({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (top + foot) / 2, from, to });
			}
		}
	}
	return out;
}

const NOTE = ["alpha", "", "b one", "b two", "b three", "", "gamma"];
const ALPHA: Span = { start: 0, end: 0, screenRows: 1, printRows: 1 };
const GROWN: Span = { start: 2, end: 4, screenRows: 3, printRows: 6 };
const GAMMA: Span = { start: 6, end: 6, screenRows: 1, printRows: 1 };

/** A stroke as the print should place it: its x, and its top and foot in the layer's frame. */
interface Want {
	name: string;
	x: number;
	top: number;
	foot: number;
}

/** Export once (the screen call, then the print-media call), then check every wanted stroke is shown once, whole, at its place. */
function expectEachOnce(spans: readonly Span[], wants: readonly Want[]): void {
	const c = column(NOTE, spans);
	doc.printMedia = false;
	attachEmbedInk(c.root as unknown as HTMLElement, "a.md", ink);
	doc.fire("beforeprint");
	doc.printMedia = true;
	doc.fire("beforeprint");
	const got = shown(c.blocks);
	console.log(`spans=${spans.length} shown ${JSON.stringify(got.map((g) => ({ x: Math.round(g.x), y: Math.round(g.y), from: Math.round(g.from), to: Math.round(g.to) })))}`);
	for (const w of wants) {
		const pieces = got.filter((g) => Math.abs(g.x - w.x) < 5);
		for (const p of pieces) expect(p.y, `${w.name}: drawn where the print placed it`).toBeCloseTo((w.top + w.foot) / 2, 0);
		const covered = pieces.reduce((sum, p) => sum + Math.max(0, Math.min(p.to, w.foot) - Math.max(p.from, w.top)), 0);
		expect(covered, `${w.name}: drawn once, whole`).toBeCloseTo(w.foot - w.top, 0);
	}
}

// At the screen call the blocks' tops are 0, 40 and 128; at print the paragraph's three lines take 48 px each, not 24.
const ON_ALPHA: Want = { name: "the stroke on alpha", x: 40, top: 4, foot: 12 };
const ON_MIDDLE: Want = { name: "the stroke on the paragraph's middle line", x: 80, top: 92, foot: 100 };
const ON_LAST: Want = { name: "the stroke on the paragraph's last line", x: 120, top: 140, foot: 148 };
const ON_GAMMA: Want = { name: "the stroke on gamma", x: 160, top: 132, foot: 140 };
const TALL: Want = { name: "a tall stroke from alpha down past the paragraph", x: 200, top: 4, foot: 134 };

describe("a print font that lays a block out taller: each stroke is drawn once, where the print placed it", () => {
	it("with a block below, ink on the block's added rows, on its middle line and on the block below", () => {
		ink = [onLine(NOTE, 0, 0, 40), onLine(NOTE, 3, 40 + LINE, 80), onLine(NOTE, 4, 40 + 2 * LINE, 120), onLine(NOTE, 6, 128, 160)];
		expectEachOnce([ALPHA, GROWN, GAMMA], [ON_ALPHA, ON_MIDDLE, ON_LAST, ON_GAMMA]);
	});

	it("with a block below, a tall stroke from the block above crossing the next block's top keeps one piece per block", () => {
		ink = [onLine(NOTE, 0, 0, 200, 130), onLine(NOTE, 4, 40 + 2 * LINE, 120), onLine(NOTE, 6, 128, 160)];
		expectEachOnce([ALPHA, GROWN, GAMMA], [TALL, ON_LAST, ON_GAMMA]);
	});

	it("with no block below, as before", () => {
		ink = [onLine(NOTE, 0, 0, 40), onLine(NOTE, 3, 40 + LINE, 80), onLine(NOTE, 4, 40 + 2 * LINE, 120), onLine(NOTE, 0, 0, 200, 130)];
		expectEachOnce([ALPHA, GROWN], [ON_ALPHA, ON_MIDDLE, ON_LAST, TALL]);
	});
});
