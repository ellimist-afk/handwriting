import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { CDPSession, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { linePoints, penMove, penPress, penRelease, penStroke } from "./cdpPen";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";
import { decodePng } from "./pngInk";

const W = 1000;
const H = 700;
const BOARD = "Big board.canvas";

const CANVAS_CSS = `
.canvas-wrapper{position:absolute;width:100%;height:100%;left:0;top:0;background-color:var(--canvas-background);overflow:hidden;contain:strict;touch-action:none;user-select:none}
.canvas{position:absolute;width:100%;height:100%;left:0;top:0;transform-origin:0 0;pointer-events:none}
.canvas>*{pointer-events:initial}
.canvas-node{position:absolute;width:0;height:0}
.canvas-node-container{background-color:var(--background-primary);border-radius:var(--radius-m);border:1px solid var(--canvas-color);contain:strict;display:flex;flex-direction:column;overflow:hidden;position:absolute;left:0;top:0;width:100%;height:100%}
.canvas-node-content{width:100%;height:100%;overflow:hidden;position:relative}
`;
const HOST_VARS = ":root { --radius-m: 8px; --canvas-color: #888; --canvas-background: var(--background-primary); }";

const CARDS = [
	{ id: "sixty-one", level: 61, x: -440, y: -200, width: 200, height: 200, color: "" },
	{ id: "five-thousand", level: 5000, x: -200, y: -200, width: 200, height: 200, color: "" },
	{ id: "two", level: 2, x: 40, y: -200, width: 200, height: 200, color: "" },
	{ id: "under-button", level: 4999, x: -430, y: 8, width: 180, height: 60, color: "#ffcc80" },
];
const SEVENTY = Array.from({ length: 70 }, (_, i) => ({ id: `card-${i + 1}`, level: i + 2, x: -440 + 80 * (i % 10), y: -280 + 80 * Math.floor(i / 10), width: 60, height: 60, color: "" }));
const LAST_ROW = linePoints({ x: 50, y: 580 }, { x: 860, y: 580 }, 40);
const LAST_MIDDLES = Array.from({ length: 10 }, (_, i) => 90 + 80 * i);
const UNDER_BUTTON: RGB = [255, 204, 128];
const LINE = linePoints({ x: 80, y: 250 }, { x: 840, y: 250 }, 38);
const MIDDLE = { "sixty-one": 160, "five-thousand": 400, two: 640 };
const BARE = 280;
const BUTTON = { x: 160, y: 382 };

type RGB = [number, number, number];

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
				import { setPenOnly } from "../../src/inline/PenOnlyTouch";
				import { parsePage, serializePage } from "../../src/model/PageData";
				import { installObsidianDom } from "./obsidianDom";

				installObsidianDom();
				setInlineTool("pen");
				const div = (parent, cls, css) => { const el = document.createElement("div"); el.className = cls; if (css) el.style.cssText = css; parent.appendChild(el); return el; };
				const files = new Map(), owners = {};
				let made = 0, boards = null, store = null, leaf = null, leafEl = null, canvasEl = null, board = null, palm = null;
				const save = (id, page) => void files.set(id, serializePage(page));

				window.__bi = {
					mount(cards) {
						leafEl = div(document.body, "workspace-leaf-content", "position:absolute;left:0;top:0;width:${W}px;height:${H}px;");
						leafEl.dataset.type = "canvas";
						const contentEl = div(leafEl, "view-content", "position:relative;width:100%;height:100%;padding:0;");
						const wrapperEl = div(contentEl, "canvas-wrapper");
						canvasEl = div(wrapperEl, "canvas", "transform:translate(${W / 2}px, ${H / 2}px) scale(1) translate(0px, 0px);");
						const nodes = new Map();
						for (const c of cards) {
							const el = div(canvasEl, "canvas-node", "transform:translate(" + c.x + "px, " + c.y + "px);width:" + c.width + "px;height:" + c.height + "px;");
							el.dataset.id = c.id;
							div(div(el, "canvas-node-container", c.color ? "background-color:" + c.color : ""), "canvas-node-content");
							el.style.zIndex = String(c.level);
							nodes.set(c.id, { ...c, nodeEl: el });
						}
						board = {
							canvasEl, wrapperEl, x: 0, y: 0, zoom: 0, scale: 1,
							posFromClient: (p) => { const r = wrapperEl.getBoundingClientRect(); return { x: p.x - r.left - r.width / 2, y: p.y - r.top - r.height / 2 }; },
							history: { data: [{ n: 0 }], current: 0, push(e) { this.data.splice(this.current + 1); this.data.push(e); this.current = this.data.length - 1; }, replace(e) { this.data[this.current] = e; } },
							undo() {}, redo() {}, requestPushHistory: { run: () => {} },
							nodes, selection: new Set(),
							selectOnly(node) { this.selection.clear(); this.selection.add(node); },
							deselectAll() { this.selection.clear(); },
						};
						store = new BoardStore({
							owners: () => owners, saveOwners: () => {}, newId: () => "id" + (++made) + ".board",
							load: async (id) => (files.has(id) ? { data: parsePage(files.get(id), id).data } : null),
							schedule: save, saveNow: async (id, page) => save(id, page),
							landed: () => true, remove: async () => true, exists: () => true,
							setTimer: (fn, ms) => window.setTimeout(fn, ms), clearTimer: (h) => window.clearTimeout(h), notice: () => {},
						});
						palm = new PalmGate();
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
					attached: () => boards?.forLeaf(leaf)?.attachedPath ?? null,
					strokes: () => store.strokes("${BOARD}").length,
					saved: () => [...files].reduce((n, [id, text]) => n + parsePage(text, id).data.strokes.length, 0),
					close() { boards.sync([]); leafEl.remove(); boards = store = null; },
					pick(id) {
						const node = board.nodes.get(id);
						board.selection.add(node);
						node.nodeEl.style.zIndex = "5001";
					},
					inkLevel(level) {
						for (const el of canvasEl.children) {
							if (el.classList.contains("canvas-node")) continue;
							el.dataset.own ??= el.style.zIndex;
							el.style.zIndex = level ?? el.dataset.own;
						}
					},
					exportMark(x, y, w, h) {
						div(canvasEl, "canvas-watermark", "position:absolute;left:" + x + "px;top:" + y + "px;width:" + w + "px;height:" + h + "px;background:#00a000;z-index:9999999;");
					},
					button() {
						const b = boards.forLeaf(leaf).attachButton;
						return b && (b.attaches ? "attaches" : "detaches");
					},
					penOnly: (on) => setPenOnly(on),
					selected: () => [...board.selection].map((node) => node.id),
					palmHeld: () => palm.blocksNewTouch(performance.now()),
					heard: [],
					hear() {
						for (const t of ["pointerdown", "pointermove", "pointerup", "pointercancel", "touchstart", "touchmove", "touchend", "touchcancel", "mousedown", "mousemove", "mouseup", "click", "contextmenu"])
							board.wrapperEl.addEventListener(t, () => void this.heard.push(t));
					},
					meets(x, y) {
						const el = document.elementFromPoint(x, y);
						return el?.closest(".canvas-node")?.dataset.id ?? el?.tagName ?? null;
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
	for (const p of open.splice(0)) await p.context().close();
});

afterAll(async () => {
	await browser?.close();
});

type Bi = {
	mount(cards: typeof CARDS): void; attached(): string | null; strokes(): number; saved(): number; close(): void;
	pick(id: string): void; inkLevel(level: string | null): void; exportMark(x: number, y: number, w: number, h: number): void; meets(x: number, y: number): string | null;
	button(): "attaches" | "detaches" | null; palmHeld(): boolean; hear(): void; penOnly(on: boolean): void; selected(): string[];
};
const bi = <K extends keyof Bi>(p: Page, k: K, ...args: Parameters<Bi[K]>): Promise<Awaited<ReturnType<Bi[K]>>> =>
	p.evaluate(([key, a]) => (window as unknown as { __bi: Record<string, (...x: unknown[]) => unknown> }).__bi[key]!(...a), [k, args] as const) as Promise<Awaited<ReturnType<Bi[K]>>>;
const frames = (p: Page, n = 3) => p.evaluate((k) => new Promise<void>((r) => { const go = (i: number): void => void requestAnimationFrame(() => (i <= 1 ? r() : go(i - 1))); go(k); }), n);

interface Rig { p: Page; cdp: CDPSession; errors: string[] }

async function mount(p: Page, strokes: number, cards = CARDS): Promise<void> {
	await bi(p, "mount", cards);
	await p.waitForFunction(([path, n]) => {
		const rig = (window as unknown as { __bi: Bi }).__bi;
		return rig.attached() === path && rig.strokes() === n;
	}, [BOARD, strokes] as const);
	await frames(p);
}

async function openBoard(cards = CARDS, hasTouch = false): Promise<Rig> {
	const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, hasTouch });
	const p = await context.newPage();
	open.push(p);
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic }).map(([k, v]) => `${k}: ${v};`).join("\n\t");
	await p.setContent(`<!doctype html><meta charset=utf-8><title>board ink on top</title><body class="theme-light">`);
	await p.addStyleTag({ content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, HOST_VARS, "body { margin: 0; }", CANVAS_CSS].join("\n") });
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	await mount(p, 0, cards);
	return { p, cdp: await context.newCDPSession(p), errors };
}

async function pixels(p: Page, x: number, y: number, width: number, height: number): Promise<RGB[]> {
	const d = decodePng(await p.screenshot({ clip: { x, y, width, height } }));
	return Array.from({ length: d.width * d.height }, (_, i) => [d.px[i * d.channels]!, d.px[i * d.channels + 1]!, d.px[i * d.channels + 2]!] as RGB);
}
const apart = (a: RGB, b: RGB): number => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
const WHITE: RGB = [255, 255, 255];
const lineAt = async (p: Page, x: number, y = LINE[0]!.y): Promise<RGB> =>
	(await pixels(p, x, y - 5, 1, 11)).reduce((far, q) => (apart(q, WHITE) > apart(far, WHITE) ? q : far), WHITE);

async function shows(p: Page): Promise<Record<string, boolean>> {
	const ink = await lineAt(p, BARE);
	expect(apart(ink, WHITE), "premise: the line shows between the cards").toBeGreaterThan(100);
	const out: Record<string, boolean> = {};
	for (const [card, x] of Object.entries(MIDDLE)) out[card] = apart(await lineAt(p, x), ink) <= 8;
	return out;
}
const ON_ALL = { "sixty-one": true, "five-thousand": true, two: true };

describe("ink on a board whose cards have high levels", () => {
	it("shows on every card: while the pen is down, after the lift, and read from the file", async () => {
		const { p, cdp, errors } = await openBoard();
		await penPress(cdp, LINE[0]!.x, LINE[0]!.y);
		for (const q of LINE.slice(1)) await penMove(cdp, q.x, q.y);
		await frames(p);
		const seen: Record<string, Record<string, boolean>> = { down: await shows(p) };
		await penRelease(cdp, LINE.at(-1)!.x, LINE.at(-1)!.y);
		await frames(p);
		seen.lifted = await shows(p);
		await p.waitForFunction(() => (window as unknown as { __bi: Bi }).__bi.saved() === 1);
		await bi(p, "close");
		await mount(p, 1);
		seen.read = await shows(p);
		console.log("BOARD_TOP ink " + JSON.stringify(seen));
		expect(seen).toEqual({ down: ON_ALL, lifted: ON_ALL, read: ON_ALL });
		for (const [card, x] of Object.entries(MIDDLE)) expect(await bi(p, "meets", x, LINE[0]!.y), "what a pointer meets on the ink").toBe(card);
		expect(errors).toEqual([]);
	});

	it("shows on the picked card, and the card's Attach button is above the card that lies there", async () => {
		const { p, cdp, errors } = await openBoard();
		await penStroke(cdp, LINE);
		await bi(p, "pick", "sixty-one");
		await frames(p);
		const seen = {
			ink: await shows(p),
			covered: (await pixels(p, BUTTON.x - 8, BUTTON.y - 8, 16, 16)).filter((q) => apart(q, UNDER_BUTTON) <= 12).length,
			meets: await bi(p, "meets", BUTTON.x, BUTTON.y),
		};
		console.log("BOARD_TOP button " + JSON.stringify(seen));
		expect(seen).toEqual({ ink: ON_ALL, covered: 0, meets: "CANVAS" });
		expect(errors).toEqual([]);
	});

	it("a finger's tap on that button attaches, a second one detaches, and the board hears neither; a tap beside it is the board's", async () => {
		const { p, cdp, errors } = await openBoard(CARDS, true);
		await penStroke(cdp, LINE);
		await bi(p, "pick", "sixty-one");
		await frames(p);
		await p.waitForFunction(() => !(window as unknown as { __bi: Bi }).__bi.palmHeld());
		await bi(p, "hear");
		const tap = async (x: number, y: number): Promise<{ button: string | null; heard: string[] }> => {
			await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
			await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + 2, y, id: 1 }] });
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
			await frames(p);
			const heard = await p.evaluate(() => (window as unknown as { __bi: { heard: string[] } }).__bi.heard.splice(0));
			return { button: await bi(p, "button"), heard };
		};
		const seen = {
			before: await bi(p, "button"),
			first: await tap(BUTTON.x + 18, BUTTON.y),
			second: await tap(BUTTON.x, BUTTON.y),
			beside: await tap(BUTTON.x + 40, BUTTON.y),
		};
		console.log("BOARD_TOP finger " + JSON.stringify(seen));
		expect(seen.before).toBe("attaches");
		expect(seen.first).toEqual({ button: "detaches", heard: [] });
		expect(seen.second).toEqual({ button: "attaches", heard: [] });
		expect(seen.beside.button).toBe("attaches");
		expect(seen.beside.heard).toEqual(expect.arrayContaining(["pointerdown", "touchstart", "pointerup", "touchend"]));
		expect(errors).toEqual([]);
	});

	it("with Pen only on a finger's tap on that button attaches, one on a card selects it, one on the bare board clears, a drag does nothing, and the board hears none of them", async () => {
		const { p, cdp, errors } = await openBoard(CARDS, true);
		await penStroke(cdp, LINE);
		await bi(p, "pick", "sixty-one");
		await bi(p, "penOnly", true);
		await frames(p);
		await p.waitForFunction(() => !(window as unknown as { __bi: Bi }).__bi.palmHeld());
		await bi(p, "hear");
		const finger = async (x: number, y: number, dx = 2): Promise<{ button: string | null; selected: string[] }> => {
			await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
			await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx, y, id: 1 }] });
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
			await frames(p);
			return { button: await bi(p, "button"), selected: await bi(p, "selected") };
		};
		const seen = {
			button: await finger(BUTTON.x + 18, BUTTON.y),
			drag: await finger(MIDDLE.two, 200, 60),
			card: (await finger(MIDDLE.two, 200)).selected,
			bare: await finger(BARE, 600),
			heard: await p.evaluate(() => (window as unknown as { __bi: { heard: string[] } }).__bi.heard),
		};
		console.log("BOARD_TOP pen only finger " + JSON.stringify(seen));
		const tied = { button: "detaches", selected: ["sixty-one"] };
		expect(seen).toEqual({ button: tied, drag: tied, card: ["two"], bare: { button: null, selected: [] }, heard: [] });
		expect(errors).toEqual([]);
	});

	it("shows on the last cards of a board of 70 that is only opened, where ink at level 60 does not", async () => {
		const { p, cdp, errors } = await openBoard(SEVENTY);
		await penStroke(cdp, LAST_ROW);
		await frames(p);
		const y = LAST_ROW[0]!.y;
		const ink = await lineAt(p, 130, y);
		expect(apart(ink, WHITE), "premise: the line shows between the cards").toBeGreaterThan(100);
		const row = async (): Promise<boolean[]> => {
			const out: boolean[] = [];
			for (const x of LAST_MIDDLES) out.push(apart(await lineAt(p, x, y), ink) <= 8);
			return out;
		};
		const seen = { own: await row(), at60: [] as boolean[] };
		await bi(p, "inkLevel", "60");
		await frames(p);
		seen.at60 = await row();
		await bi(p, "inkLevel", null);
		console.log("BOARD_TOP seventy " + JSON.stringify(seen));
		expect(seen).toEqual({ own: LAST_MIDDLES.map(() => true), at60: LAST_MIDDLES.map(() => false) });
		expect(await bi(p, "meets", LAST_MIDDLES[9]!, y), "what a pointer meets on the ink").toBe("card-70");
		expect(errors).toEqual([]);
	});

	it("stays under the mark Obsidian puts in an exported picture", async () => {
		const { p, cdp, errors } = await openBoard();
		await penStroke(cdp, LINE);
		await frames(p);
		expect(apart(await lineAt(p, 770), WHITE), "premise: the line shows where the mark comes").toBeGreaterThan(100);
		await bi(p, "exportMark", 260, -110, 20, 20);
		await frames(p);
		const mark = await pixels(p, 765, 245, 10, 10);
		expect(mark.filter((q) => apart(q, [0, 160, 0]) > 2)).toEqual([]);
		expect(errors).toEqual([]);
	});
});
