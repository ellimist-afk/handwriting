import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it, type Assertion } from "vitest";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Kept } from "./rowsAbovePage";
import type { Landed, Look, Place, Went, Written } from "./penAfterSnapPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const PAGE_CSS = `body { --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0!important}
.cm-content>.cm-line.tall-heading{font-size:1.6em;font-weight:600;line-height:2.5}`;
const BUILDS = {
	real: [],
	"the pen takes the page's place from before the fingers let go": [
		["InlinePenRouterNav", "function endPinch(this: InlinePenRouter, e: PointerEvent | null, centroid?: { x: number; y: number }): void {", "function endPinch(this: InlinePenRouter, e: PointerEvent | null, centroid?: { x: number; y: number }): void {\n\t\t(this as any).letGo = performance.now();"],
		["InkOverlayCamera", "if (this.frame.locked) return;", "if (this.frame.locked || performance.now() - ((this.router as any)?.letGo ?? -1e9) < 300) return;"],
	],
	"the page holds no row for the pen that comes down": [["SeenPicture", "if (!router || y === null) return;", "if (!router || y !== null) return;"]],
	"the page rests where the fingers let go": [["PinchScale", "return off < BESIDE_100 || (off <= ROUND_100 && Math.abs(from - 1) > ROUND_100) ? 1 : at;", "return at;"]],
} satisfies Record<string, [string, string, string][]>;
type Build = keyof typeof BUILDS;
const scripts = new Map<Build, Promise<string>>();
const script = (of: Build): Promise<string> => {
	if (!scripts.has(of)) {
		const edits: string[][] = BUILDS[of], done = new Set<string[]>();
		scripts.set(of, build({ entryPoints: [here("./penAfterSnapPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") },
			plugins: [{ name: "breaks", setup(b) {
				if (edits.length) b.onLoad({ filter: /[\\/](InlinePenRouterNav|InkOverlayCamera|SeenPicture|PinchScale)\.ts$/ }, (a) => {
					let s = readFileSync(a.path, "utf8").replaceAll("\r\n", "\n");
					for (const edit of edits) if (a.path.endsWith(`${edit[0]}.ts`) && s.split(edit[1]!).length === 2) { s = s.replace(edit[1]!, () => edit[2]!); done.add(edit); }
					return { contents: s, loader: "ts" };
				});
			} }] }).then((b) => { if (done.size !== edits.length) throw new Error(`${of}: ${done.size} of ${edits.length} places changed`); return b.outputFiles[0]!.text; }));
	}
	return scripts.get(of)!;
};
let browser: Browser;
beforeAll(async () => {
	await script("real");
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(() => browser?.close());

type Ask = <T = void>(what: string, ...a: unknown[]) => Promise<T>;
async function app<T>(then: (ask: Ask) => Promise<T>, of: Build = "real"): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 }, hasTouch: true });
	try {
		const page = await context.newPage(), failed: string[] = [];
		page.on("pageerror", (e) => void failed.push(e.message.slice(0, 300)));
		page.on("console", (m) => { if (m.type() === "error" && m.text().includes("andwriting")) failed.push(m.text().slice(0, 300)); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + PAGE_CSS });
		await page.addScriptTag({ content: await script(of) });
		const out = await then(<R>(what: string, ...a: unknown[]) => page.evaluate(([what, a]) => (window as any).ra[what](...a), [what, a] as const) as Promise<R>);
		expect(failed, "premise: nothing failed in the page").toEqual([]);
		return out;
	} finally { await context.close(); }
}

const words = (heads: boolean) => Array.from({ length: 400 }, (_, i) => (heads && i % 6 === 2 ? `## Part ${i + 1}` : `Row ${i + 1} of the note.`)).join("\n");
const WAYS = [[0.5, 0.971, 100], [0.5, 0.997, 100], [1.5, 1.029, 100], [0.5, 0.997, 300]] as const;

const walk = (heads: boolean, canvas: boolean, [from, to, ms]: (typeof WAYS)[number]) => app(async (ask) => {
	await ask("open", words(heads), {}, { how: "left", line: 200, canvas, rest: 300 }); await ask("begins");
	const begun = await ask<number>("out", from, 1000, true), wrote = await ask<Written>("lets", to, ms);
	await ask("rest", 2500);
	const between = await ask<Look>("inkNow");
	await ask("rest", 3500);
	return { begun, ...wrote, between, later: await ask<Look>("inkNow"), went: await ask<Went[]>("went") };
});
const off = ({ painted, first, last }: Look) => Math.max(...[painted ?? [1e6, 1e6], first, last].flat().map(Math.abs));
const strayed = (a: Look, b: Look) => (a.stands && b.stands ? Math.max(...b.stands.flatMap((p, i) => p.map((v, j) => Math.abs(v - a.stands![i]![j]!)))) : 1e6);
const step = (a: [number, number] | null, b: [number, number] | null) => (a && b ? `${(b[0] - a[0]).toFixed(2)}, ${(b[1] - a[1]).toFixed(2)}` : "not drawn");

const zooms = (...looks: Look[]) => looks.map(({ sizes }) => sizes[0]);

type Walked = Awaited<ReturnType<typeof walk>>;
function asks(w: Walked, what: string, say: <T>(is: T, what: string) => Assertion<T>): void {
	const [before, after] = w.over, own = after?.[0];
	say(before?.[0], `${what}: the row under the pen just before it came down`).toBe(own);
	say(Math.abs((before?.[1] ?? 1e6) - after![1]), `${what}: that row's leap as the pen came down, px of the note`).toBeLessThanOrEqual(1);
	say(off(w.lift), `${what}: the ink from the pen as it is lifted, px of the glass`).toBeLessThanOrEqual(1);
	say(strayed(w.lift, w.later), `${what}: the ink from where it stood to the first word of its row, px of the note, 6 s later`).toBeLessThanOrEqual(2);
	say(Math.abs((w.later.row?.[1] ?? 1e6) - (w.lift.row?.[1] ?? 0)), `${what}: the ink's height in its row, against that at the pen's lift, px of the note, 6 s later`).toBeLessThanOrEqual(2);
	say(zooms(w.lift, w.between, w.later), `${what}: the zoom as the pen is lifted, 2.5 and 6 s later`).toEqual([1, 1, 1]);
	for (const [when, l] of [["as the pen is lifted", w.lift], ["6 s later", w.later]] as const)
		say([l.row?.[0], l.line], `${what}: the row the ink is over and the one its line is of, ${when}`).toEqual([own, own]);
}
function right(w: Walked, [from, to]: (typeof WAYS)[number]): boolean {
	try {
		expect([w.begun, Math.abs(w.let - to * 100) < 0.02, w.made, w.over[1]?.[0] !== undefined, w.lift.stands !== null]).toEqual([from, true, 1, true, true]);
		asks(w, "", expect);
		return true;
	} catch { return false; }
}
async function onTime(heads: boolean, canvas: boolean, way: (typeof WAYS)[number], w: Walked): Promise<Walked> {
	for (let n = 1; w.ms >= way[2] + 100; n++) {
		const again = n < 3 && right(w, way);
		console.log(`LATE ${canvas ? "canvas" : "regular"}, ${heads ? "headings" : "plain"}, let go at ${Math.round(way[1] * 1000) / 10}, the pen after ${way[2]} ms: walk ${n}, it came down after ${w.ms} ms, ${again ? "walked again" : "not walked again"}`);
		if (!again) break;
		w = await walk(heads, canvas, way);
	}
	return w;
}

for (const canvas of [false, true]) for (const heads of [false, true]) it(`${canvas ? "a note with Infinite canvas" : "a regular note"}, ${heads ? "with headings" : "plain rows"}: two fingers let go at 97.1, 99.7 and 102.9 percent, the pen comes down 0.1 s later, once 0.3 s: its row does not leap, its ink lies within 1 px of it as it is lifted, and 6 s later stands within 2 px as it did to the first word of its row, with its line, on a page at exactly 100`, async () => {
	const all: Walked[] = [];
	for (let i = 0; i < WAYS.length; i += 2) all.push(...await Promise.all(WAYS.slice(i, i + 2).map((way) => walk(heads, canvas, way))));
	for (const [i, way] of WAYS.entries()) all[i] = await onTime(heads, canvas, way, all[i]!);
	WAYS.forEach(([from, to, ms], i) => {
		const w = all[i]!, what = `let go at ${Math.round(to * 1000) / 10}, the pen after ${ms} ms`, own = w.over[1]?.[0];
		console.log(`PEN ${canvas ? "canvas" : "regular"}, ${heads ? "headings" : "plain"}, ${what} | ${JSON.stringify(w)}`);
		console.log(`STEP ${canvas ? "canvas" : "regular"}, ${heads ? "headings" : "plain"}, ${what}, zoom ${w.lift.zoom} | ${([["2.5 s", w.between], ["6 s", w.later]] as const).map(([when, l]) => `${when}: word ${step(w.lift.word, l.word)}, ink ${step(w.lift.painted, l.painted)}, ink from its word ${strayed(w.lift, l).toFixed(2)}, zoom ${l.zoom}`).join(" | ")} | went ${JSON.stringify(w.went)}`);
		expect([w.begun, Math.abs(w.let - to * 100) < 0.02, w.ms < ms + 100, w.made, own !== undefined, w.lift.stands !== null], `premise, ${what}: the zoom before, the zoom let go at, the pen on time, one stroke, a row under the pen, its first word drawn`).toEqual([from, true, true, 1, true, true]);
		asks(w, what, expect.soft);
	});
}, 90_000);

const AT_ONCE = [[0.5, 0.975, 0], [0.5, 0.975, 1], [1.5, 1.025, 0], [1.5, 1.025, 1]] as const;
const opened = async (ask: Ask, canvas: boolean) => { await ask("open", words(false), {}, { how: "left", line: 200, canvas, font: 16, rest: 300 }); await ask("begins"); };
const savedLine = async (ask: Ask, id: string) => (await ask<Record<string, Kept>>("kept"))[id]?.line?.line ?? null;
const landing = (canvas: boolean, [from, to, pictures]: (typeof AT_ONCE)[number], of: Build = "real") => app(async (ask) => {
	await opened(ask, canvas);
	const home = await ask<Place>("place"), begun = await ask<number>("out", from, 1000, true), wrote = await ask<Landed>("lands", to, pictures);
	await ask("rest", 2500);
	const between = await ask<Look>("inkNow");
	await ask("rest", 2500);
	const after5 = await ask<Look>("inkNow"), place = await ask<Place>("place");
	await ask("rest", 1000);
	const later = await ask<Look>("inkNow"), kept = await savedLine(ask, wrote.id);
	return { begun, home, ...wrote, between, after5, place, later, kept, went: await ask<Went[]>("went") };
}, of);
const never = (canvas: boolean, [row, down]: [number, number]) => app(async (ask) => {
	await opened(ask, canvas);
	const { id, lift } = await ask<{ id: string; lift: Look }>("pens", row, down);
	let kept = await savedLine(ask, id);
	for (let i = 0; i < 20 && kept === null; i++) { await ask("rest", 500); kept = await savedLine(ask, id); }
	return { row: lift.row, kept };
});
type Landing = Awaited<ReturnType<typeof landing>>;
const fromSeen = ({ seen, lift }: Landing) => (lift.row?.[0] === seen[0] ? Math.abs(lift.row[1] - seen[1]) : 1e6);
const told = (w: Landing) => `${w.pictures} pictures and ${w.ms} ms after the lift, ${w.far} px under the fingers | seen under the pen: row ${w.seen}, right before it came down ${w.over[0]}, right after ${w.over[1]}, that row's word gone ${step(w.words[0], w.words[2])} by then | the ink lies over ${w.lift.row}, line ${w.lift.line}, 6 s later ${w.later.line}, in the file ${w.kept} | ink from the pen ${w.lift.painted}, 6 s later ${w.later.painted}, from its word ${strayed(w.lift, w.later).toFixed(2)} | the text begins at ${w.home.left}, after 5 s ${w.place.left} | zoom ${zooms(w.lift, w.between, w.after5, w.later)} | went ${JSON.stringify(w.went)}`;
const premise = (w: Landing, [from, to, pictures]: (typeof AT_ONCE)[number], what: string) => expect([w.begun, Math.abs(w.let - to * 100) < 0.02, w.pictures, w.made, Math.abs(w.seen[1] - 12) < 1, w.lift.stands !== null], `premise, ${what}: the zoom before, the zoom let go at, the pictures between, one stroke, aimed at the middle of a row, its first word drawn`).toEqual([from, true, pictures, 1, true, true]);

for (const canvas of [false, true]) for (const pictures of [0, 1]) it(`${canvas ? "a note with Infinite canvas" : "a regular note"}: two fingers let go at 97.5 and 102.5 percent, the pen comes down 300 px under them ${pictures ? "after the picture in which the page steps to 100: its ink has the line that the same stroke gets in the note never zoomed" : "before the next picture: the page holds the row seen under it, its ink has that row's line"}, lies within 1 px of the pen as it is lifted, stays with its words, and the page rests at its place on exactly 100`, async () => {
	const ways = AT_ONCE.filter((way) => way[2] === pictures), all = await Promise.all(ways.map((way) => landing(canvas, way)));
	const same = pictures ? await Promise.all(all.map((w) => never(canvas, w.lift.row!))) : [];
	ways.forEach((way, i) => {
		const w = all[i]!, what = `let go at ${Math.round(way[1] * 1000) / 10}`, control = same[i];
		console.log(`LANDS ${canvas ? "canvas" : "regular"}, ${what} | ${told(w)}${control ? ` | never zoomed: over ${control.row}, in the file ${control.kept}` : ""}`);
		premise(w, way, what);
		if (control) {
			expect([control.row?.[0], Math.abs((control.row?.[1] ?? 1e6) - w.lift.row![1]) < 0.1, control.kept !== null], `premise, ${what}: never zoomed the stroke is at that height of that row, and has a line`).toEqual([w.lift.row![0], true, true]);
			expect.soft([w.lift.line, w.later.line, w.kept], `${what}: the line as the pen is lifted, 6 s later and in the file, against the same stroke in the note never zoomed`).toEqual(Array(3).fill(control.kept));
		} else {
			expect.soft(fromSeen(w), `${what}: the ink from the height of the row seen under the pen, px of the note`).toBeLessThanOrEqual(1);
			expect.soft([w.lift.line, w.later.line, w.kept], `${what}: the line as the pen is lifted, 6 s later and in the file, against the row seen under the pen`).toEqual(Array(3).fill(w.seen[0]));
		}
		expect.soft(off(w.lift), `${what}: the ink from the pen as it is lifted, px of the glass`).toBeLessThanOrEqual(1);
		expect.soft(strayed(w.lift, w.later), `${what}: the ink from where it stood to the first word of its row, px of the note, 6 s later`).toBeLessThanOrEqual(1);
		if (!canvas) expect.soft(Math.abs(w.place.left - w.home.left), `${what}: the page from its own place, px, 5 s after the pen's lift`).toBeLessThanOrEqual(1);
		expect.soft(zooms(w.lift, w.between, w.after5, w.later), `${what}: the zoom as the pen is lifted, 2.5, 5 and 6 s later`).toEqual([1, 1, 1, 1]);
		expect.soft(Math.abs(w.place.high - w.home.high), `${what}: how high a row is drawn, against before the zoom, px of the glass`).toBeLessThanOrEqual(0.01);
	});
}, 90_000);

it("with a break in the plugin each of these is seen: ink beside the pen, before that picture and after it, a row that is not held, a page beside 100", async () => {
	const [before, after] = AT_ONCE, late: Build = "the pen takes the page's place from before the fingers let go";
	const [a, b] = await Promise.all([landing(false, before, late), landing(false, after, late)]);
	const [c, d] = await Promise.all([landing(false, before, "the page holds no row for the pen that comes down"), landing(false, after, "the page rests where the fingers let go")]);
	const same = await never(false, b.over[1]!);
	for (const [what, w] of [["old place, before", a], ["old place, after", b], ["row not held, before", c], ["no rest on 100, after", d]] as const) console.log(`BREAK ${what} | ${told(w)}`);
	console.log(`BREAK old place, after | never zoomed, where the pen came down: over ${same.row}, in the file ${same.kept}`);
	for (const [w, way, what] of [[a, before, "old place, before"], [b, after, "old place, after"], [c, before, "row not held"], [d, after, "no rest on 100"]] as const) premise(w, way, what);
	expect([b.kept, same.kept].map((line) => typeof line), "premise: both strokes have a line in the file").toEqual(["number", "number"]);
	expect.soft(off(a.lift), "the pen before that picture: the ink from it, px").toBeGreaterThan(1);
	expect.soft(off(b.lift), "the pen after that picture: the ink from it, px").toBeGreaterThan(1);
	expect.soft(b.kept, "the pen after that picture: the line in the file, against the same stroke where the pen came down, never zoomed").not.toBe(same.kept);
	expect.soft(fromSeen(c), "no row held for the pen: the ink from the height of the row seen under it, px").toBeGreaterThan(1);
	expect.soft(d.lift.sizes[0], "no rest on 100: the zoom").not.toBe(1);
}, 90_000);
