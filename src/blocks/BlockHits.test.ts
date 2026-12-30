import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PenSample } from "../input/PointerRouter";
import { emptyPage } from "../model/PageData";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";
import type { BlockLayout } from "./BlockEmbed";
import { blockAt, blockFrames, blockLockAt, blockPlaces, type BlockPenSurface, frontierWithBlocks, listBlock } from "./BlockHits";
import type { InkStroke } from "../ink/Stroke";
import { drawBlockChanges } from "./BlockInkSession";
import { EraserBlocks } from "./EraserBlocks";

interface Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

const wrapAt = (r: Rect, connected = true): HTMLElement =>
	({ isConnected: connected, getBoundingClientRect: () => ({ ...r, width: r.right - r.left, height: r.bottom - r.top, x: r.left, y: r.top }) }) as unknown as HTMLElement;

const noLayout = () => null;

describe("which block a point is on", () => {
	it("answers the block under the point, by its rect", () => {
		const view = {} as EditorView;
		listBlock(view, { wrap: wrapAt({ left: 0, top: 100, right: 400, bottom: 220 }), pageId: "n.block1", layout: noLayout });
		listBlock(view, { wrap: wrapAt({ left: 0, top: 300, right: 400, bottom: 360 }), pageId: "n.block2", layout: noLayout });
		expect(blockAt(view, 10, 150)?.pageId).toBe("n.block1");
		expect(blockAt(view, 10, 330)?.pageId).toBe("n.block2");
		expect(blockAt(view, 10, 250), "between the blocks").toBeNull();
		expect(blockAt(view, 500, 150), "right of the blocks").toBeNull();
	});

	it("takes the left and top edges and leaves the right and bottom ones, so touching blocks never both answer", () => {
		const view = {} as EditorView;
		listBlock(view, { wrap: wrapAt({ left: 0, top: 100, right: 400, bottom: 200 }), pageId: "n.block1", layout: noLayout });
		listBlock(view, { wrap: wrapAt({ left: 0, top: 200, right: 400, bottom: 300 }), pageId: "n.block2", layout: noLayout });
		expect(blockAt(view, 0, 100)?.pageId, "top left corner").toBe("n.block1");
		expect(blockAt(view, 10, 200)?.pageId, "the shared edge is the lower block").toBe("n.block2");
		expect(blockAt(view, 400, 150), "the right edge").toBeNull();
		expect(blockAt(view, 10, 300), "the bottom edge").toBeNull();
	});

	it("never answers a block whose DOM has left the page, or a block listed in another editor", () => {
		const view = {} as EditorView;
		const other = {} as EditorView;
		listBlock(view, { wrap: wrapAt({ left: 0, top: 0, right: 400, bottom: 100 }, false), pageId: "n.block1", layout: noLayout });
		listBlock(other, { wrap: wrapAt({ left: 0, top: 0, right: 400, bottom: 100 }), pageId: "n.block2", layout: noLayout });
		expect(blockAt(view, 10, 50)).toBeNull();
		expect(blockAt(other, 10, 50)?.pageId).toBe("n.block2");
	});

	it("gives the layout the block was last drawn at", () => {
		const view = {} as EditorView;
		const layout = { cssWidth: 400, cssHeight: 120, rowPx: 20, rows: 6, cam: { x: 0, y: 0, zoom: 1 }, cap: 400, reach: 400, left: 0 };
		listBlock(view, { wrap: wrapAt({ left: 0, top: 0, right: 400, bottom: 120 }), pageId: "n.block1", layout: () => layout });
		expect(blockAt(view, 10, 10)?.layout()).toBe(layout);
	});
});

describe("a block made anew that has no layout yet", () => {
	const layout: BlockLayout = { cssWidth: 400, cssHeight: 120, rowPx: 20, rows: 6, cam: { x: 0, y: 0, zoom: 1 }, cap: 400, reach: 400, left: 0 };
	const three = (sized = true, cssWidth = 400): { view: EditorView; took: string[] } => {
		const view = {} as EditorView, took: string[] = [];
		for (const [i, top] of [0, 200, 400].entries()) {
			let now: BlockLayout | null = null;
			const pageId = `n.block${i + 1}`;
			listBlock(view, {
				wrap: wrapAt({ left: 0, top, right: 400, bottom: top + 120 }), pageId, layout: () => now,
				pen: { page: () => emptyPage(pageId) } as unknown as BlockPenSurface,
				lock: { rect: () => (now ? { left: 370, top, right: 400, bottom: top + 30 } : null), press: () => {} },
				layOut: () => { took.push(pageId); return () => { if (sized) now = { ...layout, cssWidth }; }; },
			});
		}
		return { view, took };
	};

	it("takes it when a contact comes down on it, once, and those above it with it, never one under it", () => {
		const { view, took } = three();
		expect(blockAt(view, 10, 250)?.layout()).toEqual(layout);
		blockAt(view, 10, 260);
		blockLockAt(view, 10, 260);
		expect(took).toEqual(["n.block1", "n.block2"]);
		expect(blockAt(view, 10, 450)?.layout()).toEqual(layout);
		expect(took).toEqual(["n.block1", "n.block2", "n.block3"]);
	});

	it("28 blocks made anew: a landing in the last one reads the place of each once, asks all of them, and then draws all; the next landing asks and draws nothing", () => {
		const view = {} as EditorView, done: string[] = [];
		for (let i = 0; i < 28; i++) {
			let now: BlockLayout | null = null;
			const r = { left: 0, top: 100 * i, right: 400, bottom: 100 * i + 72 };
			listBlock(view, { wrap: { isConnected: true, clientWidth: 400, getBoundingClientRect: () => (done.push("place"), r) } as unknown as HTMLElement, pageId: `n.block${i + 1}`, layout: () => now, layOut: () => { done.push("asked"); return () => { done.push("drawn"); now = layout; }; } });
		}
		const runs = (): string => done.splice(0).join(" ").replace(/(\w+)( \1)*/g, (all, one: string) => `${one} ${all.split(" ").length}`);
		expect(blockAt(view, 10, 2750)?.pageId).toBe("n.block28");
		expect(runs(), "the last 28 are what a landing always reads").toBe("place 28 asked 28 drawn 28 place 28");
		expect(blockAt(view, 10, 2750)?.pageId).toBe("n.block28");
		expect(runs()).toBe("place 28");
	});

	it("shows its lock to the first tap", () => {
		const { view, took } = three();
		expect(blockLockAt(view, 380, 210)?.pageId).toBe("n.block2");
		expect(took).toEqual(["n.block1", "n.block2"]);
	});

	it("takes it for an eraser that reaches it, from above, below or across", () => {
		for (const [ys, want] of [[[195, 196], ["n.block2"]], [[325], ["n.block2"]], [[160], []], [[10, 250, 450], ["n.block1", "n.block2", "n.block3"]]] as const) {
			const { view, took } = three(), eraser = new EraserBlocks(view);
			for (let i = 0; i < 3; i++) eraser.move(ys.map((y) => ({ x: 10, y }) as PenSample), { left: 0, top: 0 }, 1, () => true);
			expect(took, `at ${ys.join(", ")}`).toEqual(want);
		}
	});

	it("an eraser on its way to it meets its frame, not the DOM it had before its layout", () => {
		const { view, took } = three(true, 300), eraser = new EraserBlocks(view), met = vi.fn(() => true);
		const at = (x: number, y: number): void => eraser.move([{ x, y } as PenSample], { left: 0, top: 0 }, 1, met);
		at(350, 160);
		expect(took, "far from every block").toEqual([]);
		at(350, 250);
		expect(took).toEqual(["n.block2"]);
		expect(met, "right of the frame").not.toHaveBeenCalled();
		at(250, 250);
		expect(met).toHaveBeenCalledTimes(1);
	});

	it.each([["every block has its layout", 0, 20], ["one gets it at the 4th sample", 4, 21], ["one never gets it", 999, 21]] as const)("an eraser over 20 blocks in 200 samples reads the place of each once, of a late one once more: %s", (_, from, reads) => {
		const view = {} as EditorView;
		let read = 0, sample = 0;
		for (let i = 0; i < 20; i++) {
			const r = { left: 0, top: 100 * i, right: 400, bottom: 100 * i + 72 };
			const wrap = { isConnected: true, getBoundingClientRect: () => (read++, r) } as unknown as HTMLElement, pageId = `n.block${i + 1}`;
			listBlock(view, { wrap, pageId, layout: () => (i === 12 && sample < from ? null : layout), layOut: () => () => {}, pen: { page: () => emptyPage(pageId) } as unknown as BlockPenSurface });
		}
		const eraser = new EraserBlocks(view);
		for (sample = 1; sample <= 200; sample++) eraser.move([{ x: 200, y: sample * 10 } as PenSample], { left: 0, top: 0 }, 1, () => true);
		expect(read).toBe(reads);
	});

	it("is left as it is by what no contact asks: the note's extent, a recording, a list of the places", () => {
		const { view, took } = three(), frontier = { x: 10, y: 10 };
		expect(frontierWithBlocks(frontier, view, 1, true)).toBe(frontier);
		expect(blockFrames(view)).toHaveLength(3);
		expect(blockPlaces(view)).toHaveLength(3);
		expect(took).toEqual([]);
	});

	it("answers as before in a tab with no size", () => {
		const { view } = three(false);
		expect(blockAt(view, 10, 250)?.layout()).toBeNull();
		expect(blockLockAt(view, 380, 210)).toBeNull();
	});
});

describe("two blocks that touch, both made anew, and the upper one comes out another height than was reckoned", () => {
	const dot = (y: number): InkStroke => ({ id: `at ${y}`, tool: "pen", color: "#222", width: 2, points: [80, 84].map((x, i) => ({ x, y, pressure: 0.5, t: i })), bbox: { x: 80, y, width: 4, height: 0 } }) as unknown as InkStroke;
	const two = (guess: number, real: number, order = [0, 1]): EditorView => {
		const view = {} as EditorView, laid = [false, false];
		const upper = (): number => (laid[0] ? real : guess);
		for (const i of order) {
			const pageId = `n.block${i + 1}`, high = i === 0 ? real : 160, page = { ...emptyPage(pageId), strokes: i === 0 ? [] : [dot(20), dot(80)] };
			const layout: BlockLayout = { cssWidth: 300, cssHeight: high, rowPx: 20, rows: high / 20, cam: { x: 0, y: 0, zoom: 1 }, cap: 300, reach: 300, left: 0 };
			const box = (): Rect => (i === 0 ? { left: 0, top: 0, right: 300, bottom: upper() } : { left: 0, top: upper(), right: 300, bottom: upper() + 160 });
			listBlock(view, {
				wrap: { isConnected: true, clientWidth: 300, getBoundingClientRect: box } as unknown as HTMLElement, pageId, layout: () => (laid[i] ? layout : null), layOut: () => () => { laid[i] = true; },
				pen: { page: () => page, fontZoom: () => 1, dpr: () => 1, wet: () => null } as unknown as BlockPenSurface,
			});
		}
		return view;
	};

	it.each([["lower", 120, 60, 140, [110, 140, 141], "at 20"], ["higher", 60, 120, 100, [50, 140, 141], "at 80"]] as const)("it comes out %s: one pass of an eraser from beside them takes the one dot its ring goes over, the other stays", (_, guess, real, beside, ys, stays) => {
		const eraser = new EraserBlocks(two(guess, real)), at = (x: number, y: number): PenSample => ({ x, y }) as PenSample;
		let left: string[] = [];
		const quit = drawBlockChanges("n.block2", (page) => { left = page.strokes.map((s) => s.id); });
		eraser.move([at(340, beside)], { left: 0, top: 0 }, 1, () => false);
		eraser.move(ys.map((y) => at(80, y)), { left: 0, top: 0 }, 1, () => false);
		quit();
		expect(left).toEqual([stays]);
	});

	it.each([["lower", 120, 60, [0, 1], "n.block2"], ["lower", 120, 60, [1, 0], "n.block2"], ["higher", 60, 120, [0, 1], "n.block1"], ["higher", 60, 120, [1, 0], "n.block1"]] as const)("it comes out %s: a pen 100 px from the top is in the block that stands there then, whichever was listed first", (_, guess, real, order, want) => {
		const hit = blockAt(two(guess, real, [...order]), 80, 100);
		expect([hit?.pageId, hit?.layout() !== null]).toEqual([want, true]);
	});
});

describe("a drawn block is listed with its DOM and let go with it", () => {
	interface FakeEl {
		className: string;
		style: Record<string, string>;
		children: FakeEl[];
		clientWidth: number;
		isConnected: boolean;
		createEl(tag: string): FakeEl;
		setCssStyles(styles: Record<string, string>): void;
		getContext(): null;
		getBoundingClientRect(): unknown;
	}
	const el = (className = ""): FakeEl => {
		const e: FakeEl = {
			className,
			style: {},
			children: [],
			clientWidth: 0,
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
			getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 120, width: 800, height: 120, x: 0, y: 0 }),
		};
		return e;
	};
	const measures: Array<{ read: () => unknown; write: (m: unknown) => void }> = [];

	beforeEach(() => {
		measures.length = 0;
		vi.stubGlobal("createDiv", (o?: { cls?: string }) => el(o?.cls));
		vi.stubGlobal("window", { devicePixelRatio: 1 });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("is listed under its page id once drawn, with the layout of its last measure, and not after its DOM goes", () => {
		const view = { requestMeasure: (m: (typeof measures)[number]) => void measures.push(m) } as unknown as EditorView;
		const host = { rowPx: () => 20, guideColor: () => "#999" } as unknown as BlockEmbedHost;
		const page = emptyPage("n.block1");
		page.surface = "block";
		page.blockBox = { width: 600, height: 120 };
		const widget = new BlockInkWidget("n.block1", "s1", page, host);
		const wrap = widget.toDOM(view) as unknown as FakeEl;
		wrap.clientWidth = 800;
		for (const m of measures.splice(0)) m.write(m.read());
		const hit = blockAt(view, 10, 10);
		expect(hit?.pageId).toBe("n.block1");
		expect(hit?.layout()?.rows, "six rows of 20").toBe(6);
		widget.destroy(wrap as unknown as HTMLElement);
		expect(blockAt(view, 10, 10), "let go with its DOM").toBeNull();
	});
});
