import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Opens, Told } from "./attachedAtOpeningPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PAGE_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; --font-text: "Segoe UI", sans-serif; margin: 0; background: #fff; font-family: "Segoe UI", sans-serif; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.markdown-source-view.mod-cm6 .cm-content{padding:0!important}
.cm-content>.cm-line{padding:0!important}
.markdown-source-view.mod-cm6 .cm-scroller{padding:0!important}
.cm-scroller::-webkit-scrollbar{width:0}`;
const SOON = 500;

let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./attachedAtOpeningPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 100_000);
afterAll(() => browser?.close());

async function opened(name: string, o: Opens): Promise<Told> {
	const context = await browser.newContext({ viewport: { width: 1240, height: 1040 }, deviceScaleFactor: 1 });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message.slice(0, 300)));
		page.on("console", (m) => { if (/plugin crashed|isn't allowed during an update/.test(m.text())) errors.push(m.text().slice(0, 300)); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS });
		await page.addScriptTag({ content: script });
		const t = await page.evaluate((o) => (window as any).tied.open(o) as Promise<Told>, o);
		console.log(`TIED ${name} | ${JSON.stringify({ ...t, was: undefined, file: undefined })} | file ${JSON.stringify(kept(t))}`);
		expect(errors, "premise: the page threw nothing").toEqual([]);
		expect([t.pictures > 10, t.strokes, t.taken.length], "premise: pictures were taken, the pens wrote, and the pane took every later file").toEqual([true, (o.pens ?? []).length, (o.files ?? []).length]);
		return t;
	} finally { await context.close(); }
}

function kept(t: Told): string[] {
	const was = JSON.parse(t.was), now = JSON.parse(t.file), told: string[] = [], s = was.fontRefPx / 10, down = was.attachments.map((a: any, i: number) => t.own[i]!.y * s - a.ref.y), strokeOf = (id: string) => now.strokes.find((q: any) => q.id === id);
	for (const [i, a] of was.attachments.entries()) {
		const shown = now.attachments.find((b: any) => b.id === a.id)?.shown, own = t.own[i]!;
		if (shown && (Math.abs(shown.dx - own.x * s) > 1 || Math.abs(shown.dy - down[i]!) > 1)) told.push(`group ${i} by ${shown.dx.toFixed(1)}, ${shown.dy.toFixed(1)}`);
	}
	const off = new Map<string, number>();
	for (const q of was.strokes) {
		const is = strokeOf(q.id), line = is?.lineAnchor;
		if (!is || JSON.stringify(is.pts) !== JSON.stringify(q.pts)) { told.push(`stroke ${q.id} is another one`); continue; }
		const by = line ? line.top - (line.line <= 4 ? 0 : (line.line - 3) * 15 * s) : 0;
		if (Math.min(Math.abs(by), Math.abs(by + down[+q.id.split("-")[1]!]!)) > 1) { const key = `line ${line.line} of group ${q.id.split("-")[1]} by ${by.toFixed(1)}`; off.set(key, (off.get(key) ?? 0) + 1); }
	}
	return [...told, ...[...off].map(([key, n]) => `${key}, ${n} strokes`)];
}
function seen(t: Told, from = Math.max(0, t.there)): void {
	expect(t.wrong, "ink painted anywhere but at its words").toEqual([]);
	expect(t.last, "every group at its words in the last picture").toEqual(t.last.map(() => "right"));
	expect(t.right! - from, "ms until every group is at its words").toBeLessThanOrEqual(SOON);
}

const canvases = [false, true].map((canvas) => ({ canvas, how: `Infinite canvas ${canvas ? "on" : "off"}` }));
const INK = ["before the text", "behind the first picture", 100] as const;
for (const { canvas, how } of canvases) {
	it.concurrent.each(INK)(`${how}, no pen, the ink file read: %s`, async (ink) => { seen(await opened(`${how}, no pen, ink ${ink}`, { canvas, ink, looks: 1000 })); }, 60_000);

	it.concurrent(`${how}, one stroke while the ink comes: at its words behind the lift, and the file keeps nothing wrong`, async () => {
		const t = await opened(`${how}, one stroke as the ink comes`, { canvas, ink: "under the pen", pens: [[300, 400, "far"]], looks: 1000 });
		seen(t, t.lift);
		expect(kept(t), "what the file keeps that is not right").toEqual([]);
	}, 60_000);

	it.concurrent(`${how}, a file with wrong corrections and lines: at its words from the opening, and one stroke mends the file`, async () => {
		const t = await opened(`${how}, a wrong file`, { canvas, ink: "behind the first picture", wrong: true, pens: [[400, 200, "far"]], looks: 2300 });
		expect(kept({ ...t, file: t.was }).length, "premise: the file is wrong").toBeGreaterThan(5);
		seen(t);
		expect(kept(t), "what the file keeps that is not right").toEqual([]);
	}, 60_000);

	it.concurrent(`${how}, a file of another device in letters of 14 px, and one of 10 px again: at its words in every picture`, async () => {
		seen(await opened(`${how}, files in 14 and 10`, { canvas, ink: "behind the first picture", files: [14, 10], looks: 1000 }));
	}, 60_000);

	it.concurrent(`${how}, a file of another device in letters of 24 px and a stroke behind it: at its words, and the file keeps nothing wrong`, async () => {
		const t = await opened(`${how}, a file in 24, a stroke`, { canvas, ink: "behind the first picture", files: [24], pens: [[600, 200, "far"]], looks: 2300 });
		seen(t);
		expect(kept(t), "what the file keeps that is not right").toEqual([]);
	}, 60_000);
}

it.concurrent("ink made in letters of 16 px, the text as wide as the pane then: at its words", async () => {
	seen(await opened("letters of 16", { canvas: false, ink: "behind the first picture", letter: 16, wide: 1175, looks: 1000 }));
}, 60_000);

it.concurrent("a tap and a stroke on the lines under row 1, 1.4 s apart, closed behind them: the old ink at its words, the file right, the two new strokes tied to the row as one", async () => {
	const t = await opened("a tap and a stroke", { canvas: false, ink: "behind the first picture", pens: [[500, 50, "tap"], [1900, 900, "stroke"]], looks: 300 }), was = JSON.parse(t.was), now = JSON.parse(t.file);
	seen(t);
	expect(kept(t), "what the file keeps that is not right").toEqual([]);
	const made = now.attachments.filter((a: any) => !was.attachments.some((b: any) => b.id === a.id));
	expect(made.map((a: any) => [a.strokeIds.length, a.target.text, Math.round(a.ref.y)]), "the new tie: its strokes, its words, their place").toEqual([[2, "row 1", Math.round(t.own[0]!.y)]]);
}, 60_000);

it.concurrent.each([["the ink made in a text narrower than the pane", { canvas: false, ink: "behind the first picture", wide: 600, looks: 1000 }], ["the editor empty for half a second", { canvas: true, ink: 100, stood: ["nothing", 500], looks: 1000 }],
	["another note's text first", { canvas: true, ink: 100, stood: ["another note", 500], looks: 1000 }], ["a pen after the first picture", { canvas: true, ink: 100, pens: [[300, 300, "far"]], looks: 1000 }]] as [string, Opens][])("as before: %s", async (name, o) => {
	const t = await opened(name, o);
	seen(t);
	expect(kept(t), "what the file keeps that is not right").toEqual([]);
}, 60_000);
