import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { CDPSession, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { linePoints, penMove, penPress, penRelease, penStroke } from "./cdpPen";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";

const W = 1000;
const H = 700;
const BOARD = "Dot board.canvas";
declare const process: { env: Record<string, string | undefined> };
const SHOTS = process.env.HW_SHOTS;

const CANVAS_CSS = `
.canvas-wrapper{position:absolute;width:100%;height:100%;left:0;top:0;background-color:var(--canvas-background);overflow:hidden;contain:strict;touch-action:none;user-select:none}
.canvas-wrapper.is-dragging{cursor:grabbing}
.canvas-mover{position:absolute;width:100%;height:100%;left:0;top:0;cursor:grab}
.canvas-mover:active{cursor:grabbing}
.canvas-node{position:absolute;width:0;height:0}
.canvas-node-container{background-color:var(--background-primary);border-radius:var(--radius-m);border:1px solid var(--canvas-color);contain:strict;display:flex;flex-direction:column;overflow:hidden;position:absolute;left:0;top:0;width:100%;height:100%}
.canvas-wrapper:not(.mod-readonly) .canvas-node:not(.is-editing) .canvas-node-container{cursor:grab}
.canvas-wrapper:not(.mod-readonly) .canvas-node:not(.is-editing) .canvas-node-container:active{cursor:grabbing}
.canvas-node-content{width:100%;height:100%;overflow:hidden;position:relative}
.canvas-menu-container{position:absolute;width:0;height:0;top:0;left:0}
.canvas-controls{position:absolute;z-index:var(--layer-cover);inset-inline-end:var(--size-4-2);top:var(--size-4-2);gap:var(--size-4-2);display:flex;flex-direction:column}
.canvas-control-item{border-radius:0;height:auto;display:flex;line-height:1;align-items:center;justify-content:center;cursor:var(--cursor);padding:var(--size-4-2)}
.canvas-menu{position:relative;width:fit-content;height:fit-content;line-height:1;display:flex}
`;
const HOST_VARS = `:root { --cursor: default; --layer-cover: 5; --size-4-2: 8px; --radius-m: 8px; --canvas-color: #888; --text-accent: #7b6cd9; --canvas-background: var(--background-primary); }`;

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
				import { InkOverlayPlugin, getEraserRadiusPx, getEraserWholeStrokes, setInlineTool, setPenReticle } from "../../src/inline/InkOverlay";
				import { setMouseInk } from "../../src/inline/MouseInk";
				import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
				import { setTipMode } from "../../src/inline/TipMode";
				import { installObsidianDom } from "./obsidianDom";

				installObsidianDom();
				markPenHardwareSeen();
				const div = (parent, cls, css) => { const el = document.createElement("div"); el.className = cls; if (css) el.style.cssText = css; parent.appendChild(el); return el; };
				let boards = null, store = null, leaf = null, leafEl = null, wrapperEl = null, canvasEl = null, board = null, mover = null, frameEl = null;
				const at = { x: 0, y: 0 };
				const docOf = () => wrapperEl.ownerDocument;
				const cursorAt = (x, y) => { const el = docOf().elementFromPoint(x, y); return el ? docOf().defaultView.getComputedStyle(el).cursor : null; };
				const LOOK = ["width", "height", "transform", "backgroundColor", "opacity", "borderTopWidth", "borderTopStyle", "borderTopColor", "borderRadius", "boxShadow", "boxSizing", "position", "left", "top", "zIndex", "pointerEvents"];
				const lookOf = (el) => { const s = el.ownerDocument.defaultView.getComputedStyle(el); return { cls: el.className, ...Object.fromEntries(LOOK.map((k) => [k, s[k]])) }; };
				const marks = () => [...docOf().body.querySelectorAll(".handwriting-pen-cursor, .handwriting-eraser-cursor")].filter((el) => { const s = el.ownerDocument.defaultView.getComputedStyle(el); return s.display !== "none" && Number(s.opacity) > 0; });

				window.__bd = {
					mount() {
						leafEl = div(document.body, "workspace-leaf-content", "position:absolute;left:0;top:0;width:${W}px;height:${H}px;");
						leafEl.dataset.type = "canvas";
						const contentEl = div(leafEl, "view-content", "position:relative;width:100%;height:100%;padding:0;");
						wrapperEl = div(contentEl, "canvas-wrapper");
						canvasEl = div(wrapperEl, "canvas", "position:absolute;left:0;top:0;transform-origin:0 0;");
						const card = (id, x, y, w, h, text) => {
							const el = div(canvasEl, "canvas-node", "transform:translate(" + x + "px," + y + "px);width:" + w + "px;height:" + h + "px;");
							el.dataset.id = id;
							div(div(el, "canvas-node-container"), "canvas-node-content", "padding:14px 18px;").textContent = text;
							return el;
						};
						card("one", -330, -200, 360, 240, "Photosynthesis");
						card("two", 120, 60, 260, 180, "Light reactions");
						const controls = div(wrapperEl, "canvas-controls");
						div(controls, "canvas-control-item").textContent = "+";
						const menu = div(wrapperEl, "canvas-menu-container", "transform:translate(${W / 2 + 130}px, ${H / 2 + 20}px);z-index:200;");
						div(menu, "canvas-menu", "padding:6px;background:var(--background-secondary);").textContent = "menu";
						board = {
							canvasEl, wrapperEl, x: 0, y: 0, zoom: 0, scale: 1,
							posFromClient: (p) => { const r = wrapperEl.getBoundingClientRect(); return { x: (p.x - r.left - r.width / 2) / board.scale + board.x, y: (p.y - r.top - r.height / 2) / board.scale + board.y }; },
							history: { data: [{ n: 0 }], current: 0, push(e) { this.data.splice(this.current + 1); this.data.push(e); this.current = this.data.length - 1; }, replace(e) { this.data[this.current] = e; } },
							undo() {}, redo() {}, requestPushHistory: { run: () => {} },
							nodes: new Map(), selection: new Set(),
						};
						this.zoom(0);
						const owners = {}, written = new Map();
						let n = 0;
						store = new BoardStore({
							owners: () => owners, saveOwners: () => {}, newId: () => "id" + (++n) + ".board",
							load: async (id) => (written.has(id) ? { data: written.get(id) } : null),
							schedule: (id, page) => void written.set(id, page), saveNow: async (id, page) => void written.set(id, page),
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
							keys: () => ({ activateBoard: () => {}, focusedEditor: () => null }),
							frame: (fn) => requestAnimationFrame(() => fn()), cancelFrame: (h) => cancelAnimationFrame(h),
							now: () => performance.now(),
							tools: () => null,
						});
						leaf = { view: { getViewType: () => "canvas", file: { path: "${BOARD}" }, canvas: board, containerEl: leafEl, contentEl } };
						boards.sync([leaf]);
					},
					attached() { return boards?.forLeaf(leaf)?.attachedPath ?? null; },
					pick(tool, tip) { setInlineTool(tool); setTipMode(tip); },
					reticle(on) { setPenReticle(on); },
					mouseInk(on) { setMouseInk(on); },
					zoom(z) {
						board.zoom = z; board.scale = 2 ** z;
						canvasEl.style.transform = "translate(${W / 2}px, ${H / 2}px) scale(" + board.scale + ")";
					},
					holdSpace() { mover = div(wrapperEl, "canvas-mover", "z-index:100;"); },
					editTwo() {
						const el = canvasEl.querySelector('[data-id="two"]');
						el.classList.add("is-editing");
						el.querySelector(".canvas-node-content").style.cursor = "text";
					},
					popOut() {
						frameEl = document.createElement("iframe");
						frameEl.style.cssText = "position:absolute;left:0;top:0;width:${W}px;height:${H}px;border:0;";
						document.body.appendChild(frameEl);
						const doc = frameEl.contentDocument;
						for (const s of document.querySelectorAll("style")) doc.head.appendChild(doc.importNode(s, true));
						const theirs = frameEl.contentWindow.HTMLElement.prototype;
						for (const k of ["createDiv", "createEl", "createSpan", "setCssStyles", "addClass", "removeClass", "toggleClass", "detach"]) theirs[k] = HTMLElement.prototype[k];
						doc.body.appendChild(leafEl);
					},
					close() { boards.sync([]); },
					cursor: (x, y) => cursorAt(x, y),
					marks: () => marks().map(lookOf),
					strays: () => [...document.body.querySelectorAll(":scope > .handwriting-pen-cursor, :scope > .handwriting-eraser-cursor")].length,
					noteMark(x, y) {
						const el = document.body.createDiv({ cls: "handwriting-pen-cursor" });
						el.setCssStyles({ position: "fixed", left: "0", top: "0", zIndex: "10000", display: "block", opacity: "0" });
						InkOverlayPlugin.prototype.paintPenCursor.call({ penCursorEl: el, penCursorShown: false }, { x, y }, 1, board.scale, null);
						const look = lookOf(el);
						el.remove();
						return look;
					},
					strokes: () => store.strokes("${BOARD}").length,
					watch() {
						const log = (window.__log = []);
						const note = (why) => log.push({ why, cursor: cursorAt(at.x, at.y), marks: marks().length });
						let last = null;
						for (const t of ["pointermove", "pointerdown", "pointerup"]) window.addEventListener(t, (e) => {
							if (last) note(last);
							last = t + " " + e.pointerType + " " + e.buttons;
							at.x = e.clientX; at.y = e.clientY;
						}, true);
						const tick = () => { note("frame"); requestAnimationFrame(tick); };
						requestAnimationFrame(tick);
					},
					log: () => window.__log,
					meter() {
						const cost = (window.__cost = { events: 0, classWrites: 0, rects: 0, paints: 0 });
						let on = false;
						window.addEventListener("pointermove", () => { on = true; cost.events++; }, true);
						window.addEventListener("pointermove", () => { on = false; });
						new MutationObserver((l) => (cost.classWrites += l.length)).observe(wrapperEl, { attributes: true, attributeFilter: ["class"] });
						const count = (proto, key, name) => { const own = proto[key]; proto[key] = function (...a) { if (on) cost[name]++; return own.apply(this, a); }; };
						count(Element.prototype, "getBoundingClientRect", "rects");
						for (const k of ["clearRect", "fill", "stroke", "drawImage", "fillRect"]) count(CanvasRenderingContext2D.prototype, k, "paints");
					},
					cost: () => window.__cost,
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

type Look = Record<string, string>;
interface Seen { why: string; cursor: string | null; marks: number }
type Bd = {
	mount(): void; attached(): string | null; pick(tool: string, tip: string): void; reticle(on: boolean): void; mouseInk(on: boolean): void; zoom(z: number): void;
	holdSpace(): void; editTwo(): void; popOut(): void; close(): void; cursor(x: number, y: number): string | null; marks(): Look[]; strays(): number;
	noteMark(x: number, y: number): Look; strokes(): number; watch(): void; log(): Seen[]; meter(): void;
	cost(): { events: number; classWrites: number; rects: number; paints: number };
};
const bd = <K extends keyof Bd>(p: Page, k: K, ...args: Parameters<Bd[K]>): Promise<Awaited<ReturnType<Bd[K]>>> =>
	p.evaluate(([key, a]) => (window as unknown as { __bd: Record<string, (...x: unknown[]) => unknown> }).__bd[key]!(...a), [k, args] as const) as Promise<Awaited<ReturnType<Bd[K]>>>;
const frames = (p: Page, n = 2) => p.evaluate((k) => new Promise<void>((r) => { const go = (i: number): void => void requestAnimationFrame(() => (i <= 1 ? r() : go(i - 1))); go(k); }), n);

interface Rig { p: Page; cdp: CDPSession; errors: string[] }

async function openBoard(extra = "", bodyClass = "theme-light"): Promise<Rig> {
	const context = await browser.newContext({ viewport: { width: W + 200, height: H }, deviceScaleFactor: SHOTS ? 2 : 1, hasTouch: true });
	const p = await context.newPage();
	open.push(p);
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic }).map(([k, v]) => `${k}: ${v};`).join("\n\t");
	await p.setContent(`<!doctype html><meta charset=utf-8><title>board pen dot</title><body class="${bodyClass}">`);
	await p.addStyleTag({ content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, HOST_VARS, "body { margin: 0; font: 16px Arial, sans-serif; }", CANVAS_CSS].join("\n") });
	if (extra) await p.addStyleTag({ content: extra });
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	await bd(p, "mount");
	await p.waitForFunction((path) => (window as unknown as { __bd: Bd }).__bd.attached() === path, BOARD);
	await frames(p);
	return { p, cdp: await context.newCDPSession(p), errors };
}

async function air(r: Rig, x: number, y: number, pointerType: "pen" | "mouse" = "pen"): Promise<void> {
	await r.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0, pointerType, force: 0 });
}
async function glide(r: Rig, a: { x: number; y: number }, b: { x: number; y: number }, n = 6): Promise<void> {
	for (const q of linePoints(a, b, n)) await air(r, q.x, q.y);
}

const ONE = { x: 300, y: 300 }, TWO = { x: 740, y: 520 }, BARE = { x: 320, y: 560 };
const HAND = /grab/;

describe("the pen over a board, in the air", () => {
	const TIPS = [
		{ name: "Draw", tool: "pen", tip: "nib" },
		{ name: "Highlight", tool: "highlighter", tip: "nib" },
		{ name: "Lasso", tool: "pen", tip: "lasso" },
	] as const;
	for (const { name, tool, tip } of TIPS) for (const zoom of [0, 1.5, -1]) it(`${name} shows what a note shows at zoom ${zoom}, and no system pointer`, async () => {
		const r = await openBoard();
		await bd(r.p, "zoom", zoom);
		await bd(r.p, "pick", tool, tip);
		await frames(r.p, 3);
		await glide(r, BARE, ONE);
		const seen = { marks: await bd(r.p, "marks"), note: await bd(r.p, "noteMark", ONE.x, ONE.y), cursor: await bd(r.p, "cursor", ONE.x, ONE.y) };
		console.log(`BOARD_DOT air ${name} ${zoom} ` + JSON.stringify(seen));
		expect(seen.marks, "one mark, the note's own look, size and place").toEqual([seen.note]);
		expect(seen.cursor, "the system pointer over the card").toBe("none");
		expect(r.errors).toEqual([]);
	});

	it("Eraser keeps its ring, and no system pointer shows beside it", async () => {
		const r = await openBoard();
		await bd(r.p, "pick", "pen", "eraser");
		await glide(r, BARE, ONE);
		expect((await bd(r.p, "marks")).map((m) => m.cls)).toEqual(["handwriting-pen-cursor handwriting-pen-hover-eraser"]);
		expect(await bd(r.p, "cursor", ONE.x, ONE.y)).toBe("none");
		expect(r.errors).toEqual([]);
	});

	it.each([
		{ name: "Pan", act: (r: Rig) => bd(r.p, "pick", "pen", "pan") },
		{ name: "Insert space", act: (r: Rig) => bd(r.p, "pick", "pen", "space") },
	])("$name, which does nothing on a board, keeps Obsidian's hand and shows no dot, also after the pen had one", async ({ act }) => {
		const r = await openBoard();
		await glide(r, BARE, ONE);
		await act(r);
		await glide(r, ONE, { x: ONE.x + 30, y: ONE.y });
		expect(await bd(r.p, "cursor", ONE.x + 30, ONE.y)).toBe("grab");
		expect(await bd(r.p, "marks")).toEqual([]);
		expect(r.errors).toEqual([]);
	});

	it("the mouse move Windows sends after the pen's, at the same point, takes nothing off", async () => {
		const r = await openBoard();
		await bd(r.p, "watch");
		for (const q of linePoints(BARE, ONE, 6)) {
			await air(r, q.x, q.y);
			await air(r, q.x + 1, q.y, "mouse");
		}
		await air(r, ONE.x, ONE.y);
		const log = (await bd(r.p, "log")).filter((l) => l.why !== "frame");
		expect(log.filter((l) => l.why.includes("mouse")).length, "premise: the mouse moves were heard").toBe(7);
		expect([...new Set(log.map((l) => l.cursor))]).toEqual(["none"]);
		expect((await bd(r.p, "marks")).length).toBe(1);
		expect(r.errors).toEqual([]);
	});

	it("a palm the board refuses under a hovering pen takes nothing off", async () => {
		const r = await openBoard();
		await glide(r, BARE, ONE);
		await r.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: TWO.x, y: TWO.y, id: 1 }] });
		await r.cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: TWO.x + 3, y: TWO.y, id: 1 }] });
		expect((await bd(r.p, "marks")).length).toBe(1);
		expect(await bd(r.p, "cursor", ONE.x, ONE.y)).toBe("none");
		await r.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		expect(r.errors).toEqual([]);
	});
});

describe("the pen writing on a board", () => {
	async function write(r: Rig): Promise<Seen[]> {
		await air(r, BARE.x, BARE.y);
		await bd(r.p, "watch");
		await glide(r, BARE, ONE);
		const between = async (i: number) => { if (i % 3 === 0) await frames(r.p, 1); };
		await penStroke(r.cdp, linePoints(ONE, { x: 380, y: 340 }, 12), { between });
		await frames(r.p, 3);
		await glide(r, { x: 382, y: 342 }, { x: 420, y: 520 });
		await penStroke(r.cdp, linePoints({ x: 420, y: 520 }, { x: 520, y: 560 }, 12), { between });
		await frames(r.p, 3);
		return bd(r.p, "log");
	}
	const pointers = (log: Seen[]) => [...new Set(log.map((l) => l.cursor))];

	for (const tool of ["pen", "highlighter"]) it(`${tool}: the system pointer stays off from the hover through each stroke and each lift`, async () => {
		const r = await openBoard();
		await bd(r.p, "pick", tool, "nib");
		const log = await write(r);
		console.log(`BOARD_DOT write ${tool} ` + JSON.stringify({ rows: log.length, pointers: pointers(log), first: log.find((l) => l.cursor !== "none") }));
		expect(log.some((l) => l.why === "pointermove pen 1"), "premise: the pen was in contact").toBe(true);
		expect(pointers(log)).toEqual(["none"]);
		expect([...new Set(log.filter((l) => l.why === "pointermove pen 1").map((l) => l.marks))], "marks in contact").toEqual([0]);
		expect([...new Set(log.filter((l) => l.why === "pointermove pen 0").map((l) => l.marks))], "marks in the air").toEqual([1]);
		expect(await bd(r.p, "strokes"), "both strokes were drawn").toBe(2);
		expect(r.errors).toEqual([]);
	});

	it("Eraser: its contact ring shows and the system pointer stays off", async () => {
		const r = await openBoard();
		await bd(r.p, "pick", "pen", "eraser");
		const log = await write(r);
		expect(pointers(log)).toEqual(["none"]);
		expect([...new Set(log.filter((l) => l.why === "pointermove pen 1").map((l) => l.marks))]).toEqual([1]);
		expect(r.errors).toEqual([]);
	});

	it("Lasso: its ring stays under the tip in contact, as on a note, and nothing is drawn", async () => {
		const r = await openBoard();
		await bd(r.p, "pick", "pen", "lasso");
		await glide(r, BARE, ONE);
		await penPress(r.cdp, ONE.x, ONE.y);
		await penMove(r.cdp, ONE.x + 40, ONE.y + 10);
		await frames(r.p);
		const held = { marks: await bd(r.p, "marks"), note: await bd(r.p, "noteMark", ONE.x + 40, ONE.y + 10), cursor: await bd(r.p, "cursor", ONE.x + 40, ONE.y + 10) };
		await penRelease(r.cdp, ONE.x + 40, ONE.y + 10);
		expect(held.marks).toEqual([held.note]);
		expect(held.cursor).toBe("none");
		expect(await bd(r.p, "strokes")).toBe(0);
		expect(r.errors).toEqual([]);
	});

	it("Pen reticle off: no dot, a pointer the pen can be seen by, and never the hand", async () => {
		const r = await openBoard();
		await bd(r.p, "reticle", false);
		const log = await write(r);
		console.log("BOARD_DOT reticle off " + JSON.stringify(pointers(log)));
		expect(Math.max(...log.map((l) => l.marks)), "a dot with the setting off").toBe(0);
		expect(log.filter((l) => HAND.test(l.cursor ?? "")), "the hand under the pen").toEqual([]);
		expect(pointers(log), "no pointer at all, with no dot in its place").not.toContain("none");
		expect(await bd(r.p, "strokes")).toBe(2);
		expect(r.errors).toEqual([]);
	});

	it("a hover sample costs no measure, no ink paint and no class write; a stroke with its hovers writes the class once", async () => {
		const r = await openBoard();
		await bd(r.p, "meter");
		await glide(r, BARE, ONE, 40);
		await frames(r.p);
		const hovered = await bd(r.p, "cost");
		await penStroke(r.cdp, linePoints(ONE, { x: 380, y: 340 }, 12));
		await glide(r, { x: 382, y: 342 }, BARE, 10);
		await frames(r.p);
		const after = await bd(r.p, "cost");
		console.log("BOARD_DOT cost " + JSON.stringify({ hovered, after }));
		expect(hovered.events, "premise: the hovers were heard").toBeGreaterThanOrEqual(40);
		expect({ rects: hovered.rects, paints: hovered.paints }).toEqual({ rects: 0, paints: 0 });
		expect(after.classWrites).toBe(1);
		expect(r.errors).toEqual([]);
	});
});

describe("a mouse and a finger on a board keep Obsidian's own pointer", () => {
	for (const ink of [false, true]) it(`a mouse after the pen, mouse ink ${ink ? "on" : "off"}: the hand, and no dot`, async () => {
		const r = await openBoard();
		await bd(r.p, "mouseInk", ink);
		await glide(r, BARE, ONE);
		await air(r, TWO.x, TWO.y, "mouse");
		await frames(r.p);
		expect(await bd(r.p, "cursor", TWO.x, TWO.y)).toBe("grab");
		expect(await bd(r.p, "marks")).toEqual([]);
		await r.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: TWO.x, y: TWO.y, button: "left", buttons: 1, clickCount: 1, pointerType: "mouse" });
		await frames(r.p);
		expect(await bd(r.p, "cursor", TWO.x, TWO.y)).toBe("grabbing");
		await r.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: TWO.x, y: TWO.y, button: "left", buttons: 0, clickCount: 1, pointerType: "mouse" });
		expect(r.errors).toEqual([]);
	});

	it("a mouse with Space held, after the pen: the hand of Obsidian's pan", async () => {
		const r = await openBoard();
		await glide(r, BARE, ONE);
		await bd(r.p, "holdSpace");
		await air(r, TWO.x, TWO.y, "mouse");
		expect(await bd(r.p, "cursor", TWO.x, TWO.y)).toBe("grab");
		expect(await bd(r.p, "marks")).toEqual([]);
		expect(r.errors).toEqual([]);
	});

	it("a finger the board takes after the pen: Obsidian's pointer is back, and no dot", async () => {
		const r = await openBoard();
		await glide(r, BARE, ONE);
		await r.p.waitForTimeout(700);
		await r.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: TWO.x, y: TWO.y, id: 1 }] });
		await frames(r.p);
		expect(await bd(r.p, "cursor", ONE.x, ONE.y)).toBe("grab");
		expect(await bd(r.p, "marks")).toEqual([]);
		await r.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		expect(r.errors).toEqual([]);
	});
});

describe("the dot leaves with the pen", () => {
	const CONTROLS = { x: W - 20, y: 20 }, MENU = { x: W / 2 + 140, y: H / 2 + 34 };
	it.each([
		{ name: "Canvas's own buttons", to: CONTROLS, own: "default" },
		{ name: "a selection's menu", to: MENU, own: "auto" },
		{ name: "a card's text while it is edited", to: TWO, own: "text", first: (r: Rig) => bd(r.p, "editTwo") },
	])("over $name, where Obsidian's own pointer is back", async ({ to, own, first }: { to: { x: number; y: number }; own: string; first?: (r: Rig) => Promise<void> }) => {
		const r = await openBoard();
		await first?.(r);
		await glide(r, BARE, ONE);
		expect((await bd(r.p, "marks")).length, "premise: the dot was up").toBe(1);
		await air(r, to.x, to.y);
		await frames(r.p);
		expect(await bd(r.p, "marks")).toEqual([]);
		expect(await bd(r.p, "cursor", to.x, to.y)).toBe(own);
		await air(r, ONE.x, ONE.y);
		expect((await bd(r.p, "marks")).length, "back on the card, the dot is back").toBe(1);
		expect(r.errors).toEqual([]);
	});

	it.each([
		{ name: "into another pane", act: (r: Rig) => air(r, W + 100, 300) },
		{ name: "out of range with no leave sent", act: (r: Rig) => r.p.waitForTimeout(1300) },
		{ name: "as the board closes", act: (r: Rig) => bd(r.p, "close") },
		{ name: "as the board zooms under it", act: (r: Rig) => bd(r.p, "zoom", 1) },
	])("$name", async ({ act }: { act: (r: Rig) => Promise<unknown> }) => {
		const r = await openBoard();
		await glide(r, BARE, ONE);
		expect((await bd(r.p, "marks")).length, "premise: the dot was up").toBe(1);
		await act(r);
		await frames(r.p, 3);
		expect(await bd(r.p, "marks")).toEqual([]);
		expect(r.errors).toEqual([]);
	});

	it("a closed board has Obsidian's own pointer back and no mark left on the page", async () => {
		const r = await openBoard();
		await glide(r, BARE, ONE);
		await bd(r.p, "close");
		expect(await bd(r.p, "cursor", ONE.x, ONE.y)).toBe("grab");
		expect(await bd(r.p, "strays")).toBe(0);
	});

	it("a board moved to a pop-out shows the dot in that window and leaves none behind", async () => {
		const r = await openBoard();
		await glide(r, BARE, ONE);
		await bd(r.p, "popOut");
		await frames(r.p, 3);
		await glide(r, BARE, ONE);
		expect((await bd(r.p, "marks")).map((m) => m.transform)).toEqual([(await bd(r.p, "noteMark", ONE.x, ONE.y)).transform]);
		expect(await bd(r.p, "cursor", ONE.x, ONE.y)).toBe("none");
		expect(await bd(r.p, "strays")).toBe(0);
		expect(r.errors).toEqual([]);
	});
});

describe.skipIf(!SHOTS)("picture", () => {
	const HANDS: Record<string, string> = {
		grab: "M-7 1c-2-3 1-5 3-2l2 3v-10c0-3 4-3 4 0v-2c0-3 4-3 4 0v2c0-3 4-3 4 0v3c0-3 4-2 4 0v8c0 6-3 9-8 9s-8-3-10-7z",
		grabbing: "M-7 3c0-3 2-4 4-2v-3c0-3 4-3 4-1c0-2 4-2 4 0c0-2 4-2 4 0c0-2 4-1 4 1v6c0 5-3 8-8 8s-9-2-11-6z",
		default: "M0 0v17l4-4 3 6 3-1-3-6h6z",
	};
	it("the board in the air and in contact, dark, under Minimal", async () => {
		const minimal = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
		const dark = "body { --background-primary: #262626; --background-secondary: #212121; --text-normal: #d1d1d1; --canvas-background: #262626; --canvas-color: #5a5a5a; --background-modifier-border: #3f3f3f; background: #262626; color: #d1d1d1; }";
		const r = await openBoard(`${minimal}\n${dark}`, "theme-dark minimal-dark");
		await bd(r.p, "pick", "pen", "nib");
		const draw = async (x: number, y: number): Promise<string | null> => {
			const cursor = await bd(r.p, "cursor", x, y);
			await r.p.evaluate(([d, px, py]) => {
				document.getElementById("sys")?.remove();
				if (d) document.body.insertAdjacentHTML("beforeend", `<svg id="sys" style="position:fixed;left:0;top:0;width:100%;height:100%;z-index:20000;pointer-events:none"><path transform="translate(${px},${py}) scale(1.5)" d="${d}" fill="#fff" stroke="#000" stroke-width="1.2"/></svg>`);
			}, [HANDS[cursor ?? ""] ?? "", x, y] as const);
			return cursor;
		};
		const clip = { x: 150, y: 130, width: 420, height: 290 };
		const wave = (x0: number, y0: number, w: number) => Array.from({ length: 60 }, (_, i) => ({ x: x0 + (w * i) / 59, y: y0 + 16 * Math.sin(i / 3.2) }));
		await penStroke(r.cdp, wave(210, 240, 220));
		await glide(r, { x: 440, y: 250 }, { x: 460, y: 262 });
		await frames(r.p, 3);
		const inAir = await draw(460, 262);
		const a = (await r.p.screenshot({ clip })).toString("base64");
		await draw(-99, -99);
		const line = wave(210, 320, 200), end = line[line.length - 1]!;
		await penPress(r.cdp, line[0]!.x, line[0]!.y);
		for (const q of line.slice(1)) await penMove(r.cdp, q.x, q.y);
		await frames(r.p, 3);
		const writing = await draw(end.x, end.y);
		const b = (await r.p.screenshot({ clip })).toString("base64");
		await penRelease(r.cdp, end.x, end.y);
		const name = process.env.HW_SHOT_NAME ?? "board";
		writeFileSync(join(SHOTS!, `${name}.json`), JSON.stringify({ inAir, writing, a, b }));
		const pair = (process.env.HW_SHOT_PAIR ?? "").split(",").filter((n) => n && existsSync(join(SHOTS!, `${n}.json`)));
		if (pair.length !== 2) return;
		const page = await r.p.context().newPage();
		const row = (n: string): string => {
			const s = JSON.parse(readFileSync(join(SHOTS!, `${n}.json`), "utf8")) as { inAir: string; writing: string; a: string; b: string };
			const cell = (png: string, words: string) => `<figure><img src="data:image/png;base64,${png}"><figcaption>${words}</figcaption></figure>`;
			return `<section><h2>${n}</h2>${cell(s.a, `pen in the air (system pointer: ${s.inAir})`)}${cell(s.b, `pen writing (system pointer: ${s.writing})`)}</section>`;
		};
		await page.setViewportSize({ width: 920, height: 790 });
		await page.setContent(`<!doctype html><style>body{margin:0;padding:16px 24px;background:#111;color:#ddd;font:15px Arial}h2{margin:8px 0;font-size:20px}section{display:grid;grid-template-columns:1fr 1fr;gap:4px 20px}h2{grid-column:1/3}figure{margin:0}img{width:420px;display:block}figcaption{margin-top:6px}p{color:#999}</style>${pair.map(row).join("")}<p>the hand is drawn in: a screenshot leaves the system pointer out, so it is the one the page asks for</p>`);
		await page.screenshot({ path: join(SHOTS!, `${pair.join("-")}.png`), fullPage: true });
	});
});
