import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Off, Truth } from "./oldInkZoomedPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url)), HALF_A_ROW = 7.5;
const EXTRA_CSS = `body { --size-4-8: 32px; --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}
.cm-line.real-heading{font-size:16px;font-weight:600;line-height:20.3px;border-bottom:1px solid #ccc}
.a-table{padding:16px;white-space:normal}
.a-table table{border-collapse:collapse;line-height:1.3}
.a-table td{padding:4px 8px;border:1px solid #ccc}
.a-callout{border:1px solid #ccc;padding:8px;white-space:normal}
.a-callout p{margin:0}`;
const BUILDS = { real: [], "heights of now": [["const atFull = this.mixed ?", "const atFull = false ?"]] } satisfies Record<string, string[][]>;
type Build = keyof typeof BUILDS;
const scripts = new Map<Build, Promise<string>>();
const script = (of: Build): Promise<string> => {
	let changed = 0;
	if (!scripts.has(of)) scripts.set(of, build({ entryPoints: [here("./strokeBesideOldInkPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") },
		plugins: [{ name: "the-cure-taken-out", setup(b) {
			if (BUILDS[of].length) b.onLoad({ filter: /[\\/]LineAnchor\.ts$/ }, a => {
				let s = readFileSync(a.path, "utf8");
				for (const [from, to] of BUILDS[of]) { changed += s.split(from!).length - 1; s = s.replace(from!, () => to!); }
				return { contents: s, loader: "ts" };
			});
		} }] }).then(b => { if (changed !== BUILDS[of].length) throw new Error(`${of}: ${changed} places changed`); return b.outputFiles[0]!.text; }));
	return scripts.get(of)!;
};
let browser: Browser;
beforeAll(async () => { await script("real"); browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--force-device-scale-factor=1", "--window-size=1200,1000", "--disable-lcd-text"] }); }, 180_000);
afterAll(() => browser?.close());

type Ask = <T>(what: string, ...a: unknown[]) => Promise<T>;
async function inWindow<T>(of: Build, then: (ask: Ask) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: null, hasTouch: true });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", e => { errors[errors.length] = e.message.slice(0, 200); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: await script(of) });
		const out = await then(<T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).oi[what](...a), [what, a] as const) as Promise<T>);
		expect(errors, "page errors").toEqual([]);
		return out;
	} finally { await context.close(); }
}

const some = (count: number) => Array.from({ length: count }, (_, i) => (i % 9 === 2 ? `## Part ${i + 1}` : `Row ${i + 1}, a few plain words.`)), table = (rows: number) => Array.from({ length: rows }, (_, i) => `| part ${i} | a few words |`);
const ABOVE = [...some(60), ...table(30), ...some(40), "> [!note] A callout", "> with a row of words", "> and one more", ...some(30), ...table(12), ...some(20)], DEEP = ABOVE.length;
const NOTE = [...ABOVE, ...some(200)].join("\n"), ON = [DEEP + 12, DEEP + 60, DEEP + 66, DEEP + 75, DEEP + 120], TO = DEEP + 50, BESIDE = `${DEEP + 66}`;
const INK = Object.fromEntries(ON.map(n => [`${n}`, { line: n, from: 8 }]));
let truth: Promise<Truth> | null = null;
const truthOf = () => (truth ??= inWindow("real", async ask => { await ask("open", NOTE, ""); return ask<Truth>("truth"); }));

type Way = "readOn" | "jump";
async function reached(of: Build, way: Way, zoomed: boolean) {
	const { tops } = await truthOf();
	const place = async (ask: Ask) => { await ask(way, TO); await ask("rest", 2000); return ask<Off>("off", INK); };
	const first = await inWindow(of, async ask => {
		const file = await ask<string>("old", ON.map(n => ({ id: `${n}`, y: tops[n - 1]! + 8 })));
		expect(await ask("open", NOTE, file), "premise: all its ink has come").toBe(ON.length);
		if (zoomed) expect([await ask("fingers", 0.1, 2000), await ask("fingers", 1, 2000)], "premise: zoomed far out and back").toEqual([0.1, 1]);
		const there = await place(ask);
		await ask(way, TO);
		const { made } = await ask<{ made: string[] }>("beside", BESIDE, 12, 0);
		expect(made.length, "premise: the pen made a stroke").toBe(1);
		const beside = (await ask<{ others: ({ lower: number } | null)[] }>("apart", BESIDE, made)).others[0]?.lower ?? null;
		await ask("rest", 1500);
		return { there, beside, after: await ask<Off>("off", INK), json: await ask<string>("file") };
	});
	const anew = await inWindow(of, async ask => { expect(await ask("open", NOTE, first.json), "premise: all ink of the saved file has come").toBe(ON.length + 1); return place(ask); });
	return { there: first.there, beside: first.beside, after: first.after, anew };
}
const by = (off: Off) => Object.values(off).map(v => (v === null ? 1e6 : Math.abs(v)));
const further = (zoomed: Off, control: Off) => { const c = by(control); return Math.max(...by(zoomed).map((v, i) => v - c[i]!)); };
async function pair(of: Build, way: Way) {
	const control = await reached(of, way, false), zoomed = await reached(of, way, true);
	console.log(`SAID ${of}, ${way} | ${JSON.stringify({ control, zoomed })}`);
	expect([control, zoomed].flatMap(w => [w.there, w.after, w.anew]).filter(off => Object.values(off).includes(null)), "premise: every stroke stands on a drawn line wherever it is read").toEqual([]);
	return { "at the place": further(zoomed.there, control.there), "after a new stroke beside one": further(zoomed.after, control.after), "opened anew": further(zoomed.anew, control.anew), beside: [control.beside, zoomed.beside] };
}

describe("old ink deep under headings, tables and a callout, at 100 percent: after a zoom to 10 percent and back, against the same note never zoomed", () => {
	it.each([["gone to by a hand", "readOn"], ["gone to at one go", "jump"]] as [string, Way][])("%s: no stroke stands half a row or more further off its words, there, after a new stroke beside one of them, and opened anew", async (_, way) => {
		const { beside, ...moments } = await pair("real", way);
		for (const [when, px] of Object.entries(moments)) expect.soft(px, `${when}: the most a stroke is further off after the zoom, px`).toBeLessThan(HALF_A_ROW);
		for (const px of beside) expect.soft(Math.abs(px ?? 1e6), "the new stroke stands beside the old one, px").toBeLessThan(HALF_A_ROW);
	}, 200_000);
	it("by the heights of now the two part by more than that, so this pair sees it", async () => {
		const { beside: _, ...moments } = await pair("heights of now", "readOn");
		expect(Math.max(...Object.values(moments))).toBeGreaterThanOrEqual(HALF_A_ROW);
	}, 200_000);
});
