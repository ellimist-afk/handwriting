import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import { afterAll, beforeAll, describe, it } from "vitest";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { linePoints, penStroke } from "./cdpPen";
import type { Mount, Over, ZoomedPutOnWordPage } from "./zoomedPutOnWordPage";

declare const process: { env: Record<string, string | undefined> };
const here = (f: string): string => fileURLToPath(new URL(f, import.meta.url)), OUT = process.env.ZOOMED_PANE_OUT;
const CSS = `body { --file-margins: 32px 32px; margin: 0; background: #fff; overflow: hidden; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller { padding: var(--file-margins); }`;
const LETTERS = `.cm-content { font-family: "Courier New", "Liberation Mono"; letter-spacing: -0.8px; }`;
const WIDE = 1440, OWN = 91;
const SPOTS = [[20, 12], [80, 36], [140, 60], [200, 84]] as const;
const NUDGE = 32;
const THEMES = [["Minimal, with tables", 1140, true, 530], ["the usual theme", 560, false, 700]] as const;

type Call = <K extends keyof ZoomedPutOnWordPage>(name: K, ...args: Parameters<ZoomedPutOnWordPage[K]>) => Promise<Awaited<ReturnType<ZoomedPutOnWordPage[K]>>>;
interface Rig { call: Call; drop(i: number, dy: number, size?: readonly [number, number]): Promise<void> }

let browser: Browser, script = "", minimal = "";
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./zoomedPutOnWordPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	minimal = readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8");
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function note<T>(m: Mount, themed: boolean, column: number, run: (rig: Rig) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1480, height: 912 }, deviceScaleFactor: 2 }), page: Page = await context.newPage(), errors: string[] = [];
	try {
		page.on("pageerror", (e) => { if (!e.message.includes("ResizeObserver loop")) errors.push(e.message.slice(0, 300)); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + (themed ? minimal : LETTERS) + CSS + `body { --file-line-width: ${column}px; }` });
		await page.addScriptTag({ content: script });
		const call: Call = (name, ...args) => page.evaluate(([n, a]) => (window as any).zp[n](...a), [name, args] as const) as never; // eslint-disable-line @typescript-eslint/no-explicit-any
		const cdp: CDPSession = await context.newCDPSession(page);
		await call("mount", m);
		const got = await run({
			call,
			async drop(i, dy, [wide, high] = [48, 8]) {
				const k = await call("k"), at = await call("over", i), a = { x: at.x - 8 * k, y: at.y - 8 * k }, b = { x: at.x + wide * k, y: at.y + high * k };
				await call("tip", "lasso");
				const corners = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }, a];
				await penStroke(cdp, corners.slice(1).flatMap((c, j) => linePoints(corners[j]!, c, 8)));
				await call("wait", 300);
				const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
				await penStroke(cdp, linePoints(mid, { x: mid.x, y: mid.y + dy * k }, 14));
				await call("wait", 300);
				await call("letGo");
			},
		});
		if (errors.length > 0) throw new Error(`page errors: ${errors.join("; ")}`);
		return got;
	} finally { await context.close(); }
}

describe("old ink in a pane made narrower while the note is zoomed", () => {
	for (const [theme, narrow, tables, column] of THEMES) for (const act of ["put on the word of the paragraph it is shown over", "nudged 24 px down there"] as const) it.concurrent(`${theme}: ${act}`, async ({ expect }) => {
		const m = { w: WIDE, tables, tall: true }, themed = theme.startsWith("Minimal"), seen: Record<string, unknown> = {};
		const stored = await note(m, themed, column, async ({ call }) => {
			await call("through", OWN);
			const at: [number, number][] = [];
			for (const [right, down] of SPOTS) at.push(await call("noteAt", OWN, right, down));
			return call("untied", at);
		});
		await note({ ...m, stored }, themed, column, async ({ call, drop }) => {
			try {
				await call("through", OWN);
				await call("wait", 1500);
				if (!tables) {
					await call("reopen", WIDE);
					await call("bring", OWN);
					await call("wait", 1500);
				}
				for (const [i, [, down]] of SPOTS.entries()) expect(Math.abs((await call("under", i, OWN)) - down), `premise: wide, stroke ${i + 1} stands where it was written`).toBeLessThanOrEqual(1.5);
				await call("zoom", 1.6);
				await call("pane", narrow);
				const shown = [];
				for (const i of SPOTS.keys()) shown.push(await call("over", i));
				seen.shown = shown;
				const put = act.startsWith("put"), i = shown.findIndex((o) => o.line !== OWN && o.line % 2 === 1 && (put ? o.down - 12 > NUDGE + 4 : o.room > 30));
				expect(i, `premise: a stroke shown over another paragraph, with room for this: ${JSON.stringify(shown)}`).toBeGreaterThanOrEqual(0);
				const on = put ? shown[i]!.line : OWN, by = put ? 12 - shown[i]!.down : 24, goal = put ? 12 : SPOTS[i]![1] + 24;
				Object.assign(seen, { stroke: i, on, by, goal });
				await drop(i, by);
				const look = async (step: string): Promise<void> => {
					expect.soft(Math.abs((seen[step] = await call("under", i, on)) - goal), `${step}: px from where it belongs by line ${on}`).toBeLessThanOrEqual(1.5);
				};
				if (put) await look("let go");
				await call("zoom", 1);
				await call("wait", 1500);
				if (put) await look("narrow, 100 percent");
				await call("pane", WIDE);
				await call("wait", 700);
				await look("wide again");
				await call("reopen", WIDE);
				await call("wait", 1500);
				await look("opened again");
				const j = i === 0 ? 1 : 0;
				expect.soft(Math.abs((await call("under", j, OWN)) - SPOTS[j]![1]), "ink left where it was, by its own word").toBeLessThanOrEqual(1.5);
			} finally {
				if (OUT) {
					mkdirSync(OUT, { recursive: true });
					writeFileSync(`${OUT}/zoomed-put-${`${theme} ${act}`.replace(/[^a-z0-9]+/gi, "-")}.json`, JSON.stringify(seen, null, 1));
				}
			}
		});
	}, 180_000);
});

type Stroke = readonly [down: number, tall: number];
const WORD: readonly Stroke[] = [[0, 18], [7, 18], [14, 18]];
const COPIES = 40, FIRST = 5;
interface Cell { strokes: readonly Stroke[]; read?: true; fits(o: Over): boolean; by(o: Over): number; ends: "there" | "own"; deep: readonly number[] }
const CELLS: Record<string, Cell> = {
	"a word on the last row, its lower strokes past the end, put on that paragraph's word": { strokes: WORD, fits: (o) => o.edge > 1 && o.edge < 13 && o.down > 48, by: (o) => 9 - o.down, ends: "there", deep: [3, 10, 28] },
	"words on the last row and on the row right under it, 40 px up": { strokes: [...WORD, ...WORD.map(([d, tall]) => [d + 24, tall] as const)], fits: (o) => o.edge > 15 && o.edge < 23 && o.down > 48, by: () => -40, ends: "own", deep: [28] },
	"nudged 11 px down over the end of the paragraph it is shown over": { strokes: [[0, 18]], fits: (o) => o.edge > 1 && o.edge < 10, by: () => 11, ends: "own", deep: [3, 28] },
	"nudged 11 px down over the end of the paragraph it is shown over, the note read through first": { strokes: WORD, read: true, fits: (o) => o.edge > 1 && o.edge < 10, by: () => 11, ends: "own", deep: [28] },
	"a word with a comma, in letters as large as the text": { strokes: [[0, 13], [5, 8], [12, 4]], fits: (o) => o.edge > 1 && o.edge < 11 && o.down > 48, by: (o) => 9 - o.down, ends: "there", deep: [28] },
};

describe("old ink shown at the edge of a paragraph in a pane made narrower while the note is zoomed", () => {
	for (const [what, cell] of Object.entries(CELLS)) for (const theme of ["Minimal", "the usual theme"]) for (const deep of cell.deep) it.concurrent(`${theme}, ${deep} paragraphs down: ${what}`, async ({ expect }) => {
		const { strokes } = cell, n = strokes.length, own = 2 * deep + 1 + 2 * Math.floor((deep - 1) / 9);
		const m = { w: WIDE, tall: true, long: own }, themed = theme === "Minimal", seen: Record<string, unknown> = {};
		const stored = await note(m, themed, 700, async ({ call }) => {
			await call("through", own);
			const at: [number, number, number][] = [];
			for (let c = 0; c < COPIES; c++) for (const [down, tall] of strokes) at.push([...await call("noteAt", own, 10 + 28 * (c % 11), FIRST + 6 * c + down), tall]);
			return call("untied", at);
		});
		await note({ ...m, stored }, themed, 700, async ({ call, drop }) => {
			try {
				await call("through", own);
				await call("wait", 1500);
				await call("reopen", WIDE);
				await call(cell.read ? "through" : "bring", own);
				await call("wait", 1500);
				await call("zoom", 1.6);
				await call("pane", 560);
				const good = (s: Over): boolean => s.line !== own && s.line % 2 === 1 && s.line % 20 !== 1 && cell.fits(s), shown: Over[] = [];
				for (let c = 0; c < COPIES; c++) {
					const o = await call("over", c * n);
					shown.push(o);
					if (good(o)) break;
				}
				const c = shown.length - 1, o = shown[c]!, by = cell.by(o), on = o.line;
				Object.assign(seen, { shown: shown.map((s) => `${s.line}: ${s.edge}`), copy: c, on, by, own });
				expect(good(o), `premise: a copy shown where the cell asks for: ${JSON.stringify(seen)}`).toBe(true);
				await drop(c * n, by, [24, strokes[n - 1]![0] + strokes[n - 1]![1] + 8]);
				const home = strokes.map(([down]) => FIRST + 6 * c + down + by);
				let put: number[] = [];
				const look = async (step: string): Promise<void> => {
					const there = await call("unders", c * n, n, on), mine = await call("unders", c * n, n, own);
					if (step === "let go") put = there;
					seen[step] = { there, own: mine };
					if (cell.ends === "own" && !step.startsWith("wide")) return;
					const [is, goal] = cell.ends === "own" ? [mine, home] : [there, put];
					expect.soft(Math.max(...is.map((d, i) => Math.abs(d - goal[i]!))), `${step}: px from where it belongs, by the ${cell.ends === "own" ? "word it was written by" : "word it was put on"}: ${is} for ${goal}`).toBeLessThanOrEqual(1.5);
				};
				await look("let go");
				await call("zoom", 1);
				await call("wait", 1500);
				await look("narrow, 100 percent");
				await call("pane", WIDE);
				await call("wait", 700);
				await look("wide again");
				await call("reopen", WIDE);
				await call("wait", 1500);
				await look("wide, opened again");
				const j = c === 0 ? 1 : 0;
				expect.soft(Math.abs((await call("under", j * n, own)) - FIRST - 6 * j), "ink left where it was, by its own word").toBeLessThanOrEqual(1.5);
			} finally {
				if (OUT) {
					mkdirSync(OUT, { recursive: true });
					writeFileSync(`${OUT}/zoomed-edge-${`${theme} ${deep} ${what}`.replace(/[^a-z0-9]+/gi, "-")}.json`, JSON.stringify(seen, null, 1));
				}
			}
		});
	}, 180_000);
});
