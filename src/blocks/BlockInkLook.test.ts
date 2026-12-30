import { createHash } from "node:crypto";
import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../PluginOnload";
import { HandwritingPlugin } from "../main";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { drawCommitted } from "../ink/StrokeRenderer";
import { setInkShaping } from "../ink/InkShape";
import { resetInkTheme, setInkReadableOnScreen } from "../ink/InkTheme";
import { backingScale } from "../inline/ZoomScale";
import { committedFloorFor, repaintAllInkOverlays } from "../inline/InkOverlayRegistry";
import { remeasureBlocks } from "./BlockHits";
import { blockLayout } from "./BlockEmbed";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";

const NOTE_ID = "7b7b7b7b-2222-3333-4444-555555555555";
const BLOCK = `${NOTE_ID}.block1`;
const TEXT_WIDTH = 800;
const ROW = 20;

function stroke(id: string, color: string, width: number, y = 60): InkStroke {
	const points = Array.from({ length: 30 }, (_, i) => ({ x: 20 + i * 10, y: y + 4 * Math.sin(i / 4), pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color, width, points, bbox: computeBBox(points, width * 2), createdAt: 0, pressureProfile: "exp7", pressureSensitivity: "on", gen: 1 } as InkStroke;
}

function blockPage(strokes: InkStroke[]): PageData {
	const page = emptyPage(BLOCK);
	page.surface = "block";
	page.blockBox = { width: 600, height: 120 };
	page.strokes = strokes;
	return page;
}

function recorder(log: string[]): CanvasRenderingContext2D {
	const target: Record<string, unknown> = {};
	return new Proxy(target, {
		get(t, key) {
			if (key === "getTransform") return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
			if (key in t) return t[key as string];
			return (...args: unknown[]) => {
				log.push(`${String(key)}(${args.map((a) => (typeof a === "number" ? a.toFixed(3) : String(a))).join(",")})`);
			};
		},
		set(t, key, value) {
			t[key as string] = value;
			log.push(`${String(key)}=${String(value)}`);
			return true;
		},
	}) as unknown as CanvasRenderingContext2D;
}

interface FakeEl {
	className: string;
	style: Record<string, string>;
	children: FakeEl[];
	clientWidth: number;
	width: number;
	height: number;
	isConnected: boolean;
	log: string[];
	createEl(tag: string): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	getContext(): CanvasRenderingContext2D;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

let zoom = 1;

function el(className = ""): FakeEl {
	const log: string[] = [];
	const ctx = recorder(log);
	const e: FakeEl = {
		className,
		style: {},
		children: [],
		clientWidth: 0,
		width: 0,
		height: 0,
		isConnected: true,
		log,
		createEl() {
			const c = el();
			e.children.push(c);
			return c;
		},
		setCssStyles(styles) {
			Object.assign(e.style, styles);
		},
		getContext: () => ctx,
		getBoundingClientRect: () => ({ left: 0, top: 0, right: e.clientWidth * zoom, bottom: 240 * zoom, width: e.clientWidth * zoom, height: 240 * zoom }),
	};
	return e;
}

const measures: { read: () => unknown; write: (m: unknown) => void }[] = [];
const view = { requestMeasure: (m: { read?: () => unknown; write?: (x: unknown) => void }) => void (m.write && measures.push(m as never)) } as unknown as EditorView;
const host = { rowPx: () => ROW, guideColor: () => "#999999" } as unknown as BlockEmbedHost;

function runMeasures(): void {
	for (let i = 0; i < 5 && measures.length > 0; i++) for (const m of measures.splice(0)) m.write(m.read());
}

function drawnBlock(page: PageData): { wrap: FakeEl; guides: FakeEl; highlight: FakeEl; pen: FakeEl } {
	const wrap = new BlockInkWidget(BLOCK, "stamp-1", page, host).toDOM(view) as unknown as FakeEl;
	wrap.clientWidth = TEXT_WIDTH;
	runMeasures();
	const [guides, highlight, pen] = wrap.children as [FakeEl, FakeEl, FakeEl];
	return { wrap, guides, highlight, pen };
}

const afterTransform = (log: readonly string[]): string[] => log.slice(log.findIndex((l) => l.startsWith("setTransform(")) + 1);

function notePaint(strokes: readonly InkStroke[], backing: number, dpr: number): string[] {
	const layout = blockLayout({ width: 600, height: 120 }, TEXT_WIDTH, ROW)!;
	const log: string[] = [];
	drawCommitted(recorder(log), layout.cam, strokes, layout.cssWidth, layout.cssHeight, true, "pen", false, committedFloorFor(backing, dpr));
	return log;
}

const sha = (x: unknown): string => createHash("sha256").update(new TextEncoder().encode(JSON.stringify(x))).digest("hex");

beforeEach(() => {
	measures.length = 0;
	zoom = 1;
	resetInkTheme();
	setInkShaping(true);
	vi.stubGlobal("createDiv", (o?: { cls?: string }) => el(o?.cls));
	vi.stubGlobal("window", { devicePixelRatio: 1 });
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe(): void {}
			unobserve(): void {}
			disconnect(): void {}
		}
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	resetInkTheme();
	setInkShaping(true);
});

describe("block ink under a note zoom", () => {
	it("control (green): note ink at 200 percent backs at twice the device ratio", () => {
		expect(backingScale(1, 2)).toBe(2);
		expect(backingScale(2, 2)).toBe(4);
	});

	it("block ink at 200 percent backs at twice the device ratio, as note ink does, so the zoom does not stretch it", () => {
		zoom = 2;
		const page = emptyPage(BLOCK);
		page.surface = "block";
		page.blockBox = { width: 600, height: 120 };
		const { pen } = drawnBlock(page);
		expect(pen.style.width, "premise: drawn at the text width").toBe("800px");
		expect(pen.width, "pen canvas pixels for 800 css px shown at 200 percent").toBe(Math.round(800 * backingScale(1, 2)));
	});

	it("at zoom 2 the block's canvases are twice the pixels of their css size, at device ratio 1 and 2", () => {
		for (const dpr of [1, 2]) {
			vi.stubGlobal("window", { devicePixelRatio: dpr });
			zoom = 2;
			const { guides, highlight, pen } = drawnBlock(blockPage([stroke("a", "#000000", 2)]));
			expect(pen.style.width, "premise: drawn at the text width").toBe(`${TEXT_WIDTH}px`);
			for (const c of [guides, highlight, pen]) {
				expect(c.width, `canvas px for ${TEXT_WIDTH} css px shown at 200 percent, device ratio ${dpr}`).toBe(TEXT_WIDTH * 2 * dpr);
				expect(c.height, "the height too").toBe(120 * 2 * dpr);
			}
			expect(pen.log.find((l) => l.startsWith("setTransform(")), "the paint is scaled to the backing").toBe(`setTransform(${(2 * dpr).toFixed(3)},0.000,0.000,${(2 * dpr).toFixed(3)},0.000,0.000)`);
		}
	});

	it("at zoom 0.5 a thin stroke keeps the floor note ink keeps there: the same paint as the note's at that backing", () => {
		zoom = 0.5;
		const thin = [stroke("t", "#000000", 0.5)];
		const floored = notePaint(thin, 0.5, 1);
		expect(floored, "premise: the floor moves this stroke at half zoom").not.toEqual(notePaint(thin, 1, 1));
		const { pen } = drawnBlock(blockPage(thin));
		expect(pen.width, "backing at half the css size").toBe(TEXT_WIDTH / 2);
		expect(afterTransform(pen.log)).toEqual(floored);
	});
});

describe("a setting that redraws note ink redraws a block", () => {
	it("an Ink smoothing flip: the editor's blocks measure again and the block draws in the new shape", () => {
		const page = blockPage([stroke("s", "#000000", 2.4)]);
		const { pen } = drawnBlock(page);
		expect(afterTransform(pen.log), "premise: drawn smoothed").toEqual(notePaint(page.strokes, 1, 1));
		pen.log.length = 0;
		setInkShaping(false);
		const raw = notePaint(page.strokes, 1, 1);
		remeasureBlocks(view);
		runMeasures();
		expect(afterTransform(pen.log)).toEqual(raw);
	});

	it("the readable-ink switch: the block's white pen draws in the colour note ink takes on screen", () => {
		const page = blockPage([stroke("w", "#f4f4f2", 2)]);
		const { pen } = drawnBlock(page);
		expect(pen.log, "premise: drawn as stored").toContain("fillStyle=#f4f4f2");
		pen.log.length = 0;
		setInkReadableOnScreen(true);
		const mapped = notePaint(page.strokes, 1, 1);
		expect(mapped, "premise: the switch maps the white pen on a light page").not.toContain("fillStyle=#f4f4f2");
		remeasureBlocks(view);
		runMeasures();
		expect(afterTransform(pen.log)).toEqual(mapped);
	});

	it("the settings road (repaintAllInkOverlays) reaches the blocks of every open editor", () => {
		const disposers: Array<() => void> = [];
		const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
		const listen = () => ({});
		const own: Record<string, unknown> = {
			app: {
				workspace: {
					on: listen,
					onLayoutReady: () => {},
					getActiveViewOfType: () => null,
					getActiveFile: () => null,
					iterateAllLeaves: (cb: (leaf: unknown) => void) => cb({ view: { editor: { cm: view } } }),
				},
				metadataCache: { on: listen },
			},
			settings: { slidesInk: false },
			pdfInk: new Map(),
			unloaded: false,
			registerEvent: () => {},
			register: (fn: () => void) => void disposers.push(fn),
			applyStatusBarVisibility: () => {},
			syncPdfControllers: () => {},
			startSlidesInk: () => {},
			syncRecordingBadge: () => {},
		};
		for (const [k, v] of Object.entries(own)) Object.defineProperty(plugin, k, { value: v, writable: true, configurable: true });
		plugin.onloadWorkspace();
		try {
			const page = blockPage([stroke("r", "#000000", 2.4)]);
			const { pen } = drawnBlock(page);
			pen.log.length = 0;
			setInkShaping(false);
			const raw = notePaint(page.strokes, 1, 1);
			repaintAllInkOverlays();
			runMeasures();
			expect(afterTransform(pen.log)).toEqual(raw);
		} finally {
			for (const d of disposers.splice(0)) d();
		}
	});
});

describe("controls", () => {
	it("the block's page is never written: its bytes are the same after zooms, flips and repaints", () => {
		const page = blockPage([stroke("p", "#f4f4f2", 2), { ...stroke("h", "#ffff00", 8, 90), tool: "highlighter" } as InkStroke]);
		const before = serializePage(page);
		zoom = 2;
		drawnBlock(page);
		zoom = 0.5;
		drawnBlock(page);
		setInkShaping(false);
		setInkReadableOnScreen(true);
		remeasureBlocks(view);
		runMeasures();
		expect(serializePage(page)).toBe(before);
	});

	it("note ink is unchanged: the note's committed paint of a stroke is as at the base", () => {
		expect(sha(notePaint([stroke("n", "#333333", 2.2)], 1, 1))).toBe(NOTE_PAINT_AT_BASE);
		expect(sha(notePaint([stroke("n", "#333333", 0.5)], 0.5, 1))).toBe(NOTE_HALF_AT_BASE);
	});

	it("at zoom 1 and device ratio 1 the block paints byte for byte as at the base", () => {
		const page = blockPage([stroke("p", "#202020", 2), stroke("q", "#c03030", 0.6, 90), { ...stroke("h", "#ffff00", 8, 40), tool: "highlighter" } as InkStroke]);
		const { guides, highlight, pen } = drawnBlock(page);
		const all = [guides, highlight, pen].map((c) => ({ w: c.width, h: c.height, css: [c.style.width, c.style.height], log: c.log }));
		expect(sha(all)).toBe(BLOCK_PAINT_AT_BASE);
	});
});

const NOTE_PAINT_AT_BASE = "f27ff5d1dd8c983a3b2a390fd621d5de92643d693f4607d187f988ffe948a8f5";
const NOTE_HALF_AT_BASE = "9754d2e9f51164b0d21b879af667e3b284816b43b69499bc48eb018e77435b29";
const BLOCK_PAINT_AT_BASE = "7382fa77e17207df93ac3b94ac746f26cacdba1f63a83edf1fe6a30b037dd04a";
