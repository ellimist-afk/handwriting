import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inkToSvgSliced } from "../ink/SvgExport";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import type { InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { blockLayout } from "./BlockEmbed";
import { BlockInkWidget, takeBlockPress, type BlockEmbedHost } from "./BlockEmbedExtension";
import { BLOCK_EMPTY_ROWS, blockPageWithStrokes, fittedBlockBox } from "./BlockGrow";
import { blockAt, frontierWithBlocks, listBlock, remeasureBlocks } from "./BlockHits";
import { applyBlockInkOp, blockPageRead, blockReadStart, liveBlockPage, bindBlockPermission, setBlockSaves } from "./BlockInkSession";
import { BlockPenContact } from "./BlockPenContact";
import { blockFrame } from "./BlockSvgWriter";

const ROW = 24;
const PAD = BLOCK_EMPTY_ROWS * ROW;
const MADE = 600;
const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const BLOCK_1 = `${NOTE_ID}.block1`;

const across = (label: string, x0: number, x1: number): InkStroke => strokeFrom(label, [{ x: x0, y: 20 }, { x: x1, y: 30 }]);
const rightOf = (s: InkStroke): number => s.bbox.x + s.bbox.width;
const heightFor = (strokes: InkStroke[]): number => fittedBlockBox({ width: 1e6, height: 3 * ROW }, strokes, ROW)!.height;

function block(strokes: InkStroke[], box: { width: number; height: number; madeWidth?: number } = { width: MADE, height: 3 * ROW }): PageData {
	const page = { ...emptyPage(BLOCK_1), surface: "block" } as PageData;
	page.blockBox = { ...box };
	page.strokes = strokes;
	return page;
}

const lift = (page: PageData, strokes: InkStroke[], cap: number): PageData => blockPageWithStrokes(page, strokes, ROW, cap);

function stepThreeLayout(box: { width: number; height: number }, textWidth: number, fontZoom: number) {
	const zoom = box.width * fontZoom > textWidth ? textWidth / box.width : fontZoom;
	const rows = Math.max(3, Math.ceil((box.height * zoom) / ROW - 1e-6));
	return { cssWidth: textWidth, cssHeight: rows * ROW, zoom };
}

describe("a handwriting block widens to the right (fit and draw)", () => {
	const fitRows: Array<[string, () => void]> = [
		["case 1: ink past the right side widens the box to the ink plus three rows; the height and the zoom stay", () => {
			const s = across("wide", 500, 650);
			const page = lift(block([]), [s], 1000);
			expect(page.blockBox).toEqual({ width: rightOf(s) + PAD, height: heightFor([s]), madeWidth: MADE });
			const before = blockLayout({ width: MADE, height: page.blockBox!.height }, MADE, ROW, 1, { room: 1000, infinite: false })!;
			const after = blockLayout(page.blockBox!, MADE, ROW, 1, { room: 1000, infinite: false })!;
			expect(after.cssWidth, "the outline moves out with the box").toBeCloseTo(rightOf(s) + PAD, 6);
			expect(after.cssHeight, "the text below does not move").toBe(before.cssHeight);
			expect(after.cam.zoom, "the ink keeps its size").toBe(before.cam.zoom);
		}],
		["case 1: ink inside the box, short of the three rows, keeps the made width", () => {
			const s = across("in", 100, 300);
			expect(lift(block([]), [s], 1000).blockBox).toEqual({ width: MADE, height: heightFor([s]) });
		}],
		["case 1: with the font zoom up, a widen draws the new part at the zoom the made part has", () => {
			const s = across("wide", 500, 650);
			const page = lift(block([]), [s], 1000);
			const before = blockLayout({ width: MADE, height: page.blockBox!.height }, MADE, ROW, 1.25, { room: 1100, infinite: false })!;
			const after = blockLayout(page.blockBox!, MADE, ROW, 1.25, { room: 1100, infinite: false })!;
			expect(page.blockBox!.width, "premise: the box widened").toBeGreaterThan(MADE);
			expect(after.cam.zoom, "the made part still fits the text, as in step 3").toBeCloseTo(1, 9);
			expect(after.cam.zoom).toBe(before.cam.zoom);
			expect(after.cssHeight).toBe(before.cssHeight);
		}],
		["case 2: ink past the pane edge (Infinite canvas off) widens only to the pane edge; that ink is saved and hidden", () => {
			const s = across("far", 500, 1300);
			const layout = blockLayout(block([]).blockBox!, MADE, ROW, 1, { room: 1000, infinite: false })!;
			expect(layout.cap, "premise: the cap is the pane edge in block units").toBe(1000);
			const page = lift(block([]), [s], layout.cap);
			expect(page.blockBox).toEqual({ width: 1000, height: heightFor([s]), madeWidth: MADE });
			expect(page.strokes, "the ink past the edge is kept").toEqual([s]);
			const drawn = blockLayout(page.blockBox!, MADE, ROW, 1, { room: 1000, infinite: false })!;
			expect(drawn.cssWidth, "the frame stops at the pane edge").toBe(1000);
			expect(drawn.cam.zoom, "the ink keeps its size").toBe(1);
		}],
		["case 2: Infinite canvas on has no cap on the right", () => {
			const s = across("far", 500, 1300);
			const layout = blockLayout(block([]).blockBox!, MADE, ROW, 1, { room: 1000, infinite: true })!;
			expect(layout.cap).toBe(Number.POSITIVE_INFINITY);
			const page = lift(block([]), [s], layout.cap);
			expect(page.blockBox!.width).toBeCloseTo(rightOf(s) + PAD, 6);
			const drawn = blockLayout(page.blockBox!, MADE, ROW, 1, { room: 1000, infinite: true })!;
			expect(drawn.cam.zoom, "past the pane the ink keeps its size: the note scrolls sideways").toBe(1);
			expect(drawn.cssWidth).toBeCloseTo(rightOf(s) + PAD, 6);
		}],
		["case 2 (Infinite canvas on): a widen near the pane edge goes past it and leaves the zoom and the text's y as they were", () => {
			const s = across("edge", 900, 990);
			const pane = { room: 1000, infinite: true };
			const before = blockLayout(block([]).blockBox!, MADE, ROW, 1, pane)!;
			const page = lift(block([]), [s], before.cap);
			expect(page.blockBox!.width, "premise: widened past the pane").toBeGreaterThan(1000);
			const after = blockLayout(page.blockBox!, MADE, ROW, 1, pane)!;
			const same = blockLayout({ width: MADE, height: page.blockBox!.height }, MADE, ROW, 1, pane)!;
			expect(after.cam.zoom, "the ink keeps its size").toBe(before.cam.zoom);
			expect(after.cssHeight, "the text below does not move").toBe(same.cssHeight);
			expect(after.cssWidth, "the frame goes past the pane").toBeGreaterThan(1000);
		}],
		["case 3: a pane narrower than the box scales the whole block by one factor, pane / box", () => {
			const box = { width: 900, height: 5 * ROW, madeWidth: MADE };
			const layout = blockLayout(box, 350, ROW, 1, { room: 350, infinite: false })!;
			expect(layout.cam.zoom).toBeCloseTo(350 / 900, 9);
			expect(layout.cssWidth).toBeCloseTo(350, 6);
			expect(layout.cssHeight).toBe(Math.max(3, Math.ceil((box.height * (350 / 900)) / ROW - 1e-6)) * ROW);
		}],
		["case 3: a refit on a narrow pane keeps a box widened on a wide one: no ink is hidden by a pane change", () => {
			const wide = across("wide", 700, 828);
			const page = block([wide], { width: rightOf(wide) + PAD, height: 3 * ROW, madeWidth: MADE });
			const narrow = blockLayout(page.blockBox!, 350, ROW, 1, { room: 350, infinite: false })!;
			const low = strokeFrom("low", [{ x: 40, y: 60 }, { x: 90, y: 70 }]);
			expect(lift(page, [wide, low], narrow.cap).blockBox!.width).toBeCloseTo(rightOf(wide) + PAD, 6);
			expect(lift(page, [wide, low], 500).blockBox!.width, "a cap under the box never narrows it").toBeCloseTo(rightOf(wide) + PAD, 6);
		}],
		["case 4: erasing the widening ink takes the box back to the made width", () => {
			const keep = across("keep", 50, 200);
			const wide = across("wide", 500, 650);
			const widened = lift(block([]), [keep, wide], 1000);
			expect(widened.blockBox!.width, "premise: widened").toBeGreaterThan(MADE);
			expect(lift(widened, [keep], 1000).blockBox).toEqual({ width: MADE, height: heightFor([keep]) });
		}],
		["case 4: the made width survives a save and a read, so a reload still narrows back", () => {
			const keep = across("keep", 50, 200);
			const wide = across("wide", 500, 650);
			const widened = lift(block([]), [keep, wide], 1000);
			const read = parsePage(serializePage(widened), BLOCK_1).data;
			expect(read.blockBox!.madeWidth, "the made width is saved").toBe(MADE);
			expect(lift(read, [keep], 1000).blockBox!.width).toBe(MADE);
			const unwidened = parsePage(serializePage(block([keep])), BLOCK_1).data;
			expect(unwidened.blockBox, "a box never widened saves no made width").toEqual({ width: MADE, height: 3 * ROW });
		}],
		["case 5: the picture is the box width and all the ink is in it", async () => {
			const s = across("wide", 500, 650);
			const page = lift(block([]), [s], 1000);
			const frame = blockFrame(page)!;
			expect(frame).toEqual({ x: 0, y: 0, width: page.blockBox!.width, height: page.blockBox!.height });
			const svg = await inkToSvgSliced(page.strokes, { pageId: BLOCK_1, stamp: "s" }, async () => true, undefined, undefined, frame);
			expect(/viewBox="([^"]*)"/.exec(svg ?? "")?.[1]).toBe(`0 0 ${frame.width} ${frame.height}`);
			for (const st of page.strokes) expect(rightOf(st)).toBeLessThanOrEqual(frame.width);
		}],
		["case 6: ink past the left side leaves the box at x = 0 and the same width; that ink is saved and hidden", () => {
			const left = across("left", -80, -10);
			const straddle = across("straddle", -80, 30);
			const far = across("far left", -(MADE + 100), -(MADE + 40));
			const page = lift(block([]), [left, straddle, far], 1000);
			expect(page.blockBox).toEqual({ width: MADE, height: heightFor([left, straddle, far]) });
			expect(blockFrame(page)).toMatchObject({ x: 0, width: MADE });
			expect(page.strokes).toEqual([left, straddle, far]);
		}],
		["bar: a fit never touches a stroke: the saved ink's bytes are the same", () => {
			const s = across("wide", 500, 650);
			const base = block([s]);
			const strokesOf = (p: PageData): unknown => (JSON.parse(serializePage(p)) as { strokes: unknown }).strokes;
			const page = lift(base, [s], 1000);
			expect(page.blockBox!.width, "premise: widened").toBeGreaterThan(MADE);
			expect(strokesOf(page)).toEqual(strokesOf(base));
		}],
		["bar: a block that never widened draws exactly as in step 3, whatever the pane", () => {
			for (const [box, text, f, room] of [
				[{ width: 600, height: 72 }, 600, 1, 1000],
				[{ width: 600, height: 72 }, 800, 1, 1200],
				[{ width: 600, height: 120 }, 600, 1.5, 1400],
				[{ width: 600, height: 72 }, 350, 1, 350],
				[{ width: 300, height: 72 }, 600, 2, 900],
			] as const) {
				const now = blockLayout(box, text, ROW, f, { room, infinite: false })!;
				const was = stepThreeLayout(box, text, f);
				expect([now.cssWidth, now.cssHeight, now.cam.zoom], `${box.width} in ${text} at ${f}`).toEqual([was.cssWidth, was.cssHeight, was.zoom]);
			}
		}],
	];
	it.each(fitRows)("%s", async (_name, run) => {
		await run();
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
			const h = parseFloat(e.style.height ?? "0") || 0;
			return { left: 0, top: 0, right: e.clientWidth, bottom: h, width: e.clientWidth, height: h };
		},
	};
	return e;
}

describe("a widened block on screen", () => {
	let measures: Array<{ read: () => unknown; write: (m: unknown) => void }>;
	let writes: string[];
	let made: Array<{ widget: BlockInkWidget; wrap: FakeEl }>;
	let spacerRight: number | null;
	let moved: Array<() => void>;
	let resized: Array<() => void>;
	let scrolledLeft: number;
	let paneWidth: number;
	let paneScale: number;
	let scrolledTop: number;
	let scrollTall: number;
	const scroller = {
		clientLeft: 0,
		get clientWidth() { return paneWidth; },
		querySelector: (sel: string) => sel === ".handwriting-surface-extent" && spacerRight !== null ? { getBoundingClientRect: () => ({ right: spacerRight }) } : null,
		getBoundingClientRect: () => ({ left: 0, top: 0, right: paneWidth * paneScale, bottom: 800, width: paneWidth * paneScale, height: 800 }),
		clientHeight: 800,
		get scrollHeight() { return scrollTall; },
		get scrollTop() { return scrolledTop; },
		set scrollTop(v: number) { writes.push("scrollTop"); scrolledTop = Math.max(0, v); },
		get scrollLeft() { return scrolledLeft; },
		set scrollLeft(_v: number) { writes.push("scrollLeft"); },
	};
	const view = { requestMeasure: (m: { read: () => unknown; write: (m: unknown) => void }) => void measures.push(m), scrollDOM: scroller } as unknown as EditorView;
	const host = { rowPx: () => ROW, guideColor: () => "#999", infiniteCanvas: () => false } as unknown as BlockEmbedHost;
	const flush = (): void => {
		for (const m of measures.splice(0)) m.write(m.read());
	};
	const textWide = (wrap: FakeEl): void => void Object.defineProperty(wrap, "clientWidth", { get: () => MADE + (parseFloat(/calc\(100% \+ ([0-9.e+-]+)px\)/.exec(wrap.style.width ?? "")?.[1] ?? "0") || 0) });
	function drawn(p: PageData): FakeEl {
		const widget = new BlockInkWidget(BLOCK_1, "s1", p, host);
		const wrap = widget.toDOM(view) as unknown as FakeEl;
		made.push({ widget, wrap });
		textWide(wrap);
		flush();
		return wrap;
	}
	const contactAt = (points: Array<[number, number]>): BlockPenContact => {
		const [x0, y0] = points[0]!;
		const hit = blockAt(view, x0, y0)!;
		const pen = { ...hit.pen!, wet: (reach?: number) => { hit.pen!.wet(reach); return null; } };
		const sample = (x: number, y: number, t: number) => ({ x, y, pressure: 0.5, timestamp: t, tiltX: 0, tiltY: 0 });
		const c = BlockPenContact.start({ ...hit, pen }, sample(x0, y0, 0), { clientX: x0, clientY: y0, pointerType: "pen" }, 1, false)!;
		c.move(points.slice(1).map(([x, y], i) => sample(x, y, (i + 1) * 8)));
		return c;
	};
	const right = (wrap: FakeEl): number => wrap.getBoundingClientRect().right;
	const frame = (wrap: FakeEl): number => parseFloat(wrap.children[0]!.style.width ?? "0");
	const camZoom = (): number | undefined => blockAt(view, 10, 10)?.layout()?.cam.zoom;
	function drawnWith(ic: () => boolean, p: PageData, offset?: number): FakeEl {
		const switching = { rowPx: () => ROW, guideColor: () => "#999", infiniteCanvas: () => ic() } as unknown as BlockEmbedHost;
		const widget = new BlockInkWidget(BLOCK_1, "s1", p, switching);
		const wrap = widget.toDOM(view) as unknown as FakeEl;
		made.push({ widget, wrap });
		textWide(wrap);
		if (offset !== undefined) zoomedAt(wrap, offset);
		flush();
		return wrap;
	}
	function zoomedAt(wrap: FakeEl, offset: number): void {
		wrap.getBoundingClientRect = () => {
			const left = (offset - scrolledLeft) * paneScale;
			const w = wrap.clientWidth * paneScale;
			const h = (parseFloat(wrap.style.height ?? "0") || 0) * paneScale;
			return { left, top: 0, right: left + w, bottom: h, width: w, height: h };
		};
	}
	const wetRight = (wrap: FakeEl): number => wrap.getBoundingClientRect().left + parseFloat(wrap.children[3]!.style.width ?? "0") * paneScale;
	const placedAt = (wrap: FakeEl, top: number): void => {
		wrap.getBoundingClientRect = () => {
			const y = (top - scrolledTop) * paneScale;
			const w = wrap.clientWidth * paneScale;
			const h = (parseFloat(wrap.style.height ?? "0") || 0) * paneScale;
			return { left: 0, top: y, right: w, bottom: y + h, width: w, height: h };
		};
	};
	const high = (wrap: FakeEl): number => parseFloat(wrap.style.height ?? "0");
	const tall = (): PageData => block([across("far", 900, 1300)], { width: 1400, height: 9 * ROW, madeWidth: MADE });
	const DROP = 2 * ROW;
	const EDITOR = ["scaleY", "state", "viewport", "viewportLineBlocks", "lineBlockAt", "lineBlockAtHeight", "posAtDOM"] as const;
	const editorWith = (lines: Array<{ from: number; top: number; bottom: number }>, at: (dom: unknown) => number): void => {
		const last = lines[lines.length - 1]!;
		Object.assign(view, {
			scaleY: 1,
			state: { doc: { length: last.from + 10 } },
			viewport: { from: 0, to: last.from + 10 },
			viewportLineBlocks: lines,
			lineBlockAt: (pos: number) => [...lines].reverse().find((l) => l.from <= pos) ?? lines[0]!,
			lineBlockAtHeight: (h: number) => lines.find((l) => h <= l.bottom) ?? last,
			posAtDOM: at,
		});
	};
	const passEnded = (): Promise<void> => Promise.resolve();
	const notAbove = async (top: number): Promise<void> => {
		let ic = true;
		const wrap = drawnWith(() => ic, tall());
		placedAt(wrap, top);
		scrolledTop = 148;
		expect(wrap.getBoundingClientRect().bottom, "premise: the block's bottom is under the pane's middle").toBeGreaterThan(400);
		ic = false;
		remeasureBlocks(view);
		flush();
		await passEnded();
		expect(high(wrap), "premise: rows dropped").toBe(9 * ROW - DROP);
		expect(writes, "the scroll is not written").toEqual([]);
		expect(measures, "and the editor is asked nothing more").toHaveLength(0);
		expect(scrolledTop).toBe(148);
	};

	beforeEach(() => {
		measures = [];
		writes = [];
		made = [];
		spacerRight = null;
		moved = [];
		resized = [];
		scrolledLeft = 0;
		paneWidth = 1000;
		paneScale = 1;
		scrolledTop = 0;
		scrollTall = Number.NaN;
		vi.stubGlobal("createDiv", () => el());
		vi.stubGlobal("window", { devicePixelRatio: 1 });
		vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { resized.push(() => cb()); } observe(){} unobserve(){} disconnect(){} });
		vi.stubGlobal("MutationObserver", class { constructor(cb: () => void) { moved.push(() => cb()); } observe(){} disconnect(){} });
		setBlockSaves({ schedule: () => {} });
		bindBlockPermission(() => true);
	});

	afterEach(() => {
		for (const { widget, wrap } of made) widget.destroy(wrap as unknown as HTMLElement);
		for (const key of EDITOR) delete (view as unknown as Record<string, unknown>)[key];
		setBlockSaves(null);
		vi.unstubAllGlobals();
	});

	const screenRows: Array<[string, () => void | Promise<void>]> = [
		["undo of a wide stroke keeps the wide frame until cancel", () => {
			const wrap = drawn(block([]));
			const op = contactAt([[500, 20], [1300, 22]]).lift();
			if (op?.type !== "add") throw new Error("expected an add");
			const c = contactAt([[100, 20], [200, 22]]);
			expect(applyBlockInkOp({ type: "remove", path: BLOCK_1, pageId: BLOCK_1, strokes: op.strokes, indices: [0] })).toBe(true);
			expect(frame(wrap), "undo while writing").toBe(1000);
			expect(camZoom()).toBe(1);
			c.cancel();
			expect(frame(wrap)).toBe(MADE);
			expect(measures).toHaveLength(0);
		}],
		["a read started before the pen went down brings a wider page, held at 1:1 until cancel", () => {
			const initial = block([], { width: 1000, height: 3 * ROW, madeWidth: MADE });
			const wrap = drawnWith(() => false, initial);
			const read = blockReadStart(BLOCK_1, initial);
			const c = contactAt([[100, 20], [200, 22]]);
			const next = block([across("far", 900, 1300)], { width: 1400, height: 3 * ROW, madeWidth: MADE });
			blockPageRead(BLOCK_1, next, read);
			expect(camZoom(), "a page read must not scale the ink under the pen").toBe(1);
			expect(frame(wrap)).toBe(1000);
			expect(liveBlockPage(BLOCK_1)).toBe(next);
			c.cancel();
			flush();
			expect(camZoom()).toBeCloseTo(1000 / 1400);
			expect(measures).toHaveLength(0);
		}],
		["undo and redo during a contact keep its narrow frame until the last lift", () => {
			const wrap = drawn(block([]));
			const op = contactAt([[500, 20], [1300, 22]]).lift();
			if (op?.type !== "add") throw new Error("expected an add");
			const undo = () => applyBlockInkOp({ type: "remove", path: BLOCK_1, pageId: BLOCK_1, strokes: op.strokes, indices: [0] });
			expect(undo()).toBe(true);
			const c = contactAt([[100, 20], [200, 22]]);
			expect(frame(wrap)).toBe(MADE);
			expect(applyBlockInkOp(op)).toBe(true);
			expect(frame(wrap), "redo while writing").toBe(MADE);
			expect(camZoom()).toBe(1);
			expect(undo()).toBe(true);
			expect(frame(wrap)).toBe(MADE);
			expect(applyBlockInkOp(op)).toBe(true);
			c.lift();
			expect(frame(wrap)).toBe(1000);
			expect(measures).toHaveLength(0);
		}],
		["a second pen lifts outside the frame, its ink survives reopen and the frame waits for the first pen", () => {
			const wrap = drawn(block([]));
			const first = contactAt([[100, 20], [200, 22]]);
			const op = contactAt([[500, 20], [1300, 22]]).lift();
			if (op?.type !== "add") throw new Error("expected an add");
			expect(frame(wrap), "the first pen is still down").toBe(MADE);
			expect(camZoom()).toBe(1);
			const saved = liveBlockPage(BLOCK_1)!;
			expect(saved.strokes).toEqual(op.strokes);
			const bytes = serializePage(saved);
			expect(serializePage(parsePage(bytes, BLOCK_1).data)).toBe(bytes);
			expect(op.strokes[0]!.points.at(-1)!.x).toBeGreaterThan(MADE);
			first.cancel();
			expect(frame(wrap)).toBe(1000);
			expect(measures).toHaveLength(0);
		}],
		["case 1: the frame of a widened block reaches past the text to the box", () => {
			const wrap = drawn(block([across("wide", 500, 650)], { width: 800, height: 3 * ROW, madeWidth: MADE }));
			expect(wrap.children.map((c) => c.style.width), "guides, highlighter, pen").toEqual(["800px", "800px", "800px"]);
		}],
		["Obsidian paints a block only inside its DOM: the DOM covers the frame at rest, and the wet line out to the pane's edge while a contact is down", () => {
			const wrap = drawn(block([across("wide", 500, 650)], { width: 800, height: 3 * ROW, madeWidth: MADE }));
			const frame = (): number => parseFloat(wrap.children[0]!.style.width ?? "0");
			expect(wrap.style.width, "at rest: the text width plus 200 px, out to the frame's right edge").toBe("calc(100% + 200px)");
			expect(right(wrap), "at rest the DOM holds the frame").toBeGreaterThanOrEqual(frame());
			expect(parseFloat(wrap.style.left || "0"), "a block with no strip: the DOM widens to the right only, never moved left").toBe(0);
			const c = contactAt([[100, 10], [150, 12]]);
			const wet = parseFloat(wrap.children[3]!.style.width ?? "0");
			expect(wet, "premise: the wet line reaches the pane's right edge").toBe(1000);
			expect(right(wrap), "mid-contact the DOM holds the wet line").toBeGreaterThanOrEqual(wet);
			expect(parseFloat(wrap.style.left || "0"), "mid-contact too, no strip: never moved left").toBe(0);
			expect(right(wrap), "and the frame").toBeGreaterThanOrEqual(frame());
			expect(right(wrap), "and never reaches past the pane's right edge").toBe(1000);
			c.lift();
			const fitted = frame();
			expect(right(wrap), "the contact lifted: the frame again, as the lift fitted it").toBe(fitted);
			made[0]!.widget.updateDOM(wrap as unknown as HTMLElement, view);
			flush();
			expect(wrap.children.slice(0, 3).map((x) => x.style.width), "a measure again reads the text width, not the DOM's").toEqual([`${fitted}px`, `${fitted}px`, `${fitted}px`]);
		}],
		["Infinite canvas on: the DOM reaches the granted extent's right edge and never past it, so the scroll range is the extent's alone; a grown extent lets it out", () => {
			const onHost = { rowPx: () => ROW, guideColor: () => "#999", infiniteCanvas: () => true } as unknown as BlockEmbedHost;
			const widget = new BlockInkWidget(BLOCK_1, "s1", block([across("far", 900, 1300)], { width: 1400, height: 3 * ROW, madeWidth: MADE }), onHost);
			const wrap = widget.toDOM(view) as unknown as FakeEl;
			made.push({ widget, wrap });
			textWide(wrap);
			flush();
			expect(wrap.children.map((x) => x.style.width), "premise: the frame draws 1:1 past the pane").toEqual(["1400px", "1400px", "1400px"]);
			expect(right(wrap), "no extent spacer yet: out to the pane's right edge only").toBe(1000);
			spacerRight = 1200;
			for (const m of moved) m();
			flush();
			expect(right(wrap), "the spacer made: out to the extent's right edge").toBe(1200);
			const c = contactAt([[950, 10]]);
			expect(parseFloat(wrap.children[3]!.style.width ?? "0"), "premise: the wet line spans the frame").toBe(1400);
			expect(right(wrap), "mid-contact too: wet ink past the extent stays hidden").toBe(1200);
			spacerRight = 1536;
			for (const m of moved) m();
			flush();
			expect(right(wrap), "the extent grown: the frame shows").toBe(1400);
			c.cancel();
			expect(right(wrap), "the contact over: the frame").toBe(1400);
			expect(writes).toEqual([]);
		}],
		["a mouse press on the DOM past the frame is the editor's, as beside a block before; one on the frame is the block's", () => {
			const wrap = drawn(block([across("wide", 500, 650)], { width: 800, height: 3 * ROW, madeWidth: MADE }));
			const c = contactAt([[100, 10]]);
			expect(right(wrap), "premise: mid-contact the DOM reaches past the frame").toBe(1000);
			const press = (x: number): MouseEvent => ({ target: { closest: () => ({}) }, clientX: x, clientY: 10, preventDefault() {} }) as unknown as MouseEvent;
			expect(takeBlockPress(press(700), view), "on the widened frame").toBe(true);
			expect(takeBlockPress(press(900), view), "past the frame, in the wet line's room").toBe(false);
			c.cancel();
		}],
		["case 1: the wet line reaches out to the pane edge during a contact, so ink past the box shows as it is written", () => {
			drawn(block([]));
			const wet = blockAt(view, 10, 10)!.pen!.wet() as unknown as FakeEl;
			expect(wet.style.width).toBe("1000px");
		}],
		["no move: the block's height and top, the scroll top and the scroll left stay put across a contact's start, its lift and the widen it makes", () => {
			const wrap = drawn(block([across("wide", 500, 650)], { width: 800, height: 3 * ROW, madeWidth: MADE }));
			const now = () => ({ height: wrap.style.height, top: wrap.style.top, marginTop: wrap.style.marginTop });
			const frame = (): number => parseFloat(wrap.children[0]!.style.width ?? "0");
			contactAt([[100, 20], [120, 22]]).lift();
			const was = now();
			const before = frame();
			const c = contactAt([[700, 20], [850, 22], [900, 24]]);
			expect(now(), "at the contact's start").toEqual(was);
			c.lift();
			expect(frame(), "premise: the lift widened the frame").toBeGreaterThan(before + 100);
			expect(now(), "at the lift and the widen").toEqual(was);
			made[0]!.widget.updateDOM(wrap as unknown as HTMLElement, view);
			flush();
			expect(now(), "on a measure again").toEqual(was);
			expect(writes, "the scroll top and left are never written").toEqual([]);
		}],
		["case 2 (Infinite canvas on): a block widened past the pane draws past it, and the scroll position never moves", () => {
			const onHost = { rowPx: () => ROW, guideColor: () => "#999", infiniteCanvas: () => true } as unknown as BlockEmbedHost;
			const widget = new BlockInkWidget(BLOCK_1, "s1", block([across("far", 900, 1300)], { width: 1400, height: 3 * ROW, madeWidth: MADE }), onHost);
			const wrap = widget.toDOM(view) as unknown as FakeEl;
			made.push({ widget, wrap });
			textWide(wrap);
			flush();
			widget.updateDOM(wrap as unknown as HTMLElement, view);
			flush();
			expect(wrap.children.map((c) => c.style.width), "1:1 past the pane").toEqual(["1400px", "1400px", "1400px"]);
			expect(writes).toEqual([]);
		}],
		["bar: a pen-down in the widened part is in the block; one past the box is on the note", () => {
			drawn(block([across("wide", 500, 650)], { width: 800, height: 3 * ROW, madeWidth: MADE }));
			expect(blockAt(view, 700, 10)?.pageId, "in the widened part").toBe(BLOCK_1);
			expect(blockAt(view, 900, 10), "past the box: note ink").toBeNull();
		}],
		["a pen right of the frame is note ink, also while the DOM covers a wet line there", () => {
			const wrap = drawn(block([across("wide", 500, 650)], { width: 800, height: 3 * ROW, madeWidth: MADE }));
			const c = contactAt([[100, 10]]);
			expect(right(wrap), "premise: mid-contact the DOM reaches past the frame").toBe(1000);
			expect(blockAt(view, 700, 10)?.pageId, "on the frame").toBe(BLOCK_1);
			expect(blockAt(view, 900, 10), "past the frame, on the DOM: note ink").toBeNull();
			c.cancel();
		}],
		["case 2: with Infinite canvas on, the note's sideways reach covers a block widened past the pane; off, it does not", () => {
			const wrap = { isConnected: true, clientWidth: 600, getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 72, width: 600, height: 72 }) } as unknown as HTMLElement;
			const v = {} as EditorView;
			const layout = blockLayout({ width: 1400, height: 72, madeWidth: MADE }, MADE, ROW, 2, { room: 1000, infinite: true })!;
			const unlist = listBlock(v, { wrap, pageId: BLOCK_1, layout: () => layout });
			const ink = { x: 100, y: 50 };
			const on = frontierWithBlocks(ink, v, 2, true);
			expect(layout.cssWidth, "premise: the frame is 1400 css px, at font zoom 2").toBe(1400);
			expect(on, "the block's right edge in note px").toEqual({ x: 700, y: 50 });
			expect(frontierWithBlocks(ink, v, 2, true), "the same reach is the same object, as the extent's skip asks").toBe(on);
			expect(frontierWithBlocks(ink, v, 2, false), "off: the ink's own frontier").toBe(ink);
			expect(frontierWithBlocks({ x: 2000, y: 50 }, v, 2, true), "ink further out than the block").toEqual({ x: 2000, y: 50 });
			unlist();
		}],
		["bar: a block listed without a layout yet answers at its DOM rect only", () => {
			const wrap = { isConnected: true, clientWidth: 600, getBoundingClientRect: () => ({ left: 0, top: 0, right: 600, bottom: 72, width: 600, height: 72 }) } as unknown as HTMLElement;
			const v = {} as EditorView;
			const unlist = listBlock(v, { wrap, pageId: BLOCK_1, layout: () => null });
			expect(blockAt(v, 599, 10)?.pageId).toBe(BLOCK_1);
			expect(blockAt(v, 600, 10)).toBeNull();
			unlist();
		}],
		["Infinite canvas on, then off, no measure since: a stroke past the pane keeps the box within the pane, and the next measure draws the ink at the same size", () => {
			let ic = true;
			const wrap = drawnWith(() => ic, block([]));
			expect(frame(wrap), "premise: the made width, measured with Infinite canvas on").toBe(MADE);
			ic = false;
			contactAt([[500, 20], [1300, 22]]).lift();
			expect(frame(wrap), "the lift widens to the pane's right edge and no further").toBe(1000);
			flush();
			expect(frame(wrap), "measured with it off: the same size, the ink not drawn smaller").toBe(1000);
		}],
		["case 2 after a switch, Infinite canvas off, then on, no measure since: a stroke past the pane widens the box past it", () => {
			let ic = false;
			const wrap = drawnWith(() => ic, block([]));
			ic = true;
			contactAt([[500, 20], [1300, 22]]).lift();
			flush();
			expect(frame(wrap), "measured with it on: 1:1 past the pane's right edge, out to the ink and its room").toBeGreaterThan(1300);
		}],
		["a canvas switch the block has not measured for: the pen-down measures it again before the contact maps its first point", () => {
			let ic = true;
			const wrap = drawnWith(() => ic, block([across("far", 900, 1300)], { width: 1400, height: 3 * ROW, madeWidth: MADE }));
			expect(frame(wrap), "premise: on, 1:1 past the pane").toBe(1400);
			const same = contactAt([[100, 20]]);
			same.cancel();
			expect(frame(wrap), "not switched: drawn as it was").toBe(1400);
			ic = false;
			const c = contactAt([[100, 20], [200, 22]]);
			expect(frame(wrap), "switched: measured at the pen-down, scaled to the pane").toBe(1000);
			expect(measures, "in place, with none left to run under the pen").toHaveLength(0);
			const op = c.lift();
			if (op?.type !== "add") throw new Error("premise: the lift recorded an add step");
			expect(op.strokes[0]!.points[0]!.x, "the first point mapped at the measured scale: 100 css px at 1000 / 1400").toBeCloseTo(140, 0);
		}],
		["an Infinite canvas switch measures the note's drawn blocks again: off, a block widened past the pane draws scaled to it", () => {
			let ic = true;
			const wrap = drawnWith(() => ic, block([across("far", 900, 1300)], { width: 1400, height: 3 * ROW, madeWidth: MADE }));
			expect(frame(wrap), "premise: on, 1:1 past the pane").toBe(1400);
			ic = false;
			remeasureBlocks(view);
			flush();
			expect(frame(wrap), "off: scaled to the pane").toBe(1000);
		}],
		["Infinite canvas on at the pen-down, off before the lift: the lift's cap keeps the saved box within the pane, and the switch measures the block once, after the lift", () => {
			let ic = true;
			const wrap = drawnWith(() => ic, block([]));
			expect(frame(wrap), "premise: the made width, measured with Infinite canvas on").toBe(MADE);
			const c = contactAt([[500, 20], [1300, 22]]);
			ic = false;
			remeasureBlocks(view);
			flush();
			expect(frame(wrap), "switched mid-contact and read: the frame holds under the pen").toBe(MADE);
			c.lift();
			expect(frame(wrap), "the lift's cap: widened to the pane's right edge and no further").toBe(1000);
			expect(measures, "the switch's measure, once, after the lift").toHaveLength(1);
			flush();
			expect(frame(wrap), "measured with it off: the same size, the ink not drawn smaller").toBe(1000);
		}],
		["a block wider than the pane, Infinite canvas turned off mid-contact, the switch and the guide's removal read before the lift: the frame holds at 1400 to the lift, then one measure scales it to the pane", () => {
			let ic = true;
			const wrap = drawnWith(() => ic, block([across("far", 900, 1300)], { width: 1400, height: 3 * ROW, madeWidth: MADE }));
			expect(frame(wrap), "premise: on, 1:1 past the pane").toBe(1400);
			const c = contactAt([[100, 20], [200, 22]]);
			ic = false;
			remeasureBlocks(view);
			for (const m of moved) m();
			flush();
			expect(frame(wrap), "the switch and the guide's removal read: the frame holds under the pen").toBe(1400);
			const op = c.lift();
			if (op?.type !== "add") throw new Error("premise: the lift recorded an add step");
			expect(op.strokes[0]!.points[0]!.x, "the first point mapped with the pen-down layout, 1:1").toBeCloseTo(100, 0);
			expect(camZoom(), "the lift draws with the read held, 1:1").toBe(1);
			expect(frame(wrap), "and past the pane, not scaled to it").toBeGreaterThan(1300);
			expect(measures, "one measure, asked after the lift").toHaveLength(1);
			flush();
			expect(frame(wrap), "measured with it off: scaled to the pane").toBe(1000);
		}],
		["the same, the contact cancelled: the frame holds at 1400 to the cancel, then one measure scales it to the pane", () => {
			let ic = true;
			const wrap = drawnWith(() => ic, block([across("far", 900, 1300)], { width: 1400, height: 3 * ROW, madeWidth: MADE }));
			const c = contactAt([[100, 20], [200, 22]]);
			ic = false;
			remeasureBlocks(view);
			for (const m of moved) m();
			flush();
			expect(frame(wrap), "the switch and the guide's removal read: the frame holds under the pen").toBe(1400);
			c.cancel();
			expect(frame(wrap), "the cancel draws nothing new").toBe(1400);
			expect(measures, "one measure, asked after the cancel").toHaveLength(1);
			flush();
			expect(frame(wrap), "measured with it off: scaled to the pane").toBe(1000);
		}],
		["Infinite canvas off, the pane resized mid-contact (the room changes): the frame holds at the pane it was laid out for to the lift, then one measure scales it to the new pane", () => {
			const wrap = drawnWith(() => false, block([across("far", 900, 1300)], { width: 1400, height: 3 * ROW, madeWidth: MADE }));
			expect(frame(wrap), "premise: off, scaled to the 1000 px pane").toBe(1000);
			const c = contactAt([[100, 20], [200, 22]]);
			paneWidth = 800;
			for (const r of resized) r();
			flush();
			expect(frame(wrap), "the resize read: the frame holds under the pen").toBe(1000);
			c.lift();
			expect(frame(wrap), "the lift draws with the read held: the 1000 px pane").toBe(1000);
			expect(measures, "one measure, asked after the lift").toHaveLength(1);
			flush();
			expect(frame(wrap), "measured: scaled to the 800 px pane").toBe(800);
		}],
		["a measure queued mid-contact before Infinite canvas goes off, and read after the switch: the frame holds at 1400 to the lift, then one measure scales it to the pane", () => {
			let ic = true;
			const wrap = drawnWith(() => ic, block([across("far", 900, 1300)], { width: 1400, height: 3 * ROW, madeWidth: MADE }));
			const c = contactAt([[100, 20], [200, 22]]);
			for (const r of resized) r();
			expect(measures, "premise: a measure is queued").toHaveLength(1);
			ic = false;
			flush();
			expect(frame(wrap), "read after the switch: the frame holds under the pen").toBe(1400);
			c.lift();
			expect(camZoom(), "the lift draws with the read held, 1:1").toBe(1);
			expect(measures, "one measure, asked after the lift").toHaveLength(1);
			flush();
			expect(frame(wrap), "measured with it off: scaled to the pane").toBe(1000);
		}],
		["a second pen's lift mid-contact paints at once, in the held frame", () => {
			const wrap = drawn(block([]));
			const first = contactAt([[100, 20], [200, 22]]);
			const calls: string[] = [];
			(wrap.children[0] as unknown as { getContext: () => unknown }).getContext = () => ({ setTransform: () => void calls.push("paint") });
			const op = contactAt([[500, 20], [1300, 22]]).lift();
			if (op?.type !== "add") throw new Error("expected an add");
			expect(calls.length, "the lift's change paints while the first pen is down").toBeGreaterThan(0);
			expect(frame(wrap), "in the held frame").toBe(MADE);
			first.cancel();
		}],
		["two page reads under one contact, then the block still follows a resize", () => {
			drawnWith(() => false, block([across("near", 100, 500)], { width: 1000, height: 3 * ROW, madeWidth: MADE }));
			const c = contactAt([[100, 20], [200, 22]]);
			blockPageRead(BLOCK_1, block([across("near", 100, 500), across("far", 900, 1300)], { width: 1400, height: 3 * ROW, madeWidth: MADE }), blockReadStart(BLOCK_1, undefined));
			blockPageRead(BLOCK_1, block([across("near", 100, 500), across("far", 900, 1350)], { width: 1400, height: 3 * ROW, madeWidth: MADE }), blockReadStart(BLOCK_1, undefined));
			expect(camZoom(), "held under the pen").toBe(1);
			c.cancel();
			flush();
			expect(camZoom(), "after the cancel: scaled to the pane").toBeCloseTo(1000 / 1400, 3);
			paneWidth = 800;
			for (const r of resized) r();
			flush();
			expect(camZoom(), "the block still follows a resize after the contact").toBeCloseTo(800 / 1400, 3);
		}],
		["Infinite canvas on, the note scrolled 400 px sideways: the wet line shows out to the pane's right edge as scrolled, and the DOM holds it", () => {
			const wrap = drawnWith(() => true, block([]));
			scrolledLeft = 400;
			const at = wrap.getBoundingClientRect;
			wrap.getBoundingClientRect = () => {
				const r = at();
				return { ...r, left: r.left - 400, right: r.right - 400 };
			};
			const c = contactAt([[100, 20], [900, 22]]);
			expect(parseFloat(wrap.children[3]!.style.width ?? "0"), "the wet line: 400 px past the reach scrolled fully left").toBe(1400);
			expect(wrap.clientWidth, "the DOM holds the wet line").toBe(1400);
			expect(right(wrap), "and ends at the pane's right edge on screen").toBe(1000);
			c.cancel();
			expect(wrap.clientWidth, "the contact over: the frame").toBe(MADE);
			expect(writes, "the scroll is never written").toEqual([]);
		}],
		["an undo and then a redo of a lift that widened the block: the redo widens again with the lift's cap, to the pane's edge and no further", () => {
			const wrap = drawn(block([]));
			const op = contactAt([[500, 20], [1300, 22]]).lift();
			expect(frame(wrap), "premise: the lift widened to the pane's right edge").toBe(1000);
			if (op?.type !== "add") throw new Error("premise: the lift recorded an add step");
			expect(applyBlockInkOp({ type: "remove", path: BLOCK_1, pageId: BLOCK_1, strokes: op.strokes, indices: [0] }), "the undo").toBe(true);
			expect(frame(wrap), "the undo: the made width").toBe(MADE);
			expect(applyBlockInkOp({ type: "add", path: BLOCK_1, pageId: BLOCK_1, strokes: op.strokes }), "the redo").toBe(true);
			expect(frame(wrap), "the redo: the lift's width again").toBe(1000);
		}],
		["a 200% note zoom, scrolled 400 px, the text 100 px in from the pane's edge (Infinite canvas on): the wet line and the DOM reach the pane's right edge on screen, no further", () => {
			paneScale = 2;
			paneWidth = 800;
			const wrap = drawnWith(() => true, block([]), 100);
			scrolledLeft = 400;
			const c = contactAt([[100, 20]]);
			expect(parseFloat(wrap.children[3]!.style.width ?? "0"), "the wet line: 800 - 100 + 400 css px").toBe(1100);
			expect(wetRight(wrap), "on screen: the pane's right edge, 800 css px at 200%").toBe(1600);
			expect(right(wrap), "the DOM holds it, to the same edge").toBe(1600);
			c.cancel();
		}],
		["a 200% note zoom, scrolled 400 px, the text 300 px in, wider than the room left to the pane's edge: the wet line stops at the pane's edge on screen, not the text width plus the scroll", () => {
			paneScale = 2;
			paneWidth = 800;
			const wrap = drawnWith(() => true, block([]), 300);
			scrolledLeft = 400;
			const c = contactAt([[100, 20]]);
			expect(parseFloat(wrap.children[3]!.style.width ?? "0"), "the wet line: 800 - 300 + 400 css px").toBe(900);
			expect(wetRight(wrap), "on screen: the pane's right edge").toBe(1600);
			expect(right(wrap), "the DOM to the same edge").toBe(1600);
			c.cancel();
		}],
		["a 75% note zoom, scrolled 400 px to the end of the note's grant (Infinite canvas on): the wet line reaches the pane's right edge on screen, and the DOM stays within the grant", () => {
			paneScale = 0.75;
			spacerRight = 1400 * 0.75;
			const wrap = drawnWith(() => true, block([]), 100);
			scrolledLeft = 400;
			spacerRight = (1400 - 400) * 0.75;
			const c = contactAt([[100, 20]]);
			expect(parseFloat(wrap.children[3]!.style.width ?? "0"), "the wet line: 1000 - 100 + 400 css px").toBe(1300);
			expect(wetRight(wrap), "on screen: the pane's right edge, 1000 css px at 75%").toBe(750);
			expect(wrap.clientWidth, "the DOM: the grant's 1300 css px from the block, no further").toBe(1300);
			expect(right(wrap), "on screen, the grant's edge").toBe(750);
			c.cancel();
			expect(writes, "the scroll is never written").toEqual([]);
		}],
		["an Infinite canvas switch drops rows from a block above the pane's middle, the note scrolled down: the scroll goes down by the drop once the measure pass has ended", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			scrolledTop = 148;
			expect(high(wrap), "premise: on, nine rows").toBe(9 * ROW);
			ic = false;
			remeasureBlocks(view);
			flush();
			expect(high(wrap), "off: scaled to the pane, seven rows").toBe(9 * ROW - DROP);
			expect(writes, "not in the block's own write: the editor sets its scroll at the end of the pass, over any write made in it").toEqual([]);
			expect(measures, "one empty request, so the editor reads heights again in this pass").toHaveLength(1);
			await passEnded();
			expect(scrolledTop, "the text under the middle is where it was").toBe(148 - DROP);
			expect(writes, "one write").toEqual(["scrollTop"]);
			flush();
			await passEnded();
			expect(writes, "the empty request writes nothing").toEqual(["scrollTop"]);
			expect(measures).toHaveLength(0);
		}],
		["an Infinite canvas switch gives rows to a block above the pane's middle (off, then on), the note scrolled down: the scroll goes up by the gain", async () => {
			let ic = false;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			scrolledTop = 100;
			expect(high(wrap), "premise: off, seven rows").toBe(9 * ROW - DROP);
			ic = true;
			remeasureBlocks(view);
			flush();
			await passEnded();
			expect(high(wrap), "on: 1:1, nine rows").toBe(9 * ROW);
			expect(scrolledTop, "the text under the middle is where it was").toBe(100 + DROP);
			expect(writes, "one write").toEqual(["scrollTop"]);
		}],
		["the same drop with the note at its top: the scroll stays 0, so the text moves up by the drop in one step", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			ic = false;
			remeasureBlocks(view);
			flush();
			await passEnded();
			expect(high(wrap), "premise: rows dropped").toBe(9 * ROW - DROP);
			expect(scrolledTop, "the note has no place above its top").toBe(0);
		}],
		["a block across the pane's middle: the switch scales it, and the scroll is not written", () => notAbove(450)],
		["a block below the pane's middle: the switch scales it, and the scroll is not written", () => notAbove(700)],
		["a block cut by the pane's top, the editor's own anchor line the block's: the scroll takes the drop", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			scrolledTop = 148;
			editorWith([{ from: 0, top: 0, bottom: 100 }, { from: 10, top: 100, bottom: 316 }, { from: 30, top: 316, bottom: 3000 }], () => 10);
			ic = false;
			remeasureBlocks(view);
			flush();
			await passEnded();
			expect(high(wrap), "premise: rows dropped").toBe(9 * ROW - DROP);
			expect(scrolledTop).toBe(148 - DROP);
		}],
		["a block wholly above the pane's top, the editor's own anchor line after it: the editor moves its scroll itself, asked to read heights again in this pass, and the block writes none", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			scrolledTop = 400;
			editorWith([{ from: 0, top: 0, bottom: 100 }, { from: 10, top: 100, bottom: 316 }, { from: 30, top: 316, bottom: 3000 }], () => 10);
			ic = false;
			remeasureBlocks(view);
			flush();
			expect(measures, "the empty request").toHaveLength(1);
			await passEnded();
			expect(high(wrap), "premise: rows dropped").toBe(9 * ROW - DROP);
			expect(writes, "no write from the block: a second one would take the drop twice").toEqual([]);
		}],
		["two blocks drop rows at one switch, one above the pane and before the editor's anchor, one in view above the middle: the scroll takes the second block's drop alone", async () => {
			let ic = true;
			const first = drawnWith(() => ic, tall());
			placedAt(first, 0);
			const BLOCK_2 = `${NOTE_ID}.block2`;
			const switching = { rowPx: () => ROW, guideColor: () => "#999", infiniteCanvas: () => ic } as unknown as BlockEmbedHost;
			const widget = new BlockInkWidget(BLOCK_2, "s1", { ...tall(), pageId: BLOCK_2 }, switching);
			const second = widget.toDOM(view) as unknown as FakeEl;
			made.push({ widget, wrap: second });
			textWide(second);
			flush();
			placedAt(second, 500);
			scrolledTop = 400;
			editorWith(
				[{ from: 0, top: 0, bottom: 216 }, { from: 10, top: 216, bottom: 500 }, { from: 20, top: 500, bottom: 716 }, { from: 30, top: 716, bottom: 3000 }],
				(dom) => (dom === first ? 0 : 20)
			);
			ic = false;
			remeasureBlocks(view);
			flush();
			expect(measures, "one empty request for the pass, not one a block").toHaveLength(1);
			await passEnded();
			expect([high(first), high(second)], "premise: both dropped rows").toEqual([9 * ROW - DROP, 9 * ROW - DROP]);
			expect(scrolledTop, "the first block's drop is the editor's to take").toBe(400 - DROP);
			expect(writes, "one write").toEqual(["scrollTop"]);
		}],
		["Infinite canvas turned off mid-contact in a block above the middle, the note scrolled down: nothing moves under the pen, and the scroll takes the drop of the one measure after the lift", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			scrolledTop = 148;
			const c = contactAt([[100, 20], [200, 22]]);
			ic = false;
			remeasureBlocks(view);
			flush();
			await passEnded();
			expect(high(wrap), "the switch read: the block holds under the pen").toBe(9 * ROW);
			expect(writes, "and the scroll").toEqual([]);
			c.lift();
			await passEnded();
			expect(writes, "the lift's own draw moves no scroll").toEqual([]);
			const lifted = high(wrap);
			flush();
			expect(lifted - high(wrap), "premise: the measure after the lift dropped rows").toBeGreaterThan(0);
			await passEnded();
			expect(scrolledTop, "the text under the middle is where it was").toBe(148 - (lifted - high(wrap)));
			expect(writes, "one write").toEqual(["scrollTop"]);
		}],
		["a canvas switch the block has not measured for, in a block above the middle: the pen-down's own measure scales it under the pen and moves no scroll", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			scrolledTop = 148;
			ic = false;
			const c = contactAt([[100, 20], [200, 22]]);
			await passEnded();
			expect(high(wrap), "premise: measured at the pen-down, seven rows").toBe(9 * ROW - DROP);
			expect(writes, "the scroll is not written").toEqual([]);
			expect(measures, "and the editor is asked nothing").toHaveLength(0);
			c.cancel();
		}],
		["a lift that adds rows to a block above the middle, the note scrolled down: a block that grows moves no scroll", async () => {
			const wrap = drawn(block([]));
			placedAt(wrap, 100);
			scrolledTop = 100;
			const was = high(wrap);
			contactAt([[100, 60], [200, 68]]).lift();
			flush();
			await passEnded();
			expect(high(wrap), "premise: the lift added rows").toBeGreaterThan(was);
			expect(writes, "the scroll is not written").toEqual([]);
		}],
		["a note zoomed to 200%: the switch scales the block and the block writes no scroll (a zoomed note's landing is the canvas's)", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			paneScale = 2;
			placedAt(wrap, 50);
			scrolledTop = 100;
			expect(wrap.getBoundingClientRect().bottom, "premise: above the pane's middle on screen").toBeLessThan(400);
			ic = false;
			remeasureBlocks(view);
			flush();
			await passEnded();
			expect(high(wrap), "premise: rows dropped").toBeLessThan(9 * ROW);
			expect(writes, "the scroll is not written").toEqual([]);
			expect(measures, "and the editor is asked nothing more").toHaveLength(0);
		}],
		["the pane's top in the blank room under the text: the block writes no scroll and asks the editor nothing (the canvas-off hold keeps the page there)", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			scrolledTop = 2000;
			editorWith([{ from: 0, top: 0, bottom: 100 }, { from: 10, top: 100, bottom: 316 }, { from: 30, top: 316, bottom: 500 }], () => 10);
			ic = false;
			remeasureBlocks(view);
			flush();
			await passEnded();
			expect(high(wrap), "premise: rows dropped").toBe(9 * ROW - DROP);
			expect(writes, "the scroll is not written").toEqual([]);
			expect(measures, "and the editor is asked nothing more").toHaveLength(0);
		}],
		["near the end, the browser clamps the scroll before the switch's deferred write: the middle stays in place", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			scrollTall = 948;
			scrolledTop = 128;
			editorWith([{ from: 0, top: 0, bottom: 100 }, { from: 10, top: 100, bottom: 316 }, { from: 30, top: 316, bottom: 948 }], () => 10);
			const before = scrolledTop;
			const height = high(wrap);
			expect(scroller.clientHeight).toBe(800);
			expect(scrollTall - scroller.clientHeight).toBe(148);
			ic = false;
			remeasureBlocks(view);
			flush();
			const drop = height - high(wrap);
			expect(drop).toBe(48);
			scrollTall -= drop;
			const max = scrollTall - scroller.clientHeight;
			expect(max).toBe(100);
			scrolledTop = Math.min(scrolledTop, max);
			expect(scrolledTop).toBe(100);
			await passEnded();
			const target = before - drop;
			const offset = target - scrolledTop;
			expect(Math.abs(offset), `scrollTop ${scrolledTop}, target ${target}, middle shifted ${offset} px`).toBeLessThanOrEqual(1);
		}],
		["near the end without an early clamp, the switch takes the whole drop", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			scrollTall = 948;
			scrolledTop = 128;
			editorWith([{ from: 0, top: 0, bottom: 100 }, { from: 10, top: 100, bottom: 316 }, { from: 30, top: 316, bottom: 948 }], () => 10);
			ic = false;
			remeasureBlocks(view);
			flush();
			expect(high(wrap)).toBe(168);
			expect(scrolledTop).toBe(128);
			expect(writes).toEqual([]);
			await passEnded();
			expect(Math.abs(scrolledTop - 80)).toBeLessThanOrEqual(1);
			expect(writes).toEqual(["scrollTop"]);
		}],
		...["editor first", "block first"].map((order): [string, () => Promise<void>] => [
			`a shorter note clamps the editor's scroll before the second drop is paid, ${order}`,
			async () => {
				let ic = true;
				const first = drawnWith(() => ic, tall());
				placedAt(first, 0);
				const id = NOTE_ID + ".block2";
				const host = { rowPx: () => ROW, guideColor: () => "#999", infiniteCanvas: () => ic } as unknown as BlockEmbedHost;
				const widget = new BlockInkWidget(id, "s1", { ...tall(), pageId: id }, host);
				const second = widget.toDOM(view) as unknown as FakeEl;
				made.push({ widget, wrap: second });
				textWide(second);
				flush();
				placedAt(second, 500);
				scrollTall = 1220;
				scrolledTop = 400;
				editorWith(
					[{ from: 0, top: 0, bottom: 216 }, { from: 10, top: 216, bottom: 500 }, { from: 20, top: 500, bottom: 716 }, { from: 30, top: 716, bottom: 1220 }],
					(dom) => (dom === first ? 0 : 20)
				);
				expect(scrollTall - scroller.clientHeight).toBe(420);
				ic = false;
				remeasureBlocks(view);
				expect(measures).toHaveLength(2);
				if (order === "block first") measures.reverse();
				flush();
				expect([high(first), high(second)]).toEqual([168, 168]);
				expect(measures).toHaveLength(1);
				expect(writes).toEqual([]);
				scrollTall -= 2 * DROP;
				scrolledTop = Math.min(400 - DROP, scrollTall - scroller.clientHeight);
				expect(scrolledTop).toBe(324);
				await passEnded();
				expect(Math.abs(scrolledTop - 304), `scrollTop ${scrolledTop}, target 304`).toBeLessThanOrEqual(1);
				expect(writes).toEqual(["scrollTop"]);
			},
		]),
		["the note scrolled to its end: the editor keeps the end in place itself, and the block writes no scroll", async () => {
			let ic = true;
			const wrap = drawnWith(() => ic, tall());
			placedAt(wrap, 100);
			scrolledTop = 148;
			scrollTall = 948;
			editorWith([{ from: 0, top: 0, bottom: 100 }, { from: 10, top: 100, bottom: 316 }, { from: 30, top: 316, bottom: 948 }], () => 10);
			ic = false;
			remeasureBlocks(view);
			flush();
			expect(measures, "the empty request").toHaveLength(1);
			await passEnded();
			expect(high(wrap), "premise: rows dropped").toBe(9 * ROW - DROP);
			expect(writes, "no write from the block").toEqual([]);
		}],
	];
	it.each(screenRows)("%s", async (_name, run) => {
		await run();
	});
});
