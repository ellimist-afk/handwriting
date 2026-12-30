import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type CDPSession, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { linePoints, penStroke } from "./cdpPen";
import { BOX_SIZING_RESET, INJECTED, stylesCss, type Browser } from "./harness";
import { decodePng, type Decoded } from "./pngInk";

const W = 1000;
const H = 700;
const BOARD = "Still board.canvas";
const NEAR = 1.4;
const FAR = 0.74;
const RATIOS = [1.1, 1.25, 1.5, 1.75, 2];
const OFF = 0.15;
const JUMP = 0.06;
declare const process: { env: Record<string, string | undefined> };
const SHOTS = process.env.HW_SHOTS;

const CANVAS_CSS = `
.canvas-wrapper{position:absolute;width:100%;height:100%;left:0;top:0;background-color:var(--canvas-background);overflow:hidden;contain:strict;touch-action:none;user-select:none}
.canvas{position:absolute;width:100%;height:100%;left:0;top:0;transform-origin:0 0;pointer-events:none}
.canvas>*{pointer-events:initial}
`;
const HOST_VARS = ":root { --canvas-background: var(--background-primary); }";

const FIRST = -300;
const OLDER = 100;
const PRINTED = { left: 40, width: 20, middle: 50 };
const NEXT = [160, 171, 182, 193, 204, 215];

let script: string;
const browsers = new Map<number, Browser>();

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
				let boards = null, store = null, leaf = null, canvasEl = null, board = null, held = false;

				window.__bs = {
					mount(scale, x) {
						const leafEl = div(document.body, "workspace-leaf-content", "position:absolute;left:0;top:0;width:${W}px;height:${H}px;");
						const contentEl = div(leafEl, "view-content", "position:relative;width:100%;height:100%;padding:0;");
						const wrapperEl = div(contentEl, "canvas-wrapper");
						canvasEl = div(wrapperEl, "canvas");
						div(canvasEl, "printed", "position:absolute;left:${PRINTED.left}px;top:-60px;width:${PRINTED.width}px;height:120px;background:#000;");
						board = {
							canvasEl, wrapperEl, x: 0, y: 0, zoom: 0, scale: 1,
							posFromClient: (p) => { const r = wrapperEl.getBoundingClientRect(); return { x: (p.x - r.left - r.width / 2) / board.scale + board.x, y: (p.y - r.top - r.height / 2) / board.scale }; },
							history: { data: [{ n: 0 }], current: 0, push(e) { this.data.splice(this.current + 1); this.data.push(e); this.current = this.data.length - 1; }, replace(e) { this.data[this.current] = e; } },
							undo() {}, redo() {}, requestPushHistory: { run: () => {} },
							nodes: new Map(), selection: new Set(),
						};
						this.look(scale, x);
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
						const wait = (fn) => requestAnimationFrame(() => (held ? wait(fn) : fn()));
						boards = new BoardControllers({
							store, dpr: () => window.devicePixelRatio || 1,
							makeLayer: () => createDiv(), makeCanvas: () => document.createElement("canvas"),
							wet: boardWet, head: boardHead, nib: boardNib, style: boardStyle,
							eraserRadiusPx: () => getEraserRadiusPx(), eraseWholeStrokes: () => getEraserWholeStrokes(),
							palm: () => palm,
							keys: () => ({ activateBoard: () => {}, focusedEditor: () => null }),
							frame: (fn) => wait(fn), cancelFrame: (h) => cancelAnimationFrame(h),
							now: () => performance.now(),
							tools: () => null,
						});
						leaf = { view: { getViewType: () => "canvas", file: { path: "${BOARD}" }, canvas: board, containerEl: leafEl, contentEl } };
						boards.sync([leaf]);
					},
					attached: () => boards?.forLeaf(leaf)?.attachedPath ?? null,
					strokes: () => store.strokes("${BOARD}").length,
					look(scale, x) {
						board.scale = scale; board.zoom = Math.log2(scale); board.x = x;
						canvasEl.style.transform = "translate(${W / 2}px, ${H / 2}px) scale(" + scale + ") translate(" + -x + "px, 0px)";
					},
					hold(on) { held = on; },
					box() {
						const c = [...document.querySelectorAll(".canvas canvas")].find((el) => el.style.display !== "none" && el.style.opacity === "");
						return c && { left: parseFloat(c.style.left), width: parseFloat(c.style.width), backing: c.width };
					},
				};
			`,
		},
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	script = out.outputFiles[0]!.text;
}, 180_000);

afterAll(async () => {
	for (const b of browsers.values()) await b.close();
});

interface Box { left: number; width: number; backing: number }
type Bs = { mount(scale: number, x: number): void; attached(): string | null; strokes(): number; look(scale: number, x: number): void; hold(on: boolean): void; box(): Box };
const bs = <K extends keyof Bs>(p: Page, k: K, ...args: Parameters<Bs[K]>): Promise<Awaited<ReturnType<Bs[K]>>> =>
	p.evaluate(([key, a]) => (window as unknown as { __bs: Record<string, (...x: unknown[]) => unknown> }).__bs[key]!(...a), [k, args] as const) as Promise<Awaited<ReturnType<Bs[K]>>>;
const frames = (p: Page, n = 4) => p.evaluate((k) => new Promise<void>((r) => { const go = (i: number): void => void requestAnimationFrame(() => (i <= 1 ? r() : go(i - 1))); go(k); }), n);

interface Rig { p: Page; cdp: CDPSession; ratio: number; errors: string[]; x: number; scale: number }

async function openBoard(ratio: number, x = 0): Promise<Rig> {
	let b = browsers.get(ratio);
	if (!b) {
		b = await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${ratio}`, "--window-size=1500,1000"] });
		browsers.set(ratio, b);
	}
	const context = await b.newContext({ viewport: null });
	const p = await context.newPage();
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic }).map(([k, v]) => `${k}: ${v};`).join("\n\t");
	await p.setContent(`<!doctype html><meta charset=utf-8><title>board ink stays put</title><body class="theme-light">`);
	await p.addStyleTag({ content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, HOST_VARS, "body { margin: 0; }", CANVAS_CSS].join("\n") });
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	const page = await p.evaluate(() => ({ ratio: devicePixelRatio, w: innerWidth, h: innerHeight }));
	expect(page.ratio, "premise: the browser's own device ratio").toBeCloseTo(ratio, 5);
	expect(page.w, "premise: the board fits the window").toBeGreaterThanOrEqual(W);
	expect(page.h, "premise: the board fits the window").toBeGreaterThanOrEqual(H);
	await bs(p, "mount", NEAR, x);
	await p.waitForFunction((path) => (window as unknown as { __bs: Bs }).__bs.attached() === path, BOARD);
	await frames(p);
	return { p, cdp: await context.newCDPSession(p), ratio, errors, x, scale: NEAR };
}

const cx = (r: Rig, x: number): number => W / 2 + (x - r.x) * r.scale;
const cy = (r: Rig, y: number): number => H / 2 + y * r.scale;

async function upright(r: Rig, x: number, y0: number, y1: number, down?: () => Promise<void>): Promise<void> {
	const last = 14;
	await penStroke(r.cdp, linePoints({ x: cx(r, x), y: cy(r, y0) }, { x: cx(r, x), y: cy(r, y1) }, last), { between: async (i) => { if (i === last) await down?.(); } });
	await frames(r.p);
}

async function look(r: Rig, scale: number, x: number, before: () => Promise<void>): Promise<void> {
	await bs(r.p, "hold", true);
	await bs(r.p, "look", scale, x);
	Object.assign(r, { scale, x });
	await frames(r.p);
	await before();
	await bs(r.p, "hold", false);
	await frames(r.p, 6);
}

async function picture(r: Rig): Promise<Decoded> {
	const shot = await r.cdp.send("Page.captureScreenshot", { format: "png" });
	return decodePng(Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0)));
}

function lineAt(r: Rig, d: Decoded, x: number, half: number): number {
	let sum = 0, at = 0;
	for (let py = Math.ceil(cy(r, -15) * r.ratio); py < Math.floor(cy(r, 15) * r.ratio); py++) {
		for (let px = Math.floor((cx(r, x) - half) * r.ratio); px < Math.ceil((cx(r, x) + half) * r.ratio); px++) {
			const i = (py * d.width + px) * d.channels;
			const dark = 255 - (d.px[i]! + d.px[i + 1]! + d.px[i + 2]!) / 3;
			if (dark < 6) continue;
			sum += dark;
			at += dark * (px + 0.5);
		}
	}
	return at / sum;
}

async function off(r: Rig, x: number): Promise<number> {
	const d = await picture(r);
	const printed = lineAt(r, d, PRINTED.middle, (PRINTED.width / 2) * r.scale + 4);
	return round(lineAt(r, d, x, 12) - printed - (x - PRINTED.middle) * r.scale * r.ratio);
}

const spread = (v: number[]): number => Math.max(...v) - Math.min(...v);
const most = (v: number[]): number => Math.max(...v.map(Math.abs));
const round = (v: number): number => Math.round(v * 1000) / 1000;

async function writeOlder(r: Rig): Promise<void> {
	await upright(r, FIRST, -40, 40);
	await upright(r, OLDER, -40, 40);
}

describe.each(RATIOS)("ink on a board at device ratio %s", (ratio) => {
	it("finished ink stands at its place after each next letter", async () => {
		const r = await openBoard(ratio);
		await writeOlder(r);
		const older: number[] = [], first: number[] = [], boxes: unknown[] = [];
		for (const x of NEXT) {
			await upright(r, x, -20, 20);
			older.push(await off(r, OLDER));
			first.push(await off(r, FIRST));
			const box = await bs(r.p, "box");
			boxes.push([round(box.left * ratio), round(box.width * ratio)]);
		}
		console.log(`BOARD_STILL write ${ratio} ` + JSON.stringify({ older, first, boxes }));
		expect(await bs(r.p, "strokes"), "premise: every stroke was taken").toBe(2 + NEXT.length);
		expect(r.errors).toEqual([]);
		expect(spread(older), "the older ink's jump").toBeLessThan(JUMP);
		expect(most([...older, ...first]), "off its place").toBeLessThan(OFF);
	});

	it("the letter being written stands at its place, and stays there at its lift", async () => {
		const r = await openBoard(ratio, 1);
		await writeOlder(r);
		let down = NaN;
		await upright(r, NEXT[0]!, -40, 40, async () => {
			await frames(r.p);
			down = await off(r, NEXT[0]!);
		});
		const lifted = await off(r, NEXT[0]!);
		console.log(`BOARD_STILL live ${ratio} ` + JSON.stringify({ down, lifted }));
		expect(r.errors).toEqual([]);
		expect(most([down, lifted]), "off its place").toBeLessThan(OFF);
		expect(Math.abs(lifted - down), "the letter's jump at its lift").toBeLessThan(OFF);
	});

	it("finished ink stands at its place through a zoom out, before and after each settle", async () => {
		const r = await openBoard(ratio);
		await writeOlder(r);
		await upright(r, NEXT[1]!, -20, 20);
		const moving: number[] = [], settled: number[] = [], backings: number[] = [];
		for (let i = 1; i <= 8; i++) {
			await look(r, NEAR * (FAR / NEAR) ** (i / 8), 0, async () => void moving.push(await off(r, OLDER)));
			settled.push(await off(r, OLDER));
			backings.push((await bs(r.p, "box")).backing);
		}
		console.log(`BOARD_STILL zoom ${ratio} ` + JSON.stringify({ moving, settled, backings }));
		expect(new Set(backings).size, "premise: each settle drew the ink again").toBe(8);
		expect(r.errors).toEqual([]);
		expect(most([...moving, ...settled]), "off its place").toBeLessThan(OFF);
	});

	it("finished ink that reaches past the view stands at its place through a pan, before and after each settle", async () => {
		const r = await openBoard(ratio);
		const nothing = async (): Promise<void> => {};
		for (const x of [-900, 900]) {
			await look(r, NEAR, x, nothing);
			await upright(r, x, -40, 40);
		}
		await look(r, NEAR, 0, nothing);
		await upright(r, OLDER, -40, 40);
		const moving: number[] = [], settled: number[] = [], boxes: Box[] = [];
		for (const x of [191, -4, 190.5, -8, 193, -5.5]) {
			await look(r, NEAR, x, async () => void moving.push(await off(r, OLDER)));
			settled.push(await off(r, OLDER));
			boxes.push(await bs(r.p, "box"));
		}
		console.log(`BOARD_STILL pan ${ratio} ` + JSON.stringify({ moving, settled, boxes: boxes.map((b) => [round(b.left * ratio), round(b.width * ratio)]) }));
		expect(new Set(boxes.map((b) => b.left)).size, "premise: each settle cut the box anew").toBe(boxes.length);
		expect(most(boxes.map((b) => b.width)), "premise: the ink reaches past the box").toBeLessThan(1100);
		expect(r.errors).toEqual([]);
		expect(most([...moving, ...settled]), "off its place").toBeLessThan(OFF);
	});
});

describe.skipIf(!SHOTS)("picture", () => {
	it("some written lines at 1.5, the last one just lifted", async () => {
		const r = await openBoard(1.5);
		const wave = (x0: number, y0: number, w: number, up: number) => Array.from({ length: 60 }, (_, i) => ({ x: x0 + (w * i) / 59, y: y0 + up * Math.sin(i / 3.2) }));
		const ring = (x: number, y: number, size: number) => Array.from({ length: 60 }, (_, i) => ({ x: x + size * Math.sin(i / 9.4), y: y - size * Math.cos(i / 9.4) }));
		for (const s of [wave(303, 250, 160, 16), ring(500, 250, 21), linePoints({ x: 545, y: 215 }, { x: 545, y: 290 }, 30), linePoints({ x: 560, y: 262 }, { x: 610, y: 250 }, 30), wave(303, 330, 190, 9), ring(540, 330, 14), linePoints({ x: 640, y: 300 }, { x: 655.4, y: 340 }, 20)]) {
			await penStroke(r.cdp, s);
			await frames(r.p);
		}
		const shot = await r.cdp.send("Page.captureScreenshot", { format: "png", clip: { x: 290, y: 200, width: 380, height: 160, scale: 1 } });
		writeFileSync(join(SHOTS!, `${process.env.HW_SHOT_NAME ?? "board"}.png`), Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0)));
	});
});
