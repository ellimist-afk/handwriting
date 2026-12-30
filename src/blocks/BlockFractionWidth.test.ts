import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, type PageData } from "../model/PageData";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";
import { blockAt, remeasureBlocks } from "./BlockHits";

const ROW = 24;
const BLOCK = "11111111-2222-3333-4444-555555555555.block1";
const DPR = 2;

interface FakeEl {
	style: Record<string, string>;
	children: FakeEl[];
	width: number;
	height: number;
	isConnected: boolean;
	backing: number;
	readonly clientWidth: number;
	createEl(tag: string): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	getContext(): CanvasRenderingContext2D;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

let column = 0;
let left = 0;
let paneWidth = 0;
let zoom = 1;

const addedTo = (e: FakeEl): number => parseFloat(/calc\(100% \+ ([0-9.e+-]+)px\)/.exec(e.style.width ?? "")?.[1] ?? "0") || 0;
const laidOut = (e: FakeEl): number => column + addedTo(e);

function el(): FakeEl {
	const noop = (): void => {};
	const e: FakeEl = {
		style: {},
		children: [],
		width: 0,
		height: 0,
		isConnected: true,
		backing: 0,
		get clientWidth() {
			return Math.round(left + laidOut(e)) - Math.round(left);
		},
		createEl() {
			const c = el();
			e.children.push(c);
			return c;
		},
		setCssStyles(styles) {
			Object.assign(e.style, styles);
		},
		getContext: () => new Proxy({}, { get: (_t, key) => (key === "setTransform" ? (a: number) => void (e.backing = a) : noop), set: () => true }) as CanvasRenderingContext2D,
		getBoundingClientRect: () => ({ left: left * zoom, top: 0, right: (left + laidOut(e)) * zoom, bottom: 500 * zoom, width: laidOut(e) * zoom, height: 500 * zoom }),
	};
	return e;
}

const measures: Array<{ read: () => unknown; write: (m: unknown) => void }> = [];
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
const host = { rowPx: () => ROW, guideColor: () => "#999999", infiniteCanvas: () => false } as unknown as BlockEmbedHost;

function settle(): void {
	for (let i = 0; i < 5 && measures.length > 0; i++) for (const m of measures.splice(0)) m.write(m.read());
}

function remeasure(): void {
	remeasureBlocks(view);
	settle();
}

let made: { widget: BlockInkWidget; wrap: FakeEl } | null = null;

function drawn(box: { width: number; madeWidth?: number }): FakeEl {
	const page = { ...emptyPage(BLOCK), surface: "block" } as PageData;
	page.blockBox = { height: 3 * ROW, ...box };
	page.strokes = [];
	const widget = new BlockInkWidget(BLOCK, "s1", page, host);
	const wrap = widget.toDOM(view) as unknown as FakeEl;
	made = { widget, wrap };
	settle();
	return wrap.children[2]!;
}

function windowWith(style: boolean): void {
	const getComputedStyle = (e: FakeEl): { width: string } => ({ width: `${Number(laidOut(e).toPrecision(6))}px` });
	vi.stubGlobal("window", style ? { devicePixelRatio: DPR, getComputedStyle } : { devicePixelRatio: DPR });
}

beforeEach(() => {
	measures.length = 0;
	column = 600;
	left = 0;
	paneWidth = 1000;
	zoom = 1;
	vi.stubGlobal("createDiv", () => el());
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe(): void {}
			unobserve(): void {}
			disconnect(): void {}
		}
	);
	vi.stubGlobal(
		"MutationObserver",
		class {
			observe(): void {}
			disconnect(): void {}
		}
	);
});

afterEach(() => {
	made?.widget.destroy(made.wrap as unknown as HTMLElement);
	made = null;
	vi.unstubAllGlobals();
});

for (const style of [true, false]) {
	describe(`a block in a column with a fraction of a px, the css width ${style ? "read from the style" : "not to be read"}`, () => {
		it("at 100 percent every column from 200 to 900 css px, by 64ths, backs the canvases at exactly the device ratio", { timeout: 60_000 }, () => {
			windowWith(style);
			const pen = drawn({ width: 150 });
			let fractions = 0;
			const wrong: string[] = [];
			for (const start of [0, 0.5]) {
				left = start;
				for (let step = 200 * 64; step <= 900 * 64; step++) {
					column = step / 64;
					remeasure();
					const css = parseFloat(pen.style.width!);
					if (css !== column) fractions++;
					if (pen.backing !== DPR || pen.width !== css * DPR) wrong.push(`${column} at ${left}: backing ${pen.backing}`);
				}
			}
			expect(fractions, "premise: the browser's whole px differ from the column").toBeGreaterThan(80_000);
			expect(wrong.length, `first: ${wrong.slice(0, 3).join("; ")}`).toBe(0);
		});

		it("at 100 percent a pane gone from wide to narrow: a widened block ends at the new pane's right edge", () => {
			windowWith(style);
			for (const narrow of [230.4, 250.5, 260.5]) {
				column = 600;
				left = 200;
				paneWidth = 1000;
				drawn({ width: 800, madeWidth: 600 });
				const right = (): number => left + blockAt(view, left + 5, 5)!.layout()!.cssWidth;
				expect(right(), "premise: out to the wide pane's edge").toBe(1000);
				column = narrow;
				left = 20.25;
				paneWidth = 320;
				remeasure();
				remeasure();
				expect(Math.abs(right() - paneWidth), `column ${narrow}: the block ends at ${right()}, the pane at ${paneWidth}`).toBeLessThanOrEqual(1);
				made!.widget.destroy(made!.wrap as unknown as HTMLElement);
				made = null;
			}
		});
	});
}

it("at 200 percent a column with a fraction of a px backs the canvases at twice the device ratio", () => {
	windowWith(true);
	zoom = 2;
	const pen = drawn({ width: 150 });
	const wrong: string[] = [];
	for (let step = 200 * 8; step <= 900 * 8; step++) {
		column = step / 8;
		remeasure();
		const css = parseFloat(pen.style.width!);
		if (Math.abs(pen.backing - 2 * DPR) > 1e-3 || pen.width !== css * 2 * DPR) wrong.push(`${column}: backing ${pen.backing}`);
	}
	expect(wrong.length, `first: ${wrong.slice(0, 3).join("; ")}`).toBe(0);
});
