import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Under } from "./landsFromTheLiftPage";
import type { Read } from "./regularNoteRoomPage";
import type { Look } from "./zoomTextOutPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const OBSIDIANS: [string, string][] = [
	["if (!this.inView && !this.scrollTarget && !inWindow(view.dom))", "if (!this.inView)"],
	["let { scrollAnchorPos, scrollAnchorHeight } = this.viewState;", "let { scrollAnchorPos, scrollAnchorHeight, scaleY: anchorScale } = this.viewState;"],
	["scrollAnchorHeight = block.top;\n                    }", "scrollAnchorHeight = block.top;\n                    }\n                    anchorScale = this.scaleY;"],
	["let diff = newAnchorHeight - scrollAnchorHeight;", "let diff = newAnchorHeight - scrollAnchorHeight * this.scaleY / anchorScale;"],
	["sDOM.scrollTop = scrollTop / this.scaleY;", "sDOM.scrollTop += diff / this.scaleY; scrollTop = sDOM.scrollTop * this.scaleY;"],
];
const CURE = "((router?.claimY ?? null) !== null ? seen : router?.isStroking)) return seen;", BEFORE = "router?.isStroking || (router?.claimY ?? null) !== null) return seen;";
let browser: Browser, script = "", without = "", cured = 0;
const bundle = async (plant: boolean): Promise<string> => (await build({ entryPoints: [here("./landsFromTheLiftPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") }, plugins: [{ name: "the editor as Obsidian has it", setup: (b: any) => {
	b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, (a: any) => {
		let s = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
		for (const [from, to] of OBSIDIANS) { if (s.split(from).length !== 2) throw new Error(`not once in the editor: ${from}`); s = s.replace(from, () => to); }
		return { contents: s, loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
	});
	if (plant) b.onLoad({ filter: /src[\\/]inline[\\/]InkOverlayMeasureHold\.ts$/ }, (a: any) => {
		const s = readFileSync(a.path, "utf8"); cured = s.split(CURE).length - 1;
		return { contents: s.replace(CURE, () => BEFORE), loader: "ts", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
	});
} }] })).outputFiles[0]!.text;
beforeAll(async () => { script = await bundle(false); without = await bundle(true); browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] }); }, 180_000);
afterAll(async () => { await browser?.close(); });

type Ask = <T = any>(m: string, ...a: unknown[]) => Promise<T>;
const LAST = 640, HIGH = 48 * LAST - 24, OUT = .6, UNDER = 180, INK: [number, number][] = [[500, HIGH - 60], [500, HIGH + 34]];
const NOTE = Array.from({ length: LAST }, (_, i) => (i === LAST - 1 ? "till it is still" : `Row ${i + 1}: warm mammoths swam among mossy commons while women hummed, and the rest went home by the mill${i % 3 ? "" : " and"}.`)).join("\n");
const r1 = (v: number): number => Math.round(v * 10) / 10;

type Told = { words: number[]; lines: (number | null)[]; pen: number[]; after: number[]; told: boolean[]; waits: number[] };
async function cell(name: string, page: string, slower: number, times: number): Promise<Told> {
	const p = await browser.newPage({ viewport: { width: 960, height: 960 }, hasTouch: true }), errors: string[] = [];
	p.on("pageerror", e => errors.push(e.message.slice(0, 200)));
	try {
		await p.setContent('<!doctype html><body class="theme-light"></body>');
		await p.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}.cm-content{letter-spacing:calc(8.796875px - 1ch)}" }); await p.addScriptTag({ content: page });
		const ask: Ask = <T>(m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<T>;
		await ask("form", false);
		await ask("mountWith", { text: NOTE, lines: LAST, inkTo: 0, paneH: 700, wide: 1500, wrap: true, canvas: false, above: 40 }, INK);
		expect(Math.abs(await ask<number>("walk") - HIGH), "premise: the editor has read every line, all two rows high").toBeLessThan(2);
		await ask("rest", 30);
		const { height, client } = await ask<Read>("read"), mid = await ask<number>("middleOfThePane"), under = (l: Look): number => (mid - l.lines[LAST]!) / l.k;
		await ask<Under>("lineAt", height - client);
		const far = await ask<Look>("look"); await ask<Under>("lineAt", far.scroll[1] - under(far) + UNDER);
		expect(Math.abs(under(await ask<Look>("look")) - UNDER), "premise: the fingers under the last line's top").toBeLessThan(2);
		const old = (s: string): unknown => JSON.parse(s).filter((k: any) => k.id.startsWith("put-")).map((k: any) => [k.id, k.pts ?? k.points, k.bbox]), was = await ask<string>("inFile"), start = under(await ask<Look>("look"));
		await ask("watchPens");
		const cdp = await p.context().newCDPSession(p); await cdp.send("Emulation.setCPUThrottlingRate", { rate: slower });
		const out: Told = { words: [], lines: [], pen: [], after: [], told: [], waits: [] }, ids: string[] = [];
		const put = (l: Look): void => { out.words.push(l.lines[LAST] === undefined ? NaN : r1((start - under(l)) * l.k)); };
		for (let i = 0; i < times; i++) {
			const { id } = await ask<{ id: string }>("penInZoom", OUT), l = await ask<Look>("look");
			ids.push(id); out.pen.push(r1(l.ink[id]! - mid)); put(l);
			await ask("pinch", 1); put(await ask<Look>("look"));
		}
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
		out.lines = await Promise.all(ids.map(id => ask<number | null>("lineOf", id)));
		Object.assign(out, await ask("pens"));
		await ask("lineAt", 0); await ask("walk"); await ask("rest", 40);
		const l = await ask<Look>("look"); out.after = ids.map(id => r1((l.ink[id]! - l.lines[LAST]!) / l.k));
		console.log(`PEN ${name}, processor ${slower}x slower: the landing under the pen was told ${out.told.join(", ")}; the words went ${out.words.join(" / ")} px on the screen after each zoom; the strokes start ${out.pen.join(" / ")} px from the pen, saved with line ${out.lines.join(" / ")}; `
			+ `with every line read again they stand ${out.after.join(" / ")} px under the last line's top, ${r1(start)} where the pen came down; the first point waited ${out.waits.join(" / ")} ms`);
		expect(old(await ask<string>("inFile")), "the old strokes in the note's file").toEqual(old(was));
		expect(errors).toEqual([]);
		return out;
	} finally { await p.close(); }
}

it("the pen comes down before the fingers lift, twice: the words stay, and both strokes are saved with the last line", async () => {
	const t = await cell("as it is", script, 1, 2);
	expect.soft(t.told, "premise: each landing under the pen read the text").toEqual([true, true]);
	for (const [i, w] of t.words.entries()) expect.soft(Math.abs(w), `px the last line went, zoom ${i + 1}`).toBeLessThan(4);
	expect.soft(t.lines, "the strokes' lines").toEqual([LAST, LAST]);
	for (const [i, px] of t.pen.entries()) expect.soft(Math.abs(px), `px stroke ${i + 1} is from the pen`).toBeLessThan(1);
	for (const [i, px] of t.after.entries()) expect.soft(Math.abs(px - UNDER), `px stroke ${i + 1} is from its place under the words, every line read`).toBeLessThan(3);
}, 110_000);

it("control: with the condition as it was the words are gone and the strokes have no line", async () => {
	const t = await cell("as it was", without, 1, 2);
	expect(cured, "the cure stands once in the source").toBe(1);
	expect.soft(t.told, "premise: no landing under the pen read the text").toEqual([false, false]);
	expect.soft(Math.max(...t.words.map(w => Number.isNaN(w) ? Infinity : Math.abs(w))), "px the last line went after one of the zooms").toBeGreaterThan(1000);
	expect.soft(t.lines, "the strokes' lines").toEqual([null, null]);
}, 110_000);

it("how long the pen's first point waits on a processor four times slower: printed, not judged", async () => {
	await cell("as it is", script, 4, 1);
	await cell("as it was", without, 4, 1);
}, 110_000);
