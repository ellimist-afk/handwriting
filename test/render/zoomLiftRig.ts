import { expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 32px 32px; --file-folding-offset: 24px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.markdown-source-view.mod-cm6 .cm-content>[contenteditable=false]{contain:paint!important}`;
const SAY = "words of a paragraph that runs over several rows of the page, so that its height is a guess until it is drawn, ";
const table = (name: number, rows: number) => ["| part | what |", "| --- | --- |", ...Array.from({ length: rows }, (_, r) => `| ${name}-${r} | cell |`)].join("\n");
const paragraph = (i: number) => (i % 5 === 0 ? "" : `paragraph ${i}: ${SAY.repeat(1 + (i * 7) % 8)}`);
const tall = (draw: (i: number) => string | null, lines = 240) => Array.from({ length: lines }, (_, i) => draw(i) ?? (
	i % 20 === 8 ? "![[pic.png]]" : i % 20 === 12 ? table(i, 5) : i % 20 === 16 ? `> [!note] Callout ${i}\n> ${SAY.repeat(2)}` : paragraph(i))).join("\n");
const TEXT = tall(() => null);
const blocks = (rows: number, lines?: number) => tall(i => (i === 132 ? table(i, rows) : i % 20 === 4 ? "![[alone.png]]" : i % 20 === 18 ? "![[ink.svg]]" : i % 20 === 6 ? `under a block ${i}: ${SAY.repeat(2)}` : null), lines);
const close = (second: "a table" | "a callout", lines = 240) => tall(i => {
	const at = i % 20, callout = second === "a callout" ? 11 : 14;
	return at < 10 ? paragraph(i) : at === 10 || at === 13 ? "![[alone.png]]" : at === callout ? `> [!note] Callout ${i}\n> ${SAY.repeat(2)}` : at === 11 || at === 14 ? table(i, 5) : at === 16 ? "![[ink.svg]]" : at === 17 || at === 18 ? `under a block ${i}: ${SAY.repeat(2)}` : "";
}, lines);
const PLAIN = Array.from({ length: 240 }, (_, i) => (i % 20 === 3 ? `# Heading ${i} of the note` : paragraph(i))).join("\n");
const SPACED = Array.from({ length: 60 }, (_, i) => [`# Heading ${i} of the note`, "", ...Array.from({ length: 5 }, (_, j) => [`paragraph ${i}.${j}: ${SAY.repeat(1 + ((i + 1) * 7 + j * 3) % 5)}`, ""]).flat()].join("\n")).join("\n");
const FLAT = Array.from({ length: 400 }, (_, i) => `line ${i + 1} of one row`).join("\n");
const PANE = { x: 60, w: 1300, h: 840 };

let script = "", browser: Browser;
export async function start(): Promise<void> {
	const b = await build({ entryPoints: [fileURLToPath(new URL("./zoomLiftPage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}
export async function stop(): Promise<void> { await browser?.close(); }

export type Zoom = { name: string; from: number; to: number; close: number; open: number };
export const ZOOMS = {
	to90: { name: "34 to 90 percent", from: 0.34, to: 0.9, close: 140, open: 371 },
	to100: { name: "34 to 100 percent", from: 0.34, to: 1, close: 140, open: 412 },
	to150: { name: "50 to 150 percent", from: 0.5, to: 1.5, close: 140, open: 420 },
	to200: { name: "100 to 200 percent", from: 1, to: 2, close: 200, open: 432 },
	out60: { name: "150 to 60 percent", from: 1.5, to: 0.6, close: 420, open: 168 },
} satisfies Record<string, Zoom>;
export type On = "a table" | "a callout" | "a picture" | "a handwriting block" | "a handwriting block over a line" | "the line under a handwriting block"
	| "a paragraph far from any block" | "a heading far from any block";
const nth = (c: Case) => c.nth ?? (c.on === "a paragraph far from any block" ? (c.end ? 160 : 96) : c.end ? 10 : 6);
export type Case = {
	nth?: number;
	zoom: Zoom; on?: On; row?: "top" | "middle" | "last"; canvas?: boolean; end?: boolean; by?: "fingers" | "buttons" | "wheel";
	gap?: number; lowerFirst?: boolean; drift?: number;
	off?: number;
	rows?: number;
	lines?: number;
	close?: "a table" | "a callout";
	share?: number;
	earlier?: Zoom[];
	ink?: boolean;
	typed?: number;
	rest?: number;
	jump?: number;
	foreign?: number;
	late?: number;
	runOut?: boolean | number;
	restless?: number;
	scrollOn?: [px: number, steps: number];
	next?: "a wheel step" | "a page down" | "another press of plus" | "the pen down"; nextIn?: number;
	pen?: "pen" | "eraser";
};
export type UnderPen = { down: boolean; behind: boolean; asked: number; scrolled: number; redraws: number; inAll: number; strokes: number };
export type Aim = { x: number; y: number; k: number };
export type At = { x: number | null; y: number | null; about: number; away: number; stepped: number; stood: number; under: UnderPen | null; writes: number; live: { x: number; y: number } | null; aimed: { x: number; y: number } | null; k: number; scroll: number; ups: number; settles: string[] };
type Box = { l: number; r: number; t: number; b: number };
export type Shown = { white: number; behind: boolean; since: number; late: number; armed: boolean; onWhite: number; before: object; after: object };

export type More = { css?: string; before?: (page: Page, aim: Aim) => Promise<Aim>; lifted?: (page: Page) => Promise<void>; rest?: (page: Page) => Promise<void> };

export async function zoomed(c: Case, more: More = {}): Promise<{ aim: Aim; lift: At; end: At; ink: Box | null; shown: Shown; pen: UnderPen | null }> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: true });
	try {
		const page: Page = await context.newPage(), { zoom } = c;
		await page.setContent(`<!doctype html><body class="theme-light"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS + (more.css ?? "") });
		await page.addScriptTag({ content: script });
		await page.evaluate(m => (window as any).zc.mount(m), { text: c.foreign ? FLAT : c.share !== undefined ? SPACED : c.on?.endsWith("far from any block") ? PLAIN : c.close ? close(c.close, c.lines) : c.on ? blocks(c.rows ?? 5, c.lines) : TEXT, theme: "stock", readable: false, gutter: false, blocks: true, history: c.typed !== undefined, paneX: PANE.x, paneW: PANE.w, paneH: PANE.h });
		if (c.on) await page.evaluate(() => (window as any).zl.drawBlocks());
		if (c.canvas) await page.evaluate(() => (window as any).zc.canvas(true));
		const from = c.earlier?.[0]?.from ?? zoom.from, cdp = await context.newCDPSession(page);
		if (from !== 1) await page.evaluate(k => (window as any).zc.zoom(k), from);
		let aim = (c.on ? await page.evaluate(([on, nth, row]) => (window as any).zl.aimOn(on, nth, row), [c.on, nth(c), c.row ?? "middle"] as const)
			: await page.evaluate(([share, foreign, off]) => (window as any).zl.aim(share, foreign, off), [c.share ?? (c.end ? 0.9 : 0.5), c.foreign ?? 0, c.off ?? 0] as const)) as Aim;
		const make = (z: Zoom) => c.by === "buttons" ? page.evaluate(k => (window as any).zc.zoom(k), z.to) : c.by === "wheel" ? wheel(page, aim, z) : pinch(page, cdp, aim, { ...c, zoom: z });
		for (const z of c.earlier ?? []) { await make(z); await page.waitForTimeout(700); aim = await page.evaluate(([x, y]) => (window as any).zl.again(x, y), [aim.x, aim.y] as const) as Aim; }
		if (more.before) aim = await more.before(page, aim);
		if (c.ink) await page.evaluate(({ x, y }) => (window as any).zc.pen([[x - 40, y - 12], [x, y], [x + 40, y + 12]]), aim);
		if (c.typed !== undefined) await page.evaluate(n => (window as any).zl.type(n), c.typed);
		if (c.late) await page.evaluate(px => (window as any).zl.late(px), c.late);
		if (c.runOut) await page.evaluate(times => (window as any).zl.runOut(times), Number(c.runOut));
		if (c.restless) await page.evaluate(loops => (window as any).zl.restless(loops), c.restless);
		if (c.next) await page.evaluate(([what, frames]) => (window as any).zl.between(what, frames), [c.next, c.nextIn ?? 0] as const);
		const before = await page.evaluate(() => (window as any).zl.state()) as object;
		const pen = c.pen ? await page.evaluate(([k, tool]) => (window as any).zl.zoomUnderPen(k, tool), [zoom.to, c.pen] as const) as UnderPen : null;
		if (!pen) await make(zoom);
		const lift = await page.evaluate(() => (window as any).zl.at()) as At;
		await more.lifted?.(page);
		await page.waitForTimeout(1000);
		const end = await page.evaluate(() => (window as any).zl.at()) as At, reach = 60 * end.k / aim.k;
		const ink = c.ink && end.aimed ? await page.evaluate(b => (window as any).zc.inkNear(b), { l: end.aimed.x - reach, r: end.aimed.x + reach, t: end.aimed.y - reach, b: end.aimed.y + reach }) as Box | null : null;
		const shown = { ...await page.evaluate(() => (window as any).zl.page()) as Omit<Shown, "onWhite" | "before" | "after">, before, after: await page.evaluate(() => (window as any).zl.state()) as object,
			onWhite: c.scrollOn ? await page.evaluate(([px, steps]) => (window as any).zl.scrollOn(px, steps), c.scrollOn) as number : 0 };
		await more.rest?.(page);
		return { aim, lift, end, ink, shown, pen };
	} finally { await context.close(); }
}
async function pinch(page: Page, cdp: CDPSession, aim: Aim, { zoom, gap = 0, lowerFirst, drift }: Case): Promise<void> {
	const pair = (spread: number) => [-1, 1].map((side, i) => ({ id: i + 1, x: aim.x + side * 0.4 * spread, y: aim.y + side * 0.3 * spread, radiusX: 11, radiusY: 11, force: 1 }));
	const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: ReturnType<typeof pair>) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
	await touch("touchStart", pair(zoom.close));
	for (let i = 1; i <= 24; i++) { await touch("touchMove", pair(zoom.close + (zoom.open - zoom.close) * i / 24)); await page.waitForTimeout(12); }
	if (gap > 0) {
		const last = pair(zoom.open)[lowerFirst ? 0 : 1]!;
		await touch("touchMove", [last]);
		if (drift) for (let i = 1; i <= 4; i++) { await page.waitForTimeout(gap / 4); await touch("touchMove", [{ ...last, x: last.x + drift * i / 4 }]); }
		else await page.waitForTimeout(gap);
	}
	await touch("touchEnd", []);
}
async function wheel(page: Page, aim: Aim, zoom: Zoom): Promise<void> {
	await page.mouse.move(aim.x, aim.y);
	await page.keyboard.down("Control");
	for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, -2 * Math.log(zoom.to / zoom.from) / 0.002 / 5); await page.waitForTimeout(20); }
	await page.keyboard.up("Control");
}

export async function holds(c: Case, meta: object, more?: More): Promise<void> {
	const { aim, end, ink, shown } = await zoomed(c, more), r2 = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
	const was = c.by === "buttons" ? aim : end.live, slides = c.zoom.from < 0.5 && c.by !== "buttons", reach = !slides ? 3 : c.jump ?? (c.zoom.to < 1 ? 19 : 36);
	const from = (at: number | null, start: number | undefined) => (at === null || start === undefined ? null : at - start);
	Object.assign(meta, { lift: { right: r2(from(end.x, aim.x)), down: r2(from(end.y, aim.y)), about: r2(end.about - aim.y), jump: r2(from(end.y, was?.y)), away: r2(end.away), k: r2(end.k), white: shown.white, behind: shown.behind, asked: shown.since, writes: end.writes, settle: end.settles.join("; ") } });
	if (!c.by || c.by === "fingers") expect(end.ups, "premise: both fingers lifted").toBe(2);
	expect(Math.abs(end.k / c.zoom.to - 1), `premise: it went from ${aim.k} to ${c.zoom.to}, and is at ${end.k}`).toBeLessThan(0.1);
	expect(was, "premise: the page was seen while it was held").not.toBeNull();
	expect(shown.white, "px of the pane that are white").toBe(0);
	expect(shown.behind, "a line the editor chose to draw and did not").toBe(false);
	expect(end.y, "what was under the fingers is still drawn").not.toBeNull();
	expect(Math.abs(end.y! - was!.y), `the point under the fingers, at ${was!.y.toFixed(1)}, is at ${end.y!.toFixed(1)} a second after the lift`).toBeLessThanOrEqual(reach);
	if (c.by === "buttons" && !c.restless && Number(c.runOut ?? 0) < 4) expect(end.away, "the furthest off its place any painted frame showed it, 1000000 where one did not show it").toBeLessThanOrEqual(3);
	if (slides) expect(Math.abs(end.y! - aim.y), `the point the fingers took hold of at ${aim.y.toFixed(1)} is at ${end.y!.toFixed(1)}`).toBeLessThanOrEqual(c.rest ?? 8);
	if (c.zoom.to > 1) expect(Math.abs(end.x! - was!.x), `across it was at ${was!.x.toFixed(1)} and is at ${end.x!.toFixed(1)}`).toBeLessThanOrEqual(3);
	if (!c.ink) return;
	expect(ink, "the ink over the point is painted").not.toBeNull();
	expect(Math.max(Math.abs((ink!.l + ink!.r) / 2 - end.aimed!.x), Math.abs((ink!.t + ink!.b) / 2 - end.aimed!.y)), `the ink lies where it was drawn on it: ${JSON.stringify(ink)} about ${JSON.stringify(end.aimed)}`).toBeLessThanOrEqual(3);
}
export function named(c: Case): string {
	const how = c.by === "buttons" ? "by the zoom buttons" : c.by === "wheel" ? "by ctrl and the wheel" : !c.gap ? "both fingers up at once"
		: `the ${c.lowerFirst ? "upper" : "lower"} finger up ${c.gap} ms after the ${c.lowerFirst ? "lower" : "upper"} one${c.drift ? `, drifting ${c.drift} px` : ""}`;
	return `${c.zoom.name}, on ${c.on ? `${c.row ? `the ${c.row} row of ` : ""}${c.on}${c.rows ? ` of ${c.rows} rows` : ""}${c.ink ? " with ink on it" : ""}` : "text"}${c.off ? ` (${c.off} px off its middle)` : ""}${c.nth !== undefined ? ` (number ${c.nth})` : ""}, ${c.end ? "near the end" : "in the middle"} of the note${c.close ? " with its blocks close together" : ""}${c.canvas ? ", Infinite canvas on" : ""}, ${how}`;
}
