/**
 * A PDF of a note that opens with inked blank lines (audit 3, diffs 7 and 19).
 *
 * Diff 7: the opening run's room moves the first block down by L. A phone or tablet export cuts the ink into one strip per
 * block from tops measured from the first block, while its ink is placed with the first block L down: every strip printed
 * L low. Diff 19: the last line of a kept run above a taller block took that block's line height, not the run's.
 * The rig is the print container of EmbedPrintFit.test.ts's kept-run cells: blocks of one 24 px paragraph whose margins
 * collapse as a browser's do.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachEmbedInk, disarmPrintSwaps, initEmbedInkColumnWidth, initEmbedInkRefresh, MIN_HEIGHT_ATTR, teardownEmbedInk } from "./EmbedInk";
import { printVectorFor } from "./EmbedInkPrint";
import { leadRoomOf, recordLines } from "./EmbedInkMeasure";
import { lineTopIn, splitLines, type BlockLines, type LineSpans } from "./EmbedInkLines";
import { aboveOf, lineKey, newAboveRun } from "./LineAnchor";
import type { InkStroke } from "../ink/Stroke";

const LINE = 24;
const FIRST_TOP = 100;
const ROOM = "handwriting-embed-ink-room";
const STRIP = "handwriting-embed-ink-strip";

type Css = Record<string, string | undefined> & { getPropertyValue(p: string): string; setProperty(p: string, v: string): void; removeProperty(p: string): void };
const camel = (p: string): string => p.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());

/** An element whose style answers in camelCase and kebab-case alike; its style attribute absent until set, "" once emptied. */
class FEl {
	readonly attrs = new Map<string, string>();
	readonly children: FEl[] = [];
	private styleText: string | null = null;
	private readonly props: Record<string, string> = {};
	readonly style: Css = new Proxy(this.props, {
		get: (t, k) => {
			if (k === "getPropertyValue") return (p: string) => t[camel(p)] ?? "";
			// No priority kept: these cells read values only.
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
	// A room box reads as tall as it is set; anything else 300.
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
		// No margin of the theme's own.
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

/**
 * A print container of blocks, each a div holding one 24 px paragraph, stacked as a browser stacks them: the margins between
 * two blocks collapse (each block's own and its paragraph's 16 px), and a block is its line tall plus, once a room box
 * follows its paragraph, the paragraph's bottom margin and the box.
 */
function column(note: readonly string[], starts: readonly number[]): { root: FEl; blocks: FEl[]; tops: () => number[] } {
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
	const boxes = (b: FEl): FEl[] => b.children.filter((c) => c.classList.contains(ROOM));
	const boxH = (b: FEl): number => boxes(b).reduce((s, c) => s + (parseFloat(c.getAttribute("height") ?? "") || 0), 0);
	const height = (k: number): number => LINE + (boxes(blocks[k]!).length > 0 ? para(ps[k]!, "bottom") + boxH(blocks[k]!) : 0);
	const outBottom = (k: number): number => (boxes(blocks[k]!).length > 0 ? own(blocks[k]!, "margin-bottom") : Math.max(own(blocks[k]!, "margin-bottom"), para(ps[k]!, "bottom")));
	const inTop = (k: number): number => Math.max(own(blocks[k]!, "margin-top"), para(ps[k]!, "top"));
	const tops = (): number[] => {
		const out: number[] = [];
		for (let k = 0; k < blocks.length; k++) out.push(k === 0 ? FIRST_TOP + inTop(0) - 16 : out[k - 1]! + height(k - 1) + Math.max(outBottom(k - 1), inTop(k)));
		return out;
	};
	starts.forEach((start, k) => {
		const block = root.appendChild(new FEl("div", doc));
		block.offsetParent = root;
		block.offsetLeft = 32;
		Object.defineProperty(block, "offsetTop", { get: () => tops()[k]! });
		Object.defineProperty(block, "offsetHeight", { get: () => height(k) });
		block.getBoundingClientRect = () => {
			const top = tops()[k]!, tall = height(k);
			return { left: 0, top, width: 700, height: tall, bottom: top + tall } as ReturnType<FEl["getBoundingClientRect"]>;
		};
		const p = block.appendChild(new FEl("p", doc));
		blocks.push(block);
		ps.push(p);
		recordLines(root as unknown as HTMLElement, block as unknown as HTMLElement, {
			section: () => ({ text: note.join("\n"), lineStart: start, lineEnd: start }),
			cached: () => null,
		});
	});
	return { root, blocks, tops };
}

/** A stroke anchored on 0-based line i of `lines`, drawn from 4 px under that line's top, 8 px down, as the editor takes it. */
function onLine(lines: readonly string[], i: number): InkStroke {
	const top = i * LINE, y = top + 4;
	const above = aboveOf(newAboveRun(), i + 1, (k) => lineKey(lines[k - 1]!));
	return {
		id: `k${i}`,
		tool: "pen",
		color: "#000000",
		width: 2,
		points: [
			{ x: 40, y, pressure: 0.5, t: 0 },
			{ x: 40, y: y + 8, pressure: 0.5, t: 8 },
		],
		bbox: { x: 40, y, width: 2, height: 8 },
		createdAt: 0,
		lineAnchor: { line: i + 1, top, y, key: lineKey(lines[i]!), width: 700, fontPx: 16, above },
	} as InkStroke;
}

/**
 * Lines 0-1 a run of blank lines that opens the note, block 0 ("alpha") at line 2, lines 3-5 a run, block 1 ("beta") at
 * line 6, block 2 ("gamma") at line 8. Ink on line 0 and line 4 keeps both runs; ink on alpha and beta too.
 */
const NOTE = ["", "", "alpha", "", "", "", "beta", "", "gamma"];
const STARTS = [2, 6, 8];
const L = 2 * LINE;
const strokes = (): InkStroke[] => [onLine(NOTE, 0), onLine(NOTE, 2), onLine(NOTE, 4), onLine(NOTE, 6)];

function attached(): ReturnType<typeof column> {
	ink = strokes();
	const c = column(NOTE, STARTS);
	doc.printMedia = false;
	attachEmbedInk(c.root as unknown as HTMLElement, "a.md", ink);
	return c;
}

const viewBoxOf = (el: FEl): number[] => (el.getAttribute("viewBox") ?? "").split(" ").map(Number);

/**
 * Where the ink at `y` (the layer's frame, px; the zoom is 1) prints: the block whose strip or room box draws it, and how far
 * under that block's top. A strip is placed at its style top; a room box sits in flow under its block's paragraph, which
 * the fold leaves one line tall with no margin.
 */
function printedAt(blocks: readonly FEl[], y: number): { block: number; at: number } | null {
	for (let k = 0; k < blocks.length; k++) {
		for (const el of blocks[k]!.children) {
			const strip = el.classList.contains(STRIP), room = el.classList.contains(ROOM);
			if (!strip && !room) continue;
			const [, vy, , vh] = viewBoxOf(el);
			if (!(y >= vy! && y < vy! + vh!)) continue;
			return { block: k, at: (strip ? parseFloat(el.style.top ?? "") : LINE) + (y - vy!) };
		}
	}
	return null;
}

describe("diff 7: a phone or tablet PDF of a note that opens with inked blank lines", () => {
	it("prints every stroke on its own line: the opening run's ink above the first block, the rest on their blocks", () => {
		const c = attached();
		const el = c.root as unknown as HTMLElement;
		expect(leadRoomOf(el, c.blocks[0] as unknown as HTMLElement), "premise: the opening run's room is two lines").toBe(L);
		// As buildMobileExport builds: the old layer released, then the screen call with the cut.
		printVectorFor(el, "a.md", false);
		printVectorFor(el, "a.md", true, true);
		const y = (line: number): number => line * LINE + 4;
		const got = [0, 2, 4, 6].map((line) => printedAt(c.blocks, y(line)));
		expect(got, "line 0 two lines above alpha, alpha's on alpha, line 4 two lines under alpha (its room box), beta's on beta").toEqual([
			{ block: 0, at: 4 - L },
			{ block: 0, at: 4 },
			{ block: 0, at: 2 * LINE + 4 },
			{ block: 1, at: 4 },
		]);
	});
});

describe("diff 19: a drawing across blank lines above a heading", () => {
	/** One block per text line at the given tops, each with its own height and line height. */
	function spansOf(lines: readonly string[], at: ReadonlyArray<{ top: number; lh: number }>, kept: NonNullable<LineSpans["kept"]>): LineSpans {
		const blocks: BlockLines[] = [];
		let k = 0;
		lines.forEach((t, i) => {
			if (t === "") return;
			const { top, lh } = at[k++]!;
			blocks.push({ lineStart: i, lineEnd: i, box: () => ({ top, height: lh }), lineHeight: () => lh });
		});
		return { lines, blocks, skip: [], kept };
	}

	it("keeps the run's last line one body line above the heading, in step with the run's other lines", () => {
		// P on line 0, a kept run on lines 1-3 at 24 px, an H1 on line 4 with a 36 px line height, at T.
		const lines = splitLines(["para", "", "", "", "# Heading"].join("\n"));
		const T = LINE + 3 * LINE;
		const s = spansOf(lines, [{ top: 0, lh: LINE }, { top: T, lh: 36 }], [{ from: 1, to: 3, above: 0, below: 1, lineHeight: LINE }]);
		expect([1, 2, 3].map((i) => lineTopIn(s, i)), "the run's lines a body line apart, the last right above the heading").toEqual([LINE, 2 * LINE, T - LINE]);
		// The same when the run opens the note: counted up from the heading in body lines.
		const open = splitLines(["", "", "# Heading"].join("\n"));
		const o = spansOf(open, [{ top: 2 * LINE, lh: 36 }], [{ from: 0, to: 1, above: -1, below: 0, lineHeight: LINE }]);
		expect([0, 1].map((i) => lineTopIn(o, i)), "an opening run before a heading").toEqual([0, LINE]);
	});
});

/** A short, stable hash of a string (53-bit), for pinning long path data. */
function hash53(s: string): string {
	let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
	for (let i = 0; i < s.length; i++) {
		const ch = s.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** Everything the desktop export writes for the ink: the layer, the min-height, and each block's strips and room boxes. */
function desktopOutput(c: ReturnType<typeof column>): { shape: string[]; paths: string } {
	const shape: string[] = [];
	const paths: string[] = [];
	const svgOf = (el: FEl): string => {
		const d = el.children.flatMap((ch) => (ch.tag === "path" ? [ch] : ch.children)).map((p) => p.getAttribute("d") ?? "");
		paths.push(d.join("|"));
		return `vb=${el.getAttribute("viewBox")} w=${el.getAttribute("width")} h=${el.getAttribute("height")} top=${el.style.top ?? ""} left=${el.style.left ?? ""} pos=${el.style.position ?? ""} paths=${d.length}`;
	};
	const layer = c.root.querySelector(":scope > svg.handwriting-embed-ink");
	shape.push(`layer ${layer ? `${svgOf(layer)} class=${layer.getAttribute("class")}` : "none"}`);
	shape.push(`root min-height=${c.root.style.minHeight ?? ""} attr=${c.root.getAttribute(MIN_HEIGHT_ATTR) ?? ""}`);
	c.blocks.forEach((b, k) => {
		shape.push(`block ${k} mt=${b.style.getPropertyValue("margin-top")} mb=${b.style.getPropertyValue("margin-bottom")} pos=${b.style.position ?? ""} break=${b.style.breakInside ?? ""}`);
		for (const el of b.children) {
			const cls = el.getAttribute("class") ?? "";
			if (cls === STRIP || cls.includes(ROOM)) shape.push(`  ${cls === STRIP ? "strip" : "room"} ${svgOf(el)}`);
		}
	});
	return { shape, paths: hash53(paths.join("\n")) };
}

/** The desktop export of the same note at 5ed213f3 (before this fix), every stroke anchored. */
const DESKTOP_AT_BASE: { shape: string[]; paths: string } = {
	shape: [
		"layer vb=0 -44 42 152 w=42 h=152 top=56px left=0px pos= paths=4 class=handwriting-embed-ink is-stripped",
		"root min-height=208px attr=208px",
		"block 0 mt=64.00px mb=0px pos=relative break=avoid",
		"  room vb=0 24 42 72 w=42 h=72 top= left=-32px pos=relative paths=1",
		"  strip vb=0 -44 42 68 w=42 h=68 top=-44px left=-32px pos= paths=2",
		"block 1 mt=0px mb= pos=relative break=avoid",
		"  strip vb=0 96 42 12 w=42 h=12 top=0px left=-32px pos= paths=1",
		"block 2 mt= mb= pos=relative break=avoid",
	],
	paths: "4cbfd3c0633d8",
};

describe("a desktop export of the same note, every stroke anchored", () => {
	it("comes out as it did before the fix: the same layer, min-height, strips, room box and path data", () => {
		const c = attached();
		// The screen call, then the print-media call, as Chromium makes them for one export.
		doc.printMedia = false;
		doc.fire("beforeprint");
		doc.printMedia = true;
		c.root.offsetWidth = 739;
		doc.fire("beforeprint");
		const out = desktopOutput(c);
		expect(out.shape.some((l) => l.startsWith("  strip")), "premise: the print-media call cut strips").toBe(true);
		expect(out.shape.some((l) => l.startsWith("  room")), "premise: the middle run's room is a box").toBe(true);
		expect(out).toEqual(DESKTOP_AT_BASE);
	});
});
