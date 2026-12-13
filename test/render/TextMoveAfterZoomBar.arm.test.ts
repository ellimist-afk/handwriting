/**
 * ARM: THE TEXT MOVES A FEW PX ON THE FIRST PEN STROKE AFTER THE ZOOM BAR'S ZOOM IN.
 *
 * Rig: the real overlay in headless Chromium (megaJumpArmPage.ts), mounted with a copy of a real note, its ink file and
 * the plugin's settings (hash-checked below). Zoom in on the zoom bar is clicked up to 800 percent, the page is left to
 * go still, then one pen stroke goes down, moves and lifts, each its own step. Before and after each step, and on each of
 * the ten frames after it, the page reads where the text sits (the content box and the first text line), the scroll, the
 * pan and the ink camera. The boxes, inline styles and computed layout of the pane, editor, scroller, sizer, content
 * container, content and zoom bar are read before and after each step, and every change is logged (TMDOM).
 *
 * Red: once the pen has lifted and the page is still, the content box or the first text line sits more than half a css
 * px from where it sat before the pen went down. No finger is down and the zoom does not change, so the text has no
 * reason to move.
 *
 * Run: HW_TM_COPIES=<dir> npx vitest run --config vitest.render.mts test/render/TextMoveAfterZoomBar.arm.test.ts --reporter=default
 * HW_TM_COPIES is the folder holding the three copies; without it the cell is skipped. HW_TM_OUT=<file> writes the rows.
 */
import { afterAll, beforeAll, expect, it as vitestIt } from "vitest";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { penMove, penPress, penRelease } from "./cdpPen";

declare const process: { env: Record<string, string | undefined> };

const DIR = process.env.HW_TM_COPIES;
const it = vitestIt.skipIf(!DIR);
/** The copies of the note, its ink file and the settings, by name and sha256. */
const COPIES = {
	ink: { name: "a1-ink-0355d038-copy-1357Z.json", sha: "110a9b8a" },
	note: { name: "a1-note-alan-words-2-copy-1357Z.md", sha: "abdefd7a" },
	settings: { name: "a1-plugin-data-copy-1357Z.json", sha: "edef0d04" },
};
const PAGE_ID = "0355d038-737a-4875-bf38-4a618db72b11";
const INK_STROKES = 1115;
const PANE = { w: 1184, h: 824 };
const DSF = 2;
const FIRST_TEXT_LINE = 4;
/** The top of the zoom range (PinchScale.ts MAX_PINCH_SCALE). */
const FAR = 8;
const MOVE_PX = 0.5;

function copy(c: { name: string; sha: string }): string {
	const bytes = readFileSync(`${DIR}/${c.name}`);
	const sha = createHash("sha256").update(bytes).digest("hex");
	if (!sha.startsWith(c.sha)) throw new Error(`${c.name}: sha256 ${sha.slice(0, 8)}, the copy is ${c.sha}`);
	return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

type Row = { step: string; kind: string; k: number; scrollLeft: number; scrollTop: number; panX: number; panY: number; contentLeft: number; contentTop: number;
	lineLeft: number | null; lineTop: number | null; camX: number | null; camY: number | null; camZ: number | null; strokes: number; warns: number;
	hold: string | null; bodyCls: string; styleDirty: boolean; defer: boolean; frameLocked: boolean; canvasMode: boolean };
type Dom = Record<string, Record<string, string>>;
type Step = { step: string; before: Row; after: Row; frames: Row[]; textMove: number; on: string; domBefore: Dom; domAfter: Dom; domChanges: string[] };

/**
 * The layout from the pane down to the text, read in the page. A string, so nothing the test's own transform adds to a
 * function reaches the page.
 */
const DOM_READ = `(() => {
	const r2 = v => String(Math.round(v * 100) / 100);
	const pick = [["pane", ".markdown-source-view"], ["editor", ".cm-editor"], ["scroller", ".cm-scroller"], ["sizer", ".cm-sizer"],
		["container", ".cm-contentContainer"], ["content", ".cm-content"], ["zoomBar", ".handwriting-note-viewport-controls"]];
	const props = ["zoom", "transform", "transform-origin", "translate", "margin-left", "margin-top", "padding-left", "padding-top", "width", "height", "position", "display", "left", "top"];
	const out = { doc: { html: document.documentElement.className, body: document.body.className } };
	for (const [name, sel] of pick) {
		const el = document.querySelector(sel);
		if (!el) { out[name] = { missing: "yes" }; continue; }
		const b = el.getBoundingClientRect(), cs = getComputedStyle(el);
		const o = { cls: el.className, style: el.getAttribute("style") || "", rect: r2(b.left) + "," + r2(b.top) + " " + r2(b.width) + "x" + r2(b.height),
			offset: el.offsetLeft + "," + el.offsetTop + " " + el.offsetWidth + "x" + el.offsetHeight };
		for (const p of props) o[p] = cs.getPropertyValue(p);
		if (name === "scroller") o.scroll = el.scrollLeft + "," + el.scrollTop + " of " + el.scrollWidth + "x" + el.scrollHeight;
		out[name] = o;
	}
	return out;
})()`;

function domChanges(a: Dom, b: Dom): string[] {
	const out: string[] = [];
	for (const el of new Set([...Object.keys(a), ...Object.keys(b)])) {
		const x = a[el] ?? {}, y = b[el] ?? {};
		for (const p of new Set([...Object.keys(x), ...Object.keys(y)])) if (x[p] !== y[p]) out.push(`${el}.${p}: "${x[p] ?? ""}" -> "${y[p] ?? ""}"`);
	}
	return out;
}

let browser: Browser, script: string, noteText: string, sidecar: string, settings: Record<string, unknown>;
const record: unknown[] = [];

beforeAll(async () => {
	if (!DIR) return;
	sidecar = copy(COPIES.ink);
	noteText = copy(COPIES.note);
	settings = JSON.parse(copy(COPIES.settings)) as Record<string, unknown>;
	const b = await build({ entryPoints: [fileURLToPath(new URL("./megaJumpArmPage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => {
	await browser?.close();
	if (process.env.HW_TM_OUT) writeFileSync(process.env.HW_TM_OUT, JSON.stringify(record, null, 1));
});

const call = <T = any>(p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).mj[m](...a), [method, args] as const) as Promise<T>;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** How far the text sits from `a` in `b`: the content box and the first text line, css px. */
function textMove(a: Row, b: Row): { px: number; on: string } {
	const parts: [string, number][] = [["content", Math.max(Math.abs(b.contentLeft - a.contentLeft), Math.abs(b.contentTop - a.contentTop))]];
	if (a.lineLeft !== null && a.lineTop !== null && b.lineLeft !== null && b.lineTop !== null) parts.push(["line", Math.max(Math.abs(b.lineLeft - a.lineLeft), Math.abs(b.lineTop - a.lineTop))]);
	let best: [string, number] = ["", 0];
	for (const p of parts) if (p[1] > best[1]) best = p;
	return { px: r2(best[1]), on: best[0] };
}

const rowLine = (r: Row) => `k ${r.k} | scroll ${r.scrollLeft},${r.scrollTop} | pan ${r.panX},${r.panY} | content ${r.contentLeft},${r.contentTop} | line ${r.lineLeft},${r.lineTop} | cam ${r.camX},${r.camY}@${r.camZ} | strokes ${r.strokes} | hold ${r.hold} | dirty ${r.styleDirty} defer ${r.defer} locked ${r.frameLocked} | body "${r.bodyCls}"`;

class Cell {
	steps: Step[] = [];
	pane = { left: 0, top: 0, width: 0, height: 0 };
	errors: string[] = [];
	constructor(readonly name: string, readonly page: Page, readonly cdp: CDPSession) {}

	dom() { return this.page.evaluate(DOM_READ) as Promise<Dom>; }

	/** Read, act, read on each of the next frames and once the page is still; log what moved and what the layout changed. */
	async step(step: string, kind: string, act: () => Promise<unknown>): Promise<Step> {
		const domBefore = await this.dom();
		const before = await call<Row>(this.page, "read", step + "~before", kind);
		await act();
		const frames = await call<Row[]>(this.page, "after", step, kind);
		const after = frames.pop()!;
		const domAfter = await this.dom();
		let move = { px: 0, on: "" };
		for (const r of [...frames, after]) { const m = textMove(before, r); if (m.px > move.px) move = m; }
		const changes = domChanges(domBefore, domAfter);
		const s: Step = { step, before, after, frames, textMove: move.px, on: move.on, domBefore, domAfter, domChanges: changes };
		this.steps.push(s);
		// eslint-disable-next-line no-console
		console.log(`TMSTEP ${this.name} | ${step} | ${kind} | text move ${move.px} on ${move.on || "-"} | before: ${rowLine(before)} | after: ${rowLine(after)}`);
		for (const c of changes) console.log(`TMDOM ${this.name} | ${step} | ${c}`); // eslint-disable-line no-console
		return s;
	}

	centre() { return { x: this.pane.left + this.pane.width / 2, y: this.pane.top + this.pane.height / 2 }; }

	/** Zoom in on the zoom bar until it greys; an error unless the zoom reached the top of the range. */
	async zoomButtons() {
		let k = 1;
		for (let i = 1; i <= 16; i++) {
			const b = await call<{ x: number; y: number; disabled: boolean; shown: boolean } | null>(this.page, "zoomButton", "Zoom in");
			if (!b || !b.shown) throw new Error("no Zoom in button on the zoom bar");
			if (b.disabled) break;
			k = (await this.step(`zoom-in-${i}`, "zoom", () => this.page.mouse.click(b.x, b.y))).after.k;
		}
		if (k < FAR - 0.01) this.errors.push(`zoom reached ${k}, not ${FAR}`);
	}

	/** Wait until ten reads in a row are the same, at most 4 s. */
	async settleWait(tag: string) {
		const key = (r: Row) => [r.scrollLeft, r.scrollTop, r.panX, r.panY, r.contentLeft, r.contentTop, r.lineLeft, r.lineTop, r.camX, r.camY, r.camZ].join(",");
		let waited = 0, same = 0, last = "";
		const s = await this.step(tag, "wait", async () => {
			const t0 = Date.now();
			while (same < 10 && Date.now() - t0 < 4000) {
				const k = key(await call<Row>(this.page, "read", `${tag}~poll`, "wait"));
				same = k === last ? same + 1 : 0; last = k;
				await this.page.waitForTimeout(50);
			}
			waited = Date.now() - t0;
		});
		// eslint-disable-next-line no-console
		console.log(`TMSETTLE ${this.name} | ${tag} | waited ${waited} ms | still ${same >= 10} | text move during the wait ${s.textMove} on ${s.on || "-"}`);
		if (same < 10) this.errors.push(`${tag}: the page did not go still in 4 s`);
		return s;
	}
}

/** A short stroke's points near the pane's centre, one row down (the stroke the earlier runs drew). */
function strokePoints(c: { x: number; y: number }) {
	const y = c.y - 120 + 34;
	return Array.from({ length: 11 }, (_, i) => ({ x: c.x - 60 + 12 * i, y: y + (i % 2 ? 6 : -6) }));
}

async function open(name: string): Promise<Cell> {
	const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: DSF, hasTouch: true });
	const cdp = await page.context().newCDPSession(page);
	const cell = new Cell(name, page, cdp);
	page.on("pageerror", e => cell.errors.push(String(e.message).slice(0, 200)));
	await page.setContent('<!doctype html><body style="margin:0"></body>');
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addScriptTag({ content: script });
	const mounted = await call<{ row: Row; pane: Cell["pane"] }>(page, "mount", { noteText, sidecar, pageId: PAGE_ID, paneW: PANE.w, paneH: PANE.h, readable: true, caretLine: null,
		firstTextLine: FIRST_TEXT_LINE, settings, statusBar: false, inkless: false, canvasOff: false, recording: false });
	cell.pane = mounted.pane;
	// eslint-disable-next-line no-console
	console.log(`TMMOUNT ${name} | strokes ${mounted.row.strokes} | canvas ${mounted.row.canvasMode} | ${rowLine(mounted.row)}`);
	expect(mounted.row.strokes, "the note's ink loaded").toBe(INK_STROKES);
	expect(mounted.row.canvasMode, "the note's canvas is on, so the zoom bar zooms").toBe(true);
	return cell;
}

it("one pen stroke after the zoom bar's Zoom in to 800 percent, once the page is still: the text stays where it sat", async () => {
	const cell = await open("bar-pen");
	await cell.zoomButtons();
	await cell.settleWait("still-before-pen");
	const pts = strokePoints(cell.centre()), last = pts[pts.length - 1]!;
	const down = await cell.step("pen-down", "pen", () => penPress(cell.cdp, pts[0]!.x, pts[0]!.y, { pressure: 0.5 }));
	await cell.step("pen-move", "pen", async () => { for (let i = 1; i < pts.length; i++) await penMove(cell.cdp, pts[i]!.x, pts[i]!.y, { pressure: 0.5 }); });
	const up = await cell.step("pen-up", "pen", () => penRelease(cell.cdp, last.x, last.y));
	const still = await cell.settleWait("still-after-pen");
	const a = down.before, b = still.after, m = textMove(a, b);
	const verdict = m.px > MOVE_PX ? "RED" : "GREEN";
	// eslint-disable-next-line no-console
	console.log(`TMJUDGE ${cell.name} | ${verdict} | text move ${m.px} on ${m.on || "-"} (content ${r2(b.contentLeft - a.contentLeft)},${r2(b.contentTop - a.contentTop)} line ${a.lineLeft === null || b.lineLeft === null ? "-" : r2(b.lineLeft - a.lineLeft)},${a.lineTop === null || b.lineTop === null ? "-" : r2(b.lineTop - a.lineTop)}) | scroll ${r2(b.scrollLeft - a.scrollLeft)},${r2(b.scrollTop - a.scrollTop)} pan ${r2(b.panX - a.panX)},${r2(b.panY - a.panY)} k ${a.k}->${b.k} | strokes ${a.strokes}->${up.after.strokes} | by step: ${cell.steps.slice(-4).map(s => `${s.step} ${s.textMove}`).join(", ")}`);
	record.push({ cell: cell.name, pane: cell.pane, steps: cell.steps, errors: cell.errors, judge: { verdict, move: m } });
	await cell.page.close();
	expect.soft(cell.errors, "page errors, zoom and stillness").toEqual([]);
	expect.soft(up.after.strokes, "the stroke was drawn").toBe(a.strokes + 1);
	expect.soft(b.k, "the zoom did not change").toBe(a.k);
	expect(m.px, `the text moved ${m.px} css px on ${m.on} with the pen, the zoom unchanged`).toBeLessThanOrEqual(MOVE_PX);
}, 300_000);
