import { expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { BlockHeightsFarApi, Look, Mount } from "./blockHeightsFarPage";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #222; --text-normal: #222; --text-faint: #ababab; --scrollbar-width: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:32px}
body.styled-scrollbars ::-webkit-scrollbar { width: 12px; height: 12px; background-color: transparent; }`;

export const LAST = 240, OLD = 230, BLOCKS = [64, 66, 68, 70, 72];
const TEXT = ["---", "handwriting-page-id: 6128f6fb-7e34-43f0-8a01-a8b1e74098b9", "---", ...Array.from({ length: LAST - 3 }, (_, i) => `L${i + 4} some words`)].join("\n");

export type Files = Record<string, string>;
export type Call = <K extends keyof BlockHeightsFarApi>(fn: K, ...args: Parameters<BlockHeightsFarApi[K]>) => Promise<Awaited<ReturnType<BlockHeightsFarApi[K]>>>;
export interface Made {
	files: Files;
	kept: Mount["camera"];
	old: string;
	ref: number;
}

let script = "", browser: Browser;

export async function startBrowser(): Promise<void> {
	const out = await build({ entryPoints: [here("./blockHeightsFarPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockColumnWidthObsidian.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}
export async function closeBrowser(): Promise<void> {
	await browser?.close();
}

export async function open<T>(o: Mount, run: (call: Call, first: Look, page: Page) => Promise<T>, said?: RegExp): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 1440 }, deviceScaleFactor: 1 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light styled-scrollbars"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css });
		await page.addScriptTag({ content: script });
		const call: Call = (fn, ...args) => page.evaluate(([f, a]) => (window as unknown as { heightsFar: Record<string, (...x: unknown[]) => unknown> }).heightsFar[f as string]!(...(a as unknown[])), [fn, args] as const) as never;
		const out = await run(call, await call("mount", o), page);
		expect((await call("look")).errors.filter((line) => !said?.test(line)), "the page met no error").toEqual([]);
		return out;
	} finally {
		await context.close();
	}
}

export function under(look: Look, id: string, line: number): number {
	return (look.strokes.find((s) => s.id === id)?.top ?? Number.NaN) - (look.lines.find((l) => l.n === line)?.top ?? Number.NaN);
}
export function savedUnder(files: Files, id: string, line: number, blocks: number): number {
	const { strokes } = JSON.parse(files[Object.keys(files).find((path) => /[0-9a-f]\.json$/.test(path) && !path.includes(".block"))!]!) as { strokes: { id: string; pts: number[] }[] };
	return (strokes.find((s) => s.id === id)?.pts[1] ?? Number.NaN) - (line - 1) * 24 - blocks * 144;
}
export const counted = (look: Look): number[] => look.blocks.map((b) => Math.round(b.counted));

export async function makeNote(blocks: readonly number[]): Promise<Made> {
	return open({ files: { "Note.md": TEXT } }, async (call) => {
		for (const line of blocks) await call("block", line);
		await call("roll", OLD);
		const wrote = await call("writeOn", OLD), old = wrote.strokes[0]!.id;
		await call("goTo", LAST);
		await call("wait", 1000);
		return { old, ref: under(wrote, old, OLD), kept: (await call("camera"))!, files: await call("files") };
	});
}

export function widened(files: Files): Files {
	return Object.fromEntries(Object.entries(files).map(([path, text]) => {
		if (!/\.block\d+\.json$/.test(path)) return [path, text];
		const page = JSON.parse(text) as { blockBox: { width: number; madeWidth?: number } };
		page.blockBox.width = Math.round((page.blockBox.madeWidth ?? page.blockBox.width) * 1.25);
		return [path, JSON.stringify(page)];
	}));
}

export async function writeLast(call: Call, known: readonly string[], at = 0): Promise<{ id: string; ref: number; look: Look }> {
	await call("goTo", LAST, at);
	const look = await call("writeOn", LAST, at), id = look.strokes.find((s) => !known.includes(s.id))?.id;
	expect(id, "premise: the word is on the note").toBeDefined();
	const ref = under(look, id!, LAST);
	expect(ref, "premise: the word is beside its line").toBeGreaterThan(-24);
	return { id: id!, ref, look };
}
