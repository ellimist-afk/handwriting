import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PAGE_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0!important}
.cm-content>.cm-line.tall-heading{font-size:1.6em;font-weight:600;line-height:2.5}`;
const LATE_HEADINGS = ".cm-content>.cm-line.tall-heading{font-size:1.4227em;line-height:1.5;animation:plain-first 12ms step-end}@keyframes plain-first{from{font-size:1em;line-height:15px}}";
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./inkAfterZoomPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(() => browser?.close());

type Ask = <T = void>(what: string, ...a: unknown[]) => Promise<T>;
type Disk = Record<string, string>;
async function app<T>(then: (ask: Ask) => Promise<T>, more = ""): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 }, hasTouch: true });
	try {
		const page = await context.newPage(), failed: string[] = [];
		page.on("pageerror", (e) => void failed.push(e.message.slice(0, 300)));
		page.on("console", (m) => { if (m.type() === "error" && m.text().includes("andwriting")) failed.push(m.text().slice(0, 300)); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS + more });
		await page.addScriptTag({ content: script });
		const out = await then(<R>(what: string, ...a: unknown[]) => page.evaluate(([what, a]) => (window as any).ra[what](...a), [what, a] as const) as Promise<R>);
		expect(failed, "premise: nothing failed in the page").toEqual([]);
		return out;
	} finally { await context.close(); }
}

interface Note { text: string; ink: number[]; disk: Disk }
const ID = "0a1b2c3d-0000-4000-8000-0000000000aa", TOP = { how: "top", line: 1, canvas: false, rest: 0 };
async function note(long: number, put: Record<number, [text: string, high: number]>): Promise<Note> {
	const all = Array.from({ length: long }, (_, i) => i + 1), ink = all.filter((n) => n % 10 === 8 && !put[n]);
	const own = Object.keys(await app(async (ask) => { await ask("open", "One row.\nAnother one.", {}, TOP); return ask<Disk>("make", [1]); }))[0]!;
	const strokes: object[] = [];
	for (let n = 1, top = 0; n <= long; n++) {
		const high = put[n]?.[1] ?? 15, y = top + high / 2;
		if (ink.includes(n)) strokes.push({ id: `old-${n}`, tool: "pen", color: "#de6b12", width: 2, createdAt: 1, points: Array.from({ length: 11 }, (_, i) => ({ x: 240 + i * 6, y, pressure: 0.5, t: i * 8 })) });
		top += high;
	}
	return { text: all.map((n) => put[n]?.[0] ?? `Row ${n} of the note.`).join("\n"), ink, disk: { [own]: JSON.stringify({ schemaVersion: 1, pageId: ID, surface: "inline", strokes, textBoxes: [], images: [], attachments: [] }) } };
}
async function filed(ask: Ask): Promise<string[]> {
	expect(await ask<boolean>("writes"), "premise: the pen wrote").toBe(true);
	await ask("rest", 1800);
	return Object.entries(await ask<Record<string, { line: { line: number } | null }>>("kept")).filter(([id, s]) => id.startsWith("old-") && id !== `old-${s.line?.line}`).map(([id, s]) => `${id.slice(4)}: ${s.line?.line ?? "none"}`);
}
async function down(ask: Ask, from: number, to: number): Promise<void> { for (let n = from; ; n = Math.min(n + 40, to)) { await ask("hand", n, 60); await ask("rest", 600); if (n >= to) return; } }

it("a table, and further down a shut callout or a closed section, gone past by hand; out to 10 percent in the middle of the note, home by the button and on down: the old ink in the pane gets its own line with nobody touching anything, and all of it by the end", async () => {
	const TABLE = ["| Some | Words |", "| --- | --- |", "| **bold** | [[Another note]] |", "| `code` | more |"], table = { from: 60, to: 63, high: 100, as: "cm-embed-block cm-table-widget markdown-rendered" };
	const walk = async (callout: boolean) => {
		const { text, disk } = await note(420, { ...Object.fromEntries(TABLE.map((t, i) => [60 + i, [t, i ? 0 : 100]])), 100: callout ? ["> [!note]- A callout that is shut", 40] : ["## A section", 40], ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [101 + i, [`${callout ? "> " : ""}Row ${101 + i} of it.`, 0]])) });
		return app(async (ask) => {
			await ask("puts", callout ? [table, { from: 100, to: 110, high: 40, as: "cm-embed-block cm-callout" }] : [table]);
			if (!callout) await ask("closes", [[100, 110]]);
			await ask("open", text, disk, TOP); await ask("begins"); await down(ask, 40, 200);
			const out = await ask<number>("out", 0.1, 1000, true), there = (await ask<number[]>("waiting", 0, true)).length, home = await ask<number>("home"), { first, many } = await ask<{ first: number; many: number }>("shown");
			const inPane = await ask<number[]>("waiting", 9000);
			await down(ask, first + 40, 420);
			const end = await ask<number[]>("waiting", 9000, true);
			return { premise: [out, home, many > 10, there > 5], inPane, end, wrong: (await ask<{ wrong: string[] }>("found")).wrong, file: await filed(ask) };
		});
	};
	const [callout, section] = await Promise.all([walk(true), walk(false)]);
	console.log(`SUM hidden rows above | ${JSON.stringify({ callout, section })}`);
	for (const [what, is] of Object.entries({ callout, section })) {
		expect(is.premise, `premise, ${what}: out and home, text in the pane, and old ink that still waited as the page landed`).toEqual([0.1, 1, true, true]);
		expect.soft({ inPane: is.inPane, end: is.end, file: is.file, wrong: is.wrong }, `${what}: old ink without its line in the pane, at the end, in the file, and ever on another row's`).toEqual({ inPane: [], end: [], file: [], wrong: [] });
	}
}, 90_000);

it("a long note with many headings, gone through fast, four times out to 50 percent on the way and home: no old ink ever gets another row's line, though headings above are plain rows in the editor's list for a moment", async () => {
	const { text, ink, disk } = await note(1500, Object.fromEntries(Array.from({ length: 250 }, (_, i) => [6 * (i + 1), [`## Part ${i + 1}`, 21.34]])));
	const is = await app(async (ask) => {
		await ask("open", text, disk, TOP); await ask("begins"); await ask("hand", 250, 20);
		const { zooms, lower } = await ask<{ zooms: number[]; lower: number }>("landings", 4);
		await ask("rest", 2000);
		return { zooms, lower, ...(await ask<{ own: number[]; wrong: string[] }>("found")) };
	}, LATE_HEADINGS);
	console.log(`SUM headings that are plain for a moment | ${JSON.stringify({ zooms: is.zooms, lower: is.lower, own: is.own.length, of: ink.length, wrong: is.wrong })}`);
	expect([is.zooms, is.own.length > 10], "premise: four times out and home, and old ink that got its line").toEqual([[0.5, 1, 0.5, 1, 0.5, 1, 0.5, 1], true]);
	expect(is.wrong, "another row's line at any moment").toEqual([]);
}, 90_000);

it("a short note that is drawn whole, home from 10 percent on the empty paper under its text: once the text is back in the pane by a hand, by a jump, by the wheel, or for good the second time, each old stroke gets its own line", async () => {
	const { text, disk } = await note(64, Object.fromEntries([5, 15, 25, 35, 45, 55].map((n) => [n, [`## Part ${n}`, 40]])));
	const walk = (by: "hand" | "jump" | "wheel" | "twice") => app(async (ask) => {
		const back = async () => { if (by === "jump") await ask("jumps", 34); else if (by === "wheel") for (let i = 0; i < 12; i++) { await ask("turned", -100); await ask("rest", 40); } else await ask("hand", 20, 60); };
		await ask("open", text, disk, { ...TOP, how: "left", line: 15 }); await ask("begins");
		const out = await ask<number>("out", 0.1, 1700), home = await ask<number>("home"), empty = (await ask<{ many: number }>("shown")).many;
		await ask("rest", 1500); await back();
		let again = 0;
		if (by === "twice") { await ask("rest", 500); await ask("turned", 3000); again = (await ask<{ many: number }>("shown")).many; await ask("rest", 1200); await back(); }
		const { many } = await ask<{ many: number }>("shown"), late = await ask<number[]>("waiting", 9000, true);
		return { premise: [out, home, empty, again, many > 10], late, wrong: (await ask<{ wrong: string[] }>("found")).wrong, file: await filed(ask) };
	});
	const ways = ["hand", "jump", "wheel", "twice"] as const, all = await Promise.all(ways.map(walk)), is = Object.fromEntries(ways.map((by, i) => [by, all[i]!]));
	console.log(`SUM a short note's text back in the pane | ${JSON.stringify(is)}`);
	for (const [by, w] of Object.entries(is)) {
		expect(w.premise, `premise, ${by}: out and home, no row in the pane as it landed, text in it then`).toEqual([0.1, 1, 0, 0, true]);
		expect.soft({ late: w.late, file: w.file, wrong: w.wrong }, `${by}: old ink without its line 9 s later, in the file, and ever on another row's`).toEqual({ late: [], file: [], wrong: [] });
	}
}, 60_000);

it("headings and code that get their look late each time they are drawn: the note opened in its middle, out to 25 percent, home, and gone through by a hand at once or a second later, or closed a second later and opened once more in the same app: the old ink gets the lines it gets in the note nobody zoomed", async () => {
	const code = ["```js", "const some = 1;", "const more = 2;", "const last = 3;", "```"];
	const { text, disk } = await note(608, { ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [20 * i + 2, [`## Part ${i + 1}`, 21.34]])), ...Object.fromEntries(code.map((t, i) => [200 + i, [t, 18]])) });
	const walk = (zoomed: boolean, wait: number, closed: boolean) => app(async (ask) => {
		const opened = { ...TOP, how: "left", line: 331 }, zooms: number[] = [];
		await ask("codes", 200, 204, 100);
		await ask("open", text, disk, opened); await ask("begins"); await ask("rest", 330);
		if (zoomed) { for (const k of [0.75, 0.5, 0.25]) zooms.push(await ask<number>("out", k, 100)); zooms.push(await ask<number>("home")); }
		await ask("rest", wait);
		if (closed) { await ask("leaves"); await ask("open", text, {}, opened); }
		await ask("hand", 1, 1e6); await ask("hand", 608, 150);
		const late = await ask<number[]>("waiting", 6000, true);
		return { zooms, late, wrong: (await ask<{ wrong: string[] }>("found")).wrong, file: await filed(ask) };
	}, `${LATE_HEADINGS}.cm-content>.cm-line.HyperMD-codeblock{line-height:18px}`);
	const [never, neverClosed, atOnce, later, closed] = await Promise.all([walk(false, 1000, false), walk(false, 1000, true), walk(true, 0, false), walk(true, 1000, false), walk(true, 1000, true)]), all = { atOnce, later, closed };
	console.log(`SUM looks that come late | ${JSON.stringify({ never, neverClosed, ...all })}`);
	const right = { late: [], wrong: [], file: [] };
	expect([never, neverClosed], "premise: never zoomed, all old ink has its own line").toEqual([{ zooms: [], ...right }, { zooms: [], ...right }]);
	for (const [what, is] of Object.entries(all)) expect.soft(is, `${what}: old ink without its line 6 s after the hand, ever on another row's, and in the file`).toEqual({ zooms: [0.75, 0.5, 0.25, 1], ...right });
}, 60_000);

it("a list whose rows have a little space of their own at 100 percent and are painted without it at 25: two seconds at 100, out there and down past the list, and home by the button: no old ink under the list gets the line of the row below its own", async () => {
	const LIST = ".cm-content>.cm-line.HyperMD-list-line.HyperMD-list-line", { text, disk } = await note(600, Object.fromEntries(Array.from({ length: 7 }, (_, i) => [169 + i, [`- Point ${i + 1}`, 16.47]])));
	const is = await app(async (ask) => {
		await ask("codes", 169, 175, 0, "HyperMD-list-line"); await ask("open", text, disk, TOP); await ask("begins"); await ask("rest", 2000);
		const out = await ask<number>("out", 0.25, 1500, true), there = await ask<number>("tall", 169, 175); await ask("hand", 230, 25); await ask("rest", 1500);
		const home = await ask<number>("home"), { many } = await ask<{ many: number }>("shown"), late = await ask<number[]>("waiting", 7000);
		return { zooms: [out, home], list: [there, await ask<number>("tall", 169, 175)], many, late, wrong: (await ask<{ wrong: string[] }>("found")).wrong, file: (await filed(ask)).filter((s) => !s.endsWith("none")) };
	}, `${LIST}{padding:0.74px 0!important}[style*="zoom: 0"] ${LIST}{height:15px;box-sizing:border-box}`);
	console.log(`SUM a list lower out there | ${JSON.stringify(is)}`);
	expect([is.zooms, is.many > 10, Math.round(is.list[1]! - is.list[0]!)], "premise: out and home, text in the pane, and the list 10 px lower out there").toEqual([[0.25, 1], true, 10]);
	expect({ late: is.late, wrong: is.wrong, file: is.file }, "old ink in the pane without its line, ever on another row's, and in the file").toEqual({ late: [], wrong: [], file: [] });
}, 60_000);
