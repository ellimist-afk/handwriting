import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Gone, Look } from "./oldInkUnderTopBlockPage";
import type { Off, Tie, Truth } from "./oldInkZoomedPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url)), BOX = 114;
const styles = (box: number) => `body { --size-4-8: 32px; --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}
.cm-content>.top-block{height:0;overflow:hidden}
.cm-sizer::before{content:"";display:block;height:${box}px}
.cm-line.real-heading{font-size:16px;font-weight:600;line-height:20.3px;border-bottom:1px solid #ccc}`;
const BUILDS = { real: [], "a row of no height tells nothing": [["text && !out ? -kind : UNTOLD) : h;", "text && !out ? -kind : UNTOLD) : UNTOLD;"], ['this.atFull[n] = PLAIN_ROW.test(words) || lookOf(words)[0] === "#" ? h : -this.kindOf(', 'this.atFull[n] = !(h > 0) ? UNTOLD : PLAIN_ROW.test(words) || lookOf(words)[0] === "#" ? h : -this.kindOf(']] } satisfies Record<string, string[][]>;
type Build = keyof typeof BUILDS;
const scripts = new Map<Build, Promise<string>>();
const script = (of: Build): Promise<string> => {
	let changed = 0;
	if (!scripts.has(of)) scripts.set(of, build({ entryPoints: [here("./oldInkUnderTopBlockPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") },
		plugins: [{ name: "no-height-tells-nothing", setup(b) {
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
async function inWindow<T>(of: Build, box: number, then: (ask: Ask) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: null, hasTouch: true });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", e => { errors[errors.length] = e.message.slice(0, 200); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + styles(box) });
		await page.addScriptTag({ content: await script(of) });
		const out = await then(<T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).oi[what](...a), [what, a] as const) as Promise<T>);
		expect(errors, "page errors").toEqual([]);
		return out;
	} finally { await context.close(); }
}

const NOTE = Array.from({ length: 300 }, (_, i) => (i % 9 === 2 ? `## Part ${i + 1}` : `Line ${i + 1} of the note, a few plain words.`)).join("\n"), ON = [20, 130, 180, 221, 226];
const own = (more: number) => Object.fromEntries(ON.map(n => [`${n}`, n + more]));
const waiting = (more: number) => ({ ...Object.fromEntries(ON.map(n => [`${n}`, null])), [ON[0]!]: ON[0]! + more }), FAR = ON.slice(1);
const DEEP = ON.slice(2);
const STILL = 3500, WITHIN = 6000;

async function outAndBack(of: Build, topped: boolean, box: number) {
	const text = topped ? `---\naliases: some words\n---\n${NOTE}` : NOTE, more = topped ? 3 : 0, ink = Object.fromEntries(ON.map(n => [`${n}`, { line: n + more, from: 8 }]));
	const truth = await inWindow("real", box, async ask => { await ask("open", text, ""); return ask<Truth>("truth"); });
	return inWindow(of, box, async ask => {
		const file = await ask<string>("old", ON.map(n => ({ id: `${n}`, y: truth.tops[n + more - 1]! + 8 })));
		expect(await ask("open", text, file), "premise: all its ink has come").toBe(ON.length);
		const top = await ask<{ lines: number; kind: number; high: number; under: number }>("top");
		const first = await ask<Record<string, number>>("paper"), moved = (paper: Record<string, number>) => Math.max(...FAR.map(n => Math.abs(paper[n]! - first[n]!)));
		await ask("zoom", 0.25);
		const out = await ask<Record<string, number | null>>("now"), outOff = await ask<Off>("off", ink, true), outMoved = moved(await ask("paper"));
		await ask("zoom", 1); await ask("jump", 1);
		const back = (await ask<Look[]>("still", STILL)).map(l => ({ ms: l.ms, lines: l.lines, moved: moved(l.paper) }));
		const gone: Record<string, Gone> = {};
		for (const n of ON) gone[n] = await ask<Gone>("goneTo", `${n}`, n + more, 8, WITHIN);
		const backOff = await ask<Off>("off", ink);
		expect(await ask("pen"), "premise: the pen made a stroke").toBe(1);
		const ties = await ask<Record<string, Tie>>("ties");
		const t = { top, out, outOff, outMoved, back, gone, backOff, file: Object.fromEntries(ON.map(n => [`${n}`, ties[`${n}`]?.line ?? null])) };
		console.log(`SAID ${of}, ${topped ? "a block at the top" : "none"}, a box of ${box} px | ${JSON.stringify(t)}`);
		return t;
	});
}
const furthest = (off: Off) => Math.max(...Object.values(off).filter(v => v !== null).map(v => Math.abs(v!)));

describe("old ink far down a note with a block of no height at its top", () => {
	it.each([["the properties hidden", true, 0], ["the properties shown", true, BOX], ["no such block", false, 0]] as const)("%s: zoomed out the ink far down has no line and stands where it was written, back at 100 too, and each stroke has its own line and stands on its words once somebody is at its row, and has it in the file", async (_, topped, box) => {
		const t = await outAndBack("real", topped, box), more = topped ? 3 : 0, lines = own(more), waits = waiting(more);
		if (topped) {
			expect([t.top.lines, t.top.kind, t.top.high], "premise: one widget over the first three lines, of no height").toEqual([3, 3, 0]);
			expect(t.top.under, "premise: how far under the pane's top the text begins, the box above it").toBeGreaterThanOrEqual(box);
		}
		expect.soft(Object.values(t.outOff).filter(v => v !== null).length, "premise: all of it is on drawn lines zoomed out").toBe(ON.length);
		expect.soft(t.out, "zoomed out, the lines").toEqual(waits);
		expect.soft(Math.abs(t.outOff[ON[0]!] ?? 1e6), "zoomed out, how far the one with a line is off its words, px").toBeLessThanOrEqual(3);
		expect.soft(t.outMoved, "zoomed out, how far the ink that waits has moved, px").toBeLessThanOrEqual(0.5);
		expect.soft(t.back.flatMap(l => ON.filter(n => ![null, n + more].includes(l.lines[n]!)).map(n => `${l.ms} ms: row ${n + more} on line ${l.lines[n]}`)), "back at 100, a line that is not its own at any look").toEqual([]);
		expect.soft(t.back.map(l => DEEP.map(n => l.lines[n])), "back at 100 with nobody at those rows, the lines of the deeper ones at every look").toEqual(t.back.map(() => DEEP.map(() => null)));
		expect.soft(Math.max(...t.back.map(l => l.moved)), "back at 100, how far the ink that waits has moved, px").toBeLessThanOrEqual(0.5);
		expect.soft(Object.fromEntries(ON.map(n => [`${n}`, t.gone[n]!.line])), `the lines within ${WITHIN} ms once somebody is at the row`).toEqual(lines);
		expect.soft(Math.max(...ON.map(n => Math.abs(t.gone[n]!.off ?? 1e6))), "there, the furthest off its words, px").toBeLessThanOrEqual(0.5);
		expect.soft(furthest(t.backOff), "gone to once more, the furthest off its words, px").toBeLessThanOrEqual(0.5);
		expect.soft(t.file, "in the file").toEqual(lines);
	}, 120_000);
	it("a build where a row of no height tells nothing: the ink far down has no line even once somebody is at its row, so these cells see it", async () => {
		const { gone } = await outAndBack("a row of no height tells nothing", true, BOX);
		expect(FAR.map(n => gone[n]!.line)).toEqual(FAR.map(() => null));
	}, 120_000);
});
