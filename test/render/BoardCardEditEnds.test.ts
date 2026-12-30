import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { CDPSession, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { linePoints, penStroke } from "./cdpPen";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";

const W = 1000;
const H = 700;
const BOARD = "New card.canvas";

const CANVAS_CSS = `
.canvas-wrapper{position:absolute;width:100%;height:100%;left:0;top:0;background-color:var(--canvas-background);overflow:hidden;contain:strict;touch-action:none;user-select:none}
.canvas{position:absolute;width:100%;height:100%;left:0;top:0;transform-origin:0 0;pointer-events:none}
.canvas>*{pointer-events:initial}
.canvas-node{position:absolute;width:0;height:0}
.canvas-node-container{background-color:var(--background-primary);border-radius:var(--radius-m);border:1px solid var(--canvas-color);contain:strict;display:flex;flex-direction:column;overflow:hidden;position:absolute;left:0;top:0;width:100%;height:100%}
.canvas-node-content{width:100%;height:100%;overflow:hidden;position:relative}
.canvas-node-content iframe{position:absolute;left:20px;top:20px;width:200px;height:120px;border:none}
`;
const HOST_VARS = ":root { --radius-m: 8px; --canvas-color: #888; --canvas-background: var(--background-primary); }";

const CARD = { x: -400, y: -200, width: 240, height: 160 };
const BESIDE = linePoints({ x: 450, y: 450 }, { x: 850, y: 450 }, 20);
const INSIDE = linePoints({ x: 120, y: 300 }, { x: 320, y: 300 }, 10);
const ACROSS = linePoints({ x: 120, y: 230 }, { x: 320, y: 230 }, 10);
const TEXT = { x: 160, y: 195 };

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
				import { installObsidianDom } from "./obsidianDom";

				installObsidianDom();
				setInlineTool("pen");
				const div = (parent, cls, css) => { const el = document.createElement("div"); el.className = cls; if (css) el.style.cssText = css; parent.appendChild(el); return el; };
				const owners = {};
				let made = 0, boards = null, store = null, leaf = null, node = null, frameEl = null;

				const relay = (e) => { const copy = new e.constructor(e.type, e); copy.isRelayed = true; window.dispatchEvent(copy); };

				window.__ce = {
					mount(card) {
						const leafEl = div(document.body, "workspace-leaf-content", "position:absolute;left:0;top:0;width:${W}px;height:${H}px;");
						leafEl.dataset.type = "canvas";
						const contentEl = div(leafEl, "view-content", "position:relative;width:100%;height:100%;padding:0;");
						const wrapperEl = div(contentEl, "canvas-wrapper");
						wrapperEl.tabIndex = -1;
						const canvasEl = div(wrapperEl, "canvas", "transform:translate(${W / 2}px, ${H / 2}px) scale(1) translate(0px, 0px);");
						const el = div(canvasEl, "canvas-node", "z-index:2;transform:translate(" + card.x + "px, " + card.y + "px);width:" + card.width + "px;height:" + card.height + "px;");
						const content = div(div(el, "canvas-node-container"), "canvas-node-content");
						node = {
							id: "card", ...card, nodeEl: el, text: "", isEditing: false,
							setIsEditing(on) { node.isEditing = on; el.classList.toggle("is-editing", on); },
							startEditing() {
								board.selection.add(node);
								frameEl = document.createElement("iframe");
								frameEl.setAttribute("sandbox", "allow-forms allow-presentation allow-same-origin allow-scripts allow-modals");
								content.appendChild(frameEl);
								for (const t of ["focus", "blur"]) frameEl.contentWindow.addEventListener(t, relay, { capture: true });
								const text = frameEl.contentDocument.body.appendChild(frameEl.contentDocument.createElement("textarea"));
								text.focus();
								node.setIsEditing(true);
							},
							blur() {
								node.setIsEditing(false);
								if (!frameEl) return;
								node.text = frameEl.contentDocument.querySelector("textarea").value;
								frameEl.remove();
								frameEl = null;
							},
						};
						const board = {
							canvasEl, wrapperEl, x: 0, y: 0, zoom: 0, scale: 1,
							posFromClient: (p) => { const r = wrapperEl.getBoundingClientRect(); return { x: p.x - r.left - r.width / 2, y: p.y - r.top - r.height / 2 }; },
							history: { data: [{ n: 0 }], current: 0, push(e) { this.data.splice(this.current + 1); this.data.push(e); this.current = this.data.length - 1; }, replace(e) { this.data[this.current] = e; } },
							undo() {}, redo() {}, requestPushHistory: { run: () => {} },
							nodes: new Map([["card", node]]), selection: new Set(),
							deselectAll() {
								const was = [...board.selection];
								board.selection.clear();
								requestAnimationFrame(() => { for (const n of was) n.blur(); });
							},
						};
						store = new BoardStore({
							owners: () => owners, saveOwners: () => {}, newId: () => "id" + (++made) + ".board",
							load: async () => null, schedule: () => {}, saveNow: async () => {},
							landed: () => true, remove: async () => true, exists: () => true,
							setTimer: (fn, ms) => window.setTimeout(fn, ms), clearTimer: (h) => window.clearTimeout(h), notice: () => {},
						});
						const palm = new PalmGate();
						boards = new BoardControllers({
							store, dpr: () => window.devicePixelRatio || 1,
							makeLayer: () => createDiv(), makeCanvas: () => document.createElement("canvas"),
							wet: boardWet, head: boardHead, nib: boardNib, style: boardStyle,
							eraserRadiusPx: () => getEraserRadiusPx(), eraseWholeStrokes: () => getEraserWholeStrokes(),
							palm: () => palm,
							keys: () => ({
								activateBoard: () => wrapperEl.focus({ preventScroll: true }),
								focusedEditor: () => (document.activeElement?.closest(".cm-editor") ? document.activeElement : null),
							}),
							frame: (fn) => requestAnimationFrame(() => fn()), cancelFrame: (h) => cancelAnimationFrame(h),
							now: () => performance.now(),
							tools: () => null,
						});
						leaf = { view: { getViewType: () => "canvas", file: { path: "${BOARD}" }, canvas: board, containerEl: leafEl, contentEl } };
						boards.sync([leaf]);
					},
					attached: () => boards.forLeaf(leaf)?.attachedPath ?? null,
					startEditing: () => node.startEditing(),
					typing: () => document.activeElement === frameEl && frameEl?.contentDocument.activeElement?.tagName === "TEXTAREA",
					card: () => ({ open: node.isEditing, frame: frameEl !== null, text: node.text }),
					lines: () => store.strokes("${BOARD}").map((s) => [s.points[0].x, s.points[s.points.length - 1].x].map((x) => Math.round(x + ${W / 2}))),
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
	for (const p of open.splice(0)) await p.context().close();
});

afterAll(async () => {
	await browser?.close();
});

type Ce = {
	mount(card: typeof CARD): void; attached(): string | null; startEditing(): void; typing(): boolean;
	card(): { open: boolean; frame: boolean; text: string }; lines(): number[][];
};
const ce = <K extends keyof Ce>(p: Page, k: K, ...args: Parameters<Ce[K]>): Promise<Awaited<ReturnType<Ce[K]>>> =>
	p.evaluate(([key, a]) => (window as unknown as { __ce: Record<string, (...x: unknown[]) => unknown> }).__ce[key]!(...a), [k, args] as const) as Promise<Awaited<ReturnType<Ce[K]>>>;
const frames = (p: Page, n = 3) => p.evaluate((k) => new Promise<void>((r) => { const go = (i: number): void => void requestAnimationFrame(() => (i <= 1 ? r() : go(i - 1))); go(k); }), n);

async function openBoard(): Promise<{ p: Page; cdp: CDPSession; errors: string[] }> {
	const context = await browser.newContext({ viewport: { width: W, height: H } });
	const p = await context.newPage();
	open.push(p);
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic }).map(([k, v]) => `${k}: ${v};`).join("\n\t");
	await p.setContent(`<!doctype html><meta charset=utf-8><title>card open for typing</title><body class="theme-light">`);
	await p.addStyleTag({ content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, HOST_VARS, "body { margin: 0; }", CANVAS_CSS].join("\n") });
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	await ce(p, "mount", CARD);
	await p.waitForFunction((path) => (window as unknown as { __ce: Ce }).__ce.attached() === path, BOARD);
	await frames(p);
	return { p, cdp: await context.newCDPSession(p), errors };
}

describe("a pen line beside a card that is open for typing", () => {
	it.each([
		{ name: "an empty new card", typed: "" },
		{ name: "a card with text typed in it", typed: "two words" },
	])("$name: it closes with its text kept, the line is whole, and the next line on the card is ink", async ({ typed }) => {
		const { p, cdp, errors } = await openBoard();
		await ce(p, "startEditing");
		await penStroke(cdp, INSIDE);
		await frames(p);
		const inside = { lines: await ce(p, "lines"), ...(await ce(p, "card")) };
		await p.mouse.click(TEXT.x, TEXT.y);
		if (typed) await p.keyboard.type(typed);
		expect(await ce(p, "typing"), "premise: the card's text has the keys as the pen comes down beside it").toBe(true);
		await penStroke(cdp, BESIDE);
		await frames(p);
		const beside = { lines: await ce(p, "lines"), ...(await ce(p, "card")) };
		await penStroke(cdp, ACROSS);
		await frames(p);
		const across = await ce(p, "lines");
		console.log("CARD_EDIT " + JSON.stringify({ typed, inside, beside, across }));
		expect(inside, "a line inside the open card is Canvas's, as before").toEqual({ lines: [], open: true, frame: true, text: "" });
		expect(beside, "after the line beside the card").toEqual({ lines: [[450, 850]], open: false, frame: false, text: typed });
		expect(across, "after the line on the card").toEqual([[450, 850], [120, 320]]);
		expect(errors).toEqual([]);
	});
});
