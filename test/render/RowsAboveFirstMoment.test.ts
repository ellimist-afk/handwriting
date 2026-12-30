import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PAGE_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0!important;line-height:var(--row,15px)}
.cm-content>.cm-line.tall-heading{font-size:1.6em;font-weight:600;line-height:40px}`;
const ID = "0a1b2c3d-0000-4000-8000-0000000000aa", ROWS = 900, OPENED = 700, FROM = 460;
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./rowsAbovePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 120_000);
afterAll(() => browser?.close());

const heading = (n: number): boolean => n % 10 === 5, high = (n: number): number => (heading(n) ? 40 : 15);
const noteOf = (rows: number): string => Array.from({ length: rows }, (_, i) => (heading(i + 1) ? `## Part ${(i + 6) / 10}` : `Row ${i + 1} of the note.`)).join("\n");
function inkFile(has: { strokes?: object[] } = {}): string {
	const strokes: object[] = [], put = (id: string, y: number) => strokes.push({ id, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, i) => ({ x: 240 + i * 6, y, pressure: 0.5, t: i * 8 })) });
	let top = 0;
	for (let n = 1; n <= ROWS; top += high(n), n++) if (n >= FROM && n % 8 === 4) put(`old-${n}`, top + high(n) / 2);
	put("under-the-text", top + 3000);
	return JSON.stringify({ schemaVersion: 1, pageId: ID, surface: "inline", textBoxes: [], images: [], attachments: [], ...has, strokes: [...strokes, ...(has.strokes ?? [])] });
}

type Lines = Record<string, number | null>;
type Way = "opened" | "behind" | "paper" | "background" | "typed" | "busy" | "looked" | "jump";
interface Is { rows: number[]; was: Way; look: number; lines: Lines }
async function run(steps: [ms: number, row: string][], way: Way, rest: number, frozen = 0, width = true): Promise<Is> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 } });
	try {
		const wrong: string[] = [], fresh = async (low: boolean) => {
			const page = await context.newPage();
			page.on("pageerror", (e) => void wrong.push(e.message.slice(0, 300)));
			await page.setContent(`<!doctype html><body class="theme-light"${low ? ' style="--row:13.49px"' : ""}></body>`);
			await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS });
			await page.addScriptTag({ content: script });
			return page;
		};
		const before = await fresh(false), [place, saved] =(await before.evaluate(async (text) => { const ra = (window as any).ra; await ra.open(text, {}, { how: "top", line: 1, canvas: false, rest: 1000 }); await ra.mark("alone", ""); await ra.rest(1500); return Object.entries(ra.disk()) as [string, string][]; }, noteOf(20))).find(([k]) => k.endsWith(`/${ID}.json`)) ?? ["", "{}"], pageFile = JSON.parse(saved) as { strokes?: { lineAnchor?: object }[] };
		expect([pageFile.strokes?.length, !!pageFile.strokes?.[0]?.lineAnchor], "premise: one stroke, and it has a line").toEqual([1, true]);
		await before.close();
		const page = await fresh(true);
		const is = await page.evaluate(async ([text, disk, line, steps, way, rest, frozen]) => {
			const ra = (window as any).ra, opening = ra.open(text, disk, { how: way === "jump" ? "top" : "left", line, canvas: way === "paper", rest, behind: way === "behind" }), view = (document.querySelector(".cm-content") as any).cmView.rootView.view, pane = view.scrollDOM;
			const plain = () => (document.querySelector(".cm-content>.cm-line:not(.tall-heading)") as HTMLElement).getBoundingClientRect().height;
			const start = performance.now(), sight = (is: string) => { for (const [name, value] of [["visibilityState", is], ["hidden", is === "hidden"]] as const) Object.defineProperty(document, name, { configurable: true, get: () => value }); document.dispatchEvent(new Event("visibilitychange")); };
			let low = 0, look = 0, was: Way = way === "behind" ? way : "opened";
			if (way === "paper") {
				setTimeout(() => { pane.scrollTop = pane.scrollHeight; }, 500);
				setTimeout(() => { if (!view.inView) was = "paper"; pane.scrollTop = view.lineBlockAt(view.state.doc.line(line).from).top; }, 2000);
			}
			if (way === "background") {
				setTimeout(() => sight("hidden"), 500);
				setTimeout(() => { if (document.visibilityState === "hidden") was = "background"; sight("visible"); }, 3500);
			}
			const busy = (frames: number): void => void requestAnimationFrame(() => {
				if (Object.keys(ra.lines()).length === 0 || frames > 0) return busy(Object.keys(ra.lines()).length === 0 ? frames : frames - 1);
				if (performance.now() - start < 600) was = "busy";
				while (performance.now() - start < 2800);
			});
			if (way === "busy") busy(3);
			const change = () => { for (const [ms, row] of steps) setTimeout(() => {
				low ||= plain(); document.body.style.setProperty("--row", row); view.requestMeasure();
				if (way !== "typed" || was === "typed") return;
				const at = view.state.doc.line(line + 2).to, high = view.contentHeight;
				view.dispatch({ changes: { from: at, insert: "x" }, selection: { anchor: at + 1 } });
				view.coordsAtPos(at);
				if (view.contentHeight !== high) was = "typed";
			}, ms); };
			const height = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(view), "contentHeight")!.get!;
			if (way !== "looked") change();
			else Object.defineProperty(view, "contentHeight", { configurable: true, get: () => {
				if (!look && /\bonlyCome\b/.test(new Error().stack ?? "")) {
					look = performance.now() - start;
					change();
					setTimeout(() => { was = "looked"; const from = performance.now(); while (performance.now() - from < frozen); }, 50);
				}
				return height.call(view);
			} });
			await opening;
			if (way === "jump") {
				const top = pane.scrollTop;
				pane.scrollTop = view.lineBlockAt(view.state.doc.line(line).from).top;
				if (top === 0 && pane.scrollTop > 5000) was = "jump";
				await ra.rest(1500);
			}
			return { rows: [low, plain()], was, look: Math.round(look), lines: ra.lines() };
		}, [noteOf(ROWS), { [place]: inkFile(width ? pageFile : {}) }, OPENED, steps, way, rest, frozen] as const);
		expect(wrong, "premise: nothing failed in the page").toEqual([]);
		return is as Is;
	} finally { await context.close(); }
}

const CELLS: [name: string, steps: [ms: number, row: string][], way: Way, rest?: number, frozen?: number][] = [
	["0.1 s", [[100, "15px"]], "opened"],
	["0.4 s", [[400, "15px"]], "opened"],
	["0.6 s", [[600, "15px"]], "opened"],
	["0.8 s", [[800, "15px"]], "opened"],
	["1.5 s", [[1500, "15px"]], "opened"],
	["1.8 s", [[1800, "15px"]], "opened"],
	["0.4 s in part, and 1.2 s", [[400, "14.25px"], [1200, "15px"]], "opened"],
	["0.4 s in part, and 2.1 s", [[400, "14.25px"], [2100, "15px"]], "opened"],
	["0.6 s, in a tab behind another one that came to the front", [[1600, "15px"]], "behind"],
	["0.6 s, the text shown after the paper under it", [[2600, "15px"]], "paper"],
	["1.5 s, the app back from the background", [[5000, "15px"]], "background", 10_000],
	["1.2 s in part, as a letter is typed, and 2.9 s", [[1200, "14.25px"], [2900, "15px"]], "typed", 8000],
	["1 s, the app busy until then", [[3800, "15px"]], "busy", 9000],
	["2.35 s, the app standing still for 1.3 s of them from right after its first look at the page", [[2050, "15px"]], "looked", 8000, 1300],
	["3.5 s, the app standing still for 2.3 s of them from right after its first look at the page", [[3200, "15px"]], "looked", 9000, 2300],
];
function asks(name: string, way: Way, { rows, was, look, lines }: Is, width = true): void {
	const ink = Object.entries(lines).map(([id, line]) => ({ row: +id.slice(4), line })), above = ink.filter(({ row }) => row <= OPENED);
	const wrong = ink.filter(({ row, line }) => line !== null && line !== row).map(({ row, line }) => `row ${row} on ${line}`), none = above.filter(({ line }) => line === null).map(({ row }) => row);
	console.log(`SUM ${name} | ${JSON.stringify({ rows, was, look, ink: ink.length, above: above.length, wrong, none })}`);
	expect(rows.map((r) => Math.round(r * 10) / 10), "premise: how high a plain row was before the first step, and in the end, px").toEqual([13.5, 15]);
	expect(above.length, "premise: old ink above the pane and on its first row").toBeGreaterThan(25);
	expect(was, "premise: only paper in the pane until the text was shown, the app out of sight until it came back, the letter and the new heights in one moment, or the app busy from the first frames on, or still by a timer that its first look at the page has set, or the note at its top until it was gone to far down").toBe(way);
	expect.soft(wrong, "old ink on another row's line").toEqual([]);
	expect.soft(none, "old ink above the pane without a line").toEqual(width ? [] : above.map(({ row }) => row));
}
it.each(CELLS)("opened far down, all rows lower at first, and as high as they are after %s: old ink above the pane and in it has its own row's line, and none another one's", async (name, steps, way, rest = 6000, frozen = 0) => asks(name, way, await run(steps, way, rest, frozen)), 120_000);
it("open at its top for three seconds, and then the scroll bar taken far down: 1.5 s later old ink above the pane and in it has its own row's line, and none another one's", async () => asks("the scroll bar taken far down", "jump", await run([[100, "15px"]], "jump", 3000)), 120_000);
it.each([["0.4 s", [[400, "15px"]], "opened", 6000], ["the scroll bar taken far down", [[100, "15px"]], "jump", 3000]] as [name: string, steps: [ms: number, row: string][], way: Way, rest: number][])("the same in a note without a width, after %s: old ink waits, and none has a line", async (name, steps, way, rest) => asks(`${name}, no width`, way, await run(steps, way, rest, 0, false), false), 120_000);
