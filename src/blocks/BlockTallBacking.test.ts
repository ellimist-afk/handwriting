import type { EditorView } from "@codemirror/view";
import { Platform } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backingScale } from "../inline/ZoomScale";
import { emptyPage, type PageData } from "../model/PageData";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";
import { blockAt } from "./BlockHits";
import { bindBlockPermission, liveBlockPage, setBlockSaves } from "./BlockInkSession";
import { BlockPenContact } from "./BlockPenContact";

const BLOCK = "11111111-2222-3333-4444-555555555555.block1";
const WIDTH = 800;
const ROW = 24;
const DPR = 2;
const LARGEST = 16_000_000;

interface FakeEl {
	style: Record<string, string>;
	children: FakeEl[];
	width: number;
	height: number;
	isConnected: boolean;
	scale: number;
	marks: Array<{ x: number; y: number }>;
	readonly clientWidth: number;
	createEl(tag: string): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	getContext(): CanvasRenderingContext2D;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

let zoom = 1;
let paneWidth = WIDTH;
let measures: Array<{ read: () => unknown; write: (m: unknown) => void }> = [];
let made: Array<{ widget: BlockInkWidget; wrap: FakeEl }> = [];

function el(): FakeEl {
	const noop = (): void => {};
	const ctx = (e: FakeEl): CanvasRenderingContext2D => {
		const mark = (x: number, y: number): void => void e.marks.push({ x: x * e.scale, y: y * e.scale });
		const drawn: Record<string, unknown> = { canvas: e, setTransform: (a: number) => void (e.scale = a), moveTo: mark, lineTo: mark, arc: mark, ellipse: mark, quadraticCurveTo: (_x: number, _y: number, x: number, y: number) => mark(x, y), bezierCurveTo: (_a: number, _b: number, _c: number, _d: number, x: number, y: number) => mark(x, y) };
		return new Proxy({}, { get: (_t, key) => drawn[String(key)] ?? noop, set: () => true }) as CanvasRenderingContext2D;
	};
	const e: FakeEl = {
		style: {},
		children: [],
		width: 0,
		height: 0,
		isConnected: true,
		scale: 0,
		marks: [],
		get clientWidth() {
			return WIDTH + (parseFloat(/calc\(100% \+ ([0-9.e+-]+)px\)/.exec(e.style.width ?? "")?.[1] ?? "0") || 0);
		},
		createEl() {
			const c = el();
			e.children.push(c);
			return c;
		},
		setCssStyles(styles) {
			Object.assign(e.style, styles);
		},
		getContext: () => ctx(e),
		getBoundingClientRect: () => {
			const w = e.clientWidth * zoom;
			const h = (parseFloat(e.style.height ?? "0") || 0) * zoom;
			return { left: 0, top: 0, right: w, bottom: h, width: w, height: h };
		},
	};
	return e;
}

const scroller = {
	clientLeft: 0,
	get clientWidth() {
		return paneWidth;
	},
	querySelector: () => null,
	getBoundingClientRect: () => ({ left: 0, top: 0, right: paneWidth * zoom, bottom: 800, width: paneWidth * zoom, height: 800 }),
	clientHeight: 800,
	scrollHeight: Number.NaN,
	scrollTop: 0,
	scrollLeft: 0,
};
const view = { requestMeasure: (m: { read?: () => unknown; write?: (x: unknown) => void }) => void (m.write && measures.push(m as never)), scrollDOM: scroller } as unknown as EditorView;

function drawn(rows: number, id = BLOCK): FakeEl[] {
	for (const { widget, wrap } of made.splice(0)) widget.destroy(wrap as unknown as HTMLElement);
	const page = { ...emptyPage(id), surface: "block" } as PageData;
	page.blockBox = { width: WIDTH, height: rows * ROW };
	page.strokes = [];
	const host = { rowPx: () => ROW, guideColor: () => "#999999" } as unknown as BlockEmbedHost;
	const widget = new BlockInkWidget(id, "s1", page, host);
	const wrap = widget.toDOM(view) as unknown as FakeEl;
	made.push({ widget, wrap });
	for (let i = 0; i < 5 && measures.length > 0; i++) for (const m of measures.splice(0)) m.write(m.read());
	const canvases = wrap.children.slice(0, 3);
	expect(canvases.map((c) => [c.style.width, c.style.height]), "premise: 800 css px wide, 24 to a row").toEqual(canvases.map(() => [`${WIDTH}px`, `${rows * ROW}px`]));
	return canvases;
}

function wetAfterPenDown(): FakeEl {
	const hit = blockAt(view, 10, 10)!;
	const contact = BlockPenContact.start(hit, { x: 10, y: 10, pressure: 0.5, timestamp: 0 } as never, { clientX: 10, clientY: 10, pointerType: "pen" }, 1, false)!;
	const wet = made[0]!.wrap.children[3]!;
	contact.cancel();
	return wet;
}

function atItsScale(c: FakeEl): void {
	expect(Math.abs(c.width - parseFloat(c.style.width!) * c.scale), "px across").toBeLessThanOrEqual(0.5);
	expect(Math.abs(c.height - parseFloat(c.style.height!) * c.scale), "px down").toBeLessThanOrEqual(0.5);
}

beforeEach(() => {
	measures = [];
	made = [];
	zoom = 1;
	paneWidth = WIDTH;
	Platform.isMobileApp = true;
	vi.stubGlobal("createDiv", () => el());
	vi.stubGlobal("window", { devicePixelRatio: DPR });
	vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} });
	vi.stubGlobal("MutationObserver", class { observe(): void {} disconnect(): void {} });
	setBlockSaves({ schedule: () => {} });
	bindBlockPermission(() => true);
});

afterEach(() => {
	for (const { widget, wrap } of made.splice(0)) widget.destroy(wrap as unknown as HTMLElement);
	Platform.isMobileApp = false;
	setBlockSaves(null);
	vi.unstubAllGlobals();
});

describe("a tall block at 100 percent on a phone or a tablet, device ratio 2", () => {
	for (const rows of [131, 160, 208]) {
		it(`${rows} rows: every canvas has the device ratio`, () => {
			for (const c of drawn(rows)) expect([c.scale, c.width, c.height]).toEqual([DPR, WIDTH * DPR, rows * ROW * DPR]);
		});
	}

	for (const rows of [209, 400]) {
		it(`${rows} rows: every canvas holds as much of 16,000,000 px as whole px allow, and no more`, () => {
			for (const c of drawn(rows)) {
				atItsScale(c);
				expect(c.width * c.height).toBeLessThanOrEqual(LARGEST);
				expect(c.width * c.height, "no softer than it has to be").toBeGreaterThan(LARGEST * 0.997);
			}
		});
	}

	it("control: 129 and 130 rows have the device ratio", () => {
		for (const rows of [129, 130]) expect(drawn(rows).map((c) => c.scale)).toEqual([DPR, DPR, DPR]);
	});

	it("control: on a desktop every height has the device ratio", () => {
		Platform.isMobileApp = false;
		for (const rows of [129, 131, 208, 209, 400]) expect(drawn(rows).map((c) => c.scale)).toEqual([DPR, DPR, DPR]);
	});
});

describe("a tall block in a zoomed note on a phone or a tablet", () => {
	it("a zoom in adds sharpness inside 10,000,000 px only, and never takes any from the device ratio", () => {
		zoom = 2;
		const short = backingScale(DPR, 2, WIDTH, 60 * ROW, true);
		expect(short, "premise: 60 rows take part of the zoom").toBeGreaterThan(DPR);
		expect(drawn(60)[2]!.scale, "60 rows, as note ink").toBe(short);
		for (const rows of [131, 160, 208]) expect(drawn(rows)[2]!.scale, `${rows} rows`).toBe(DPR);
	});

	it("control: at 50 percent every height inside the note's budget is backed as note ink is there", () => {
		zoom = 0.5;
		expect(drawn(400)[2]!.scale, "premise: 400 rows are inside the note's budget").toBe(DPR / 2);
		for (const rows of [60, 160, 208, 400]) expect(drawn(rows)[2]!.scale, `${rows} rows`).toBe(backingScale(DPR, 0.5, WIDTH, rows * ROW, true));
	});

	it("208 rows at 99, 90 and 50 percent: the device ratio times the zoom", () => {
		for (const k of [0.99, 0.9, 0.5]) {
			zoom = k;
			for (const c of drawn(208)) {
				expect(c.scale, `at ${k}`).toBeCloseTo(DPR * k, 9);
				atItsScale(c);
			}
		}
	});

	it("900 rows at 50 percent, past 16,000,000 px there: as much of it as whole px allow, and no more", () => {
		zoom = 0.5;
		const c = drawn(900)[2]!;
		atItsScale(c);
		expect(c.width * c.height).toBeLessThanOrEqual(LARGEST);
		expect(c.width * c.height, "no softer than it has to be").toBeGreaterThan(LARGEST * 0.997);
	});

	it("zoomed out a percent at a time from 100 to 50, no height gets softer by more than the zoom's own step", () => {
		const steps: string[] = [];
		for (const rows of [131, 160, 208, 400, 900]) {
			let last = Number.NaN;
			for (let percent = 100; percent >= 50; percent--) {
				zoom = percent / 100;
				const now = drawn(rows)[2]!.scale;
				if (now > last + 1e-9 || last - now > DPR / 100 + 1e-9) steps.push(`${rows} rows, ${last} to ${now} at ${percent} percent`);
				last = now;
			}
		}
		expect(steps).toEqual([]);
	});

	it("at 50 to 300 percent no canvas holds more than 16,000,000 px, the wet one included", () => {
		const over: string[] = [];
		for (const k of [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3]) {
			zoom = k;
			for (const pane of [800, 1366]) {
				paneWidth = pane;
				for (let rows = 3; rows <= 900; rows += 13) for (const c of [...drawn(rows), wetAfterPenDown()]) if (c.width * c.height > LARGEST) over.push(`${rows} rows at ${k}: ${c.width} x ${c.height}`);
			}
		}
		expect(over.length, over.slice(0, 4).join("; ")).toBe(0);
	});
});

describe("the wet line in a block", () => {
	it("control: on a desktop at any height, and on a phone or a tablet up to 208 rows: its canvas and its draw scale are the device ratio's, zoomed or not", () => {
		for (const k of [1, 0.5, 2, 3]) {
			zoom = k;
			for (const [mobile, heights] of [[false, [20, 131, 208, 209, 400]], [true, [20, 131, 160, 208]]] as const) {
				Platform.isMobileApp = mobile;
				for (const rows of heights) {
					drawn(rows);
					const wet = wetAfterPenDown();
					expect([wet.scale, wet.width, wet.height], `mobile ${mobile}, ${rows} rows at ${k}`).toEqual([DPR, WIDTH * DPR, rows * ROW * DPR]);
				}
			}
		}
	});

	for (const rows of [209, 400]) {
		it(`on a phone or a tablet, ${rows} rows at 100 percent: the canvas and the draw scale of the ink, 16,000,000 px and no more`, () => {
			const ink = drawn(rows)[2]!;
			const wet = wetAfterPenDown();
			expect(wet.width * wet.height).toBeLessThanOrEqual(LARGEST);
			expect([wet.scale, wet.width, wet.height]).toEqual([ink.scale, ink.width, ink.height]);
		});
	}

	it("on a phone or a tablet, 400 rows: the line written near the bottom lands on the same px once it is ink", () => {
		const id = "11111111-2222-3333-4444-555555555555.block2";
		const ink = drawn(400, id)[2]!;
		const at = (i: number) => ({ x: 100 + i * 10, y: 396 * ROW + 12, pressure: 0.5, timestamp: i * 8 }) as never;
		const contact = BlockPenContact.start(blockAt(view, 10, 10)!, at(0), { clientX: 100, clientY: 396 * ROW + 12, pointerType: "pen" }, 1, false)!;
		contact.move(Array.from({ length: 40 }, (_, i) => at(i + 1)));
		const wet = made[0]!.wrap.children[3]!;
		const span = (c: FakeEl): number[] => {
			const xs = c.marks.map((m) => m.x);
			const ys = c.marks.map((m) => m.y);
			return [Math.min(...xs), Math.max(...xs), (Math.min(...ys) + Math.max(...ys)) / 2];
		};
		expect(wet.marks.length, "premise: the wet line is drawn").toBeGreaterThan(10);
		const line = span(wet);
		ink.marks.length = 0;
		contact.lift();
		expect(liveBlockPage(id)!.strokes, "premise: the line is ink").toHaveLength(1);
		expect(ink.style.height, "premise: the block kept its height").toBe(`${400 * ROW}px`);
		expect(ink.marks.length, "premise: the ink is drawn").toBeGreaterThan(10);
		const after = span(ink);
		line.forEach((v, i) => expect(Math.abs(v - after[i]!), `wet ${line}, ink ${after}`).toBeLessThanOrEqual(3));
	});

	it("a system that gives its canvas no context at a pen-down: the stroke is saved once and drawn at the lift, and the next one has its live line again", () => {
		const id = "11111111-2222-3333-4444-555555555555.block3";
		const saves: string[] = [];
		setBlockSaves({ schedule: (pageId) => void saves.push(pageId) });
		const ink = drawn(20, id)[2]!;
		const wrap = made[0]!.wrap, createEl = wrap.createEl;
		let refused = true;
		wrap.createEl = (tag) => {
			const c = createEl.call(wrap, tag), given = c.getContext;
			c.getContext = () => (refused ? null : given()) as CanvasRenderingContext2D;
			return c;
		};
		const write = (row: number): { wet: number; ink: number } => {
			const at = (i: number) => ({ x: 100 + i * 10, y: row * ROW + 12, pressure: 0.5, timestamp: i * 8 }) as never;
			const contact = BlockPenContact.start(blockAt(view, 10, 10)!, at(0), { clientX: 100, clientY: row * ROW + 12, pointerType: "pen" }, 1, false)!;
			contact.move(Array.from({ length: 20 }, (_, i) => at(i + 1)));
			const wet = made[0]!.wrap.children[3]!.marks.length;
			ink.marks.length = 0;
			expect(contact.lift()?.type, "the lift is no step for Undo").toBe("add");
			return { wet, ink: ink.marks.length };
		};
		const first = write(2);
		expect(liveBlockPage(id)!.strokes, "the stroke is not in the block").toHaveLength(1);
		expect(saves, "the stroke was not saved once").toEqual([id]);
		expect(first.wet, "premise: no live line").toBe(0);
		expect(first.ink, "the stroke is not drawn at the lift").toBeGreaterThan(5);
		refused = false;
		expect(write(5).wet, "the next stroke has no live line").toBeGreaterThan(5);
		expect(liveBlockPage(id)!.strokes).toHaveLength(2);
	});

	it("out to the edge of a pane wider than the block, on a phone or a tablet: it holds 16,000,000 px and no more", () => {
		paneWidth = 1000;
		expect(drawn(208)[2]!.scale, "premise: the ink has the device ratio").toBe(DPR);
		const wet = wetAfterPenDown();
		expect(wet.style.width, "premise: the wet line reaches the pane's edge").toBe("1000px");
		atItsScale(wet);
		expect(wet.width * wet.height).toBeLessThanOrEqual(LARGEST);
		expect(wet.width * wet.height, "no softer than it has to be").toBeGreaterThan(LARGEST * 0.997);
	});
});
