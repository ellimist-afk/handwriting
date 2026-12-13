/**
 * A block that holds a kept run's room, laid out taller at print, a block below: each stroke of the block's own text the
 * print moved is drawn once, where the print placed it. The rig is EmbedInkPrintGrownBlockOnce.test.ts's, its column
 * given room boxes as EmbedInkPrintLeadRoom.test.ts's.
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
	// As EmbedInkPrintLeadRoom.test.ts's column, a block is its rows plus, once a room box follows its text, the text's bottom margin and the box.
	const boxes = (b: FEl): FEl[] => b.children.filter((c) => c.classList.contains(ROOM));
	const boxH = (b: FEl): number => boxes(b).reduce((s, c) => s + (parseFloat(c.getAttribute("height") ?? "") || 0), 0);
	const height = (k: number): number => (doc.printMedia ? spans[k]!.printRows : spans[k]!.screenRows) * LINE + (boxes(blocks[k]!).length > 0 ? para(ps[k]!, "bottom") + boxH(blocks[k]!) : 0);
	const outBottom = (k: number): number => (boxes(blocks[k]!).length > 0 ? own(blocks[k]!, "margin-bottom") : Math.max(own(blocks[k]!, "margin-bottom"), para(ps[k]!, "bottom")));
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

/** The layer's ink, top to foot in its frame, px. */
function layerSpan(root: FEl): [number, number] {
	const layer = root.querySelector(":scope > svg.handwriting-embed-ink");
	expect(layer, "premise: the layer is there").not.toBeNull();
	const [, y, , h] = viewBoxOf(layer!);
	return [y!, y! + h!];
}

/** Every strip or room box that draws a path, as [top, foot) of the layer's frame, with its block. */
function drawnSpans(blocks: readonly FEl[]): Array<{ block: number; from: number; to: number }> {
	const out: Array<{ block: number; from: number; to: number }> = [];
	blocks.forEach((b, k) => {
		for (const el of b.children) {
			const cls = el.getAttribute("class") ?? "";
			if (cls !== STRIP && !cls.includes(ROOM)) continue;
			if (!hasPath(el)) continue;
			const [, y, , h] = viewBoxOf(el);
			out.push({ block: k, from: y!, to: y! + h! });
		}
	});
	return out.sort((a, b) => a.from - b.from);
}

/** How much of [from, to) no drawn span covers, px. */
function uncovered(span: [number, number], drawn: ReadonlyArray<{ from: number; to: number }>): number {
	let at = span[0], gap = 0;
	for (const d of drawn) {
		if (d.from > at) gap += Math.min(d.from, span[1]) - at;
		at = Math.max(at, d.to);
		if (at >= span[1]) break;
	}
	if (at < span[1]) gap += span[1] - at;
	return Math.max(0, gap);
}

/** Each strip or room box path at x: its block, kind, viewBox rows, the rows it shows, and where it prints under its block's top. */
function holders(blocks: readonly FEl[], spans: readonly Span[], x: number): Array<{ block: number; kind: string; vy: number; vh: number; from: number; to: number; printsAt: number }> {
	const out: Array<{ block: number; kind: string; vy: number; vh: number; from: number; to: number; printsAt: number }> = [];
	blocks.forEach((b, k) => {
		for (const el of b.children) {
			const cls = el.getAttribute("class") ?? "";
			const kind = cls === STRIP ? "strip" : cls.includes(ROOM) ? "room" : "";
			if (kind === "" || !hasPath(el)) continue;
			const [, vy, , vh] = viewBoxOf(el);
			for (const p of el.children.flatMap((ch) => (ch.tag === "path" ? [ch] : ch.children.filter((g) => g.tag === "path")))) {
				const xs: number[] = [], ys: number[] = [];
				for (const m of (p.getAttribute("d") ?? "").matchAll(/[ML] (-?\d*\.?\d+(?:e-?\d+)?) (-?\d*\.?\d+(?:e-?\d+)?)/g)) {
					xs.push(Number(m[1]));
					ys.push(Number(m[2]));
				}
				if (Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - x) >= 5) continue;
				const top = Math.min(...ys), foot = Math.max(...ys);
				const from = Math.max(top, vy!), to = Math.min(foot, vy! + vh!);
				if (!(to - from > 0.01)) continue;
				// A strip is placed at its style top; a room box sits in flow under the block's text, whose bottom margin the fold set to 0.
				const boxTop = kind === "strip" ? parseFloat(el.style.top ?? "") : spans[k]!.printRows * LINE;
				out.push({ block: k, kind, vy: vy!, vh: vh!, from, to, printsAt: boxTop + (from - vy!) });
			}
		}
	});
	return out;
}

/** The screen call, then the print-media call, as Chromium makes them for one export. */
function exportOf(note: readonly string[], spans: readonly Span[], strokes: InkStroke[]) {
	ink = strokes;
	const c = column(note, spans);
	doc.printMedia = false;
	attachEmbedInk(c.root as unknown as HTMLElement, "a.md", ink);
	doc.fire("beforeprint");
	const screen = layerSpan(c.root);
	const rooms = c.blocks.map((b) => b.children.filter((ch) => ch.classList.contains(ROOM)).map((ch) => ch.getAttribute("height")).join(",") || "-");
	doc.printMedia = true;
	doc.fire("beforeprint");
	const print = layerSpan(c.root);
	const drawn = drawnSpans(c.blocks);
	return { c, screen, print, drawn, rooms };
}

// Block 1 is a paragraph of three source lines (2-4): 3 rows at the screen call, 6 at print. Its last line's stroke is at x 120.
const ALPHA: Span = { start: 0, end: 0, screenRows: 1, printRows: 1 };
const GROWN: Span = { start: 2, end: 4, screenRows: 3, printRows: 6 };
const SAME: Span = { start: 2, end: 4, screenRows: 3, printRows: 3 };

describe("a block that holds a kept run's room, laid out taller at print, ink on its added rows, a block below", () => {
	// Lines 5-7 a run of three blank lines, inked on line 6 (x 160), so block 1 holds the run's room. Gamma at line 8 (x 200).
	const NOTE3 = ["alpha", "", "b one", "b two", "b three", "", "", "", "gamma"];
	const GAMMA3: Span = { start: 8, end: 8, screenRows: 1, printRows: 1 };
	const ink3 = (): InkStroke[] => [onLine(NOTE3, 0, 0, 40), onLine(NOTE3, 4, 40 + 2 * LINE, 120), onLine(NOTE3, 6, 6 * LINE, 160), onLine(NOTE3, 8, 8 * LINE, 200)];

	it("P0 control: the same note, no growth at print", () => {
		const { c, rooms } = exportOf(NOTE3, [ALPHA, SAME, GAMMA3], ink3());
		const last = holders(c.blocks, [ALPHA, SAME, GAMMA3], 120);
		expect.soft(rooms[1], "premise: block 1 holds the run's room").not.toBe("-");
		expect.soft(last.reduce((s, h) => s + h.to - h.from, 0), "P0: the last line's stroke drawn once, whole").toBeCloseTo(8, 0);
		expect.soft(last.map((h) => Math.round(h.printsAt)), "P0: it prints on its line, 2 rows under block 1's top").toEqual([2 * LINE + 4]);
	});

	it("P1: block 1 grows from 3 rows to 6; its last line's stroke prints on that line, once", () => {
		const { c, print, drawn, rooms } = exportOf(NOTE3, [ALPHA, GROWN, GAMMA3], ink3());
		const last = holders(c.blocks, [ALPHA, GROWN, GAMMA3], 120);
		expect.soft(rooms[1], "premise: block 1 holds the run's room").not.toBe("-");
		expect.soft(last.reduce((s, h) => s + h.to - h.from, 0), "P1: the last line's stroke drawn once, whole").toBeCloseTo(8, 0);
		expect.soft(last.map((h) => Math.round(h.printsAt)), "P1: it prints on its line at print, 96 px under block 1's top, +4").toEqual([96 + 4]);
		expect.soft(uncovered(print, drawn), "P1: every px of the layer's ink is drawn by a strip or a room box").toBeLessThan(0.5);
	});

	it("P4: block 1 grows from 3 rows to 10, past its room's foot; its last line's stroke is drawn somewhere", () => {
		const TALLER: Span = { start: 2, end: 4, screenRows: 3, printRows: 10 };
		const { c, print, rooms } = exportOf(NOTE3, [ALPHA, TALLER, GAMMA3], ink3());
		const last = holders(c.blocks, [ALPHA, TALLER, GAMMA3], 120);
		expect.soft(rooms[1], "premise: block 1 holds the run's room").not.toBe("-");
		expect.soft(print[1], "premise: the print placed the last line's stroke past the room's foot (gamma's held top 184)").toBeGreaterThan(184);
		expect.soft(last.reduce((s, h) => s + h.to - h.from, 0), "P4: the last line's stroke drawn once, whole").toBeCloseTo(8, 0);
		expect.soft(last.map((h) => Math.round(h.printsAt)), "P4: it prints on its line at print, 160 px under block 1's top, +4").toEqual([160 + 4]);
	});
});
