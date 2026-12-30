import { createHash } from "node:crypto";
import { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PEN } from "../ink/PenStyle";
import { strokeFrom } from "../ink/ScribbleErase.fixture";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { StrokeIndex } from "../ink/StrokeIndex";
import { InkOverlayPlugin, inlineInk, setShapeSnap } from "../inline/InkOverlay";
import { invertInkOp, type InkOp } from "../inline/InkHistory";
import { LineAnchors, type LineLayout } from "../inline/LineAnchor";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { blockLayout, type BlockLayout, type BlockPane } from "./BlockEmbed";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";
import { BLOCK_EMPTY_ROWS, blockPageWithStrokes } from "./BlockGrow";
import { blockAt, listBlock } from "./BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "./BlockInkSession";

const ROW = 24;
const BLOCK_1 = "11111111-2222-3333-4444-555555555555.block1";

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
		getBoundingClientRect: () => ({ left: 0, top: 0, right: e.clientWidth, bottom: 0, width: e.clientWidth, height: 0 }),
	};
	return e;
}

describe("a handwriting block in a zoomed note", () => {
	const MADE = 600;
	let measures: Array<{ read: () => unknown; write: (m: unknown) => void }>;
	let resized: Array<() => void>;
	let made: Array<{ widget: BlockInkWidget; wrap: FakeEl }>;
	let paneWidth: number;
	let paneScale: number;
	let offset: number;
	let hidden: boolean;
	const NO_BOX = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
	const scroller = {
		clientLeft: 0,
		get clientWidth() {
			return hidden ? 0 : paneWidth;
		},
		querySelector: () => null,
		getBoundingClientRect: () => (hidden ? NO_BOX : { left: 0, top: 0, right: paneWidth * paneScale, bottom: 800, width: paneWidth * paneScale, height: 800 }),
		clientHeight: 800,
		scrollHeight: Number.NaN,
		scrollTop: 0,
		scrollLeft: 0,
	};
	const view = { requestMeasure: (m: { read: () => unknown; write: (m: unknown) => void }) => void measures.push(m), scrollDOM: scroller } as unknown as EditorView;
	const flush = (): void => {
		for (const m of measures.splice(0)) m.write(m.read());
	};
	function block(width = MADE): PageData {
		const page = { ...emptyPage(BLOCK_1), surface: "block" } as PageData;
		page.blockBox = width === MADE ? { width: MADE, height: 3 * ROW } : { width, height: 3 * ROW, madeWidth: MADE };
		page.strokes = [];
		return page;
	}
	function drawn(infinite: boolean, width = MADE): FakeEl {
		const host = { rowPx: () => ROW, guideColor: () => "#999", infiniteCanvas: () => infinite } as unknown as BlockEmbedHost;
		const widget = new BlockInkWidget(BLOCK_1, "s1", block(width), host);
		const wrap = widget.toDOM(view) as unknown as FakeEl;
		made.push({ widget, wrap });
		Object.defineProperty(wrap, "clientWidth", { get: () => (hidden ? 0 : MADE + (parseFloat(/calc\(100% \+ ([0-9.e+-]+)px\)/.exec(wrap.style.width ?? "")?.[1] ?? "0") || 0)) });
		wrap.getBoundingClientRect = () => {
			if (hidden) return NO_BOX;
			const left = offset * paneScale,
				w = wrap.clientWidth * paneScale,
				h = (parseFloat(wrap.style.height ?? "0") || 0) * paneScale;
			return { left, top: 0, right: left + w, bottom: h, width: w, height: h };
		};
		flush();
		return wrap;
	}
	const camZoom = (): number | undefined => blockAt(view, offset * paneScale + 10, 10)?.layout()?.cam.zoom;
	const high = (wrap: FakeEl): number => parseFloat(wrap.style.height ?? "0");
	const zoomTo = (k: number, at = 0): void => {
		paneScale = k;
		paneWidth = 1000 / k;
		offset = at;
		for (const r of resized) r();
		flush();
	};

	beforeEach(() => {
		measures = [];
		resized = [];
		made = [];
		paneWidth = 1000;
		paneScale = 1;
		offset = 200;
		hidden = false;
		vi.stubGlobal("createDiv", () => el());
		vi.stubGlobal("window", { devicePixelRatio: 1 });
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(cb: () => void) {
					resized.push(() => cb());
				}
				observe() {}
				unobserve() {}
				disconnect() {}
			}
		);
		vi.stubGlobal(
			"MutationObserver",
			class {
				observe() {}
				disconnect() {}
			}
		);
		setBlockSaves({ schedule: () => {} });
		bindBlockPermission(() => true);
	});

	afterEach(() => {
		for (const { widget, wrap } of made) widget.destroy(wrap as unknown as HTMLElement);
		setBlockSaves(null);
		vi.unstubAllGlobals();
	});

	const WIDE = 800;

	it("Infinite canvas off, a block widened to the pane's edge: a 200 percent zoom keeps its own zoom and rows", () => {
		const wrap = drawn(false, WIDE);
		expect(camZoom(), "premise: at 100 percent the widened block draws 1:1").toBe(1);
		const rows = high(wrap);
		zoomTo(2);
		expect([camZoom(), high(wrap)], "the block zooms with the note: its own zoom and rows stay").toEqual([1, rows]);
	});

	it("the same block at 110 percent and back at 100 percent keeps them too", () => {
		const wrap = drawn(false, WIDE);
		const rows = high(wrap);
		zoomTo(1.1, 150);
		expect([camZoom(), high(wrap)]).toEqual([1, rows]);
		zoomTo(1, 200);
		expect([camZoom(), high(wrap)]).toEqual([1, rows]);
	});

	it("the same block at 200 percent, its tab hidden and shown again: nothing is drawn while hidden, and it is as before", () => {
		const wrap = drawn(false, WIDE);
		zoomTo(2);
		const rows = high(wrap);
		const hit = blockAt(view, offset * paneScale + 10, 10)!;
		const layout = hit.layout()!;
		expect([layout.cam.zoom, layout.cssWidth], "premise: 1:1 and 800 css px wide").toEqual([1, WIDE]);
		const look = (): string => JSON.stringify([wrap.style, ...wrap.children.map((c) => [c.width, c.height, c.style])]);
		const before = look();
		const measured = (): void => {
			for (const r of resized) r();
			flush();
		};
		hidden = true;
		measured();
		expect(hit.layout(), "a read with no size gives no new layout").toBe(layout);
		expect(look(), "and changes no canvas").toBe(before);
		hidden = false;
		measured();
		expect([camZoom(), hit.layout()!.cssWidth, high(wrap)], "shown again").toEqual([1, WIDE, rows]);
		zoomTo(1, 200);
		expect([camZoom(), hit.layout()!.cssWidth, high(wrap)], "back at 100 percent").toEqual([1, WIDE, rows]);
	});

	it("control: Infinite canvas on, the same widened block and zoom keep its zoom and rows", () => {
		const wrap = drawn(true, WIDE);
		expect(camZoom()).toBe(1);
		const rows = high(wrap);
		zoomTo(2);
		expect([camZoom(), high(wrap)]).toEqual([1, rows]);
	});

	it("control: Infinite canvas off, a block at its made width keeps its zoom", () => {
		const wrap = drawn(false);
		expect(camZoom()).toBe(1);
		const rows = high(wrap);
		zoomTo(2);
		expect([camZoom(), high(wrap)]).toEqual([1, rows]);
	});

	it("control: at 100 percent a pane narrowed under a widened block still draws it scaled to the pane", () => {
		drawn(false, WIDE);
		expect(camZoom()).toBe(1);
		paneWidth = 900;
		for (const r of resized) r();
		flush();
		expect(camZoom(), "the room is 700 css px for a box 800 wide").toBeCloseTo(700 / WIDE, 9);
	});
});

describe("a scaled block narrowed back by an erase", () => {
	const MADE = 700;
	const across = (label: string, x0: number, x1: number): InkStroke => strokeFrom(label, [{ x: x0, y: 20 }, { x: x1, y: 30 }]);
	const rightOf = (s: InkStroke): number => s.bbox.x + s.bbox.width;
	function block(strokes: InkStroke[], box: PageData["blockBox"]): PageData {
		const page = { ...emptyPage(BLOCK_1), surface: "block" } as PageData;
		page.blockBox = { ...box! };
		page.strokes = strokes;
		return page;
	}
	function shownBox(page: PageData, s: InkStroke, textWidth: number, pane: BlockPane): number[] {
		const layout = blockLayout(page.blockBox!, textWidth, ROW, 1, pane)!;
		const z = layout.cam.zoom;
		return [s.bbox.x * z, s.bbox.y * z, s.bbox.width * z, s.bbox.height * z].map((v) => Math.round(v * 100) / 100);
	}
	const keep = across("keep", 50, 200);
	const wide = across("wide", 880, 928);
	const widened = block([keep, wide], { width: rightOf(wide) + BLOCK_EMPTY_ROWS * ROW, height: 3 * ROW, madeWidth: MADE });

	it("control: on a pane that fits the box the same erase narrows the box and leaves the kept stroke where it was", () => {
		const desk: BlockPane = { room: 1100, infinite: false };
		const before = shownBox(widened, keep, MADE, desk);
		const cap = blockLayout(widened.blockBox!, MADE, ROW, 1, desk)!.cap;
		const erased = blockPageWithStrokes(widened, [keep], ROW, cap);
		expect(erased.blockBox!.width, "premise: the box narrowed back").toBe(MADE);
		expect(shownBox(erased, keep, MADE, desk)).toEqual(before);
	});

	it("control: an erase in a block that never widened keeps the same box", () => {
		const near = across("near", 260, 300);
		const desk: BlockPane = { room: 1100, infinite: false };
		const start = block([], { width: MADE, height: 3 * ROW });
		const cap = blockLayout(start.blockBox!, MADE, ROW, 1, desk)!.cap;
		const plain = blockPageWithStrokes(start, [keep, near], ROW, cap);
		expect(plain.blockBox!.width, "premise: the box never widened").toBe(MADE);
		const erased = blockPageWithStrokes(plain, [keep], ROW, cap);
		expect(erased.blockBox, "the very box object it had").toBe(plain.blockBox);
	});

	it("control: a new stroke past the right widens the box to the stroke plus its room, at the cap", () => {
		const plain = block([keep], { width: MADE, height: 3 * ROW });
		const desk: BlockPane = { room: 1100, infinite: false };
		const cap = blockLayout(plain.blockBox!, MADE, ROW, 1, desk)!.cap;
		const far = across("far", 700, 760);
		expect(blockPageWithStrokes(plain, [keep, far], ROW, cap).blockBox).toMatchObject({ width: rightOf(far) + BLOCK_EMPTY_ROWS * ROW, madeWidth: MADE });
		const past = across("past", 1000, 1300);
		expect(blockPageWithStrokes(plain, [keep, past], ROW, cap).blockBox, "held at the cap").toMatchObject({ width: cap, madeWidth: MADE });
	});
});

describe("the eraser's lift in a block drawn scaled to its pane", () => {
	const PATH = "block-erase-lift.md";
	const DOC = Text.of(Array.from({ length: 20 }, (_, i) => `line ${i + 1} words`));
	const LEFT = 100;
	const TOP = 200;
	const MADE = 700;
	const PHONE: BlockPane = { room: 350, infinite: false };
	const DESK: BlockPane = { room: 1100, infinite: false };
	let lay: BlockLayout;
	let unlist: (() => void) | null;
	const line = (id: string, x0: number, x1: number): InkStroke => {
		const pts = [x0, (x0 + x1) / 2, x1].map((x, i) => ({ x, y: 30, pressure: 0.5, t: i * 8 }));
		return { id, color: "#000", width: 2, tool: "pen", points: pts, bbox: computeBBox(pts, 4), createdAt: 1 } as InkStroke;
	};
	const rightOf = (s: InkStroke): number => s.bbox.x + s.bbox.width;
	function blockOf(strokes: InkStroke[], box: NonNullable<PageData["blockBox"]>): PageData {
		const page = { ...emptyPage(BLOCK_1), surface: "block" } as PageData;
		page.blockBox = { ...box };
		page.strokes = strokes;
		return page;
	}
	const shown = (page: PageData, s: InkStroke, textWidth: number, pane: BlockPane): number[] => {
		const z = blockLayout(page.blockBox!, textWidth, ROW, 1, pane)!.cam.zoom;
		return [s.bbox.x * z, s.bbox.y * z, s.bbox.width * z, s.bbox.height * z].map((v) => Math.round(v * 100) / 100);
	};
	const at = (x: number, y: number): [number, number] => [LEFT + x * lay.cam.zoom, TOP + y * lay.cam.zoom];

	beforeEach(() => {
		vi.useFakeTimers();
		setShapeSnap(false);
		unlist = null;
		setBlockSaves({ schedule: () => {} });
		bindBlockPermission(() => true);
	});

	afterEach(() => {
		unlist?.();
		setBlockSaves(null);
		setShapeSnap(true);
		inlineInk.applyRemove(PATH, inlineInk.strokes(PATH).map((s) => s.id));
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	function rig(base: PageData) {
		const v = Object.create(InkOverlayPlugin.prototype) as any;
		const ops: InkOp[] = [];
		const ctx = { beginPath: vi.fn(), moveTo(){}, lineTo(){}, quadraticCurveTo(){}, bezierCurveTo(){}, closePath(){}, arc(){}, ellipse(){}, rect(){}, clip(){},
			fill: vi.fn(), stroke: vi.fn(), fillRect: vi.fn(), clearRect(){}, setTransform(){}, save(){}, restore(){} };
		const wet = { clear(){}, clearStroke(){}, countPainted: () => 0, appendPoint: vi.fn(), beginStroke: vi.fn(), contactHalfWidth: () => 1, head: () => null };
		const tail = { clear: vi.fn(), clearAll(){}, drawHead: vi.fn(), configureInlineBacking(){}, placeInline(){}, restoreFullSurface(){}, prepareLive: vi.fn() };
		const tops = [0];
		for (let i = 0; i < 20; i++) tops.push(tops.at(-1)! + 40);
		const layout: LineLayout = { lines: DOC.lines, lineText: (n) => DOC.line(n).text, lineTop: (n) => tops[n - 1]!, pxPerWorld: 1 };
		const anchors = new LineAnchors(() => layout);
		anchors.setSignature({ width: 892, fontPx: 26, charWidth: 14 });
		anchors.drawn(1, 20);
		anchors.drawn(1, 20, true, true);
		const view = { hasFocus: true, dom: { ownerDocument: { defaultView: { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: number) => clearTimeout(id) } } } };
		Object.assign(v, { mode: "ink", strokePenGesture: true, strokeRawMax: 0, mouseStroke: false, strokeGain: 1,
			builder: null, frameTicking: false, scrollsDuringStroke: 0, scale: 1, cssScale: 1, cssWidth: 800, cssHeight: 900,
			container: {}, wet, penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, activeStyle: { ...DEFAULT_PEN }, rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0,
			strokeIndex: new StrokeIndex(), indexDirty: true, repaintQueued: false, activeWet: wet, highlightWet: wet,
			highlightWetCanvas: { setCssStyles(){} }, tail, committedCtx: ctx, highlightCtx: ctx,
			damage: { addRect(){}, addAll(){} }, eraserEl: null, frame: { end(){}, cancel(){}, begin(){} },
			viewportPan: { x: 0, y: 0 }, previewInkOffset: 0,
			boundReadout: { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0, dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false, restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false },
			selection: { clear(){}, prune(){}, isEmpty: true }, selectionDeleteKeys: { reset(){} },
			erased: [], erasePieces: new Set(), eraseFrom: [], eraseWhole: true, predReal: [], predLastTail: [],
			camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
			view,
			filePath: () => PATH, updateHandwritingPageClass(){}, repaintPath(){}, updateExtent(){}, recordCommitDiagnostics(){},
			scheduleRepaint(){}, hidePenCursor(){}, hideEraserCursor(){}, showEraserCursor(){}, schedulePresentProbe(){}, drawPredictedTail(){},
			syncCamera(){}, recordPenDownState(){}, ensurePenTools(){}, startFrameTicker(){}, stopFrameTicker(){}, probeSample(){},
			backingNow: () => 1, dispatchInk: (op: InkOp) => ops.push(op),
			lineAnchorState: anchors,
		});
		const wrap = {
			isConnected: true,
			getBoundingClientRect: () => ({ left: LEFT, top: TOP, right: LEFT + lay.cssWidth, bottom: TOP + lay.cssHeight }),
		} as unknown as HTMLElement;
		unlist = listBlock(view as never, {
			sourcePath: PATH,
			picturePath: "Original.block1.svg",
			wrap,
			pageId: BLOCK_1,
			layout: () => lay,
			pen: { page: () => liveBlockPage(BLOCK_1) ?? base, fontZoom: () => 1, dpr: () => 1, wet: () => null },
		});
		const draw = (points: Array<[number, number]>, buttons = 1): void => {
			const [x0, y0] = points[0]!;
			v.penDown({ x: x0, y: y0, pressure: 0.5, timestamp: 0 }, { pointerType: "pen", pointerId: 7, buttons, button: 0, clientX: x0, clientY: y0 });
			points.slice(1).forEach(([x, y], i) => {
				const t = (i + 1) * 8;
				v.penRaw([{ x, y, pressure: 0.5, timestamp: t }], { timeStamp: t, shiftKey: false });
			});
			v.penUp({ type: "pointerup", pointerType: "pen", pointerId: 7, buttons: 0, pressure: 0 });
		};
		return { v, ops, draw };
	}

	const keep = line("keep", 50, 200);
	const far = line("far", 880, 928);
	const widened = (): PageData => blockOf([keep, far], { width: rightOf(far) + BLOCK_EMPTY_ROWS * ROW, height: 3 * ROW, madeWidth: MADE });

	it("on a phone-width pane, the eraser's lift on the stroke that widened the block leaves the stroke kept where it was on screen", () => {
		const page = widened();
		lay = blockLayout(page.blockBox!, PHONE.room, ROW, 1, PHONE)!;
		expect(lay.cam.zoom, "premise: drawn scaled to the pane").toBeLessThan(PHONE.room / MADE);
		const { draw } = rig(page);
		const before = shown(page, keep, PHONE.room, PHONE);
		draw([at(895, 30), at(915, 30)], 32);
		const now = liveBlockPage(BLOCK_1)!;
		expect(now.strokes.map((s) => s.id), "premise: the far stroke is erased").toEqual(["keep"]);
		expect(shown(now, keep, PHONE.room, PHONE), "the kept stroke stays where it was on screen").toEqual(before);
	});

	it("control: on a pane that fits the box the eraser's lift narrows the box back, as at base", () => {
		const page = widened();
		lay = blockLayout(page.blockBox!, MADE, ROW, 1, DESK)!;
		expect(lay.cam.zoom, "premise: drawn 1:1").toBe(1);
		const { draw } = rig(page);
		const before = shown(page, keep, MADE, DESK);
		draw([at(895, 30), at(915, 30)], 32);
		const now = liveBlockPage(BLOCK_1)!;
		expect(now.strokes.map((s) => s.id), "premise: the far stroke is erased").toEqual(["keep"]);
		expect(now.blockBox!.width, "the box narrows back to its made width").toBe(MADE);
		expect(shown(now, keep, MADE, DESK)).toEqual(before);
	});

	it("on a phone-width pane, the pen stroke after that erase leaves the stroke kept where it was on screen too", () => {
		const page = widened();
		lay = blockLayout(page.blockBox!, PHONE.room, ROW, 1, PHONE)!;
		const { draw } = rig(page);
		const before = shown(page, keep, PHONE.room, PHONE);
		draw([at(895, 30), at(915, 30)], 32);
		lay = blockLayout(liveBlockPage(BLOCK_1)!.blockBox!, PHONE.room, ROW, 1, PHONE)!;
		draw([at(300, 40), at(320, 45), at(340, 40)]);
		const now = liveBlockPage(BLOCK_1)!;
		expect(now.strokes, "premise: the far stroke is erased and a new one written").toHaveLength(2);
		expect(shown(now, keep, PHONE.room, PHONE), "the kept stroke stays where it was on screen").toEqual(before);
	});

	it("a box whose width is a hair under a hundredth, so its floored cap lands over it, is held the same way", () => {
		const page = widened();
		for (let hundredths = 100000; hundredths < 110000; hundredths++) {
			page.blockBox!.width = (hundredths / 100) * (1 - Number.EPSILON / 2);
			lay = blockLayout(page.blockBox!, PHONE.room, ROW, 1, PHONE)!;
			if (lay.cap > page.blockBox!.width) break;
		}
		expect(lay.cap, "premise: the cap is over the width").toBeGreaterThan(page.blockBox!.width);
		const { draw } = rig(page);
		draw([at(895, 30), at(915, 30)], 32);
		const now = liveBlockPage(BLOCK_1)!;
		expect(now.strokes.map((s) => s.id), "premise: the far stroke is erased").toEqual(["keep"]);
		expect(now.blockBox!.width).toBe(page.blockBox!.width);
	});

	it("control: a box drawn 1:1 exactly to the pane's edge narrows back at the eraser's lift, as at base", () => {
		const page = widened();
		const pane: BlockPane = { room: page.blockBox!.width, infinite: false };
		lay = blockLayout(page.blockBox!, MADE, ROW, 1, pane)!;
		expect([lay.cam.zoom, lay.cap <= page.blockBox!.width], "premise: 1:1, the box out to its cap").toEqual([1, true]);
		const { draw } = rig(page);
		draw([at(895, 30), at(915, 30)], 32);
		expect(liveBlockPage(BLOCK_1)!.blockBox!.width).toBe(MADE);
	});

	it("control: in a block drawn scaled to the text, a pen stroke past the box still widens it to the stroke plus its room", () => {
		const page = blockOf([keep], { width: MADE, height: 3 * ROW });
		lay = blockLayout(page.blockBox!, 350, ROW, 1, { room: 500, infinite: false })!;
		expect([lay.cam.zoom, lay.cap], "premise: drawn at half size, with room to widen").toEqual([0.5, 1000]);
		const { draw } = rig(page);
		draw([at(600, 30), at(700, 30), at(800, 30)]);
		const now = liveBlockPage(BLOCK_1)!;
		expect(now.strokes, "premise: the stroke is in the block").toHaveLength(2);
		expect(now.blockBox).toMatchObject({ width: rightOf(now.strokes[1]!) + BLOCK_EMPTY_ROWS * ROW, madeWidth: MADE });
	});

	it("control: a pen stroke in a block drawn 1:1, out to the pane's edge and short of it, saves the same bytes as at base", () => {
		vi.setSystemTime(0);
		const bytes: string[] = [];
		const widths: number[] = [];
		for (const room of [1000, 1100]) {
			for (const to of [340, 980, 1300]) {
				const page = blockOf([keep], { width: 1000, height: 3 * ROW, madeWidth: MADE });
				lay = blockLayout(page.blockBox!, MADE, ROW, 1, { room, infinite: false })!;
				expect([lay.cam.zoom, lay.cap], "premise: drawn 1:1").toEqual([1, room]);
				const { draw } = rig(page);
				setBlockSaves({ schedule: (_id, data) => void bytes.push(serializePage(data).replace(data.strokes[1]!.id, "new")) });
				bindBlockPermission(() => true);
				draw([at(300, 30), at((300 + to) / 2, 36), at(to, 30)]);
				widths.push(liveBlockPage(BLOCK_1)!.blockBox!.width);
				unlist?.();
				setBlockSaves(null);
			}
		}
		expect(bytes, "premise: one save for each stroke").toHaveLength(6);
		expect([widths[0], widths[3]], "a short stroke narrows the box, as at base").toEqual([MADE, MADE]);
		const saved = createHash("sha256").update(new TextEncoder().encode(bytes.join("\n"))).digest("hex");
		expect(saved, `saved bytes ${saved}`).toBe("2fab5d6726e49f5281f7f1bf8fbb2a871891865e15c4f467c0ea71b4feefa425");
	});

	it("control: on the same phone-width pane an Undo of the widening stroke still narrows the box, as at base", () => {
		const page = blockOf([keep], { width: MADE, height: 3 * ROW });
		lay = blockLayout(page.blockBox!, MADE, ROW, 1, DESK)!;
		const { v, ops, draw } = rig(page);
		draw([at(600, 30), at(750, 30), at(900, 30)]);
		const grown = liveBlockPage(BLOCK_1)!;
		expect(grown.blockBox!.width, "premise: the stroke widened the box").toBeGreaterThan(MADE);
		lay = blockLayout(grown.blockBox!, PHONE.room, ROW, 1, PHONE)!;
		expect(lay.cam.zoom, "premise: drawn scaled to the phone pane").toBeLessThan(PHONE.room / MADE);
		v.applyInkOp(invertInkOp(ops[0]!));
		const now = liveBlockPage(BLOCK_1)!;
		expect(now.strokes.map((s) => s.id), "premise: the Undo took the stroke out").toEqual(["keep"]);
		expect(now.blockBox!.width, "the Undo narrows the box back to its made width").toBe(MADE);
	});
});
