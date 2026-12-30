import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HIGHLIGHTER_ALPHA } from "../ink/PenStyle";
import { emptyPage } from "../model/PageData";
import { BlockInkWidget, type BlockEmbedHost } from "./BlockEmbedExtension";

interface FakeEl {
	className: string;
	style: Record<string, string>;
	children: FakeEl[];
	clientWidth: number;
	width: number;
	height: number;
	createEl(tag: string): FakeEl;
	setCssStyles(styles: Record<string, string>): void;
	getContext(): null;
}

function el(className = ""): FakeEl {
	const e: FakeEl = {
		className,
		style: {},
		children: [],
		clientWidth: 0,
		width: 0,
		height: 0,
		createEl() {
			const c = el();
			e.children.push(c);
			return c;
		},
		setCssStyles(styles) {
			Object.assign(e.style, styles);
		},
		getContext: () => null,
	};
	return e;
}

interface Watch {
	fire: () => void;
	observed: unknown[];
	disconnected: boolean;
}

interface Measure {
	read: () => unknown;
	write: (m: unknown) => void;
}

let watches: Watch[];
let measures: Measure[];

beforeEach(() => {
	watches = [];
	measures = [];
	vi.stubGlobal("createDiv", (o?: { cls?: string }) => el(o?.cls));
	vi.stubGlobal("window", { devicePixelRatio: 1 });
	vi.stubGlobal(
		"ResizeObserver",
		class {
			private readonly w: Watch = { fire: () => undefined, observed: [], disconnected: false };
			constructor(cb: () => void) {
				this.w.fire = cb;
				watches.push(this.w);
			}
			observe(target: unknown): void {
				this.w.observed.push(target);
			}
			unobserve(): void {}
			disconnect(): void {
				this.w.disconnected = true;
			}
		}
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const view = { requestMeasure: (m: Measure) => void measures.push(m) } as unknown as EditorView;
const host = { rowPx: () => 20, guideColor: () => "#999" } as unknown as BlockEmbedHost;

function flush(): void {
	for (const m of measures.splice(0)) m.write(m.read());
}

function drawn(): { widget: BlockInkWidget; wrap: FakeEl } {
	const page = emptyPage("note-id.block1");
	page.surface = "block";
	page.blockBox = { width: 600, height: 120 };
	const widget = new BlockInkWidget("note-id.block1", "stamp-1", page, host);
	const wrap = widget.toDOM(view) as unknown as FakeEl;
	return { widget, wrap };
}

describe("a drawn block follows the text width", () => {
	it("is drawn again at the new width when its width changes", () => {
		const { wrap } = drawn();
		wrap.clientWidth = 800;
		flush();
		expect(wrap.children.map((c) => c.style.width), "precondition: first drawn at the text width").toEqual(["800px", "800px", "800px"]);
		expect(wrap.style.height, "precondition: a box narrower than the text is drawn 1:1, six rows").toBe("120px");
		expect(watches.length, "the block watches its own size").toBe(1);
		expect(watches[0]!.observed).toEqual([wrap]);
		wrap.clientWidth = 500;
		watches[0]!.fire();
		flush();
		expect(wrap.children.map((c) => c.style.width), "the outline is the new text width").toEqual(["500px", "500px", "500px"]);
		expect(wrap.style.height, "a box wider than the text is scaled down: five rows").toBe("100px");
	});

	it("draws nothing when a measure reads what it already drew", () => {
		const { wrap } = drawn();
		wrap.clientWidth = 800;
		flush();
		for (const c of wrap.children) c.width = -1;
		expect(watches.length, "precondition: the block watches its own size").toBe(1);
		watches[0]!.fire();
		flush();
		expect(wrap.children.map((c) => c.width), "the same width draws nothing again").toEqual([-1, -1, -1]);
	});

	it("carries the highlighter's alpha on its highlight layer only, as a note does", () => {
		const { wrap } = drawn();
		const [guides, highlight, pen] = wrap.children;
		expect(highlight!.style.opacity, "the highlight layer").toBe(String(HIGHLIGHTER_ALPHA));
		expect(guides!.style.opacity, "the guides layer").toBeUndefined();
		expect(pen!.style.opacity, "the pen layer").toBeUndefined();
	});

	it("keeps its class, and its three layers sit at its top left and let the pointer through", () => {
		const { wrap } = drawn();
		expect(wrap.className).toBe("handwriting-block");
		expect(wrap.style).toMatchObject({ position: "relative", width: "100%" });
		expect(wrap.children.length, "guides, highlight, pen").toBe(3);
		for (const c of wrap.children) {
			expect(c.style).toMatchObject({ position: "absolute", left: "0", top: "0", pointerEvents: "none" });
		}
	});

	it("lets its size watch go with its DOM", () => {
		const { widget, wrap } = drawn();
		expect(watches.length, "precondition: the block watches its own size").toBe(1);
		widget.destroy(wrap as unknown as HTMLElement);
		expect(watches[0]!.disconnected).toBe(true);
	});
});

describe("a block the editor has not drawn yet keeps its room", () => {
	it("is guessed at its frame's height at the width and line height a block last drew at, and left to the editor before any has", () => {
		const last = { width: 0, rowPx: 0 };
		const page = (pageId: string, height: number): ReturnType<typeof emptyPage> => {
			const p = emptyPage(pageId);
			p.surface = "block";
			p.blockBox = { width: 600, height };
			return p;
		};
		const first = new BlockInkWidget("note-id.block1", "stamp-1", page("note-id.block1", 120), host, last);
		expect(first.estimatedHeight, "no block has drawn yet: the editor's own guess").toBe(-1);
		const wrap = first.toDOM(view) as unknown as FakeEl;
		wrap.clientWidth = 300;
		flush();
		expect(wrap.style.height, "precondition: 300 px wide, the 600 px box at half size is 60 px, three rows of 20 px").toBe("60px");
		const next = new BlockInkWidget("note-id.block2", "stamp-1", page("note-id.block2", 480), host, last);
		expect(next.estimatedHeight, "480 page px at half size is 240 px, twelve rows of 20 px").toBe(240);
		expect(first.estimatedHeight, "the drawn block's guess is the height it drew at").toBe(60);
	});
});
