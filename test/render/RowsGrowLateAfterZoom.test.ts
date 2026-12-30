import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Gone } from "./rowsGrowLatePage";

declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.HW_GROW_OUT ?? "";
const EXTRA_CSS = `body { --font-text: "Segoe UI", system-ui, sans-serif; --size-4-8: 32px; --file-margins: 0; --file-folding-offset: 0px; margin: 0; background: #fff; }
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}
.cm-content>.cm-line{padding:0}
.markdown-source-view.mod-cm6 .cm-content img.cm-widgetBuffer{vertical-align:baseline}
.cm-content>.cm-line.HyperMD-header{padding-top:8.75px;font-weight:600}
.cm-line.HyperMD-header-2{font-size:1.05em;line-height:1.2}`;
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./rowsGrowLatePage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(() => browser?.close());

type Write = { t: number; from: number; to: number; who: string };
type Seen = { frames: { t: number; off: number | null; scroll: number; bare: number }[]; writes: Write[]; grown: { t: number; headings: number }[]; said: string[]; k: number; bare: number; scroll: number; shows: boolean; strokes: number };
type Point = { id: number; x: number; y: number; radiusX: number; radiusY: number; force: number };
interface Hand { page: Page; cdp: CDPSession; y: number; ask<T>(what: string, ...a: unknown[]): Promise<T>; touch(type: "touchStart" | "touchMove" | "touchEnd", points: Point[]): Promise<unknown>; wait(ms: number): Promise<void> }
type Way = { from?: number; top?: boolean; high?: boolean; hold?: boolean; ink?: number[]; row?: number; late?: number; steps?: number[]; parts?: number; known?: boolean; lost?: boolean; busy?: boolean; canvas?: boolean };
const finger = (id: number, x: number, y: number): Point => ({ id, x, y, radiusX: 11, radiusY: 11, force: 1 });
const JUMP = 2400, r1 = (v: number) => Math.round(v * 10) / 10;

type Leave = (h: Hand, last: Point[]) => Promise<unknown>;
async function zoomOut<T = undefined>(name: string, way: Way, leave: Leave, zoomsOn = false, then?: (h: Hand) => Promise<T>): Promise<Seen & { did: unknown; after: T | undefined }> {
	const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, deviceScaleFactor: 2, hasTouch: true });
	try {
		const page = await context.newPage(), ask = <T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).grow[what](...a), [what, a] as const) as Promise<T>;
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		const opened = await ask<{ canvas: boolean; head: number; words: number; ink: number }>("open", way.canvas ?? true, way.top ?? false, way.ink, way.high ?? false);
		expect(opened.canvas, "premise: Infinite canvas as asked").toBe(way.canvas ?? true);
		if (way.ink) expect([opened.words > 0, opened.head > opened.words, opened.ink], `premise: the heights the old ink was written by are read, a heading's ${opened.head} and a row's ${opened.words}, and the ink is there`).toEqual([true, true, way.ink.length]);
		const start = await ask<{ k: number; n: number; y: number; bare: number }>("start", way.from ?? 0.27, way.row ?? 1501, way.known ?? false), wide = 520;
		const cdp = await context.newCDPSession(page), pair = (spread: number) => [-1, 1].map((side, i) => finger(i + 1, 200 + side * 0.15 * spread, start.y + side * 0.477 * spread));
		const hand: Hand = { page, cdp, y: start.y, ask, touch: (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints }), wait: ms => page.waitForTimeout(ms) };
		const when = way.steps ?? [way.late ?? 500], word = way.late === undefined;
		await ask("watch", when, word ? way.parts ?? 1 : 0, way.hold ?? false);
		await hand.touch("touchStart", pair(wide));
		let last = pair(wide);
		for (let i = 1; i <= 24; i++) { last = pair(wide * Math.pow(0.1 / start.k, i / 24)); await hand.touch("touchMove", last); await page.waitForTimeout(12); }
		if (way.lost) await ask("lose");
		if (way.busy) await ask("busy");
		await ask("lifted");
		const did = await leave(hand, last);
		await page.waitForTimeout(Math.max(0, (word || way.hold ? await ask<number>("given") : when.at(-1)!) + 700 - await ask<number>("now")));
		const all = { ...await ask<Seen>("seen", JUMP), did }, { frames, ...rest } = all;
		const told = frames.filter((f, i) => i === 0 || f.off !== frames[i - 1]!.off || f.scroll !== frames[i - 1]!.scroll || f.bare !== frames[i - 1]!.bare).map(f => [f.t, f.off, f.scroll, f.bare]);
		const say = JSON.stringify({ name, start, painted: frames.length, told, ...rest });
		console.log(`GROW ${say}`);
		if (OUT) appendFileSync(OUT, say + "\n");
		expect([zoomsOn || Math.abs(all.k - 0.1) < 0.02, start.bare, way.row ?? start.n, zoomsOn || all.grown.reduce((n, g) => n + g.headings, 0) > 200], `premise: zoomed to 10 percent, no plain heading before, the row it is about, and headings that got their look after the landing: ${say}`).toEqual([true, 0, way.row ?? 1501, true]);
		return { ...all, after: await then?.(hand) };
	} finally { await context.close(); }
}
const off = (s: Seen) => Math.max(...s.frames.map(f => Math.abs(f.off ?? 1e6))), told = (s: Seen) => JSON.stringify({ frames: s.frames.map(f => [f.t, f.off, f.bare]).filter((f, i, a) => i === 0 || f[1] !== a[i - 1]![1]), writes: s.writes, grown: s.grown, said: s.said });
const both = async (h: Hand) => { await h.touch("touchEnd", []); };
const look = async (h: Hand, after = 0) => { await h.wait(after); await h.ask("look"); };
const first: Leave = async (h, last) => { await h.touch("touchEnd", [last[0]!]); expect(await h.ask("fingers"), "premise: one finger is still on the glass").toBe(1); };
const ours = (s: Seen, t: number) => s.writes.filter(w => w.t >= t && w.who.includes("setViewportScroll") && w.from !== w.to);

const HELD: [string, Way, Leave][] = [
	["the rows above had their look before, the editor's loop used up at the landing", { late: 170, known: true, lost: true }, both],
	["the rows above had their look before, the editor's loop used up as they grow", { late: 170, known: true, busy: true }, both],
	["the rows above had their look before", { late: 170, known: true }, both],
	["the rows above had their look before, the editor's loop used up at the landing, Infinite canvas off", { late: 170, known: true, lost: true, canvas: false }, both],
	["the rows above had their look before and get it in three parts, the last 2.4 s later", { late: 170, steps: [300, 1200, 2400], known: true, busy: true }, both],
	["the second finger lifts 60 ms after the first", { late: 170, known: true, busy: true }, async (h, last) => { await first(h, last); await h.wait(60); await both(h); }],
	["the finger that stayed down goes 150 px up and lifts", { late: 900, known: true, busy: true }, async (h, last) => {
		await first(h, last); await h.wait(120);
		for (let i = 1; i <= 10; i++) await h.touch("touchMove", [{ ...last[1]!, y: last[1]!.y - 15 * i }]);
		await h.wait(60); await both(h);
	}],
];
it.each(HELD)("from 27 percent to 10, %s: the row between the fingers stays there in every painted frame", async (name, way, leave) => {
	const s = await zoomOut(name, way, leave);
	expect(off(s), `the furthest the row between the fingers stands off them in a painted frame, px of the screen: ${told(s)}`).toBeLessThanOrEqual(2);
}, 60_000);
it("from 40 percent to 10, the rows above were never drawn, the editor's loop used up at the landing: the row between the fingers stays there in every painted frame", async () => {
	const s = await zoomOut("from 40 percent, the rows above were never drawn, the editor's loop used up at the landing", { from: 0.4, high: true, late: 170, lost: true, hold: true }, both);
	expect(off(s), `the furthest the row between the fingers stands off them in a painted frame, px of the screen: ${told(s)}`).toBeLessThanOrEqual(2);
}, 60_000);

const OLD = [20, 200, 500, 550, 600, 650], DEEPEST = `${OLD.at(-1)!}`, FAR = OLD.slice(1);
const STILL = 3500, WITHIN = 6000, UNDER = 6;
type Lines = Record<string, number | null>;
const notDrawn = (h: Hand) => h.page.evaluate(old => { const drawn = new Set(Array.from(document.querySelectorAll(".cm-content > .cm-line"), el => Number(/\d+/.exec(el.textContent ?? "")?.[0]))); return old.filter(n => !drawn.has(n)); }, OLD);
it.each([
	["at once", {}], ["in three parts, the last 2.4 s later", { parts: 3 }], ["at once, the editor's loop used up as they grow", { busy: true }],
] as [string, Way][])("old ink with no line saved, from 27 percent to 10, the headings around it get their look %s: the row between the fingers stays there, and the ink has its own line or none at any time, and its own once somebody goes down to it at 100 percent", async (name, way) => {
	const wrong: string[] = [], early: string[] = [], waited = new Set<string>(), parts = way.parts ? [300, 1200, 2400] : [350];
	const s = await zoomOut(`old ink, ${name}`, { ...way, ink: OLD, row: 301 }, async h => {
		await both(h);
		for (let now = 0; now < 5500; await h.wait(60)) {
			now = await h.ask<number>("now");
			for (const [row, line] of Object.entries(await h.ask<Record<string, number | null>>("ties"))) if (line === null) waited.add(row); else if (line !== +row) wrong.push(`${now} ms: row ${row} on line ${line}`);
			if (parts.length && now >= parts[0]! && (waited.has(DEEPEST) || now > 1500)) { parts.shift(); early.push(...(await notDrawn(h)).map(n => `row ${n} at ${now} ms`)); await look(h); }
		}
		return { missing: await notDrawn(h), now: await h.ask("ties"), file: await h.ask("ties", true) };
	}, false, async h => {
		await h.ask("hundred");
		await h.wait(STILL);
		const still = await h.ask<Lines>("ties"), gone: Record<string, Gone> = {}, looks = [still];
		await h.ask("soon", 2);
		await h.ask("toTop");
		for (const n of OLD) { gone[n] = await h.ask<Gone>("down", n, WITHIN); looks.push(await h.ask<Lines>("ties")); }
		for (const look of looks) for (const [row, line] of Object.entries(look)) if (line !== null && line !== +row) wrong.push(`back at 100: row ${row} on line ${line}`);
		return { still, gone, file: await h.ask<Lines>("ties", true) };
	});
	const own = Object.fromEntries(OLD.map(n => [n, n])), { missing, ...did } = s.did as { missing: number[]; now: Lines; file: Lines }, after = s.after!, far = (l: Lines) => FAR.map(n => l[n]);
	console.log(`OLD ${name}: ${JSON.stringify({ off: off(s), waited: [...waited], early, missing, ...did, after })}`);
	expect(missing, "premise: rows with old ink that are not drawn in the end").toEqual([]);
	expect.soft(wrong.slice(0, 5), "a line that is not its own").toEqual([]);
	expect.soft([...waited], "premise: some of it had none as the headings stood there without their look").toContain(DEEPEST);
	expect.soft([did.now, did.file, after.still].map(far), `the lines of the ink far down, 5.5 s after the lift in the note and in its file, and ${STILL} ms after the page is back at 100 with nobody at those rows`).toEqual(Array(3).fill(FAR.map(() => null)));
	expect.soft(Object.fromEntries(OLD.map(n => [n, after.gone[n]!.line])), `the lines within ${WITHIN} ms once somebody is at the row`).toEqual(own);
	expect.soft(Math.max(...OLD.map(n => Math.abs((after.gone[n]!.under ?? 1e6) - UNDER))), "how far each stands there from where it was written on its row, px").toBeLessThanOrEqual(1);
	expect.soft(after.file, "and in the file then").toEqual(own);
	expect(off(s), `the furthest the row between the fingers stands off them in a painted frame, px of the screen: ${told(s)}`).toBeLessThanOrEqual(2);
}, 120_000);

type Written = { on: { n: number; under: number; left: number; t: number }; x: number; ink: { across: number; edge: number; line: number | null; now: number | null; y: number; under: number | null; t: number; filed: number }; y: number; up: number };
const writes = (down = 100, road = 600, twice = false, grows = 100): Leave => async (h): Promise<Written> => {
	const y = 500;
	const pen = (type: "pointerdown" | "pointermove" | "pointerup", x: number, right = 0) => h.page.evaluate(([type, x, y, right]) => {
		const at = right ? (window as any).grow.rowAt(y).left + right as number : x, on = type !== "pointerup";
		(document.elementFromPoint(at, y) ?? document.body).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "pen", pointerId: 77, isPrimary: true, clientX: at, clientY: y, button: type === "pointermove" ? -1 : 0, buttons: on ? 1 : 0, pressure: on ? 0.5 : 0 }));
		return at;
	}, [type, x, y, right] as const);
	const line = async (right: number, ms: number, grows = 0) => {
		const x = await pen("pointerdown", 0, right);
		const on = await h.ask<Written["on"]>("pressed");
		for (let i = 1; i <= ms / 20; i++) { await pen("pointermove", x + 2 * i); if (20 * i === grows) await look(h); await h.wait(20); }
		const up = await h.ask<number>("now");
		await pen("pointerup", x + ms / 10);
		return { on, x, up };
	};
	await both(h); await h.wait(down);
	if (twice) await line(80, 60);
	const { on, x, up } = await line(40, road, grows);
	await h.wait(100);
	return { on, x, y, up, ink: await h.ask("written", on.n) };
};
const WRITES: [string, Way, Leave][] = [
	["down 100 ms after the lift", { known: true }, writes()],
	["down 100 ms after the lift, the editor's loop used up as they grow", { known: true, busy: true }, writes()],
	["down 100 ms after the lift, the editor's loop used up at the landing", { known: true, lost: true }, writes()],
	["down 100 ms after the lift, the rows above never drawn before", {}, writes()],
	["down 100 ms after the lift, Infinite canvas off", { known: true, busy: true, canvas: false }, writes()],
	["down once more after a short line", { known: true, busy: true }, writes(60, 600, true)],
	["down 2.8 s after the lift and up a second later", { known: true, busy: true }, writes(2750, 1000, false, 400)],
	["down 2.9 s after the lift and up two seconds later", { known: true, busy: true }, writes(2850, 2100, false, 1000)],
];
it.each(WRITES)("from 27 percent to 10, the pen %s, and headings above get their look under it: its line is on the row it was begun on, on the screen and in the note's file", async (name, way, act) => {
	const s = await zoomOut(`the pen, ${name}`, way, act), { on, ink, y, up } = s.did as Written;
	const say = `begun on row ${on.n}, ${on.under} px under its top; in the file on row ${ink.line} (${ink.now}, ${ink.filed} ms), on the screen ${ink.under} px under that top and ${r1(ink.y - y)} px from where the pen was; ${told(s)}`;
	console.log(`WRITTEN ${name}: ${say.slice(0, 190)}`);
	expect(s.grown.some(g => g.headings > 200 && g.t > on.t && g.t < up), `premise: the headings grew under the pen: ${say}`).toBe(true);
	expect(Math.abs((ink.under ?? 1e6) - on.under), `px of the screen from its row: ${say}`).toBeLessThanOrEqual(1);
	expect(Math.abs((ink.line ?? 1e6) - on.n), `rows between its own and the one in the file: ${say}`).toBeLessThanOrEqual(1);
}, 60_000);

type Panned = { t: number; up: number; steps: { t: number; asked: number; went: number }[]; ink?: Written["ink"]; on?: Written["on"]; x?: number; penUp?: number };
type Grows = { step?: number[]; still?: number; gone?: "it glides" | "it rests" };
const pans = (down: number | "new rows", step: number, n: number, gap: number, stay: number, grows: Grows, after?: (h: Hand) => Promise<Partial<Panned>>): Leave => async (h): Promise<Panned> => {
	await both(h);
	if (down === "new rows") expect(await h.ask<number>("plain", 100), "premise: the rows of the smaller zoom are drawn, their headings without their look").toBeGreaterThan(100); else await h.wait(down);
	let y = 480 - Math.sign(step) * 200;
	await h.touch("touchStart", [finger(5, 300, y)]);
	const t = await h.ask<number>("follow", y);
	for (let i = 1; i <= n; i++) { y += step; await h.touch("touchMove", [finger(5, 300 + 2 * i, y)]); if (grows.step?.includes(i)) await look(h); await h.wait(gap); }
	if (grows.still !== undefined) await look(h, grows.still);
	await h.wait(stay - (grows.still ?? 0));
	await h.touch("touchEnd", []);
	const up = await h.ask<number>("now");
	if (grows.gone === "it glides") await h.ask("glide", step / gap);
	if (grows.gone) await h.ask("lookAs", grows.gone);
	const more = await after?.(h);
	await h.wait(700);
	return { t, up, ...more, steps: await h.ask("steps") };
};
const PANS: [string, Way, Leave, when: "down" | "gone" | "gone and the page gliding"][] = [
	["pans up as they grow", { known: true }, pans(100, -8, 50, 12, 100, { step: [10] }), "down"],
	["pans down as they grow", { known: true }, pans(100, 8, 50, 12, 100, { step: [10] }), "down"],
	["pans up as they grow, the editor's loop used up", { known: true, busy: true }, pans(100, -8, 50, 12, 100, { step: [10] }), "down"],
	["pans down as they grow, the rows above never drawn before", {}, pans(100, 8, 50, 12, 100, { step: [10] }), "down"],
	["pans up as they grow, Infinite canvas off", { known: true, busy: true, canvas: false }, pans(100, -8, 50, 12, 100, { step: [10] }), "down"],
	["pans down as they grow, Infinite canvas off", { known: true, canvas: false }, pans(100, 8, 50, 12, 100, { step: [10] }), "down"],
	["pans up as they grow, in a note with its hidden first lines and a box over the text", { known: true, busy: true, top: true }, pans(100, -8, 50, 12, 100, { step: [10] }), "down"],
	["pans up, and they get their look in three parts", { parts: 3, known: true, busy: true }, pans(100, -6, 70, 12, 100, { step: [3, 15, 40] }), "down"],
	["pans up and rests, and they grow under it", { known: true, busy: true }, pans(100, -12, 10, 12, 900, { still: 350 }), "down"],
	["lies still from half a second after the lift", { known: true, busy: true }, pans(500, 0, 0, 0, 700, { still: 350 }), "down"],
	["pans quickly and is gone, the page still glides", { known: true, busy: true }, pans(60, -24, 6, 12, 0, { gone: "it glides" }), "gone and the page gliding"],
	["pans quickly and is gone, the page is at rest again", { known: true, busy: true }, pans(60, -24, 6, 12, 0, { gone: "it rests" }), "gone"],
	["pans quickly and is gone, the page is at rest again, Infinite canvas off", { known: true, busy: true, canvas: false }, pans(60, -24, 6, 12, 0, { gone: "it rests" }), "gone"],
];
it.each(PANS)("from 27 percent to 10, one finger %s: the page stands where the finger has put it in every painted frame", async (name, way, act, when) => {
	const s = await zoomOut(`one finger ${name}`, way, act), d = s.did as Panned, say = `down at ${d.t} ms, gone at ${d.up}; ${told(s)}`;
	const beside = Math.max(...s.frames.filter(f => f.t > d.t).map(f => Math.abs(f.off ?? 1e6))), asked = d.steps.reduce((a, p) => a + p.asked, 0), went = d.steps.reduce((a, p) => a + p.went, 0);
	console.log(`PANNED ${name}: beside ${beside}, steps ${d.steps.length}, asked ${r1(asked)}, went ${r1(went)}, ${ours(s, d.t).length} scrolls of the overlay's own`);
	expect(s.grown.some(g => g.headings > 100 && g.t > d.t && (when === "down" ? g.t < d.up : g.t > d.up && (when === "gone" || g.t < d.steps.at(-1)!.t))), `premise: the headings grew with the finger ${when}: ${say}`).toBe(true);
	expect(beside, `the furthest the row stands off the finger's way in a painted frame, px of the screen: ${say}`).toBeLessThanOrEqual(2);
	expect(Math.abs(went - asked), `px of the screen the page went less or more than the finger and its glide: ${say}`).toBeLessThanOrEqual(2);
}, 60_000);

it.each([true, false])("a glide goes as far as ever though the headings above grow in it, Infinite canvas on: %s", async (canvas) => {
	const far = async (inIt: boolean) => {
		const s = await zoomOut(`a glide, the headings ${inIt ? "in it" : "after it"}`, { known: true, busy: true, canvas }, async h => {
			await both(h); await h.wait(100);
			await h.touch("touchStart", [finger(5, 300, 600)]); const t = await h.ask<number>("follow", 600); await h.touch("touchEnd", []);
			const up = await h.ask<number>("glide", -1.5);
			if (inIt) await look(h, 130);
			await h.wait(inIt ? 1370 : 1500);
			const steps = await h.ask("steps");
			if (!inIt) await look(h, 900);
			return { t, up, steps };
		}), d = s.did as Panned;
		expect(s.grown.some(g => g.t > d.up && g.t < d.steps.at(-1)!.t), `premise: they grew while it glided: ${told(s)}`).toBe(inIt);
		return d.steps.reduce((a, p) => a + p.went, 0);
	};
	const grown = await far(true), still = await far(false);
	console.log(`GLIDE canvas ${canvas}: ${r1(grown)} px with the headings growing in it, ${r1(still)} without`);
	expect(Math.abs(still), "premise: it glides").toBeGreaterThan(200);
	expect(Math.abs(grown - still), `px of the screen between a glide with the headings growing in it, ${r1(grown)}, and one without, ${r1(still)}`).toBeLessThanOrEqual(2);
}, 90_000);

it.each([["and the headings grow under the pen", {}, 380], ["and they have grown before the pen", { step: [5] }, 0]] as [string, Grows, number][])("one finger pans right after the zoom and a pen comes down, %s: the line is on its row, and the page moves once at most", async (name, before, under) => {
	const s = await zoomOut(`a finger, then a pen, ${name}`, { known: true, busy: true }, pans(60, -10, 10, 12, 200, before, async h => { const { on, x, up, ink } = await writes(100, 600, false, under)({ ...h, touch: async () => undefined }, []) as Written; return { on, x, penUp: up, ink }; }));
	const d = s.did as Panned, on = d.on!, ink = d.ink!, say = `begun on row ${on.n}, ${on.under} px under its top; in the file on row ${ink.line}, on the screen ${ink.under} px under that top; ${told(s)}`;
	const moves = s.frames.filter((f, i, a) => i > 0 && f.t > d.t && Math.abs((f.off ?? 1e6) - (a[i - 1]!.off ?? 1e6)) > 1).length;
	console.log(`FINGER AND PEN ${name}: ${moves} moves, ${say.slice(0, 150)}`);
	expect(s.grown.some(g => g.headings > 200 && (under ? g.t > on.t && g.t < d.penUp! : g.t > d.t && g.t < on.t)), `premise: when they grew: ${say}`).toBe(true);
	expect(moves, `times the page moved by itself: ${say}`).toBeLessThanOrEqual(under ? 1 : 0);
	expect(Math.abs(ink.across - (d.x! - ink.edge)), `px of the screen across from where the pen was in the text: ${say}`).toBeLessThanOrEqual(1);
	expect(Math.abs((ink.under ?? 1e6) - on.under), `px of the screen from its row: ${say}`).toBeLessThanOrEqual(1);
	expect(Math.abs((ink.line ?? 1e6) - on.n), `rows between its own and the one in the file: ${say}`).toBeLessThanOrEqual(1);
}, 60_000);

it.each([["before that is painted", "before", 0], ["as soon as that is painted", "after", 0], ["before that is painted, 80 px over the finger's row", "before", -80], ["as soon as that is painted, 80 px over the finger's row", "after", -80]] as const)("one finger has panned right after the zoom, the headings grow, and a pen comes down %s: its line is on the row it was put on", async (name, when, from) => {
	const y = 580 + from, s = await zoomOut(`a finger, then a pen ${name}`, { known: true, busy: true }, pans(60, -10, 10, 12, 100, {}, async h => { await h.wait(600); const on = await h.ask<Written["on"] & { page: number }>("penAsTheyGrow", when, y); await h.wait(100); return { on, ink: await h.ask("written", on.n) }; }));
	const d = s.did as Panned, on = d.on as Written["on"] & { page: number; x: number }, ink = d.ink!, say = `the glass shows row ${on.n} there, ${on.under} px under its top, the page has row ${on.page}; in the file on row ${ink.line}, on the screen ${ink.under} px under that top; the pen ${r1(on.x - ink.edge)} px right of where the text begins, its line ${ink.across}; pen at ${on.t} ms; ${told(s)}`;
	console.log(`BY THE PICTURE ${name}: ${say.slice(0, 190)}`);
	const grew = s.grown.find(g => g.headings > 200 && g.t > d.up && g.t <= on.t)?.t ?? -1;
	expect([grew > 0, s.frames.filter(f => f.t > grew && f.t <= on.t).length], `premise: they grew right before the pen, no picture between the two but the one it comes after, and the finger was gone: ${say}`).toEqual([true, when === "before" ? 0 : 1]);
	expect(Math.abs(ink.across - (on.x - ink.edge)), `px of the screen across from where the pen was in the text: ${say}`).toBeLessThanOrEqual(1);
	expect(Math.abs((ink.under ?? 1e6) - on.under), `px of the screen from its row: ${say}`).toBeLessThanOrEqual(1);
	expect(Math.abs((ink.line ?? 1e6) - on.n), `rows between its own and the one in the file: ${say}`).toBeLessThanOrEqual(1);
}, 60_000);

it("somebody else scrolls between two steps of the finger: it goes on from there, and the row it has then stays with it", async () => {
	const s = await zoomOut("a finger, and somebody else's scroll", { known: true, busy: true }, async h => {
		await both(h); await h.wait(100);
		let y = 680;
		const on = async (n: number) => { for (let i = 1; i <= n; i++) { y -= 6; await h.touch("touchMove", [finger(5, 300, y)]); await h.wait(12); } };
		await h.touch("touchStart", [finger(5, 300, y)]); await h.ask("follow", y);
		await on(10); const there = await h.ask<number>("straight", 300); await on(10); await look(h); await on(40);
		await h.touch("touchEnd", []); await h.wait(700);
		return there;
	});
	const there = s.did as number, i = s.writes.findIndex(w => w.who.startsWith("straight")), next = s.writes.slice(i + 1).find(w => w.who.includes("carryScrollBy")), after = s.frames.filter(f => f.t > there + 60).map(f => f.off ?? 1e6);
	console.log(`SOMEBODY ELSE: his ${JSON.stringify(s.writes[i])}, the next step ${JSON.stringify(next)}, the row then between ${Math.min(...after)} and ${Math.max(...after)}`);
	expect(s.grown.some(g => g.headings > 100 && g.t > there + 60), `premise: the headings grew after it: ${told(s)}`).toBe(true);
	expect(next?.from, "px of the note: the next step begins where the other scroll ended").toBe(s.writes[i]!.to);
	expect(Math.max(...after) - Math.min(...after), `px of the screen the row goes against the finger from then on: ${told(s)}`).toBeLessThanOrEqual(2);
}, 60_000);

it.each([["the page's top, pulled down", 12, 8, true], ["the page's top, pulled down", 12, 8, false], ["the page's foot, pushed up", 2990, -8, true], ["the page's foot, pushed up", 2990, -8, false]] as const)("%s from row %d by %d px a step as the headings grow, Infinite canvas on: %s", async (name, row, step, canvas) => {
	const s = await zoomOut(`${name}, canvas ${canvas}`, { row, canvas, high: step > 0 }, pans("new rows", step, 50, 12, 100, { step: [10] }, async h => { const up = await h.ask("ends"); await h.wait(700); return { ends: [up, await h.ask("ends")] } as object; })), d = s.did as Panned & { ends: Record<"top" | "foot", number | null>[] };
	console.log(`ENDS ${name}, canvas ${canvas}: ${JSON.stringify(d.ends)}, went ${r1(d.steps.reduce((a, p) => a + p.went, 0))} of ${step * 50}, the overlay's own scrolls ${JSON.stringify(ours(s, d.t).map(w => [w.t, w.from, w.to]))}, grown ${JSON.stringify(s.grown)}, up at ${d.up}`);
	const end = step > 0 ? "top" as const : "foot" as const, [left, rests] = d.ends.map(e => e[end] ?? 1e6) as [number, number];
	expect(s.grown.some(g => g.headings > 100 && g.t > d.t && g.t < d.up), `premise: the headings grew with the finger down: ${told(s)}`).toBe(true);
	expect(Math.abs(rests - (canvas && end === "top" ? 0 : left)), `px of the screen the note's ${end} stands off its place at rest: ${JSON.stringify(d.ends)}`).toBeLessThanOrEqual(2);
}, 60_000);

it.each([true, false])("a pan more than three seconds after a zoom is the finger's own scrolls and the editor's, Infinite canvas on: %s", async (canvas) => {
	const s = await zoomOut("a pan long after", { known: true, canvas }, pans(3200, -8, 60, 12, 100, { step: [15] })), d = s.did as Panned;
	const own = s.writes.filter(w => w.t >= d.t && w.who.includes("carryScrollBy")), others = s.writes.filter(w => w.t >= d.t && !w.who.includes("carryScrollBy") && w.from !== w.to);
	console.log(`LONG AFTER canvas ${canvas}: ${JSON.stringify(own.map(w => [w.from, w.to]))} others ${JSON.stringify(others.map(w => [w.from, w.to, w.who]))}`);
	expect(s.grown.some(g => g.t > d.t && g.t < d.up), `premise: the headings grew with the finger down: ${told(s)}`).toBe(true);
	expect(own.map(w => r1(w.to - w.from)), "px of the note, each step of 8 px of the screen").toEqual(Array.from({ length: 60 }, () => 80));
	expect(others.filter(w => !w.who.startsWith("measure")), "scrolls that are neither the finger's nor the editor's").toEqual([]);
}, 60_000);

const GROWS: Way = { known: true, busy: true };
const DOES: [string, (h: Hand, last: Point[]) => Promise<number>, (s: Seen) => boolean, inIt?: true][] = [
	["the wheel turns", async h => { await both(h); await h.wait(150); const t = await h.ask<number>("now"); await h.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 300, y: 500, deltaX: 0, deltaY: 200 }); return t; }, s => s.frames.some(f => f.off === null || f.off < -5)],
	["a letter is typed", async h => { expect(await h.ask("focus"), "premise: the caret is in the note").toBe(true); await both(h); await h.wait(150); const t = await h.ask<number>("now"); await h.page.keyboard.press("x"); return t; }, s => s.scroll < 200],
	["the outline is clicked", async h => { await both(h); await h.wait(150); const t = await h.ask<number>("jump", JUMP); expect(await h.ask("shows", JUMP), "the line it goes to stands in the pane").toBe(true); return t; }, () => true],
	["somebody writes the scroll himself in the task of a change", async h => { await both(h); await h.wait(150); return h.ask<number>("straight", 2500); }, s => s.scroll === s.writes.find(w => w.who.startsWith("straight"))?.to],
	["another tab is shown and this one again", async h => { await both(h); await h.wait(150); const t = await h.ask<number>("now"), was = await h.ask<number>("hide", true); await look(h, 450); await h.wait(150); expect(await h.ask<number>("hide", false), "the scroll as the note shows again").toBeCloseTo(was, 0); return t; }, () => true, true],
];
it.each(DOES)("from 27 percent to 10, %s before the headings above get their look: that stands, and the overlay moves the page no more", async (name, act, stands, inIt) => {
	const s = await zoomOut(name, GROWS, async (h, last) => { const t = await act(h, last); if (!inIt) await look(h, 400); return t; }), t = s.did as number;
	expect(s.grown.some(g => g.t > t && g.t < 2900), `premise: it came before the headings grew, and they grew in the three seconds in which the row is put back: ${t} ms, ${told(s)}`).toBe(true);
	expect(ours(s, t + 20), `the overlay's own scrolls after it, at ${t} ms: ${told(s)}`).toEqual([]);
	expect(stands(s), `what was asked for stands: ${told(s)}`).toBe(true);
}, 60_000);

it("from 27 percent to 10, the pen writes and the headings above get their look under it: the words stay where they were on the screen, and the overlay moves the page for that alone", async () => {
	const s = await zoomOut("the pen writes", GROWS, async h => {
		await both(h); await h.wait(150);
		const t = await h.ask<number>("now"), pen = (type: string, x: number, y: number) => h.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "pen", force: 0.5 } as any);
		await pen("mousePressed", 300, 500);
		for (let i = 1; i <= 30; i++) { await pen("mouseMoved", 300 + 2 * i, 500); if (i === 15) await look(h); await h.wait(20); }
		const up = await h.ask<number>("now");
		await pen("mouseReleased", 360, 500);
		return { t, up };
	}), { t, up } = s.did as { t: number; up: number };
	expect(s.grown.some(g => g.headings > 200 && g.t > t && g.t < up), `premise: the headings grew under the pen: ${t} to ${up} ms, ${told(s)}`).toBe(true);
	expect(Math.max(...s.frames.filter(f => f.t >= t).map(f => Math.abs(f.off ?? 1e6))), `the furthest the words went in a painted frame, px of the screen: ${told(s)}`).toBeLessThanOrEqual(2);
	expect(ours(s, t + 20).filter(w => !w.who.includes("rowStays")), `the overlay's own scrolls for anything else, from ${t} ms: ${told(s)}`).toEqual([]);
	expect(s.strokes, "the line is there").toBe(1);
}, 60_000);

const LETS_GO: [string, (h: Hand) => Promise<number>][] = [
	["the pane is made narrower", h => h.ask("size", -200)],
	["the pane is made wider", h => h.ask("size", 60)],
	["Infinite canvas is switched off", h => h.ask("canvas", false)],
	...([0, 1] as const).map((i): [string, (h: Hand) => Promise<number>] => [DOES[i]![0], h => DOES[i]![1]({ ...h, touch: async () => undefined, wait: async () => undefined }, [])]),
];
const putBack = (s: Seen, t: number) => s.writes.filter(w => w.t > t && w.who.startsWith("setViewportScroll < look") && w.from !== w.to);
const PAN_THEN: Way = { known: true, busy: true };
it.each(LETS_GO)("one finger has panned right after the zoom, and %s before the headings above grow: the row it had is held no longer", async (name, act) => {
	const s = await zoomOut(`a pan, then ${name}`, PAN_THEN, pans(60, -10, 10, 12, 100, {}, async h => { const t0 = await act(h); await look(h, 500); return { t0 } as object; })), d = s.did as Panned & { t0: number };
	const back = putBack(s, d.t0);
	console.log(`LETS GO ${name}: at ${d.t0}, grown ${JSON.stringify(s.grown.map(g => [g.t, g.headings]))}, put back ${JSON.stringify(back)}`);
	expect(d.steps.length, "premise: the finger panned").toBeGreaterThan(5);
	expect(s.grown.some(g => g.t > d.t0 && g.t < 2900 && g.headings > 100), `premise: the headings grew after it, and in the three seconds in which a row is put back: ${told(s)}`).toBe(true);
	expect(back, `scrolls that put the finger's row back after it: ${told(s)}`).toEqual([]);
}, 60_000);

it("one finger has panned right after the zoom, another tab is shown, and this one again before the headings above grow: the page still stands where the finger left it", async () => {
	const s = await zoomOut("a pan, then another tab", PAN_THEN, pans(60, -10, 10, 12, 100, {}, async h => {
		const was = await h.ask<number>("hide", true);
		await h.wait(500);
		const t0 = await h.ask<number>("now");
		expect(await h.ask<number>("hide", false), "the scroll as the note shows again").toBeCloseTo(was, 0);
		await look(h, 500);
		return { t0 } as object;
	})), d = s.did as Panned & { t0: number }, back = s.frames.slice(s.frames.map(f => f.off).lastIndexOf(null) + 1), beside = Math.max(...back.map(f => Math.abs(f.off!)));
	console.log(`ANOTHER TAB: back at ${d.t0}, beside ${beside} in ${back.length} frames, grown ${JSON.stringify(s.grown.map(g => [g.t, g.headings]))}`);
	expect(back.length, `premise: painted frames with the row in them since the note is back: ${told(s)}`).toBeGreaterThan(20);
	expect(s.grown.some(g => g.t > d.t0 && g.headings > 100), `premise: the headings grew after it: ${told(s)}`).toBe(true);
	expect(beside, `the furthest the row stands off its place then, px of the screen: ${told(s)}`).toBeLessThanOrEqual(2);
}, 60_000);

it.each([
	["100 percent is pressed", -40, async (h: Hand) => { await h.ask("hundred"); }],
	["the wheel zooms", -10, async (h: Hand) => { await h.page.mouse.move(300, 480); await h.page.keyboard.down("Control"); for (let i = 0; i < 3; i++) { await h.page.mouse.wheel(0, -100); await h.wait(30); } await h.page.keyboard.up("Control"); }],
] as const)("one finger has panned right after the zoom, and %s before the headings above grow: the page rests where the new zoom has put it", async (name, step, act) => {
	const s = await zoomOut(`a pan, then ${name}`, PAN_THEN, pans(60, step, 10, 12, 100, {}, async h => { const was = await h.ask<number>("zoom"); await act(h); await h.wait(500); const k = [was, await h.ask("zoom")], t0 = await h.ask<number>("mark"); await look(h, 250); return { k, t0 } as object; }), true), d = s.did as Panned & { t0: number; k: number[] };
	const after = s.frames.filter(f => f.t > d.t0 + 20), beside = Math.max(...after.map(f => Math.abs(f.off ?? 1e6))), back = putBack(s, d.up);
	console.log(`NEW ZOOM ${name}: ${JSON.stringify(d.k)}, marked at ${d.t0}, beside ${beside}, put back ${JSON.stringify(back)}, grown ${JSON.stringify(s.grown.map(g => [g.t, g.headings]))}`);
	expect(d.k[1]! / d.k[0]!, "premise: it zoomed in").toBeGreaterThan(1.2);
	expect(s.grown.some(g => g.t > d.t0 && g.t < d.t0 + 2000 && g.headings > 0), `premise: headings grew after it, and in the three seconds after the new zoom: ${told(s)}`).toBe(true);
	expect(back, `scrolls that put the finger's row back after it: ${told(s)}`).toEqual([]);
	if (step === -10) expect(beside, `the furthest the row in the middle stands off its place then, px of the screen: ${told(s)}`).toBeLessThanOrEqual(2);
}, 60_000);
