// A recolour on a PDF: the controller's call, its undo ring and the store's op path, with the painter and the exports.
import { describe, expect, it } from "vitest";
import { PdfInkController } from "./PdfInkController";
import { applyOp } from "./PdfInkHistory";
import { PdfInkHost, PdfInkStore } from "./PdfInkStore";
import { computeBBox, type InkStroke, type InkTool } from "../ink/Stroke";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import { appendInkToPdf } from "../ink/InkPdfAppend";
import { inkToPdf } from "../ink/InkPdf";
import { document } from "../../test/pdf-fixture";

const RED = "#e03131", GREEN = "#2f9e44", BLUE = "#4bc8ff", YELLOW = "#ffd60a", PINK = "#f783ac", BLACK = "#000000";

function strokeOf(id: string, tool: InkTool, color: string, x = 100): InkStroke {
	const points = [0, 30, 60].map((v, i) => ({ x: x + v, y: 200 + i * 2, pressure: 0.5, t: i * 8 }));
	return { id, tool, color, width: tool === "highlighter" ? 18 : 3, points, bbox: computeBBox(points, 9), createdAt: 0, page: 1 };
}
const pen = (id: string, color: string, x?: number) => strokeOf(id, "pen", color, x);
const hl = (id: string, color: string, x?: number) => strokeOf(id, "highlighter", color, x);

function rig(initial: InkStroke[]) {
	let ink = initial, synthetic = false;
	const modes: string[] = [];
	const controller = new PdfInkController({ querySelector: () => null } as unknown as HTMLElement, {} as Window,
		() => ink, () => "pdf-id", () => ink, (op, mode) => { modes.push(mode ?? "commit"); ink = applyOp(ink, op); },
		() => {}, () => {}, () => {}, () => synthetic);
	const c = controller as unknown as {
		recolourInk(ids: string[], tool: InkTool, color: string): boolean;
		historyStep(redo: boolean): boolean;
		history: { depth: { done: number; undone: number } };
		overlays: Map<number, { canvas: unknown; paintedScale: number; paintedCount: number; paintedBand: unknown }>;
		drawHighlights(ctx: CanvasRenderingContext2D, cam: unknown, s: readonly InkStroke[]): void;
		drawCommitted(ctx: CanvasRenderingContext2D, cam: unknown, s: readonly InkStroke[]): void;
	};
	return {
		c, modes, ink: () => ink, colours: () => ink.map((s) => `${s.id}=${s.color}`),
		/** The document's ink as another pane's write or an adopted file left it. */
		nowHolds(s: InkStroke[]) { ink = s; },
		synthetic(on: boolean) { synthetic = on; },
	};
}

/** Every call and style write a painter makes on a 2d context, in order. */
function recorder() {
	const log: string[] = [];
	const t: Record<string, unknown> = { fillStyle: "", strokeStyle: "", globalAlpha: 1, lineWidth: 0, lineCap: "", lineJoin: "" };
	const ctx = new Proxy(t, {
		get: (o, k) => (k in o ? o[k as string] : (...a: unknown[]) => void log.push(`${String(k)}(${a.map((v) => (typeof v === "number" ? v.toFixed(4) : String(v))).join(",")}) ${String(o.fillStyle)} ${String(o.globalAlpha)}`)),
		set: (o, k, v) => { o[k as string] = v; log.push(`${String(k)}=${String(v)}`); return true; },
	}) as unknown as CanvasRenderingContext2D;
	return { ctx, log };
}

function bytes(src: string): Uint8Array {
	const out = new Uint8Array(src.length);
	for (let i = 0; i < src.length; i++) out[i] = src.charCodeAt(i) & 0xff;
	return out;
}

describe("a colour change that arrives in a PDF's ink file", () => {
	function harness(initial: InkStroke[]) {
		const state = { strokes: initial };
		const host: PdfInkHost = {
			load: (id) => Promise.resolve({ data: { ...emptyPage(id), surface: "pdf", strokes: state.strokes } as PageData, recovered: false } as ParseResult),
			schedule: () => {},
			notice: () => {},
		};
		const store = new PdfInkStore();
		store.attachHost(host);
		return { store, state };
	}
	it("a reload reads it as a change, so the open panes repaint with no other edit", async () => {
		const h = harness([hl("a", YELLOW)]);
		await h.store.ensureLoaded("pdf-1");
		const pane = new PdfInkController({ querySelector: () => null } as unknown as HTMLElement, {} as Window,
			() => h.store.strokes("pdf-1"), () => "pdf-1", () => h.store.strokes("pdf-1"));
		const c = pane as unknown as { overlays: Map<number, { paintedCount: number }>; drawHighlights(ctx: CanvasRenderingContext2D, cam: unknown, s: readonly InkStroke[]): void };
		const page = { canvas: {}, paintedScale: 1, paintedCount: 1, paintedBand: null };
		c.overlays.set(1, page);
		h.state.strokes = [hl("a", PINK)];
		// The poll repaints a pane on true alone (PluginOnloadReload refreshPendingPdfPanes: controller.refresh()).
		if (await h.store.reloadExternal("pdf-1")) pane.refresh();
		expect(page.paintedCount, "the page is drawn again though its stroke count is the same").toBe(-1);
		const drawn = recorder();
		c.drawHighlights(drawn.ctx, { x: 0, y: 0, zoom: 1 }, h.store.strokes("pdf-1"));
		expect(drawn.log.join("\n")).toContain(PINK);
	});
	it("the same file read again is still no change", async () => {
		const h = harness([hl("a", YELLOW)]);
		await h.store.ensureLoaded("pdf-1");
		expect(await h.store.reloadExternal("pdf-1")).toBe(false);
	});
});

describe("a recoloured PDF highlight", () => {
	it("draws and exports as a new highlight of that colour", () => {
		const r = rig([hl("h1", YELLOW), pen("p1", BLACK, 300)]);
		expect(r.c.recolourInk(["h1", "p1"], "highlighter", BLUE)).toBe(true);
		const recoloured = r.ink();
		const born = [hl("new", BLUE), pen("p1", BLACK, 300)];
		const cam = { x: 0, y: 0, zoom: 1.5 };
		const paint = (s: readonly InkStroke[]) => {
			const a = recorder(), b = recorder();
			r.c.drawHighlights(a.ctx, cam, s);
			r.c.drawCommitted(b.ctx, cam, s);
			return [a.log, b.log];
		};
		const drawn = paint(recoloured);
		expect(drawn).toEqual(paint(born));
		expect(drawn[0]!.join("\n")).toContain(BLUE);
		expect(paint([hl("h1", YELLOW), pen("p1", BLACK, 300)])).not.toEqual(drawn);
		const flat = (s: readonly InkStroke[]) => {
			const out = appendInkToPdf(bytes(document(1)), s);
			if (!out.ok) throw new Error(out.reason);
			return Array.from(out.bytes).join(",");
		};
		expect(flat(recoloured)).toBe(flat(born));
		expect(inkToPdf(recoloured)).toBe(inkToPdf(born));
		expect(inkToPdf(recoloured)).not.toBe(inkToPdf([hl("h1", YELLOW), pen("p1", BLACK, 300)]));
	});
});

describe("undo and redo of a recolour on a PDF", () => {
	it("three colour changes are three steps; each undo gives every stroke the colour it had before, mixed colours mixed", () => {
		const r = rig([hl("h1", YELLOW), hl("h2", PINK), pen("p1", BLACK, 300)]);
		const ids = ["h1", "h2", "p1"];
		for (const c of [BLUE, GREEN, RED]) expect(r.c.recolourInk(ids, "highlighter", c)).toBe(true);
		expect(r.c.history.depth).toEqual({ done: 3, undone: 0 });
		const seen = [r.colours()];
		for (let i = 0; i < 3; i++) {
			expect(r.c.historyStep(false)).toBe(true);
			seen.push(r.colours());
		}
		for (let i = 0; i < 3; i++) {
			expect(r.c.historyStep(true)).toBe(true);
			seen.push(r.colours());
		}
		const at = (a: string, b: string) => [`h1=${a}`, `h2=${b}`, `p1=${BLACK}`];
		expect(seen).toEqual([at(RED, RED), at(GREEN, GREEN), at(BLUE, BLUE), at(YELLOW, PINK), at(BLUE, BLUE), at(GREEN, GREEN), at(RED, RED)]);
	});
	it("an undo whose stroke was recoloured since, by another pane or an adopted file, is spent: no colour goes back", () => {
		const r = rig([hl("h1", YELLOW), hl("h2", YELLOW, 300)]);
		expect(r.c.recolourInk(["h1", "h2"], "highlighter", BLUE)).toBe(true);
		r.nowHolds([r.ink()[0]!, { ...r.ink()[1]!, color: GREEN }]);
		expect(r.c.historyStep(false)).toBe(true);
		expect(r.colours()).toEqual([`h1=${BLUE}`, `h2=${GREEN}`]);
	});
	it("an undo after one of its strokes was erased since brings no stroke back", () => {
		const r = rig([hl("h1", YELLOW), hl("h2", YELLOW, 300)]);
		expect(r.c.recolourInk(["h1", "h2"], "highlighter", BLUE)).toBe(true);
		r.nowHolds([r.ink()[0]!]);
		expect(r.c.historyStep(false)).toBe(true);
		expect(r.colours()).toEqual([`h1=${BLUE}`]);
	});
});

describe("a recolour on a PDF leaves by the controller's one door", () => {
	it("goes out once as a written op, and every page this pane holds is drawn again though no stroke count changed", () => {
		const r = rig([hl("h1", YELLOW), pen("p1", BLACK, 300)]);
		const page = { canvas: {}, paintedScale: 1, paintedCount: 2, paintedBand: null };
		r.c.overlays.set(1, page);
		expect(r.c.recolourInk(["h1"], "highlighter", BLUE)).toBe(true);
		expect(r.modes).toEqual(["commit"]);
		expect(page.paintedCount).toBe(-1);
		expect(r.colours()).toEqual([`h1=${BLUE}`, `p1=${BLACK}`]);
	});
	it("with the page's ink made by a synthetic source it is refused: store, history and page as they were", () => {
		const r = rig([hl("h1", YELLOW)]);
		const before = r.ink();
		r.synthetic(true);
		expect(r.c.recolourInk(["h1"], "highlighter", BLUE)).toBe(false);
		expect([r.ink(), r.modes, r.c.history.depth]).toEqual([before, [], { done: 0, undone: 0 }]);
		expect(r.ink()).toBe(before);
	});
});

describe("PDF ink another build wrote with a tool this build does not know", () => {
	it("is left alone by both colours", () => {
		const r = rig([pen("m1", BLACK), pen("p1", BLACK, 300), hl("h1", YELLOW, 500)]);
		// The pane is told which strokes the document's file holds with a tool this build reads as its fallback.
		(r.c as unknown as { unknownTool: (id: string) => boolean }).unknownTool = (id) => id === "m1";
		expect(r.c.recolourInk(["m1", "p1"], "pen", RED)).toBe(true);
		expect(r.c.recolourInk(["m1", "h1"], "highlighter", BLUE)).toBe(true);
		expect(r.colours()).toEqual([`m1=${BLACK}`, `p1=${RED}`, `h1=${BLUE}`]);
	});
});

describe("the colour a PDF recolour stores", () => {
	it("is the swatch's form, six hex digits in lower case; any other form is refused and changes nothing", () => {
		const r = rig([hl("h1", YELLOW), hl("h2", YELLOW, 300)]);
		expect(r.c.recolourInk(["h1"], "highlighter", "#4BC8FF")).toBe(true);
		expect(r.colours()).toEqual([`h1=${BLUE}`, `h2=${YELLOW}`]);
		const before = r.ink();
		for (const bad of ["#f00", "blue", "", "#4bc8ff80", "#gg0000", " #4bc8ff"]) expect(r.c.recolourInk(["h2"], "highlighter", bad), bad).toBe(false);
		expect(r.ink()).toBe(before);
		expect(r.c.history.depth).toEqual({ done: 1, undone: 0 });
	});
});

describe("a recolour on a PDF with none of that kind to change", () => {
	it("changes nothing in the store and makes no history step", () => {
		const r = rig([pen("p1", BLACK), hl("h1", YELLOW, 300)]);
		const before = r.ink();
		expect(r.c.recolourInk(["p1"], "highlighter", BLUE)).toBe(false);
		expect(r.c.recolourInk(["h1"], "highlighter", YELLOW)).toBe(false);
		expect(r.ink()).toBe(before);
		expect(r.c.history.depth).toEqual({ done: 0, undone: 0 });
	});
});
