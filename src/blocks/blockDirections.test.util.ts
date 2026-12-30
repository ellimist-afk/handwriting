import type { EditorView } from "@codemirror/view";
import { vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import type { PenSample } from "../input/PointerRouter";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import type { BlockLayout } from "./BlockEmbed";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";
import { blockHitFor } from "./BlockHits";
import { bindBlockPermission, forgetBlockPage, setBlockSaves } from "./BlockInkSession";

export type Box = NonNullable<PageData["blockBox"]>;

export const ROW = 15;
export const STRIP = ((1 + Math.sqrt(5)) / 2) * ROW;
export const BLOCK = "11111111-2222-3333-4444-555555555555.block1";
export const STEPS = 3;
export const BAR = 12;
export const LAYER = { left: 13, top: 7 };

export const note = { rtl: false, own: false, paneLeft: 0, margin: 0, column: 0, pane: 0, zoom: 1, hidden: false };

type Style = Record<string, string | undefined>;
export interface FakeEl {
	style: Style;
	children: FakeEl[];
	width: number;
	height: number;
	isConnected: boolean;
	classList: { toggle(name: string, on: boolean): void };
	readonly clientWidth: number;
	createEl(): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	getContext(): null;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

const snap = (v: number): number => Math.floor(v * 64) / 64;
const px = (v: string | undefined): number => parseFloat(v ?? "0") || 0;
function length(v: string, whole: number): number {
	const sum = /^calc\((.*)\)$/.exec(v)?.[1];
	if (sum === undefined) return v.endsWith("%") ? (px(v) * whole) / 100 : px(v);
	let total = 0, sign = 1, deep = 0, term: string[] = [];
	for (const part of [...sum.split(" "), "+"]) {
		if (deep === 0 && (part === "+" || part === "-")) {
			total += sign * length(term.join(" "), whole);
			sign = part === "-" ? -1 : 1;
			term = [];
		} else {
			deep += part.split("(").length - part.split(")").length;
			term.push(part);
		}
	}
	return total;
}
export const onScreen = (v: number): number => note.paneLeft + ((note.rtl ? BAR : 0) + v) * note.zoom;

const NOWHERE = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };

function laidOut(e: FakeEl): number {
	if (note.hidden) return 0;
	const w = e.style.width ?? "";
	const wider = /^calc\(100% \+ ([0-9.e+-]+)px\)$/.exec(w);
	if (wider) return snap(note.column + px(wider[1]));
	return snap(w.endsWith("px") ? px(w) : note.column);
}

function startOf(e: FakeEl): number {
	const { left, right, "--handwriting-block-start": begin, "--handwriting-block-end": end } = e.style;
	const moved = (note.rtl ? right : !left) ? -snap(px(right)) : snap(px(left));
	const [from, whole] = begin === undefined ? [note.margin, note.column] : [0, note.pane];
	const beside = (v: string | undefined): number => snap(length(v ?? "0", whole));
	return from + (note.rtl ? whole - beside(end) - laidOut(e) : beside(begin)) + moved;
}

function el(log?: string[]): FakeEl {
	const kept: Style = {};
	const style = new Proxy(kept, {
		get: (_t, name) =>
			name === "setProperty" ? (key: string, value: string) => void ((kept[key] = value), log?.push(`${key}: ${value}`))
			: name === "removeProperty" ? (key: string) => void (delete kept[key], log?.push(`no ${key}`))
			: kept[String(name)],
		set: (_t, name, value: string) => {
			kept[String(name)] = value;
			log?.push(`${String(name)}: ${value}`);
			return true;
		},
	});
	const e: FakeEl = {
		style,
		children: [],
		width: 0,
		height: 0,
		isConnected: true,
		classList: { toggle: (name, on) => void log?.push(`${on ? "is" : "is not"} ${name}`) },
		get clientWidth() {
			return Math.round(startOf(e) + laidOut(e)) - Math.round(startOf(e));
		},
		createEl() {
			const c = el();
			e.children.push(c);
			return c;
		},
		setCssStyles: (styles) => void Object.assign(e.style, styles),
		getContext: () => null,
		getBoundingClientRect: () => {
			if (note.hidden) return NOWHERE;
			const left = onScreen(startOf(e)), width = laidOut(e) * note.zoom, height = px(e.style.height) * note.zoom;
			return { left, top: 0, right: left + width, bottom: height, width, height };
		},
	};
	return e;
}

const line = {
	classList: { contains: (name: string) => name === "cm-line" },
	children: [],
	get offsetWidth() { return Math.round(note.column); },
	getBoundingClientRect: () => ({ left: onScreen(note.margin), width: note.column * note.zoom }),
};
const content = {
	children: [line],
	clientLeft: 0,
	get offsetWidth() { return note.hidden ? 0 : note.pane; },
	get clientWidth() { return note.hidden ? 0 : note.pane; },
	getBoundingClientRect: () => ({ left: onScreen(0), width: note.pane * note.zoom }),
	closest: () => null,
};
const scroller = {
	get clientLeft() { return note.rtl ? BAR : 0; },
	get clientWidth() { return note.hidden ? 0 : note.pane; },
	querySelector: () => null,
	getBoundingClientRect: () => {
		if (note.hidden) return NOWHERE;
		const width = (note.pane + BAR) * note.zoom, height = 800 * note.zoom;
		return { left: note.paneLeft, top: 0, right: note.paneLeft + width, bottom: height, width, height };
	},
	clientHeight: 800,
	scrollHeight: Number.NaN,
	scrollTop: 0,
	scrollLeft: 0,
};

const measures: Array<{ read: () => unknown; write: (m: unknown) => void }> = [];
export const view = {
	requestMeasure: (m: { read?: () => unknown; write?: (x: unknown) => void }) => void (m.write && (measures.push(m as never), byItself++)),
	scrollDOM: scroller,
	get contentDOM() { return note.own ? content : undefined; },
} as unknown as EditorView;

let resized: () => void = () => {};
const made: Array<{ widget: BlockInkWidget; wrap: FakeEl }> = [];
let file: string | null = null;
let styled = 0;
let byItself = 0;

export function openBrowser(): void {
	Object.assign(note, { rtl: false, own: false, paneLeft: 0, margin: 0, column: 0, pane: 0, zoom: 1, hidden: false });
	measures.length = 0;
	file = null;
	vi.stubGlobal("createDiv", () => el(newest));
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px" }));
	vi.stubGlobal("window", {
		devicePixelRatio: 2,
		getComputedStyle: (e: FakeEl) => (styled++, { width: note.hidden ? e.style.width : `${Number(laidOut(e).toPrecision(6))}px` }),
	});
	vi.stubGlobal("ResizeObserver", class {
		constructor(run: () => void) {
			resized = () => {
				const asked = byItself;
				run();
				byItself = asked;
			};
		}
		observe(): void {}
		unobserve(): void {}
		disconnect(): void {}
	});
	vi.stubGlobal("MutationObserver", class {
		observe(): void {}
		disconnect(): void {}
	});
	setBlockSaves({ schedule: (_pageId, page) => void (file = serializePage(page)) });
	bindBlockPermission(() => true);
}

export function closeBrowser(): void {
	leaveNote();
	setBlockSaves(null);
	vi.unstubAllGlobals();
}

export function leaveNote(): void {
	for (const { widget, wrap } of made.splice(0)) widget.destroy(wrap as unknown as HTMLElement);
	measures.length = 0;
	file = null;
	forgetBlockPage(BLOCK);
}

export const inFile = (): PageData => parsePage(file!, BLOCK).data;

let newest: string[] = [];

export interface Drawn {
	wrap: FakeEl;
	log: string[];
	edges: number[];
	layout(): BlockLayout;
	start(): number;
	wide(): number;
	settle(most?: number): number;
	again(most?: number): number;
	styled(): number;
	asked(): number;
}

export function drawBlock(box: Box, { infinite = false, strokes = [] as InkStroke[] } = {}): Drawn & { steps: number } {
	const page = { ...emptyPage(BLOCK), surface: "block", blockBox: box, strokes } as PageData;
	const host = { rowPx: () => ROW, guideColor: () => "#999999", infiniteCanvas: () => infinite } as unknown as BlockEmbedHost;
	const widget = new BlockInkWidget(BLOCK, "s1", page, host);
	const log: string[] = (newest = []), edges: number[] = [], asked = styled;
	measures.length = 0;
	const wrap = widget.toDOM(view) as unknown as FakeEl;
	made.push({ widget, wrap });
	const settle = (most = 20): number => {
		let steps = 0;
		while (measures.length > 0 && steps < most) {
			const was = laidOut(wrap);
			const pass = measures.splice(0).map(({ read, write }) => ({ write, got: read() }));
			for (const { write, got } of pass) write(got);
			steps++;
			edges.push(startOf(wrap));
			if (laidOut(wrap) !== was) resized();
		}
		return steps;
	};
	const drawn: Drawn = {
		wrap,
		log,
		edges,
		layout: () => blockHitFor(view, BLOCK)!.layout()!,
		start: () => startOf(wrap),
		wide: () => laidOut(wrap),
		settle,
		again: (most) => {
			resized();
			return settle(most);
		},
		styled: () => styled - asked,
		asked: () => {
			const since = byItself;
			byItself = 0;
			return since;
		},
	};
	return { ...drawn, steps: settle() };
}

export function sizeSeen(): void {
	resized();
}

export function upright(id: string, x: number): InkStroke {
	const points = [6, 14, 22, 30].map((y, i) => ({ x, y, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#222222", width: 2, points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

export const sampleAt = (x: number, y: number, i: number): PenSample =>
	({ x: x - LAYER.left, y: y - LAYER.top, pressure: 0.5, timestamp: i * 8, tiltX: 0, tiltY: 0 });
