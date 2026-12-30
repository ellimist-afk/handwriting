import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import { sha256 } from "../../src/pdf/Sha256";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { penMove, penPress, penRelease, penStroke } from "./cdpPen";

declare const process: { env: Record<string, string | undefined> };

const DIR = process.env.HW_UNDO_FIXTURES ?? "";
const COPIES = {
	ink: { name: "ink.json", sha: "110a9b8a" },
	note: { name: "note.md", sha: "abdefd7a" },
	settings: { name: "plugin-data.json", sha: "edef0d04" },
};
const HAVE = DIR !== "" && Object.values(COPIES).every((c) => existsSync(`${DIR}/${c.name}`));
// eslint-disable-next-line no-console
if (!HAVE) console.log(`UNDOSKIP the note copies are not in "${DIR}" (HW_UNDO_FIXTURES): the earlier-load cell is skipped`);
function copy(c: { name: string; sha: string }): string {
	const bytes = readFileSync(`${DIR}/${c.name}`);
	const sha = Array.from(sha256(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
	if (!sha.startsWith(c.sha)) throw new Error(`${c.name}: sha256 ${sha.slice(0, 8)}, the copy is ${c.sha}`);
	return new TextDecoder().decode(bytes);
}
const PAGE_ID = "0355d038-737a-4875-bf38-4a618db72b11";
const PANE = { w: 1184, h: 824 };
const DSF = 2;
const FAR = 8;
const STROKES = 1115;

let browser: Browser | undefined, script: string, noteText: string, sidecar: string, settings: Record<string, unknown>;

beforeAll(async () => {
	if (!HAVE) return;
	sidecar = copy(COPIES.ink);
	noteText = copy(COPIES.note);
	settings = JSON.parse(copy(COPIES.settings)) as Record<string, unknown>;
	const b = await build({ entryPoints: [fileURLToPath(new URL("./undoEarlierLoadPage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Row = { step: string; kind: string; k: number; undo: number; redo: number; undoBtn: string; redoBtn: string; strokes: number; ink: number; docLen: number; docHash: number; warns: number };
type Step = { step: string; kind: string; before: Row; after: Row; flags: string[] };

const call = <T = any>(p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).ul[m](...a), [method, args] as const) as Promise<T>;

function lit(kind: string, r: Row): boolean {
	if (kind === "key-undo" || kind === "btn-undo") return r.undoBtn === "lit" || r.undo > 0;
	if (kind === "key-redo") return r.redoBtn === "lit" || r.redo > 0;
	return false;
}

class Cell {
	steps: Step[] = [];
	pane = { left: 0, top: 0, width: 0, height: 0 };
	errors: string[] = [];
	constructor(readonly name: string, readonly page: Page, readonly cdp: CDPSession) {}

	async step(step: string, kind: string, act: () => Promise<unknown>): Promise<Step> {
		const before = await call<Row>(this.page, "read", step + "~before", kind);
		await act();
		const after = await call<Row>(this.page, "after", step, kind);
		const flags: string[] = [];
		if (lit(kind, before) && after.ink === before.ink && after.docHash === before.docHash) flags.push("RED-NOTHING");
		const s: Step = { step, kind, before, after, flags };
		this.steps.push(s);
		// eslint-disable-next-line no-console
		console.log(`UNDOSTEP ${this.name} | ${step} | ${kind} | k ${after.k} | undo ${before.undo}->${after.undo} redo ${before.redo}->${after.redo} | btn ${before.undoBtn}/${before.redoBtn}->${after.undoBtn}/${after.redoBtn} | strokes ${before.strokes}->${after.strokes} | ink ${before.ink === after.ink ? "same" : "changed"} | doc ${before.docLen}->${after.docLen} | ${flags.join(",") || "-"}`);
		return s;
	}

	centre() { return { x: this.pane.left + this.pane.width / 2, y: this.pane.top + this.pane.height / 2 }; }

	async zoomPinch() {
		const c = this.centre();
		const s = await this.step("pinch-to-800", "zoom", () => call(this.page, "pinch", FAR, 30, c.x, c.y));
		if (s.after.k < FAR - 0.01) this.errors.push(`zoom reached ${s.after.k}, not ${FAR}`);
	}
	async stroke(n: number) {
		const c = this.centre(), y = c.y - 120 + 34 * n;
		const pts = Array.from({ length: 11 }, (_, i) => ({ x: c.x - 60 + 12 * i, y: y + (i % 2 ? 6 : -6) }));
		return this.step(`stroke-${n}`, "pen", () => penStroke(this.cdp, pts, { pressure: 0.5 }));
	}
	async key(combo: string, i: number) {
		const kind = /z$/i.test(combo) ? "key-undo" : /y$/i.test(combo) ? "key-redo" : "key";
		await call(this.page, "focus");
		return this.step(`${combo}#${i}`, kind, () => this.page.keyboard.press(combo));
	}
	async toolbarUndo(i: number) {
		const b = await call<{ x: number; y: number; shown: boolean; lit: boolean } | null>(this.page, "stripButton", "Undo");
		if (!b || !b.shown) throw new Error("no Undo button on the strip");
		return this.step(`toolbar-undo#${i}`, "btn-undo", () => this.page.mouse.click(b.x, b.y));
	}
	async mouseIn() {
		const c = this.centre();
		return this.step("mouse-in", "mouse", () => this.page.mouse.move(c.x, c.y, { steps: 5 }));
	}
	async penDownMoveUp(tag: string) {
		const c = this.centre(), x = c.x - 40, y = c.y + 150;
		await this.step(`${tag}-down`, "pen", () => penPress(this.cdp, x, y, { pressure: 0.5 }));
		await this.step(`${tag}-move`, "pen", async () => { for (let i = 1; i <= 6; i++) await penMove(this.cdp, x + 12 * i, y + (i % 2 ? 5 : -5), { pressure: 0.5 }); });
		await this.step(`${tag}-up`, "pen", () => penRelease(this.cdp, x + 72, y));
	}
	reds() { return this.steps.flatMap((s) => s.flags.map((f) => `${s.step}: ${f} (${s.kind}, undo ${s.before.undo}->${s.after.undo}, redo ${s.before.redo}->${s.after.redo}, strokes ${s.before.strokes}->${s.after.strokes}, button ${s.before.undoBtn}/${s.before.redoBtn})`)); }
}

async function open(name: string): Promise<Cell> {
	const page = await browser!.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: DSF, hasTouch: true });
	const cdp = await page.context().newCDPSession(page);
	const cell = new Cell(name, page, cdp);
	page.on("pageerror", (e) => cell.errors.push(String(e.message).slice(0, 200)));
	await page.setContent('<!doctype html><body style="margin:0"></body>');
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addScriptTag({ content: script });
	const mounted = await call<{ row: Row; pane: Cell["pane"] }>(page, "mount", { noteText, sidecar, pageId: PAGE_ID, paneW: PANE.w, paneH: PANE.h, settings });
	cell.pane = mounted.pane;
	// eslint-disable-next-line no-console
	console.log(`UNDOMOUNT ${name} | strokes ${mounted.row.strokes} | undo ${mounted.row.undo} | undoBtn ${mounted.row.undoBtn}`);
	expect(mounted.row.strokes, "the note's ink loaded").toBe(STROKES);
	return cell;
}

async function finish(cell: Cell) {
	// eslint-disable-next-line no-console
	console.log(`UNDOCELL ${cell.name} | steps ${cell.steps.length} | reds ${cell.reds().length} | errors ${cell.errors.length}`);
	for (const r of cell.reds()) console.log(`UNDORED ${cell.name} | ${r}`); // eslint-disable-line no-console
	await cell.page.close();
	expect.soft(cell.errors, `${cell.name}: page errors`).toEqual([]);
	expect.soft(cell.reds(), `${cell.name}: presses that changed nothing while lit`).toEqual([]);
}

const z = (n: number) => Array.from({ length: n }, () => "Control+z");
const y = (n: number) => Array.from({ length: n }, () => "Control+y");

it.skipIf(!HAVE)("steps an earlier load of the plugin wrote, then new ink: every lit press of Undo or Redo changes something", async () => {
	const cell = await open("earlier-load");
	await cell.zoomPinch();
	await cell.step("earlier-load-steps", "setup", () => call(cell.page, "olderLoadSteps", 6));
	await cell.stroke(1); await cell.stroke(2);
	let i = 0;
	for (const k of [...z(3), ...y(2), ...z(4)]) await cell.key(k, ++i);
	await cell.penDownMoveUp("pen-1");
	await cell.mouseIn();
	for (let j = 1; j <= 6; j++) await cell.toolbarUndo(j);
	for (const k of y(5)) await cell.key(k, ++i);
	await cell.penDownMoveUp("pen-2");
	await finish(cell);
}, 300_000);
