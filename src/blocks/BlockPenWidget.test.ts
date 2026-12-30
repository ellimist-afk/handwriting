import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, type PageData } from "../model/PageData";
import { blockLayout } from "./BlockEmbed";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";
import { blockAt } from "./BlockHits";
import { changeBlockStrokes, liveBlockPage, bindBlockPermission, setBlockSaves } from "./BlockInkSession";

const NOTE_ID = "11111111-2222-3333-4444-555555555555";
const ID = `${NOTE_ID}.block1`;
const ROW = 20;

interface FakeEl {
	className: string;
	style: Record<string, string>;
	children: FakeEl[];
	clientWidth: number;
	width: number;
	height: number;
	isConnected: boolean;
	createEl(tag: string): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	getContext(): null;
	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
}

function el(className = ""): FakeEl {
	const e: FakeEl = {
		className,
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
		getBoundingClientRect: () => ({ left: 0, top: 0, right: e.clientWidth, bottom: parseFloat(e.style.height ?? "0") || 0 }),
	};
	return e;
}

interface Measure {
	read: () => unknown;
	write: (m: unknown) => void;
}

let measures: Measure[];
let made: Array<{ widget: BlockInkWidget; wrap: FakeEl }>;
const view = { requestMeasure: (m: Measure) => void measures.push(m) } as unknown as EditorView;
const host = { rowPx: () => ROW, guideColor: () => "#999" } as unknown as BlockEmbedHost;

function flush(): void {
	for (const m of measures.splice(0)) m.write(m.read());
}

function page(height: number, strokes: InkStroke[] = []): PageData {
	const p = emptyPage(ID);
	p.surface = "block";
	p.blockBox = { width: 600, height };
	p.strokes = strokes;
	return p;
}

function inkTo(id: string, y: number): InkStroke {
	const pts = [{ x: 20, y: y - 10, pressure: 0.5, t: 0 }, { x: 60, y, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points: pts, bbox: computeBBox(pts, 4), createdAt: 1 } as InkStroke;
}

function drawn(p: PageData, stamp = "s1"): { widget: BlockInkWidget; wrap: FakeEl } {
	const widget = new BlockInkWidget(ID, stamp, p, host);
	const wrap = widget.toDOM(view) as unknown as FakeEl;
	made.push({ widget, wrap });
	wrap.clientWidth = 800;
	flush();
	return { widget, wrap };
}

const heightOf = (p: PageData | undefined): string => `${blockLayout(p!.blockBox!, 800, ROW, 1)!.cssHeight}px`;

beforeEach(() => {
	measures = [];
	made = [];
	vi.stubGlobal("createDiv", (o?: { cls?: string }) => el(o?.cls));
	vi.stubGlobal("window", { devicePixelRatio: 1 });
	vi.stubGlobal("ResizeObserver", class { observe(){} unobserve(){} disconnect(){} });
	setBlockSaves({ schedule: () => {} });
	bindBlockPermission(() => true);
});

afterEach(() => {
	for (const { widget, wrap } of made) widget.destroy(wrap as unknown as HTMLElement);
	setBlockSaves(null);
	vi.unstubAllGlobals();
});

describe("the wet layer of a block", () => {
	it("is made at the first pen-down in the block, once, at the size of the block, and takes no pointer", () => {
		const { wrap } = drawn(page(60));
		expect(wrap.children, "premise: three layers before any pen-down").toHaveLength(3);
		const hit = blockAt(view, 10, 10);
		expect(hit?.pageId, "premise: the block answers the hit list").toBe(ID);
		const wet = hit!.pen!.wet() as unknown as FakeEl;
		expect(wrap.children, "a fourth layer for the wet line").toHaveLength(4);
		expect(wrap.children[3]).toBe(wet);
		expect(hit!.pen!.wet(), "made once").toBe(wet);
		expect([wet.style.width, wet.style.height, wet.style.pointerEvents]).toEqual(["800px", wrap.style.height, "none"]);
	});

	it("a measure at a new size mid-stroke leaves the wet layer as it is; the next pen-down takes the new size", () => {
		const { widget, wrap } = drawn(page(60));
		const wet = blockAt(view, 10, 10)!.pen!.wet() as unknown as FakeEl;
		expect(wet.style.width, "premise: the wet layer has the size of the block").toBe("800px");
		wrap.clientWidth = 400;
		widget.updateDOM(wrap as unknown as HTMLElement, view);
		flush();
		expect((wrap.children[2] as FakeEl).style.width, "premise: the ink layer took the new size").toBe("400px");
		expect(wet.style.width, "the measure sized the wet layer, which wipes the line in flight").toBe("800px");
		expect(blockAt(view, 10, 10)!.pen!.wet(), "the next pen-down made a second wet layer").toBe(wet);
		expect(wet.style.width, "the next pen-down did not take the new size").toBe("400px");
	});

	it("is made for a pen-down that comes before the first measure, at the size the block has then", () => {
		const widget = new BlockInkWidget(ID, "s1", page(60), host);
		const wrap = widget.toDOM(view) as unknown as FakeEl;
		made.push({ widget, wrap });
		wrap.clientWidth = 800;
		wrap.style.height = "60px";
		expect((blockAt(view, 10, 10)?.pen?.wet() as unknown as FakeEl).style.width).toBe("800px");
		expect(wrap.children).toHaveLength(4);
	});

	it("is not made when the block has no width yet", () => {
		const widget = new BlockInkWidget(ID, "s1", page(60), host);
		const wrap = widget.toDOM(view) as unknown as FakeEl;
		made.push({ widget, wrap });
		wrap.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 60 });
		expect(blockAt(view, 10, 10)?.pen?.wet()).toBeNull();
		expect(wrap.children).toHaveLength(3);
	});
});

describe("a block the pen changed", () => {
	it("is drawn from its live page, even by a widget built for an older picture", () => {
		expect(changeBlockStrokes(ID, (l) => [...l, inkTo("low", 150)], page(60), ROW), "premise: the change was taken").not.toBeNull();
		const live = liveBlockPage(ID);
		expect(live!.blockBox!.height, "premise: the live box grew").toBeGreaterThan(60);
		const { widget, wrap } = drawn(page(60));
		expect(wrap.style.height, "drawn at the box of the older picture").toBe(heightOf(live));
		expect(widget.estimatedHeight).toBe(parseFloat(heightOf(live)));
	});

	it("is drawn again in place in the same task, at its new height, with no measure to wait for", () => {
		const { wrap } = drawn(page(60));
		expect(wrap.style.height, "premise").toBe("60px");
		expect(measures, "premise: no measure queued").toHaveLength(0);
		changeBlockStrokes(ID, (l) => [...l, inkTo("low", 150)], page(60), ROW);
		const grown = heightOf(liveBlockPage(ID));
		expect(wrap.style.height, "the new height at once").toBe(grown);
		expect(measures, "the change waited for a measure").toHaveLength(0);
		expect(wrap.children.map((c) => c.style.height), "every layer at the new height").toEqual([grown, grown, grown]);
	});

	it("tells a DOM the editor dropped nothing more", () => {
		const { widget, wrap } = drawn(page(60));
		widget.destroy(wrap as unknown as HTMLElement);
		changeBlockStrokes(ID, (l) => [...l, inkTo("low", 150)], page(60), ROW);
		expect(wrap.style.height).toBe("60px");
		expect(blockAt(view, 10, 10), "a dropped DOM still answers the hit list").toBeNull();
	});
});
