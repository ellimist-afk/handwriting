import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { CDPSession, Page } from "playwright";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";
import { linePoints, penMove, penPress, penRelease } from "./cdpPen";

const W = 1200;
const H = 800;
const BOARD = "Tip board.canvas";

let browser: Browser;
let script: string;
const open: Page[] = [];

beforeAll(async () => {
	const out = await build({
		stdin: {
			resolveDir: fileURLToPath(new URL(".", import.meta.url)),
			contents: `
				import { BoardControllers } from "../../src/board/BoardController";
				import { BoardStore } from "../../src/board/BoardStore";
				import { boardHead, boardNib, boardStyle, boardWet } from "../../src/board/BoardTools";
				import { PalmGate } from "../../src/input/PalmGate";
				import { getEraserRadiusPx, getEraserWholeStrokes, setInlineTool } from "../../src/inline/InkOverlay";
				import { setPrediction } from "../../src/inline/StrokePrediction";
				import { installObsidianDom } from "./obsidianDom";

				installObsidianDom();
				setPrediction(false);
				const div = (parent, cls, css) => { const el = document.createElement("div"); el.className = cls; if (css) el.style.cssText = css; parent.appendChild(el); return el; };
				let boards = null, store = null, leaf = null, canvasEl = null;

				window.__bt = {
					mount(tool) {
						setInlineTool(tool);
						const leafEl = div(document.body, "workspace-leaf-content", "position:absolute;left:0;top:0;width:${W}px;height:${H}px;background:#fff;");
						leafEl.dataset.type = "canvas";
						const contentEl = div(leafEl, "view-content", "position:relative;width:100%;height:100%;");
						const wrapperEl = div(contentEl, "canvas-wrapper", "position:absolute;inset:0;overflow:hidden;touch-action:none;");
						canvasEl = div(wrapperEl, "canvas", "position:absolute;left:0;top:0;transform-origin:0 0;transform:translate(${W / 2}px, ${H / 2}px);");
						const board = {
							canvasEl, wrapperEl, x: 0, y: 0, zoom: 0, scale: 1,
							posFromClient: (p) => { const r = wrapperEl.getBoundingClientRect(); return { x: (p.x - r.left - r.width / 2) / board.scale + board.x, y: (p.y - r.top - r.height / 2) / board.scale + board.y }; },
							history: { data: [{ n: 0 }], current: 0, push(e) { this.data.splice(this.current + 1); this.data.push(e); this.current = this.data.length - 1; }, replace(e) { this.data[this.current] = e; } },
							undo() {}, redo() {}, requestPushHistory: { run: () => {} },
							nodes: new Map(), selection: new Set(),
						};
						const owners = {}, written = new Map();
						let n = 0;
						store = new BoardStore({
							owners: () => owners, saveOwners: () => {}, newId: () => "id" + (++n) + ".board",
							load: async (id) => (written.has(id) ? { data: written.get(id) } : null),
							schedule: (id, page) => void written.set(id, page), saveNow: async (id, page) => void written.set(id, page),
							landed: () => true, remove: async () => true, exists: () => true,
							setTimer: (fn, ms) => window.setTimeout(fn, ms), clearTimer: (h) => window.clearTimeout(h), notice: () => {},
						});
						boards = new BoardControllers({
							store, dpr: () => window.devicePixelRatio || 1,
							makeLayer: () => createDiv(), makeCanvas: () => document.createElement("canvas"),
							wet: boardWet, head: boardHead, nib: boardNib, style: boardStyle,
							eraserRadiusPx: () => getEraserRadiusPx(), eraseWholeStrokes: () => getEraserWholeStrokes(),
							palm: () => new PalmGate(),
							keys: () => ({ activateBoard: () => {}, focusedEditor: () => null }),
							frame: (fn) => requestAnimationFrame(() => fn()), cancelFrame: (h) => cancelAnimationFrame(h),
							now: () => performance.now(),
							tools: () => null,
						});
						leaf = { view: { getViewType: () => "canvas", file: { path: "${BOARD}" }, canvas: board, containerEl: leafEl, contentEl } };
						boards.sync([leaf]);
					},
					attached() {
						return boards?.forLeaf(leaf)?.attachedPath ?? null;
					},
					strokes() {
						return store ? store.strokes("${BOARD}").length : null;
					},
					inked(i) {
						const c = canvasEl.querySelectorAll("canvas")[i];
						if (!c || !c.width || !c.height || getComputedStyle(c).display === "none") return 0;
						const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
						let k = 0;
						for (let j = 3; j < d.length; j += 4) if (d[j] > 0) k++;
						return k;
					},
					async region(b64, x0, y0, w, h) {
						const img = new Image();
						img.src = "data:image/png;base64," + b64;
						await img.decode();
						const c = document.createElement("canvas");
						c.width = w; c.height = h;
						const ctx = c.getContext("2d");
						ctx.drawImage(img, -x0, -y0);
						const d = ctx.getImageData(0, 0, w, h).data;
						const out = [];
						for (let j = 0; j < d.length; j += 4) out.push(d[j], d[j + 1], d[j + 2]);
						return out;
					},
				};
			`,
		},
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	script = out.outputFiles[0]!.text;
	browser = await launch();
}, 180_000);

afterEach(async () => {
	for (const p of open.splice(0)) await p.close();
});

afterAll(async () => {
	await browser?.close();
});

type Bt = { mount(tool: string): void; attached(): string | null; strokes(): number | null; inked(i: number): number; region(b64: string, x0: number, y0: number, w: number, h: number): Promise<number[]> };
const bt = <K extends keyof Bt>(p: Page, k: K, ...args: Parameters<Bt[K]>): Promise<Awaited<ReturnType<Bt[K]>>> =>
	p.evaluate(([key, a]) => (window as unknown as { __bt: Record<string, (...x: unknown[]) => unknown> }).__bt[key]!(...a), [k, args] as const) as Promise<Awaited<ReturnType<Bt[K]>>>;
const frames = (p: Page) => p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

async function page(): Promise<{ p: Page; cdp: CDPSession; errors: string[] }> {
	const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
	const p = await context.newPage();
	open.push(p);
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic }).map(([k, v]) => `${k}: ${v};`).join("\n\t");
	await p.setContent("<!doctype html><meta charset=utf-8><title>board highlighter tip</title>");
	await p.addStyleTag({ content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, "body { margin: 0; background: #fff; }"].join("\n") });
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	const cdp = await context.newCDPSession(p);
	return { p, cdp, errors };
}

type RGB = [number, number, number];
const Y = 400, X0 = 300, X1 = 700;
const HIGHLIGHT_HEAD = 2, PEN_HEAD = 5;

async function hold(p: Page, cdp: CDPSession, tool: "highlighter" | "pen") {
	await bt(p, "mount", tool);
	await p.waitForFunction((path) => (window as unknown as { __bt: { attached(): string | null } }).__bt.attached() === path, BOARD);
	await frames(p);
	const pts = linePoints({ x: X0, y: Y }, { x: X1, y: Y }, 20);
	await penPress(cdp, pts[0]!.x, pts[0]!.y);
	for (const q of pts.slice(1)) {
		await penMove(cdp, q.x, q.y);
		await frames(p);
	}
	await frames(p);
	const png = await p.screenshot({ scale: "css" });
	const head = await bt(p, "inked", tool === "highlighter" ? HIGHLIGHT_HEAD : PEN_HEAD);
	const x0 = X0 + 20, w = X1 + 30 - x0;
	const data = await bt(p, "region", png.toString("base64"), x0, Y - 2, w, 5);
	await penRelease(cdp, X1, Y);
	await frames(p);
	const rows = [0, 2, 4].map((r) => Array.from({ length: w }, (_, c) => [data[(r * w + c) * 3]!, data[(r * w + c) * 3 + 1]!, data[(r * w + c) * 3 + 2]!] as RGB));
	const behind = rows[1]!.slice(10, 110).map((q) => q[2]).sort((a, b) => a - b);
	const trailB = behind[Math.floor(behind.length / 2)]!;
	return { rows, x0, trailB, head, strokes: await bt(p, "strokes") };
}

describe("a highlighter held on a board", () => {
	it("from its trail through its tip, no pixel is darker than the trail (the tip's start is washed once)", async () => {
		const { p, cdp, errors } = await page();
		const out = await hold(p, cdp, "highlighter");
		const darkest = out.rows.map((row) => row.reduce((m, q, c) => (q[2] < m.b ? { b: q[2], x: out.x0 + c } : m), { b: 256, x: -1 }));
		console.log("BOARD_TIP highlighter " + JSON.stringify({ trailB: out.trailB, darkest, head: out.head, strokes: out.strokes }));
		expect(out.trailB, "premise: the trail is the highlighter's one wash over white").toBeGreaterThan(160);
		expect(out.trailB, "premise: the trail is the highlighter's one wash over white").toBeLessThan(178);
		expect(out.head, "premise: the live tip was on the head canvas").toBeGreaterThan(0);
		for (const [i, d] of darkest.entries()) expect(out.trailB - d.b, `row ${Y - 2 + i * 2}: blue ${d.b} at x ${d.x}, trail ${out.trailB}`).toBeLessThanOrEqual(4);
		expect(out.strokes, "the lift saved the stroke").toBe(1);
		expect(errors).toEqual([]);
	});

	it("control: a pen held on a board shows its tip, and its line is saved at the lift", async () => {
		const { p, cdp, errors } = await page();
		const out = await hold(p, cdp, "pen");
		console.log("BOARD_TIP pen " + JSON.stringify({ trailB: out.trailB, head: out.head, strokes: out.strokes }));
		expect(out.head, "the pen's live tip was on its head canvas").toBeGreaterThan(0);
		expect(out.strokes, "the lift saved the stroke").toBe(1);
		expect(errors).toEqual([]);
	});
});
