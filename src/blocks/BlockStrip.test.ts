import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import type { InkStroke } from "../ink/Stroke";
import { parsePage, serializePage, type PageData } from "../model/PageData";
import { blockLayout } from "./BlockEmbed";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";
import { BLOCK_EMPTY_ROWS, blockPageWithStrokes } from "./BlockGrow";
import { blockAt } from "./BlockHits";
import { bindBlockPermission, setBlockSaves } from "./BlockInkSession";
import { measureBlockSize } from "./BlockInsert";
import { newBlockPage, type BlockSize } from "./BlockMake";

const ROW = 24;
const TEXT = 700;
const MARGIN = 300;
const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;
const GOLD = (1 + Math.sqrt(5)) / 2;
const STRIP = GOLD * ROW;

const across = (label: string, x0: number, x1: number, y = 20): InkStroke => strokeFrom(label, [{ x: x0, y }, { x: x1, y: y + 10 }]);
const rightOf = (s: InkStroke): number => s.bbox.x + s.bbox.width;
const made = (): PageData => newBlockPage(BLOCK_1, { width: TEXT, rowPx: ROW });
const madeBefore = (): PageData => ({ ...made(), blockBox: { width: TEXT, height: 3 * ROW } });
const strokesOf = (p: PageData): unknown => (JSON.parse(serializePage(p)) as { strokes: unknown }).strokes;
function sized(margin: number): BlockSize {
	vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0px", paddingRight: "0px", fontSize: "16px", lineHeight: `${ROW}px` }));
	try {
		const cm = {
			contentDOM: { clientWidth: TEXT, clientLeft: 0, getBoundingClientRect: () => ({ left: 40 + margin, width: TEXT }) },
			scrollDOM: { clientLeft: 0, scrollLeft: 0, getBoundingClientRect: () => ({ left: 40 }) },
			defaultLineHeight: ROW,
		} as unknown as EditorView;
		return measureBlockSize(cm, null);
	} finally {
		vi.unstubAllGlobals();
	}
}

describe("a handwriting block's left strip (box, make and draw)", () => {
	const rows: Array<[string, () => void]> = [
		...[0, 112, 262, 588].map((m): [string, () => void] => [`one size, margin ${m}: box left = text left - 1.618 x rowPx, within 1 css px`, () => {
			const size = sized(m);
			expect(size, "the make reads no margin").toEqual({ width: TEXT, rowPx: ROW });
			const box = newBlockPage(BLOCK_1, size).blockBox!;
			expect(Math.abs(box.strip! - GOLD * ROW), "the strip is 1.618 rows").toBeLessThan(1);
			expect(box.width, "the made width is the strip plus the text width").toBeCloseTo(STRIP + TEXT, 6);
			expect(box.madeWidth, "made as it is: no separate made width").toBeUndefined();
			if (m < STRIP) return;
			const layout = blockLayout(box, TEXT, ROW, 1, { room: 1000, margin: m, infinite: false })!;
			expect(Math.abs(layout.left - GOLD * ROW), "the box's left edge on screen, text left - 1.618 x rowPx").toBeLessThan(1);
			expect(layout.cam.zoom).toBe(1);
			expect(layout.cssWidth, "the outline: the strip and the full text width").toBeCloseTo(STRIP + TEXT, 6);
		}]),
		["row height: 30 px rows give a 48.5 px strip", () => {
			const box = newBlockPage(BLOCK_1, { width: TEXT, rowPx: 30 }).blockBox!;
			expect(box.strip).toBeCloseTo(48.54, 2);
			expect(box.width).toBeCloseTo(48.54 + TEXT, 2);
		}],
		["the strip is set when you make the block: it is saved, and a wider window later keeps the same strip", () => {
			const page = made();
			const read = parsePage(serializePage(page), BLOCK_1).data;
			expect(read.blockBox!.strip).toBeCloseTo(STRIP, 2);
			const wide = blockLayout(read.blockBox!, TEXT, ROW, 1, { room: 1200, margin: 600, infinite: false })!;
			expect(wide.left, "the same strip, not a share of the new margin").toBeCloseTo(read.blockBox!.strip!, 6);
		}],
		["you can start writing in the strip: the ink stays its size and the text does not move", () => {
			const page = made();
			const s = across("strip", 10, 80);
			const pane = { room: 1000, margin: MARGIN, infinite: false };
			const before = blockLayout(page.blockBox!, TEXT, ROW, 1, pane)!;
			const box = blockPageWithStrokes(page, [s], ROW, before.cap).blockBox!;
			const after = blockLayout(box, TEXT, ROW, 1, pane)!;
			expect(box.width, "ink in the strip widens nothing").toBe(page.blockBox!.width);
			expect(after.cam.zoom, "the same size").toBe(before.cam.zoom);
			expect(after.left, "the strip where it was").toBe(before.left);
			expect(after.cssHeight, "the height is the height rule's alone").toBe(box.height);
		}],
		["a narrower window later scales the whole block, strip included, by one factor; nothing is hidden", () => {
			const box = made().blockBox!;
			const layout = blockLayout(box, TEXT, ROW, 1, { room: TEXT, margin: 20, infinite: false })!;
			const z = (20 + TEXT) / box.width;
			expect(layout.cam.zoom).toBeCloseTo(z, 9);
			expect(layout.left, "the block starts at the pane's edge").toBeCloseTo(20, 6);
			expect(layout.cssWidth, "and ends at its right edge").toBeCloseTo(20 + TEXT, 6);
			expect(box.width * layout.cam.zoom, "the whole box is in the frame").toBeLessThanOrEqual(layout.cssWidth + 1e-6);
		}],
		["a short margin, 0 (a phone): zoom = room / box, above 0; the whole block fits the pane, no ink hidden", () => {
			const box = made().blockBox!;
			const layout = blockLayout(box, 350, ROW, 1, { room: 350, margin: 0, infinite: false })!;
			expect(layout.cam.zoom).toBeGreaterThan(0);
			expect(layout.cam.zoom).toBeCloseTo(350 / box.width, 9);
			expect(layout.left, "the block starts at the pane's edge").toBe(0);
			expect(layout.cssWidth, "and ends at its right edge").toBeCloseTo(350, 6);
			expect(box.width * layout.cam.zoom, "the whole box, strip included, is in the frame").toBeLessThanOrEqual(layout.cssWidth + 1e-6);
		}],
		["a short margin, less than strip x zoom: the frame starts at the pane's edge, the ink draws right by the shortfall, the saved bytes stay", () => {
			const s = across("strip", 10, 80);
			const saved = blockPageWithStrokes(made(), [s], ROW, STRIP + 1000);
			const layout = blockLayout(saved.blockBox!, TEXT, ROW, 1, { room: 1000, margin: 20, infinite: false })!;
			expect(layout.cam.zoom, "room for the whole block: its own size").toBe(1);
			expect(layout.left, "the frame starts at the pane's edge").toBeCloseTo(20, 6);
			expect(saved.blockBox!.strip! * layout.cam.zoom - layout.left, "the ink draws right of the text edge by the shortfall").toBeCloseTo(STRIP - 20, 6);
			expect(layout.cssWidth, "nothing hidden").toBeCloseTo(saved.blockBox!.width, 6);
			expect(serializePage(blockPageWithStrokes(saved, [s], ROW, layout.cap)), "this screen changes nothing saved").toBe(serializePage(saved));
		}],
		["a margin at least the strip: the same zoom and frame as a wide margin", () => {
			const widened = { width: STRIP + 900, height: 3 * ROW, madeWidth: STRIP + TEXT, strip: STRIP };
			const cases: Array<[NonNullable<PageData["blockBox"]>, number, number]> = [
				[made().blockBox!, MARGIN, 1000],
				[made().blockBox!, STRIP, TEXT],
				[widened, MARGIN, TEXT],
				[widened, STRIP, TEXT],
				[widened, 600, 800],
			];
			for (const [box, margin, room] of cases) {
				const layout = blockLayout(box, TEXT, ROW, 1, { room, margin, infinite: false })!;
				const wide = Math.min(1, margin / STRIP, room / (box.width - STRIP));
				expect(layout.cam.zoom, `margin ${margin}, room ${room}`).toBeCloseTo(wide, 9);
				expect(layout.left, `the whole scaled strip shows: margin ${margin}, room ${room}`).toBeCloseTo(STRIP * wide, 9);
			}
		}],
		["a dev block made before the strip: no strip field, reads 0, opens with the same bytes and the same frame", () => {
			const old = madeBefore();
			const text = serializePage(old);
			expect(serializePage(parsePage(text, BLOCK_1).data), "the same bytes").toBe(text);
			const withMargin = blockLayout(old.blockBox!, TEXT, ROW, 1, { room: 1000, margin: MARGIN, infinite: false })!;
			const without = blockLayout(old.blockBox!, TEXT, ROW, 1)!;
			expect(withMargin.left, "it never gains a strip").toBe(0);
			expect([withMargin.cssWidth, withMargin.cssHeight, withMargin.cam.zoom]).toEqual([without.cssWidth, without.cssHeight, without.cam.zoom]);
		}],
		["right side: ink past the right side widens from the box's origin; the made width includes the strip", () => {
			const page = made();
			const layout = blockLayout(page.blockBox!, TEXT, ROW, 1, { room: 1000, margin: MARGIN, infinite: false })!;
			expect(layout.cap, "the pane's right edge, from the strip's left edge").toBeCloseTo(STRIP + 1000, 1);
			const s = across("wide", 700, 900);
			const box = blockPageWithStrokes(page, [s], ROW, layout.cap).blockBox!;
			expect(box.width).toBeCloseTo(rightOf(s) + BLOCK_EMPTY_ROWS * ROW, 6);
			expect(box.madeWidth).toBeCloseTo(STRIP + TEXT, 6);
			expect(box.strip, "the strip stays").toBeCloseTo(STRIP, 6);
			const far = across("far", 700, 2000);
			expect(blockPageWithStrokes(page, [far], ROW, layout.cap).blockBox!.width, "capped at the pane edge").toBeCloseTo(layout.cap, 6);
		}],
		["bar: the saved ink's bytes are unchanged by the strip and its fit", () => {
			const s = across("strip", 10, 80);
			const page = { ...made(), strokes: [s] };
			expect(strokesOf(blockPageWithStrokes(page, [s], ROW, 1000))).toEqual(strokesOf(page));
		}],
	];
	it.each(rows)("%s", (_name, run) => {
		run();
	});
});

interface FakeEl {
	style: Record<string, string>;
	children: FakeEl[];
	clientWidth: number;
	width: number;
	height: number;
	isConnected: boolean;
	createEl(tag: string): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	getContext(): null;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

const addedOf = (e: { style: { width?: string } }): number => parseFloat(/calc\(100% \+ ([0-9.e+-]+)px\)/.exec(e.style.width ?? "")?.[1] ?? "0") || 0;

describe("a block's strip on screen", () => {
	const TEXT_LEFT = 300;
	let measures: Array<{ read: () => unknown; write: (m: unknown) => void }>;
	let made2: Array<{ widget: BlockInkWidget; wrap: FakeEl }>;
	function el(): FakeEl {
		const e: FakeEl = {
			style: {},
			children: [],
			clientWidth: 0,
			width: 0,
			height: 0,
			isConnected: true,
			createEl() {
				const c = el();
				e.children.push(c);
				return c;
			},
			setCssStyles(styles) {
				Object.assign(e.style, styles);
			},
			getContext: () => null,
			getBoundingClientRect: () => {
				const shift = -(parseFloat(e.style.left ?? "0") || 0);
				const h = parseFloat(e.style.height ?? "0") || 0;
				const w = TEXT + addedOf(e);
				return { left: TEXT_LEFT - shift, top: 0, right: TEXT_LEFT - shift + w, bottom: h, width: w, height: h };
			},
		};
		return e;
	}
	const scroller = { clientLeft: 0, clientWidth: 1300, scrollLeft: 0, getBoundingClientRect: () => ({ left: 0, top: 0, right: 1300, bottom: 800, width: 1300, height: 800 }) };
	const view = { requestMeasure: (m: { read: () => unknown; write: (m: unknown) => void }) => void measures.push(m), scrollDOM: scroller } as unknown as EditorView;
	const host = { rowPx: () => ROW, guideColor: () => "#999", infiniteCanvas: () => false } as unknown as BlockEmbedHost;
	const flush = (): void => {
		for (const m of measures.splice(0)) m.write(m.read());
	};
	function drawn(page: PageData): FakeEl {
		const widget = new BlockInkWidget(BLOCK_1, "s1", page, host);
		const wrap = widget.toDOM(view) as unknown as FakeEl;
		made2.push({ widget, wrap });
		Object.defineProperty(wrap, "clientWidth", { get: () => TEXT + addedOf(wrap) });
		flush();
		return wrap;
	}

	beforeEach(() => {
		measures = [];
		made2 = [];
		vi.stubGlobal("createDiv", () => el());
		vi.stubGlobal("window", { devicePixelRatio: 1 });
		vi.stubGlobal("ResizeObserver", class { observe(){} unobserve(){} disconnect(){} });
		setBlockSaves({ schedule: () => {} });
		bindBlockPermission(() => true);
	});

	afterEach(() => {
		for (const { widget, wrap } of made2) widget.destroy(wrap as unknown as HTMLElement);
		setBlockSaves(null);
		vi.unstubAllGlobals();
	});

	const screenRows: Array<[string, () => void]> = [
		["every block has this strip from the start: the DOM starts the strip left of the text, and a measure again reads the same", () => {
			const page = made();
			const wrap = drawn(page);
			expect(parseFloat(wrap.style.left ?? "0")).toBeCloseTo(-STRIP, 6);
			const r = wrap.getBoundingClientRect();
			expect(r.left, "the DOM starts at the strip's left edge").toBeCloseTo(TEXT_LEFT - STRIP, 6);
			expect(r.right, "and covers the frame: Obsidian paints a block only inside its DOM").toBeCloseTo(TEXT_LEFT + TEXT, 6);
			wrap.children.forEach((c) => expect(parseFloat(c.style.width ?? "0")).toBeCloseTo(STRIP + TEXT, 6));
			const wet = blockAt(view, TEXT_LEFT, 10)!.pen!.wet() as unknown as FakeEl;
			expect(wrap.getBoundingClientRect().right, "while a contact is down: the wet line, out to the pane's right edge").toBeCloseTo(TEXT_LEFT - STRIP + parseFloat(wet.style.width ?? "0"), 6);
			expect(parseFloat(wet.style.width ?? "0"), "premise: the wet line reaches the pane's right edge").toBeCloseTo(1300 - TEXT_LEFT + STRIP, 6);
			blockAt(view, TEXT_LEFT, 10)!.pen!.dry!();
			expect(wrap.getBoundingClientRect().right, "the contact over: the frame again").toBeCloseTo(TEXT_LEFT + TEXT, 6);
			expect(parseFloat(wrap.style.left ?? "0"), "the strip stays shown throughout").toBeCloseTo(-STRIP, 6);
			made2[0]!.widget.updateDOM(wrap as unknown as HTMLElement, view);
			flush();
			expect(parseFloat(wrap.style.left ?? "0"), "no drift on a measure again").toBeCloseTo(-STRIP, 6);
			wrap.children.slice(0, 3).forEach((c) => expect(parseFloat(c.style.width ?? "0"), "the frame on a measure again: the strip is not read as text").toBeCloseTo(STRIP + TEXT, 6));
		}],
		["you can start writing in the strip: a pen-down in the strip is in the block; one left of it is on the note", () => {
			drawn(made());
			expect(blockAt(view, TEXT_LEFT - STRIP + 5, 10)?.pageId, "in the strip").toBe(BLOCK_1);
			expect(blockAt(view, TEXT_LEFT - STRIP - 5, 10), "left of the strip: note ink").toBeNull();
		}],
		["a dev block made before the strip draws as before: its DOM is not shifted", () => {
			const wrap = drawn(madeBefore());
			expect(wrap.style.left ?? "").toBe("");
			expect(wrap.getBoundingClientRect().left).toBe(TEXT_LEFT);
			wrap.children.forEach((c) => expect(c.style.width, "the frame as before: the text width").toBe(`${TEXT}px`));
		}],
		["the strip moves the DOM by its relative left, never its margin: Obsidian holds every editor child's margin at 0", () => {
			const wrap = drawn(made());
			expect(wrap.style.marginLeft ?? "", "a margin Obsidian's !important rule takes away").toBe("");
			expect(wrap.style.position).toBe("relative");
			expect(parseFloat(wrap.style.left ?? "0")).toBeCloseTo(-STRIP, 6);
		}],
	];
	it.each(screenRows)("%s", (_name, run) => {
		run();
	});
});
