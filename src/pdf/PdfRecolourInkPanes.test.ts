// A recolour from PDF panes the plugin mounts: ink in a tool this build does not know, and a second pane on the same PDF.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { PdfInkController } from "./PdfInkController";
import { PdfInkStore } from "./PdfInkStore";
import { computeBBox, type InkStroke, type InkTool } from "../ink/Stroke";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";

const RED = "#e03131", BLUE = "#4bc8ff", YELLOW = "#ffd60a", BLACK = "#000000";

function strokeOf(id: string, tool: InkTool, color: string, x = 100): InkStroke {
	const points = [0, 30, 60].map((v, i) => ({ x: x + v, y: 200 + i * 2, pressure: 0.5, t: i * 8 }));
	return { id, tool, color, width: tool === "highlighter" ? 18 : 3, points, bbox: computeBBox(points, 9), createdAt: 0, page: 1 };
}
const pen = (id: string, color: string, x?: number) => strokeOf(id, "pen", color, x);
const hl = (id: string, color: string, x?: number) => strokeOf(id, "highlighter", color, x);

type Page = { canvas: unknown; paintedScale: number; paintedCount: number; paintedBand: unknown };
type Pane = PdfInkController & {
	recolourInk(ids: string[], tool: InkTool, color: string): boolean;
	allStrokes(): readonly InkStroke[];
	overlays: Map<number, Page>;
	drawHighlights(ctx: CanvasRenderingContext2D, cam: unknown, s: readonly InkStroke[]): void;
};

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.spyOn(PdfInkController.prototype, "mount").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/** The plugin with `count` panes on one PDF whose ink file holds `strokes`, each pane mounted as the plugin mounts one. */
async function session(count: number, strokes: InkStroke[], extra: Partial<PageData> = {}) {
	const pdfStore = new PdfInkStore();
	pdfStore.attachHost({
		load: (id) => Promise.resolve({ data: { ...emptyPage(id), surface: "pdf", strokes, ...extra } as PageData, recovered: false } as ParseResult),
		schedule: () => {},
		notice: () => {},
	});
	await pdfStore.ensureLoaded("doc");
	const win = { devicePixelRatio: 1, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {} };
	const roots = Array.from({ length: count }, () =>
		({ isConnected: true, ownerDocument: { defaultView: win }, querySelector: () => null }) as unknown as HTMLElement);
	const file = { path: "a.pdf" };
	const leaves = roots.map((containerEl) => ({ view: { containerEl, file } }));
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: { workspace: { getLeavesOfType: (type: string) => (type === "pdf" ? leaves : []) } },
		pdfStore, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
		pdfCalibration: false, settings: { inkPdfColorMode: "auto" },
		resolvePdfId: () => Promise.resolve(),
	});
	plugin.syncPdfControllers();
	for (const root of roots) plugin.pdfIds.set(root, "doc");
	const panes = roots.map((root) => {
		const c = plugin.pdfInk.get(root);
		expect(c, "a real controller on each pane").toBeInstanceOf(PdfInkController);
		return c as unknown as Pane;
	});
	return { panes, colours: () => pdfStore.strokes("doc").map((s) => `${s.id}=${s.color}`) };
}

/** Every call and style write a painter makes on a 2d context, in order. */
function recorder() {
	const log: string[] = [];
	const t: Record<string, unknown> = { fillStyle: "", strokeStyle: "", globalAlpha: 1, lineWidth: 0, lineCap: "", lineJoin: "" };
	const ctx = new Proxy(t, {
		get: (o, k) => (k in o ? o[k as string] : (...a: unknown[]) => void log.push(`${String(k)}(${a.join(",")}) ${String(o.fillStyle)}`)),
		set: (o, k, v) => { o[k as string] = v; log.push(`${String(k)}=${String(v)}`); return true; },
	}) as unknown as CanvasRenderingContext2D;
	return { ctx, log };
}

describe("a PDF pane the plugin mounts, over ink another build wrote with a tool this build does not know", () => {
	it("leaves that ink alone in both colours while the other ink takes them", async () => {
		const r = await session(1, [pen("m1", BLACK), pen("p1", BLACK, 300), hl("h1", YELLOW, 500)], { unknownByObject: { m1: { tool: "marker" } } });
		const [a] = r.panes;
		expect(a!.recolourInk(["m1", "p1"], "pen", RED)).toBe(true);
		expect(a!.recolourInk(["m1", "h1"], "highlighter", BLUE)).toBe(true);
		expect(r.colours()).toEqual([`m1=${BLACK}`, `p1=${RED}`, `h1=${BLUE}`]);
	});
});

describe("two panes on one PDF", () => {
	it("a recolour in one draws the other, idle, again in the new colour, with no zoom and no poll", async () => {
		const r = await session(2, [hl("h1", YELLOW), pen("p1", BLACK, 300)]);
		const [a, b] = r.panes;
		const pageA: Page = { canvas: {}, paintedScale: 1, paintedCount: 2, paintedBand: null };
		const pageB: Page = { canvas: {}, paintedScale: 1, paintedCount: 2, paintedBand: null };
		a!.overlays.set(1, pageA);
		b!.overlays.set(1, pageB);
		expect(b!.idle, "premise: pane B holds no stroke, lasso or drag").toBe(true);
		expect(a!.recolourInk(["h1"], "highlighter", BLUE)).toBe(true);
		expect([pageA.paintedCount, pageB.paintedCount], "both panes' pages are drawn again though no stroke count changed").toEqual([-1, -1]);
		const drawn = recorder();
		b!.drawHighlights(drawn.ctx, { x: 0, y: 0, zoom: 1 }, b!.allStrokes());
		expect(drawn.log.join("\n")).toContain(BLUE);
		expect(drawn.log.join("\n")).not.toContain(YELLOW);
	});
});
