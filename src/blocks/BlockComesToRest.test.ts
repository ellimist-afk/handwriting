import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyPage, type PageData } from "../model/PageData";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";
import { blockAt } from "./BlockHits";

const ROW = 24;
const STRIP = ((1 + Math.sqrt(5)) / 2) * ROW;
const BLOCK = "11111111-2222-3333-4444-555555555555.block1";
const STEPS = 3;

interface FakeEl {
	style: Record<string, string>;
	children: FakeEl[];
	width: number;
	height: number;
	isConnected: boolean;
	readonly clientWidth: number;
	createEl(): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	getContext(): null;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

let margin = 0;
let column = 0;
let pane = 0;
let zoom = 1;

const snap = (v: number): number => Math.floor(v * 64) / 64;
const laidOut = (e: FakeEl): number => snap(column + (parseFloat(/calc\(100% \+ ([0-9.e+-]+)px\)/.exec(e.style.width ?? "")?.[1] ?? "0") || 0));
const startOf = (e: FakeEl): number => margin + snap(parseFloat(e.style.left ?? "0") || 0);

function el(): FakeEl {
	const e: FakeEl = {
		style: {},
		children: [],
		width: 0,
		height: 0,
		isConnected: true,
		get clientWidth() {
			return Math.round(startOf(e) + laidOut(e)) - Math.round(startOf(e));
		},
		createEl() {
			const c = el();
			e.children.push(c);
			return c;
		},
		setCssStyles(styles) {
			Object.assign(e.style, styles);
		},
		getContext: () => null,
		getBoundingClientRect: () => ({ left: startOf(e) * zoom, top: 0, right: (startOf(e) + laidOut(e)) * zoom, bottom: 500 * zoom, width: laidOut(e) * zoom, height: 500 * zoom }),
	};
	return e;
}

const measures: Array<{ read: () => unknown; write: (m: unknown) => void }> = [];
const scroller = {
	clientLeft: 0,
	get clientWidth() {
		return pane;
	},
	querySelector: () => null,
	getBoundingClientRect: () => ({ left: 0, top: 0, right: pane * zoom, bottom: 800 * zoom, width: pane * zoom, height: 800 * zoom }),
	clientHeight: 800,
	scrollHeight: Number.NaN,
	scrollTop: 0,
	scrollLeft: 0,
};
const view = { requestMeasure: (m: { read?: () => unknown; write?: (x: unknown) => void }) => void (m.write && measures.push(m as never)), scrollDOM: scroller } as unknown as EditorView;
let resized: () => void = () => {};

beforeEach(() => {
	measures.length = 0;
	vi.stubGlobal("createDiv", () => el());
	vi.stubGlobal("window", { devicePixelRatio: 2, getComputedStyle: (e: FakeEl) => ({ width: `${Number(laidOut(e).toPrecision(6))}px` }) });
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(run: () => void) {
				resized = run;
			}
			observe(): void {}
			unobserve(): void {}
			disconnect(): void {}
		}
	);
	vi.stubGlobal("MutationObserver", class {
		observe(): void {}
		disconnect(): void {}
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

function rests(box: NonNullable<PageData["blockBox"]>, infinite: boolean, most: number): { steps: number; frame: number; dom: number; start: number } {
	const page = { ...emptyPage(BLOCK), surface: "block", blockBox: box } as PageData;
	const widget = new BlockInkWidget(BLOCK, "s1", page, { rowPx: () => ROW, guideColor: () => "#999999", infiniteCanvas: () => infinite } as unknown as BlockEmbedHost);
	measures.length = 0;
	zoom = 1;
	const wrap = widget.toDOM(view) as unknown as FakeEl;
	let steps = run(wrap, most);
	const out = { frame: blockAt(view, startOf(wrap) + 2, 5)!.layout()!.cssWidth, dom: laidOut(wrap), start: startOf(wrap) };
	for (zoom of [1.5, 0.6, 1]) {
		resized();
		steps = Math.max(steps, run(wrap, most));
	}
	widget.destroy(wrap as unknown as HTMLElement);
	return { steps, ...out };
}

function run(wrap: FakeEl, most: number): number {
	let steps = 0;
	while (measures.length > 0 && steps < most) {
		const was = laidOut(wrap);
		for (const m of measures.splice(0)) m.write(m.read());
		steps++;
		if (laidOut(wrap) !== was) resized();
	}
	return steps;
}

it("a pane made narrower by half a px at a time: the block follows its text, and rests after each", () => {
	margin = 60;
	pane = 1000;
	column = 880;
	zoom = 1;
	const page = { ...emptyPage(BLOCK), surface: "block", blockBox: { width: STRIP + 880, height: 3 * ROW, strip: STRIP } } as PageData;
	const widget = new BlockInkWidget(BLOCK, "s1", page, { rowPx: () => ROW, guideColor: () => "#999999", infiniteCanvas: () => false } as unknown as BlockEmbedHost);
	const wrap = widget.toDOM(view) as unknown as FakeEl;
	run(wrap, 20);
	const wrong: string[] = [];
	for (let step = 1; step <= 200; step++) {
		pane = 1000 - step / 2;
		column = pane - 120;
		resized();
		const steps = run(wrap, 20);
		const layout = blockAt(view, startOf(wrap) + 2, 5)!.layout()!;
		const past = startOf(wrap) + layout.cssWidth - (margin + column);
		if (steps > STEPS || Math.abs(past) > 1 + 1 / 32) wrong.push(`${column}: ${steps} measures, the frame ends ${past} px past the text`);
	}
	widget.destroy(wrap as unknown as HTMLElement);
	expect(wrong.length, wrong.slice(0, 3).join("; ")).toBe(0);
});

it.each([
	[20, -0.09],
	[20, 0.09],
	[60, -0.09],
	[60, 0.09],
	[163.6, -0.03],
	[163.6, 0.03],
])("%f px left of the text, a pane that creeps by %f px at a time, less than a read tells from rounding: the block follows it", (left, by) => {
	margin = left;
	zoom = 1;
	const start = 620;
	pane = start;
	column = pane - 2 * left;
	const made = Math.round(column);
	const page = { ...emptyPage(BLOCK), surface: "block", blockBox: { width: STRIP + made, height: 3 * ROW, strip: STRIP } } as PageData;
	const widget = new BlockInkWidget(BLOCK, "s1", page, { rowPx: () => ROW, guideColor: () => "#999999", infiniteCanvas: () => false } as unknown as BlockEmbedHost);
	const wrap = widget.toDOM(view) as unknown as FakeEl;
	run(wrap, 20);
	const wrong: string[] = [];
	for (let step = 1; step <= 400; step++) {
		pane = start + step * by;
		column = pane - 2 * left;
		for (let i = 0; i < 3; i++) {
			resized();
			run(wrap, 20);
		}
		const off = blockAt(view, startOf(wrap) + 2, 5)!.layout()!.cssWidth - laidOut(wrap);
		if (Math.abs(off) > 1.2) wrong.push(`pane ${pane.toFixed(2)}: the frame ends ${off.toFixed(2)} px past its DOM`);
	}
	widget.destroy(wrap as unknown as HTMLElement);
	expect(wrong.length, `first: ${wrong[0]}; last: ${wrong[wrong.length - 1]}`).toBe(0);
});

const PANES = [390, 620, 1033, 1401];
it.each([0, 8, 16.25, 20, 32, 38, 38.7, 60, 163.6])("%f px left of the text: a block rests after a few measures at every fraction of a px, and its DOM covers its frame", (left) => {
	margin = left;
	const wrong: string[] = [];
	let cells = 0;
	for (const width of PANES) {
		pane = width;
		for (let step = 0; step < 64; step++) {
			column = width - 2 * left - step / 64;
			const text = Math.round(column);
			const boxes: [string, NonNullable<PageData["blockBox"]>][] = [
				["as made", { width: STRIP + text, height: 3 * ROW, strip: STRIP }],
				["narrower", { width: STRIP + 200, height: 3 * ROW, strip: STRIP }],
				["widened", { width: STRIP + text + 150.37, height: 3 * ROW, madeWidth: STRIP + text, strip: STRIP }],
				["widened to five times the text it was made at", { width: STRIP + 5 * text + 0.41, height: 3 * ROW, madeWidth: STRIP + text, strip: STRIP }],
				["made wider than the text", { width: STRIP + text + 333, height: 3 * ROW, strip: STRIP }],
				["made with no strip", { width: text, height: 3 * ROW }],
			];
			for (const [name, box] of boxes) {
				for (const infinite of [false, true]) {
					cells++;
					const got = rests(box, infinite, 20);
					const covered = infinite ? Math.min(got.frame, pane - got.start) : got.frame;
					if (got.steps > STEPS || covered - got.dom > 1.5) wrong.push(`${name}, pane ${width}, text ${column}, canvas ${infinite}: ${got.steps} measures, frame ${got.frame}, DOM ${got.dom}`);
				}
			}
		}
	}
	expect(cells, "premise").toBe(PANES.length * 64 * 12);
	const endless = wrong.filter((w) => w.includes(": 20 measures")).length;
	expect(wrong.length, `of ${cells}, ${endless} never rest; first and last: ${[...wrong.slice(0, 3), ...wrong.slice(-3)].join("; ")}`).toBe(0);
});
