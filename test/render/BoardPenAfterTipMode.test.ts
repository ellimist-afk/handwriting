import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { CDPSession, Page } from "playwright";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";
import { linePoints, penPress, penRelease, penStroke } from "./cdpPen";

const W = 1400;
const H = 900;
const BOARD = "Study board.canvas";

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
				import { boardHead, boardNib, boardStyle, boardWet, mountBoardTools } from "../../src/board/BoardTools";
				import { PalmGate } from "../../src/input/PalmGate";
				import { getInkColorHex } from "../../src/ink/InkColor";
				import {
					getEraserRadiusPx, getEraserWholeStrokes, getInlineEraserMode, getInlineLassoMode, getInlinePanMode,
					getInlineSpaceMode, getInlineTool, setInlineEraserMode, setInlineLassoMode, setInlinePanMode,
					setInlineSpaceMode, setInlineTool,
				} from "../../src/inline/InkOverlay";
				import { addStripSurface, refreshStripSurfaces } from "../../src/inline/InkOverlayToolState";
				import { MobileTools, liveStrips } from "../../src/inline/MobileTools";
				import { penOnOff } from "../../src/inline/PenCommand";
				import { penInkEnabled } from "../../src/inline/PenInk";
				import { markPenSeen, setPenToolsMode } from "../../src/inline/PenToolsMode";
				import { tipMode } from "../../src/inline/TipMode";
				import { runGatedCommand, setGatedCommandAction, setRetiredCommandAction } from "../../src/CommandPaletteSplit";
				import { installObsidianDom } from "./obsidianDom";

				installObsidianDom();
				setPenToolsMode("show");
				const execs = [];
				const penHost = {
					tool: () => getInlineTool(),
					tipMode: () => getInlineEraserMode() || getInlineLassoMode() || getInlineSpaceMode() || getInlinePanMode(),
					pickPen: () => { setInlineTool("pen"); setInlineEraserMode(false); setInlineLassoMode(false); setInlineSpaceMode(false); setInlinePanMode(false); },
					afterFlip: () => refreshStripSurfaces(),
				};
				setRetiredCommandAction("inline-tool-pen", () => { execs.push("ran:inline-tool-pen"); penOnOff(penHost); });
				setGatedCommandAction("inline-tool-lasso", () => { execs.push("ran:inline-tool-lasso"); setInlineLassoMode(!getInlineLassoMode()); markPenSeen(); });
				setGatedCommandAction("inline-tool-space", () => { execs.push("ran:inline-tool-space"); setInlineSpaceMode(!getInlineSpaceMode()); markPenSeen(); });
				setGatedCommandAction("inline-tool-pan", () => { execs.push("ran:inline-tool-pan"); setInlinePanMode(!getInlinePanMode()); markPenSeen(); });

				const div = (parent, cls, css) => { const el = document.createElement("div"); el.className = cls; if (css) el.style.cssText = css; parent.appendChild(el); return el; };
				const labelOf = (b) => b.dataset.tipLabel || b.getAttribute("aria-label") || "";
				const centre = (b) => { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; };
				const shown = (b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== "hidden"; };
				const find = (root, src) => {
					const re = new RegExp(src);
					const b = [...root.querySelectorAll("button, .handwriting-mobile-tool")].find((x) => shown(x) && re.test(labelOf(x)));
					return b ? { ...centre(b), label: labelOf(b), active: b.classList.contains("is-active") } : null;
				};

				let note = null;
				let boards = null, store = null, leaf = null;

				window.__bp = {
					mountNote() {
						const leafEl = div(document.body, "workspace-leaf-content", "position:absolute;left:0;top:0;width:${W}px;height:${H}px;");
						leafEl.dataset.type = "markdown";
						const content = div(leafEl, "view-content", "position:relative;width:100%;height:100%;");
						const root = div(content, "handwriting-note-tools", "position:absolute;inset:0;pointer-events:none;z-index:40;");
						const strip = new MobileTools(root, {
							exec: (id) => { execs.push("note:" + id); if (!runGatedCommand(id)) execs.push("unrouted:" + id); },
							activeTool: getInlineTool, eraserOn: getInlineEraserMode,
							eraserWholeStroke: getEraserWholeStrokes, setEraserWholeStroke: () => {},
							lassoOn: () => getInlineLassoMode(), spaceOn: () => getInlineSpaceMode(), panOn: () => getInlinePanMode(),
							toolColor: (t) => getInkColorHex(t), eraserRadiusPx: getEraserRadiusPx, setEraserRadiusPx: () => {},
							inkSizeMult: () => 1, setInkSizeMult: () => {}, canUndo: () => false, canRedo: () => false,
							canPasteInk: () => false, hasInkSelection: () => false, mouseInkOn: () => false,
							armMouseInkQuietly: () => {}, disarmMouseInkQuietly: () => {}, toast: () => {}, recordingOn: () => false,
							paletteFor: () => [], pickColor: () => {}, presetsFor: () => [], applyPreset: () => {}, starPreset: () => {},
							forgetPreset: () => {}, setEditorFocus: () => {}, penInksHere: () => penInkEnabled(), hasTouch: () => false,
							setPlacement: () => {},
						});
						for (const c of root.querySelectorAll(".handwriting-mobile-tools, .handwriting-pen-pill")) c.style.pointerEvents = "auto";
						const off = addStripSurface(() => strip.refresh(), () => {});
						note = { leafEl, strip, off, root };
						strip.refreshNow();
						return [...root.querySelectorAll("button, .handwriting-mobile-tool")].filter(shown).map(labelOf);
					},
					noteTool(src) {
						return find(note.root, src);
					},
					leaveNote() {
						note.off(); note.strip.destroy(); note.leafEl.remove(); note = null;
					},
					mountBoard() {
						const leafEl = div(document.body, "workspace-leaf-content", "position:absolute;left:0;top:0;width:${W}px;height:${H}px;");
						leafEl.dataset.type = "canvas";
						const contentEl = div(leafEl, "view-content", "position:relative;width:100%;height:100%;");
						const wrapperEl = div(contentEl, "canvas-wrapper", "position:absolute;inset:0;overflow:hidden;touch-action:none;");
						const canvasEl = div(wrapperEl, "canvas", "position:absolute;left:0;top:0;transform-origin:0 0;transform:translate(${W / 2}px, ${H / 2}px);");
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
							tools: (view, target) => mountBoardTools(view.contentEl, target, (id) => void execs.push("board-exec:" + id), () => {}),
						});
						const view = { getViewType: () => "canvas", file: { path: "${BOARD}" }, canvas: board, containerEl: leafEl, contentEl };
						leaf = { view };
						boards.sync([leaf]);
					},
					attached() {
						return boards?.forLeaf(leaf)?.attachedPath ?? null;
					},
					refresh() { for (const s of liveStrips) s.refreshNow(); },
					boardLit() {
						return [...new Set([...document.querySelectorAll(".handwriting-board-tools .is-active")].map(labelOf))];
					},
					boardTool(src) {
						const root = document.querySelector(".handwriting-board-tools");
						return root ? find(root, src) : null;
					},
					state() {
						return { tip: tipMode(), tool: getInlineTool(), penInk: penInkEnabled(), strokes: store ? store.strokes("${BOARD}").length : null, execs: [...execs] };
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

interface Tool { x: number; y: number; w: number; h: number; label: string; active: boolean }
interface State { tip: string; tool: string; penInk: boolean; strokes: number | null; execs: string[] }

async function page(): Promise<{ p: Page; cdp: CDPSession; errors: string[] }> {
	const context = await browser.newContext({ viewport: { width: W, height: H } });
	const p = await context.newPage();
	open.push(p);
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic }).map(([k, v]) => `${k}: ${v};`).join("\n\t");
	await p.setContent("<!doctype html><meta charset=utf-8><title>board pen after a tip mode</title>");
	await p.addStyleTag({ content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, "body { margin: 0; font-size: 16px; font-family: Arial, sans-serif; }"].join("\n") });
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	const cdp = await context.newCDPSession(p);
	return { p, cdp, errors };
}

type Bp = {
	mountNote(): string[]; noteTool(src: string): Tool | null; leaveNote(): void; mountBoard(): void; attached(): string | null;
	refresh(): void; boardLit(): string[]; boardTool(src: string): Tool | null; state(): State;
};
const bp = <K extends keyof Bp>(p: Page, k: K, arg?: string): Promise<Awaited<ReturnType<Bp[K]>>> =>
	p.evaluate(([key, a]) => (window as unknown as { __bp: Record<string, (x?: string) => unknown> }).__bp[key]!(a), [k, arg] as const) as Promise<Awaited<ReturnType<Bp[K]>>>;
const frames = (p: Page) => p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

async function hover(cdp: CDPSession, x: number, y: number): Promise<void> {
	await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0, pointerType: "pen", force: 0 });
}
async function glide(cdp: CDPSession, a: { x: number; y: number }, b: { x: number; y: number }, n = 6): Promise<void> {
	for (const q of linePoints(a, b, n)) await hover(cdp, q.x, q.y);
}
async function penTap(p: Page, cdp: CDPSession, at: { x: number; y: number }, rest: { x: number; y: number }): Promise<void> {
	await glide(cdp, rest, at);
	await penPress(cdp, at.x, at.y);
	await penRelease(cdp, at.x, at.y);
	await frames(p);
	await glide(cdp, at, rest);
	await frames(p);
}
async function boardLine(p: Page, cdp: CDPSession, rest: { x: number; y: number }): Promise<void> {
	const a = { x: 400, y: 620 }, b = { x: 720, y: 660 };
	await glide(cdp, rest, a);
	await penStroke(cdp, linePoints(a, b, 16), { pressure: 0.5, between: async (i) => { if (i % 4 === 0) await frames(p); } });
	await frames(p);
	await frames(p);
}

const REST = { x: 900, y: 760 };
const PEN = "^Pen(:|$)";

async function openBoard(p: Page, cdp: CDPSession): Promise<void> {
	await bp(p, "leaveNote");
	await bp(p, "mountBoard");
	await p.waitForFunction((path) => (window as unknown as { __bp: { attached(): string | null } }).__bp.attached() === path, BOARD);
	await frames(p);
	await glide(cdp, { x: 600, y: 500 }, REST, 8);
	await bp(p, "refresh");
}

async function pickOnNote(p: Page, cdp: CDPSession, label: string): Promise<{ picked: Tool | null; tip: string }> {
	const button = await bp(p, "noteTool", label);
	if (button && !button.active) await penTap(p, cdp, button, REST);
	return { picked: button, tip: (await bp(p, "state")).tip };
}

const MODES = [
	{ name: "Lasso", label: "^Lasso$", tip: "lasso" },
	{ name: "Pan", label: "^Pan$", tip: "pan" },
	{ name: "Insert space", label: "^Insert space$", tip: "space" },
] as const;

describe("a board's pen after Lasso, Pan or Insert space was picked on a note", () => {
	it("control: nothing picked on the note, then the board: Pen is lit and the pen's line draws", async () => {
		const { p, cdp, errors } = await page();
		await bp(p, "mountNote");
		await openBoard(p, cdp);
		const lit = await bp(p, "boardLit");
		await boardLine(p, cdp, REST);
		const after = await bp(p, "state");
		console.log("control " + JSON.stringify({ lit, after }));
		expect(lit.some((l) => new RegExp(PEN).test(l)), `the board strip lights Pen (lit ${JSON.stringify(lit)})`).toBe(true);
		expect(after.strokes, "the pen's line on the board").toBe(1);
		expect(errors).toEqual([]);
	});

	describe.each(MODES)("$name picked on a note", ({ name, label, tip }) => {
		it(`then the board: Pen is not lit, and the pen draws nothing while ${name} holds it`, async () => {
			const { p, cdp, errors } = await page();
			const noteButtons = await bp(p, "mountNote");
			const onNote = await pickOnNote(p, cdp, label);
			await openBoard(p, cdp);
			const lit = await bp(p, "boardLit");
			await boardLine(p, cdp, REST);
			const after = await bp(p, "state");
			console.log(`${tip}-then-board ` + JSON.stringify({ noteButtons, onNote, lit, after }));
			expect(onNote.tip, `premise: a pen tap on the note's ${name} picked it (${JSON.stringify(onNote.picked)})`).toBe(tip);
			expect(lit, `the board strip lights ${JSON.stringify(lit)} while ${name} holds the pen; it has no ${name} button, so nothing`).toEqual([]);
			expect(after.tip, `${name} still holds the pen on the board`).toBe(tip);
			expect(after.strokes, `${name} holds the pen, so the board takes no ink`).toBe(0);
			expect(errors).toEqual([]);
		});

		it(`then the board: a pen tap on Pen picks the pen, and the next line draws`, async () => {
			const { p, cdp, errors } = await page();
			await bp(p, "mountNote");
			const onNote = await pickOnNote(p, cdp, label);
			await openBoard(p, cdp);
			const pen = await bp(p, "boardTool", PEN);
			if (!pen) throw new Error("no Pen on the board strip");
			await penTap(p, cdp, pen, REST);
			const afterTap = { state: await bp(p, "state"), lit: await bp(p, "boardLit") };
			await boardLine(p, cdp, REST);
			const after = await bp(p, "state");
			console.log(`${tip}-then-board-tap-pen ` + JSON.stringify({ onNote, pen, afterTap, after }));
			expect(onNote.tip, `premise: a pen tap on the note's ${name} picked it (${JSON.stringify(onNote.picked)})`).toBe(tip);
			expect(afterTap.state.tip, `after a pen tap on the board's Pen (lit ${pen.active}) the tip is still "${afterTap.state.tip}"`).toBe("nib");
			expect(afterTap.state.tool, "the tap picked the pen").toBe("pen");
			expect(afterTap.lit.some((l) => new RegExp(PEN).test(l)), `Pen lit after the tap (lit ${JSON.stringify(afterTap.lit)})`).toBe(true);
			expect(after.strokes, "the pen's line on the board").toBe(1);
			expect(errors).toEqual([]);
		});
	});
});
