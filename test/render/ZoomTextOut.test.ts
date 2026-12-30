import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Mount } from "./regularNoteRoomPage";
import type { Look, Saved, Way } from "./zoomTextOutPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const OBSIDIANS: [string, string][] = [
	["if (!this.inView && !this.scrollTarget && !inWindow(view.dom))", "if (!this.inView)"],
	["let { scrollAnchorPos, scrollAnchorHeight } = this.viewState;", "let { scrollAnchorPos, scrollAnchorHeight, scaleY: anchorScale } = this.viewState;"],
	["scrollAnchorHeight = block.top;\n                    }", "scrollAnchorHeight = block.top;\n                    }\n                    anchorScale = this.scaleY;"],
	["let diff = newAnchorHeight - scrollAnchorHeight;", "let diff = newAnchorHeight - scrollAnchorHeight * this.scaleY / anchorScale;"],
	["sDOM.scrollTop = scrollTop / this.scaleY;", "sDOM.scrollTop += diff / this.scaleY; scrollTop = sDOM.scrollTop * this.scaleY;"],
];
let script = "", browser: Browser;
beforeAll(async () => {
	const asObsidian = { name: "the editor as Obsidian has it", setup: (b: any) => b.onLoad({ filter: /@codemirror[\\/]view[\\/]dist[\\/]index\.js$/ }, (a: any) => {
		let s = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
		for (const [from, to] of OBSIDIANS) {
			if (s.split(from).length !== 2) throw new Error(`not once in the editor: ${from}`);
			s = s.replace(from, () => to);
		}
		return { contents: s, loader: "js", resolveDir: a.path.replace(/[\\/][^\\/]+$/, "") };
	}) };
	script = (await build({ entryPoints: [here("./zoomTextOutPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") }, plugins: [asObsidian] })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Ask = <T = any>(m: string, ...a: unknown[]) => Promise<T>;
type Beside = { line: number; ink: string; underLine: number; underInk: number };
type Side = "left" | "above" | "below";
const PANE = 720, WAYS: Way[] = ["two fingers", "the zoom bar", "Ctrl and the wheel"];
const LONG: Mount = { lines: 60, inkTo: 6400, paneH: PANE, wide: 6000, wrap: true, canvas: true }, SHORT: Mount = { lines: 12, inkTo: 6400, paneH: PANE, wide: 3000, canvas: true };

async function note(m: Mount, body: (ask: Ask, page: Page) => Promise<void>, ink: [number, number][] = [], over = 0): Promise<void> {
	const page = await browser.newPage({ viewport: { width: 960, height: 960 }, hasTouch: true }), errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
	try {
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}" });
		await page.addScriptTag({ content: script });
		const ask: Ask = (m, ...a) => page.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<any>;
		await ask("mountWith", m, ink, over);
		await body(ask, page);
		expect(errors).toEqual([]);
	} finally { await page.close(); }
}
function off(a: Look, b: Look): { line: number; ink: number } {
	const y = 20 + PANE / 2, far = (l: Record<string, number>, m: Record<string, number>) => {
		const n = Object.keys(l).filter(n => n in m).sort((p, q) => Math.abs(l[p]! - y) - Math.abs(l[q]! - y))[0]!;
		return Math.round((m[n]! - (y + (l[n]! - y) * b.k / a.k)) * 10) / 10;
	};
	return { line: far(a.lines as any, b.lines as any), ink: far(a.ink, b.ink) };
}
const WHOLE = 1.5, LANDS = { line: expect.closeTo(0, -0.5), ink: expect.closeTo(0, -0.5) };

type Out = { m: Mount; zooms: number[]; put?: Side[]; px?: number; out: string; over?: number; guessed?: boolean; beside?: boolean; ways?: Way[] };
const OUT: [string, Out][] = [
	["left of the pane", { m: LONG, zooms: [0.42, 0.24, 0.7], put: ["left"], out: "left" }],
	["left of the pane, a zoom out", { m: LONG, zooms: [2.4, 1.2], put: ["left"], px: 900, out: "left" }],
	["left of the pane, taken there by the zoom itself", { m: LONG, zooms: [0.42, 0.24, 0.7], out: "left" }],
	["above the pane, a short text", { m: SHORT, zooms: [0.6, 1.2], put: ["above"], out: "above" }],
	["above the pane, a long text", { m: { ...LONG, lines: 150, wrap: false }, zooms: [0.5, 1.4], put: ["above"], out: "above" }],
	["above the pane, a zoom out", { m: { ...LONG, lines: 150, wrap: false }, zooms: [1.4, 0.5], put: ["above"], px: 900, out: "above" }],
	["above the pane, a long text of long lines", { m: LONG, zooms: [0.5, 1.4], put: ["above"], out: "above", guessed: true }],
	["above the pane, a short text, Infinite canvas off", { m: { ...SHORT, canvas: false }, zooms: [0.6, 1.2], put: ["above"], out: "above" }],
	["above the pane, a long text, Infinite canvas off", { m: { ...LONG, lines: 150, wrap: false, canvas: false }, zooms: [0.5, 1.4], put: ["above"], out: "above" }],
	["left of the pane, Infinite canvas off", { m: { ...LONG, canvas: false }, zooms: [0.42, 0.24, 0.7], put: ["left"], out: "left" }],
	["left of the pane, ink left of the text", { m: LONG, zooms: [0.42, 0.24, 0.7], put: ["left"], out: "left", beside: true }],
	["left of the pane, ink left of the text, Infinite canvas off", { m: { ...LONG, canvas: false }, zooms: [0.42, 0.24, 0.7], put: ["left"], out: "left", beside: true }],
	["in the pane, the control", { m: LONG, zooms: [0.42, 0.3, 0.5], out: "in" }],
	["below the pane", { m: { ...SHORT, above: 100 }, zooms: [0.5, 1.1], put: ["below"], out: "below", over: 1500, ways: ["the zoom bar"] }],
	["left of the pane and above it, taken there by the zoom itself", { m: SHORT, zooms: [0.27, 1.2], out: "left and above" }],
	["left of the pane and below it", { m: { ...SHORT, above: 100 }, zooms: [0.5, 1.1], put: ["left", "below"], out: "left and below", over: 1500, ways: ["the zoom bar"] }],
];
const SHORTS = Array.from({ length: 440 }, (_, i): [number, number] => [600 + (i % 11) * 500, 20 + Math.floor(i / 11) * 160]);
const OVER = Array.from({ length: 210 }, (_, i): [number, number] => [100 + (i % 6) * 500, -40 - Math.floor(i / 6) * 40]);
const BESIDE = Array.from({ length: 40 }, (_, i): [number, number] => [-460, 60 + i * 160]);
const open = (c: Out, body: (ask: Ask, page: Page) => Promise<void>) => note(c.m, body, [...SHORTS, ...(c.over ? OVER : []), ...(c.beside ? BESIDE : [])], c.over);
async function goOut(ask: Ask, c: Out): Promise<Look> {
	for (const k of c.zooms.slice(0, -1)) await ask("zoom", k, "the zoom bar");
	for (const s of c.put ?? []) await ask("putOut", s, c.px);
	const now = await ask<Look>("look");
	expect(now.out, "premise: where the text is before").toBe(c.put?.join(" and ") ?? "in");
	return now;
}

function landed(name: string, way: Way, c: Out, a: Look, b: Look): void {
	expect(b.out, "premise: the text is out").toBe(c.out);
	console.log(`OUT ${name}, ${way}: ${JSON.stringify(off(a, b))} heights ${a.heights} ${b.heights}`);
	expect.soft(off(a, b)).toEqual(c.guessed ? { ...LANDS, line: expect.anything() } : LANDS);
	expect.soft(b.heights, "the editor's heights are this zoom's").toBeCloseTo(1, 2);
}
async function back(name: string, way: Way, c: Out, ask: Ask): Promise<void> {
	if (c.out !== "in") for (const s of c.out.split(" and ").reverse()) { const by = await ask<number>("putIn", s); console.log(`OUT ${name}, ${way} back ${s}: ${by}`); if (!c.guessed) expect.soft(by, "the way back").toBeLessThan(WHOLE); }
	const top = await ask<[number, number]>("toTop"); console.log(`OUT ${name}, ${way} top: ${top}`);
	expect.soft(top, "the page put to its top").toEqual([0, expect.closeTo(0, 0)]);
}

describe.each(OUT)("the text %s", (name, c) => {
	const main = c.ways?.[0] ?? "two fingers";
	it("a zoom leaves the page where it was, the pen writes on the line beside it, the lasso leaves ink where it lets go, nothing jumps when the text comes back, and the note opened again shows the same", async () => {
		await open(c, async ask => {
			await ask("bring", c.m.lines, 100); await ask("under", c.m.lines); await ask("toTop"); await ask("rest", 40);
			const a = await goOut(ask, c), b = await ask<Look>("zoom", c.zooms.at(-1), main);
			landed(name, main, c, a, b);
			const one = await ask<string>("write"), two = await ask<string>("write", 0, 120);
			const s1 = await ask<Saved>("saved", one), s2 = await ask<Saved>("saved", two);
			console.log(`PEN ${name}: ${JSON.stringify([s1, s2])}`);
			expect.soft([s1.line, s2.line], "the line it is saved on").toEqual([s1.painted, s2.painted]);
			expect.soft([s1.top, s2.top], "that line's top").toEqual([expect.closeTo(s1.paintedTop, 0), expect.closeTo(s2.paintedTop, 0)]);
			const old = await ask<string>("old"), had = await ask<Saved>("saved", old), held = await ask("lasso", old, 90), s3 = await ask<Saved>("saved", old), high = await ask<number>("high");
			console.log(`LASSO ${name}: a line before it ${had.line}; ${JSON.stringify(held)} ${JSON.stringify(s3)}; the text ${high} px high`);
			const lies = (s: Saved, end: number) => s.y >= end ? [null, null] : [s.painted, expect.closeTo(s.paintedTop, 0)];
			expect.soft([held.took, s3.line, s3.top], "old ink let go").toEqual([1, ...lies(s3, high)]);
			expect.soft(held.off, "let go here").toBeCloseTo(0, 0);
			expect.soft(held.ink, "painted there").toBeGreaterThan(20);
			const ids = [one, two, old], now: Beside[] = [], anew: Beside[] = [];
			for (const id of ids) now.push(await ask("beside", id));
			await back(name, main, c, ask);
			await ask("openAgain"); await ask("rest", 60); await ask("bar", 1); await ask("toTop");
			for (const [i, id] of ids.entries()) anew.push(await ask("beside", id, now[i]));
			const s4 = await ask<Saved>("saved", old);
			expect.soft([s4.line, s4.top], "that ink, opened again").toEqual(lies(s4, await ask<number>("high")));
			console.log(`ANEW ${name}: ${JSON.stringify(now)} ${JSON.stringify(anew)}`);
			if (c.guessed) for (const l of [now, anew]) { l.pop(); for (const b of l) b.underInk = 0; }
			expect.soft(anew, "opened again").toEqual(now.map(b => ({ ...b, underLine: expect.closeTo(b.underLine, -0.3), underInk: expect.closeTo(b.underInk, -0.3) })));
		});
	}, 120_000);
});

describe.each(OUT.filter(([n]) => ["left of the pane", "above the pane, a short text, Infinite canvas off", "in the pane, the control"].includes(n)))("the text %s", (name, c) => {
	it.each(WAYS.slice(1))("a zoom by %s: the page stays, and nothing jumps when the text comes back", async way => {
		await open(c, async ask => { const a = await goOut(ask, c); landed(name, way, c, a, await ask<Look>("zoom", c.zooms.at(-1), way)); await back(name, way, c, ask); });
	}, 120_000);
});

const row = (name: string): Out => OUT.find(([n]) => n === name)![1];
const LEFT = row("left of the pane");
const TOPS = (a: Record<string, [number, number] | null>, b: Record<string, [number, number] | null>, waits = false) => Object.keys(a).filter(id => id in b && !(waits && !a[id]) && (a[id]?.[0] !== b[id]?.[0] || Math.abs((a[id]?.[1] ?? 0) - (b[id]?.[1] ?? 0)) > 1)).map(id => [id, a[id], b[id]]);

describe("the text left of the pane after a zoom, and the text changes", () => {
	const NEAR: Mount = { ...LONG, wrap: false }, FAR: Mount = { ...NEAR, lines: 240, inkTo: 9600 };
	const LOW = 4, UNDER = 151;
	const PASSED = Array.from({ length: 11 }, (_, i) => `put-${99 + i}`), LAST = [NEAR.lines + 1, expect.closeTo(1440, 0)];
	const CHANGES: [string, Mount, (ask: Ask) => Promise<unknown>, ((ask: Ask) => Promise<unknown>)?, ("low" | "passed")?][] = [
		["a line is typed above", NEAR, ask => ask("typeAbove", 5), undefined, "passed"],
		["a line comes in from outside, far off", FAR, ask => ask("fromOutside", 150), undefined, "low"],
		["a change made far off is undone", FAR, ask => ask("undo"), async ask => { await ask("canUndo"); await ask("fromOutside", 150); }],
	];
	it.each(CHANGES)("%s: old ink stands, and keeps its lines and tops, as with the text in the pane", async (what, m, change, before, limit) => {
		const run = async (put: boolean) => {
			let ties: any, soon: any, anew: any, places: any, read: any, went: any, k = 0, high = 0;
			await open({ ...LEFT, m }, async ask => {
				for (let n = 1; n <= m.lines; n += 50) { await ask("bring", n, 100); await ask("rest", 40); }
				await ask("toTop"); await ask("write", 0, 40); await ask("rest", 60);
				await before?.(ask);
				if (put) await goOut(ask, { ...LEFT, m }); else for (const z of LEFT.zooms.slice(0, -1)) await ask("zoom", z, "the zoom bar");
				k = (await ask<Look>("zoom", 0.7, put ? "two fingers" : "the zoom bar")).heights;
				if (!put) await ask("toTop");
				const was = await ask<Record<string, number>>("stood");
				await change(ask); await ask("write"); await ask("rest", 60);
				ties = await ask("ties");
				const now = await ask<Record<string, number>>("stood");
				k = (await ask<Look>("look")).heights;
				went = Object.fromEntries(Object.keys(was).map(id => [id, now[id]! - was[id]!]));
				await ask("openAgain"); await ask("rest", 60); await ask("bar", 1); await ask("toTop");
				places = await ask("stood"); await ask("write"); await ask("rest", 60); soon = await ask("ties");
				for (let n = 1; n <= m.lines + 1; n += 20) { await ask("bring", n, 100); await ask("rest", 40); }
				await ask("toTop"); await ask("write"); await ask("rest", 60); anew = await ask("ties"); read = await ask("stood"); high = await ask("high");
			});
			return { ties, soon, anew, places, read, went, k, high };
		};
		const out = await run(true), inside = await run(false);
		for (const l of [out.ties, out.soon, out.anew, out.places, out.went, inside.soon, inside.anew, inside.places]) for (const id of Object.keys(l)) if (id.startsWith("stroke-")) delete l[id];
		const other = TOPS(out.ties, inside.ties, true), without = Object.values(out.ties).filter(t => !t).length, moved = Object.keys(out.went).filter(id => Math.abs(out.went[id] - inside.went[id]) > 1), soon = TOPS(out.soon, inside.soon), anew = TOPS(out.anew, inside.anew), bare = [out, inside].map(r => Object.keys(r.anew).filter(id => !r.anew[id] && r.places[id] < r.high)), elsewhere = Object.keys(out.places).filter(id => Math.abs(out.places[id] - inside.places[id]) > 1).map(id => [id, out.places[id], inside.places[id]]);
		const wrong = [out, inside].map(r => Object.keys(r.soon).filter(id => r.soon[id] && r.soon[id][0] !== r.anew[id]?.[0]).map(id => [id, r.soon[id], r.anew[id]])), left = [out, inside].map(r => Object.keys(r.places).filter(id => !(Math.abs(r.read[id] - r.places[id]) <= 0.05)).map(id => [id, r.places[id], r.read[id]]));
		console.log(`OLD ${what}: ${moved.length} moved otherwise ${JSON.stringify(moved.slice(0, 3).map(id => [id, out.went[id], inside.went[id]]))}; ${other.length} of ${Object.keys(out.ties).length} other ties ${JSON.stringify(other.slice(0, 3))}, ${without} without a line; opened again ${soon.length} other ties ${JSON.stringify(soon.slice(0, 3))}, every line read ${anew.length}, and ${bare[0]!.length} and ${bare[1]!.length} beside the text without a line, ${JSON.stringify([wrong, left].map(l => l.map(s => [s.length, s.slice(0, 3)])))} with another line before and at another place, ${elsewhere.length} of ${Object.keys(out.places).length} elsewhere ${JSON.stringify(elsewhere.slice(0, 3))}; heights ${out.k} ${inside.k}`);
		const named = (id: string) => { const by = out.went[id] - inside.went[id]; return limit === "low" && by > 0 && by <= LOW && out.ties[id]?.[0] > UNDER; };
		expect.soft(moved.filter(id => !named(id)), "ink that went elsewhere than with the text in the pane").toEqual([]);
		expect.soft(other, "ties other than with the text in the pane").toEqual([]);
		expect.soft(soon.filter(([, a, b]) => a && b), "opened again, another line or top than with the text in the pane").toEqual([]);
		expect.soft(wrong, "just opened again, a line other than the one every line read gives, the text out and in").toEqual([[], []]);
		expect.soft(left, "just opened again, ink at another place than once every line was read, the text out and in").toEqual([[], []]);
		expect.soft([anew, ...bare], "opened again and every line read: other ties than with the text in the pane, and ink beside the text without a line, the text out and in").toEqual([[], [], []]);
		if (limit === "passed") for (const [side, r] of [["out of", out], ["in", inside]] as const) {
			console.log(`PASSED the text ${side} the pane, as the line was typed, opened again, every line read, px moved: ${JSON.stringify(PASSED.map(id => [id, r.ties[id], r.soon[id], r.anew[id], r.went[id]]))}`);
			expect.soft(PASSED.filter(id => !(Math.abs(r.went[id]) <= 1)), `the text ${side} the pane: ink the text's end went past that moved as the line was typed`).toEqual([]);
			const early = PASSED.flatMap(id => [r.ties[id], r.soon[id]]).filter(tie => tie !== null);
			expect.soft(early, `the text ${side} the pane, as the line was typed and just opened again: the last line or none for ink the text's end went past`).toEqual(early.map(() => LAST));
			expect.soft(PASSED.map(id => [id, r.anew[id]]), `the text ${side} the pane, every line read: the last line for ink the text's end went past`).toEqual(PASSED.map(id => [id, LAST]));
		}
		expect.soft(elsewhere, "opened again, ink elsewhere than with the text in the pane").toEqual([]);
	}, 240_000);
	it("a line comes in from outside, far off: the ink under it is a little low, and right once its lines were scrolled through", async () => {
		await open({ ...LEFT, m: FAR }, async ask => {
			for (let n = 1; n <= FAR.lines; n += 50) { await ask("bring", n, 100); await ask("rest", 40); }
			await ask("toTop"); await ask("write", 0, 40); await ask("rest", 60);
			await goOut(ask, { ...LEFT, m: FAR }); await ask("zoom", 0.7, "two fingers");
			const was = await ask<Record<string, number>>("stood"), off = async (over: number) => { const now = await ask<Record<string, number>>("stood"); return Object.keys(was).map(id => [id, Math.round((now[id]! - was[id]!) * 100) / 100] as const).filter(([, by]) => !(Math.abs(by) <= over)); };
			await ask("fromOutside", 150); await ask("rest", 60);
			const low = await off(1), px = low.map(([, by]) => by);
			await ask("putIn", "left");
			for (let n = 1; n <= FAR.lines; n += 25) { await ask("bring", n, 100); await ask("rest", 10); }
			const read = await off(0.5);
			console.log(`LOW ${low.length} of ${Object.keys(was).length}, ${Math.min(...px)} to ${Math.max(...px)} px; scrolled through ${read.length} ${JSON.stringify(read.slice(0, 3))}`);
			expect(low.length, "premise: the limit is there. Cured, this row and LOW go").toBeGreaterThan(0);
			expect.soft(low.filter(([, by]) => !(by > 0 && by <= LOW)), "low, and by no more than the limit").toEqual([]);
			expect.soft(read, "right again").toEqual([]);
		});
	}, 120_000);
});

describe("the moment the editor reads the text in the pane", () => {
	it.each(["left of the pane", "above the pane, a short text", "below the pane"].map(n => [n, row(n)] as const))("the text %s: once at a landing, whatever the way to zoom, and nobody sees the text anywhere else", async (name, c) => {
		await open(c, async ask => {
			await ask("caret", 6);
			await goOut(ask, c);
			const still = await ask("rest0"), k = c.zooms.at(-1)!, steps = [["two fingers", k], ["the zoom bar", k * 1.05], ["Ctrl and the wheel", k]].filter(([way]) => !c.ways || c.ways.includes(way as Way)) as [Way, number][];
			const walk = async (way: Way, to: number) => {
				await ask("watch"); await ask("watchPaint");
				const b = await ask<Look>("zoom", to, way), w = await ask("watched"), p = await ask("paintedToRest"), ours = w.writes.filter((x: any) => !/measure$/.test(x.by)).map((x: any) => x.to);
				expect(b.out).toBe(c.out);
				console.log(`CELL moment ${name}, ${way}: ${w.moments} moments, ${w.before} before a landing and ${JSON.stringify(w.landings)} in each, the wheel stood still ${w.stops} times, ${JSON.stringify(w.times)} ms, reads ${w.reads.length} ${[...new Set(w.reads)]}, scroll events ${w.events.length}, writes ${JSON.stringify(w.writes.slice(-4))}; painted ${JSON.stringify(p)}`);
				return { b, w, p, nobodys: w.events.filter(([, top, after]: number[]) => after && ![b.scroll[1], ...ours].some(to => Math.abs(top! - to) < 1.1)), left: await ask("rest0") };
			};
			for (const [way, to] of steps) {
				const from = await ask<Look>("look");
				let { b, w, p, nobodys, left } = await walk(way, to);
				for (let n = 1; w.ended && !w.ended.frame; n++) {
					const broken = Object.entries({ landings: w.landings.length - 1 <= w.stops, "how often": [w.before + 1, ...w.landings].every(n => n === 1), reads: w.reads.every((r: string) => r === c.out), "scroll events": !nobodys.length, touched: !w.touched.length, "left behind": JSON.stringify(left) === JSON.stringify(still) }).filter(([, right]) => !right).map(([what]) => what);
					console.log(`CELL moment ${name}, ${way}: NO FRAME CAME, walk ${n} of 3: the zoom ended ${w.ended.ms} ms after the last turn and the machine gave no frame in between. Wrong in it besides the picture: ${broken.join(", ") || "nothing"}`);
					expect(n, `${way}: premise: in one of three walks the machine gave the last turn a frame before its zoom ended`).toBeLessThan(3);
					await ask("zoom", from.k, "the zoom bar"); await ask("jump", ...from.scroll);
					const again = await ask<Look>("look"), line = Object.keys(from.lines).find(l => l in again.lines)!;
					expect([again.k, ...again.scroll, (again.lines as any)[line]], `${way}: premise: the next walk begins where the first did`).toEqual([expect.closeTo(from.k, 5), ...[...from.scroll, (from.lines as any)[line]].map(v => expect.closeTo(v, -0.5))]);
					({ b, w, p, nobodys, left } = await walk(way, to));
				}
				expect(w.landings.length, `${way}: premise: it landed`).toBeGreaterThan(0);
				expect.soft(w.landings.length - 1, `${way}: landings on the way, one at most for each time the wheel stood still`).toBeLessThanOrEqual(way === "Ctrl and the wheel" ? w.stops : 0);
				expect.soft([w.before, ...w.landings], `${way}: how often, before a landing and in each`).toEqual([0, ...w.landings.map(() => 1)]);
				expect.soft([...new Set(w.reads)], `${way}: where others read the text`).toEqual([c.out]);
				expect(p.still, `${way}: premise: painted frames from before the zoom began`).toBeGreaterThan(0);
				expect(p.frames, `${way}: premise: painted frames from the landing to rest`).toBeGreaterThan(20);
				if (way === "Ctrl and the wheel") expect.soft(p.lastLive / to, `${way}: the last picture before the landing, its zoom against the last turn's`).toBeCloseTo(1, 3);
				expect.soft(p.otherZoom, `${way}: painted frames after the landing at another zoom than the one it rests at`).toBe(0);
				expect.soft(Math.max(...p.most), `${way}: on a painted frame the page stood this far from the place of the landing, px`).toBeLessThan(1.1);
				expect.soft(nobodys, `${way}: scroll events at a place nobody asked for`).toEqual([]);
				expect.soft(w.touched).toEqual([]);
				expect.soft(left, `${way}: left behind`).toEqual(still);
			}
			for (const s of c.out.split(" and ").reverse()) await ask("putIn", s);
			await ask("rest", 20);
			const at = await ask<[number, number]>("caretOff"); console.log(`CELL caret ${name}: ${at}`);
			expect.soft(at, "the drawn caret").toEqual([expect.closeTo(0, -0.3), expect.closeTo(0, -0.3)]);
		});
	}, 120_000);

	it("with the text in the pane it is not done at all", async () => {
		await open({ ...LEFT, zooms: [1] }, async ask => {
			await ask("watch");
			for (const [way, to] of [["two fingers", 0.6], ["the zoom bar", 0.9], ["Ctrl and the wheel", 0.7]] as [Way, number][]) await ask("zoom", to, way);
			const w = await ask("watched"); console.log(`CELL in the pane: ${w.moments} moments, ${JSON.stringify(w.times)} ms`);
			expect(w.moments).toBe(0);
		});
	}, 120_000);

	it("a pen that comes down in the middle of a zoom: not while it is down, and its stroke is saved on the line beside it", async () => {
		await open(LEFT, async ask => {
			await goOut(ask, LEFT); await ask("watch");
			const { id, down, said } = await ask("penInZoom", 0.7), s = await ask<Saved>("saved", id), b = await ask<Look>("look");
			console.log(`CELL pen in a zoom: ${down} while down, ${JSON.stringify(s)} heights ${b.heights}`);
			expect.soft([down, said]).toEqual([0, false]);
			expect.soft([s.line, s.top]).toEqual([s.painted, expect.closeTo(s.paintedTop, 0)]);
			expect.soft(b.heights).toBeCloseTo(1, 2);
		});
	}, 120_000);

	it("the editor's measure breaks in it: everything is put back, the page stays, and the next zoom is right", async () => {
		await open(LEFT, async ask => {
			const a = await goOut(ask, LEFT), still = await ask("rest0");
			await ask("breakMeasure");
			const b = await ask<Look>("zoom", 0.7, "two fingers");
			expect.soft(await ask("rest0"), "left behind").toEqual(still);
			expect.soft(await ask("mendMeasure"), "premise: it broke").toBeGreaterThan(0);
			console.log(`CELL broken: ${JSON.stringify(off(a, b))} heights ${b.heights}`);
			expect.soft(off(a, b).ink, "the page stays").toBeCloseTo(0, -0.5);
			const c = await ask<Look>("zoom", 0.9, "two fingers");
			console.log(`CELL broken, then: ${JSON.stringify(off(b, c))} heights ${c.heights}`);
			expect.soft(c.heights).toBeCloseTo(1, 2);
		});
	}, 120_000);

	it("asked for inside the editor's own update, as when the note opens at the zoom it was left at: right after that, not in it", async () => {
		await open(LEFT, async ask => {
			await goOut(ask, LEFT); await ask("breakMeasure"); await ask("zoom", 0.7, "two fingers"); await ask("mendMeasure");
			expect((await ask<Look>("look")).heights, "premise: another zoom's heights").toBeGreaterThan(2);
			const r = await ask("askInUpdate"); console.log(`CELL in an update: ${JSON.stringify(r)}`);
			expect.soft(r.said).toBe(false);
			expect.soft(r.heights).toBeCloseTo(1, 2);
		});
	}, 120_000);

	it.each(["the zoom bar", "Ctrl and the wheel"] as Way[])("the pane is out of the window, so the editor reads nothing, a zoom by %s: the page stays, and the next pen stroke has its line all the same", async way => {
		await open(LEFT, async ask => {
			const a = await goOut(ask, LEFT);
			await ask("away", true); await ask("watch");
			await ask("zoom", 0.7, way);
			const w = await ask("watched");
			await ask("away", false); await ask("rest", 20);
			const b = await ask<Look>("look");
			console.log(`CELL away, ${way}: ${JSON.stringify(off(a, b))} heights ${b.heights}, scroll written ${JSON.stringify([...new Set(w.writes.map((x: any) => Math.round(x.to)))])}`);
			expect.soft(off(a, b).ink, "the page stays").toBeCloseTo(0, -0.5);
			const s = await ask<Saved>("saved", await ask("write")); console.log(`CELL away, then the pen: ${JSON.stringify(s)}`);
			expect.soft([s.line, s.top]).toEqual([s.painted, expect.closeTo(s.paintedTop, 0)]);
		});
	}, 120_000);

	const UNREAD: [string, [string, unknown], [string, unknown]][] = [["the pane is out of the window", ["away", true], ["away", false]], ["the editor's measure breaks", ["breakMeasure", 0], ["mendMeasure", 0]]];
	it.each(UNREAD.flatMap(u => [[...u, false], [...u, true]] as const))("%s while the pen writes (%j, then %j; a line typed above it later: %s): saved without a line, and the note opened again shows the stroke where it was drawn", async (what, stop, go, typed) => {
		await open(LEFT, async ask => {
			await goOut(ask, LEFT); await ask(...stop); await ask("zoom", 0.7, "the zoom bar");
			const id = await ask<string>("write"), s = await ask<Saved>("saved", id), h = (await ask<Look>("look")).heights;
			let now = await ask<Beside>("beside", id);
			expect(h, "premise: another zoom's heights").toBeGreaterThan(2);
			expect.soft([s.line, s.top], "no line").toEqual([null, null]);
			await ask(...go); await ask("rest", 40);
			if (typed) {
				await ask("putIn", "left"); await ask("typeAbove", 3); await ask("write", 0, 60); await ask("rest", 90);
				const drawn = now.underLine;
				now = await ask("beside", id, { ...now, line: now.line + 1 });
				const t = await ask<Saved>("saved", id);
				console.log(`CELL ${what}, typed above: ${JSON.stringify(t)}, under its words ${drawn}, now ${now.underLine}`);
				if (t.line !== null) expect.soft([t.line, t.top], "a line it takes later is the one beside it").toEqual([t.painted, expect.closeTo(t.paintedTop, 0)]);
				expect.soft(Math.min(Math.abs(now.underLine - drawn), Math.abs(now.underLine + 24 - drawn)), "it goes down with its words, or stands where it stood").toBeLessThan(WHOLE);
			}
			await ask("openAgain"); await ask("rest", 60); await ask("bar", 1); await ask("toTop");
			const anew = await ask<Beside>("beside", id, now);
			console.log(`CELL ${what} ${typed}: heights ${h} ${JSON.stringify(s)} ${JSON.stringify([now, anew])}`);
			expect.soft(anew, "opened again").toEqual({ ...now, underLine: expect.closeTo(now.underLine, -0.5), underInk: expect.closeTo(now.underInk, -0.5) });
		});
	}, 120_000);

	it.each([["the editor reads its text", false], ["the editor's measure breaks", true]] as const)("the note closed with the pen on the glass after a zoom, %s: opened again, the stroke stands where it was drawn", async (what, breaks) => {
		await open(LEFT, async ask => {
			await goOut(ask, LEFT);
			if (breaks) await ask("breakMeasure");
			const { id, now, heights } = await ask("penThenClose", 0.7), s = await ask<Saved>("saved", id);
			if (breaks) {
				expect(await ask("mendMeasure"), "premise: it broke").toBeGreaterThan(0);
				expect(heights, "premise: another zoom's heights").toBeGreaterThan(2);
			} else expect.soft(heights, "read at this zoom").toBeCloseTo(1, 2);
			await ask("rest", 60); await ask("bar", 1); await ask("toTop");
			const anew = await ask<Beside>("beside", id, now);
			console.log(`CELL closed with the pen down, ${what}: heights ${heights} ${JSON.stringify(s)} ${JSON.stringify([now, anew])}`);
			expect.soft([s.line, s.top], breaks ? "no line" : "the line beside it").toEqual(breaks ? [null, null] : [s.painted, expect.closeTo(s.paintedTop, 0)]);
			expect.soft(anew, "opened again").toEqual({ ...now, underLine: expect.closeTo(now.underLine, -0.5), underInk: expect.closeTo(now.underInk, -0.5) });
		});
	}, 120_000);

	it("a second pane on the note stands still, and a finger left on the glass pinches on with the next one", async () => {
		await open(LEFT, async (ask, page) => {
			await ask("second"); await goOut(ask, LEFT);
			const other = await ask<string>("secondLook"), cdp = await page.context().newCDPSession(page), x = 470, y = 380;
			const touch = (type: string, ...at: [number, number, number][]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at.map(([id, x, y]) => ({ id, x, y, radiusX: 4, radiusY: 4, force: .5 })) } as never);
			await touch("touchStart", [1, x - 60, y], [2, x + 60, y]);
			for (let i = 1; i <= 12; i++) await touch("touchMove", [1, x - 60 - 10 * i, y], [2, x + 60 + 10 * i, y]);
			await touch("touchEnd", [1, x - 180, y]); await ask("rest", 40);
			const b = await ask<Look>("look"); expect(b.k, "premise: zoomed").toBeGreaterThan(0.4); expect(b.out).toBe("left");
			await touch("touchStart", [1, x - 180, y], [2, x + 180, y]);
			for (let i = 1; i <= 12; i++) await touch("touchMove", [1, x - 180 - 4 * i, y], [2, x + 180 + 4 * i, y]);
			await touch("touchEnd"); await ask("rest", 40);
			const c = await ask<Look>("look");
			console.log(`CELL a finger left: zoom ${b.k}, with the next finger ${c.k}, ${JSON.stringify(off(b, c))}, heights ${b.heights} ${c.heights}`);
			expect.soft(c.k / b.k, "the next finger pinches with it").toBeGreaterThan(1.15);
			expect.soft(off(b, c), "the page under the two").toEqual(LANDS);
			expect.soft([b.heights, c.heights]).toEqual([expect.closeTo(1, 2), expect.closeTo(1, 2)]);
			expect.soft(await ask<string>("secondLook"), "the other pane").toBe(other);
		});
	}, 120_000);
});

describe("a zoom that makes the text shorter, for the editor guesses the lines it does not draw anew", () => {
	const LAST = 43, ROWS = (LAST - 1) * 3 + 1, TEXT = Array.from({ length: LAST }, (_, i) => (i === LAST - 1 ? "till it is still" : [`Row${i + 1}`, "swam", "home"].map(w => w.padEnd(60, w)).join(" "))).join("\n");
	it.each([["above", false, 1, 1.39, 60], ["above", false, 1.329, 3.806, 60], ["above", true, 1, 1.39, 60], ["left", false, 1, 2, 160]] as const)("the text %s, Infinite canvas %s, from %s to %s: the line the zoom holds stays, and the pen's stroke is saved on the line beside it", async (side, canvas, from, to, at) => {
		await note({ text: TEXT, lines: LAST, inkTo: 0, paneH: PANE, wrap: true, canvas }, async ask => {
			const guess = await ask<number>("high"), read = await ask<number>("walk"); if (from !== 1) await ask("zoom", from, "the zoom bar");
			expect(read, "premise: every line but the last stands in three rows, note px").toBeCloseTo(ROWS * 24, 0);
			expect(guess, "premise: the text as it is opened, most of it guessed, is less high than when all of it is read").toBeLessThan(read - 24);
			await ask("bring", LAST, at); expect(await ask("putOut", side), "premise").toBe(side); await ask("rest", 20);
			const a = await ask<Look>("look"), high = await ask<number>("high"); await ask("watch");
			expect(high < read - 24, "premise: at another zoom than 100 percent some lines are guessed before the landing too, and too low").toBe(from !== 1);
			const b = await ask<Look>("zoom", to, "two fingers"), w = await ask("watched"), after = await ask<number>("high"), s = await ask<Saved>("saved", await ask("write"));
			console.log(`CELL shorter, text ${side}, canvas ${canvas ? "on" : "off"}, ${from} to ${to}: opened at ${guess} px, all read ${read}; ${high} px high, then ${after}; read ${w.moments} times, the landing's reading took ${JSON.stringify(w.times)} ms; ${JSON.stringify(off(a, b))}; ${JSON.stringify(s)}`);
			expect.soft(after, "how high the text is after the zoom, note px").toBeGreaterThanOrEqual(high - 1);
			if (!canvas) expect.soft(Math.abs(off(a, b).line), "the line the zoom holds, px").toBeLessThan(2);
			expect.soft([s.line, s.top], "the stroke's line and its top").toEqual([s.painted, expect.closeTo(s.paintedTop, 0)]);
			expect.soft(w.moments, "how often the editor read it in the pane").toBeLessThan(6);
		}, [[60, 20], [2900, 20], [60, 6400]]);
	}, 120_000);
});

describe("a picture far up in a text that is out of the pane, and zooms", () => {
	it.each([[false, [9]], [true, [9]], [false, [9, 30]], [true, [9, 30]]])("Infinite canvas %s, pictures in lines %j of 160 and none of them drawn before: the text is as high as before after every zoom, the line and the ink by the fingers stay, and a stroke written there stands there when the note is opened again", async (canvas, pictures) => {
		await note({ lines: 160, inkTo: 0, paneH: PANE, wide: canvas ? 3000 : 500, canvas, blocks: pictures.map((n): [number, "picture"] => [n, "picture"]) }, async ask => {
			await ask("walk"); await ask("putOut", "above", 500); await ask("rest", 40);
			const high = await ask<number>("high"), first = await ask<Look>("look"), highs: number[] = [], offs: { line: number; ink: number }[] = [], outs: string[] = [];
			let a = first;
			for (const [k, way] of [[2.45, "two fingers"], [1, "the zoom bar"], [.5, "Ctrl and the wheel"], [1, "two fingers"]] as [number, Way][]) { const b = await ask<Look>("zoom", k, way); highs.push(await ask<number>("high")); offs.push(off(a, b)); outs.push(b.out); a = b; }
			const id = await ask<string>("write", 40), now = await ask<Record<string, number>>("stood");
			await ask("rest", 60); await ask("openAgain"); await ask("rest", 60); await ask("walk"); await ask("rest", 60);
			const anew = await ask<Record<string, number>>("stood"), drawn = Object.keys(first.lines).map(Number).filter(n => n > 1);
			console.log(`CELL pictures undrawn, canvas ${canvas ? "on" : "off"}, ${pictures}: lines ${Math.min(...drawn)}-${Math.max(...drawn)} drawn before; ${high} px high, then ${highs}; ${JSON.stringify(offs)}; ${outs}; written at ${now[id]}, opened again ${anew[id]}`);
			expect(Math.min(...drawn), "premise: no picture is drawn before the zoom").toBeGreaterThan(Math.max(...pictures));
			expect(outs.every(o => o.includes("above")), "premise: the text is above the pane all the time").toBe(true);
			expect.soft(highs.map(h => Math.abs(h - high) < 2), `how high the text is, note px: ${highs}`).toEqual([true, true, true, true]);
			expect.soft(offs, "the line and the ink by the fingers, px").toEqual([LANDS, LANDS, LANDS, LANDS]);
			expect.soft(anew[id], "where the stroke stands, opened again").toBeCloseTo(now[id]!, 0);
		}, [[canvas ? 2900 : 400, 6000]]);
	}, 60_000);

	it.each([[false, [.6, 1]], [true, [.6, 1]], [false, [1.39, 1]], [true, [1.39, 1]], [false, [1.39, 3.8, .7, 1]]])("Infinite canvas %s, only the empty room under the last line in the pane, the zooms %j: the text is as high as before after every zoom, the line and the ink by the fingers stay, and a stroke written there stays by them once the text is read and when the note is opened again", async (canvas, zooms) => {
		const x = canvas ? 1000 : 400;
		await note({ lines: 103, inkTo: 0, paneH: PANE, wide: canvas ? 3000 : 500, canvas, blocks: [[33, "picture"]] }, async ask => {
			await ask("bring", 103, 380); await ask("putOut", "above", -200); await ask("rest", 40);
			const looks = [await ask<Look>("look")], highs = [await ask<number>("high")], stood = () => ask<Record<string, number>>("stood");
			for (const to of zooms) { looks.push(await ask<Look>("zoom", to, "two fingers")); highs.push(await ask<number>("high")); }
			const a = looks[0]!, offs = looks.slice(1).map((l, i) => off(looks[i]!, l)), id = await ask<string>("write", 40), now = await stood(), s = await ask<Saved>("saved", id);
			await ask("rest", 60); await ask("toTop"); await ask("walk"); await ask("rest", 60);
			const read = await stood();
			await ask("openAgain"); await ask("rest", 60); await ask("toTop"); await ask("walk"); await ask("rest", 60);
			const anew = await stood(), drawn = Object.keys(a.lines).map(Number).filter(n => n > 1), low = Math.round(a.lines[103]! + 24 - 20);
			console.log(`CELL the room under the text, canvas ${canvas ? "on" : "off"}, ${zooms}: lines ${Math.min(...drawn)}-${Math.max(...drawn)} drawn, the last one ends ${low} px under the pane's top; ${looks.map(l => l.out)}; ${highs} px high; ${JSON.stringify(offs)}; ${JSON.stringify(s)}; written at ${now[id]}, the text read ${read[id]}, opened again ${anew[id]}; the old ink ${now["put-0"]}, ${read["put-0"]}, ${anew["put-0"]}`);
			expect([a.out, low <= 0, Math.min(...drawn) > 33], "premise: the room is in the pane and no word is, and the picture is not drawn").toEqual(["in", true, true]);
			expect.soft(highs.map(h => Math.abs(h - 2748) < 2), `how high the text is, note px: ${highs}`).toEqual(highs.map(() => true));
			expect.soft(offs, "the line and the ink by the fingers, px").toEqual(offs.map(() => LANDS));
			expect.soft([read[id], anew[id]], "where the stroke stands, the text read and opened again").toEqual([expect.closeTo(now[id]!, 0), expect.closeTo(now[id]!, 0)]);
		}, [[x, 3260], [x, 5000]]);
	}, 60_000);

	it.each([60, 150, 194].flatMap(under => [false, true].map((canvas): [boolean, number, number[]] => [canvas, under, [1.39, 1]])).concat([[false, 94, [.65, 1]], [true, 94, [.65, 1]]]))("Infinite canvas %s, words in the pane and the fingers %i px under the last line, the zooms %j: the text is as high as before after every zoom, the line and the ink by the fingers stay, the caret too, and a stroke written there stands there when the note is opened again", async (canvas, under, zooms) => {
		await note({ lines: 103, inkTo: 0, paneH: PANE, wide: canvas ? 3000 : 500, canvas, blocks: [[33, "picture"]] }, async (ask, page) => {
			await ask("bring", 103, 360 - 24 - under); await ask("caret", 101); await ask("rest", 40);
			const looks = [await ask<Look>("look")], highs = [await ask<number>("high")], stood = () => ask<Record<string, number>>("stood");
			for (const to of zooms) { looks.push(await ask<Look>("zoom", to, "two fingers")); highs.push(await ask<number>("high")); }
			const a = looks[0]!, offs = looks.slice(1).map((l, i) => off(looks[i]!, l)), caret = await ask<number[]>("caretOff"), drawn = Object.keys(a.lines).map(Number);
			await page.keyboard.type("ab"); await ask("rest", 20);
			const typed = await ask<string>("lineText", 101), id = await ask<string>("write", 40), now = await stood();
			await ask("rest", 60); await ask("openAgain"); await ask("rest", 60); await ask("toTop"); await ask("walk"); await ask("rest", 60);
			const anew = await stood();
			console.log(`CELL words in the pane, canvas ${canvas ? "on" : "off"}, ${under} under, ${zooms}: lines ${Math.min(...drawn)}-${Math.max(...drawn)} drawn, the last one's top ${looks.map(l => l.lines[103])}; ${looks.map(l => l.out)}; ${highs} px high; ${JSON.stringify(offs)}; caret ${caret}, typed ${typed.slice(0, 12)}; written at ${now[id]}, opened again ${anew[id]}`);
			expect([a.out, a.lines[103]! > 20, a.lines[103]! + 24 < 20 + PANE / 2, Math.min(...drawn) > 33], "premise: the last words are in the pane and over the fingers, and the picture is not drawn").toEqual(["in", true, true, true]);
			expect.soft(highs.map(h => Math.abs(h - 2748) < 2), `how high the text is, note px: ${highs}`).toEqual(highs.map(() => true));
			expect.soft(offs, "the line and the ink by the fingers, px").toEqual(offs.map(() => LANDS));
			expect.soft([zooms[0]! < 1 || caret.every(v => Math.abs(v) < 1.5), typed.slice(6, 8)], "the caret in its line, and what is typed").toEqual([true, "ab"]);
			expect.soft(anew[id], "where the stroke stands, opened again").toBeCloseTo(now[id]!, 0);
		}, [[canvas ? 1000 : 400, 2748 + under]]);
	}, 60_000);

	it.each([false, true])("Infinite canvas %s, words in the pane and the fingers on them: the line by the fingers stays, and a stroke written beside it stands by it when the note is opened again", async canvas => {
		await note({ lines: 103, inkTo: 0, paneH: PANE, wide: canvas ? 3000 : 500, canvas, blocks: [[33, "picture"]] }, async ask => {
			await ask("bring", 103, 360 - 24 + 100); await ask("rest", 40); await ask("watch");
			const looks = [await ask<Look>("look")];
			for (const to of [1.39, 1]) looks.push(await ask<Look>("zoom", to, "two fingers"));
			const w = await ask("watched"), lines = looks.slice(1).map((l, i) => off(looks[i]!, l).line), id = await ask<string>("write", 40), s = await ask<Saved>("saved", id), now = await ask<Beside>("beside", id);
			await ask("rest", 60); await ask("openAgain"); await ask("rest", 60); await ask("toTop"); await ask("walk"); await ask("rest", 60);
			const anew = await ask<Beside>("beside", id, now);
			console.log(`CELL the fingers on the words, canvas ${canvas ? "on" : "off"}: the last line's top ${looks.map(l => l.lines[103])}; lines off ${lines}; ${w.moments} moments; ${JSON.stringify(s)}; under its line ${now.underLine}, opened again ${anew.underLine}`);
			expect.soft(lines, "the line by the fingers, px").toEqual([LANDS.line, LANDS.line]);
			expect.soft(w.moments, "how often the text was put elsewhere").toBe(0);
			expect.soft([s.line, s.top], "the stroke's line and its top").toEqual([s.painted, expect.closeTo(s.paintedTop, 0)]);
			expect.soft(anew.underLine, "under its line, opened again").toBeCloseTo(now.underLine, 0);
		}, [[canvas ? 1000 : 400, 2900]]);
	}, 60_000);

	it.each([["the fingers on the words", 340, true, false], ["the fingers under a text of rows alone, nothing to lose", 186, false, false], ["a word being composed, the fingers under the text", 186, true, true]] as const)("words in the pane, %s: the text column is never put elsewhere", async (what, y, picture, composing) => {
		await note({ lines: 103, inkTo: 0, paneH: PANE, wide: 500, canvas: false, blocks: picture ? [[33, "picture"]] : [] }, async (ask, page) => {
			await ask("bring", 103, y); await ask("caret", 101); await ask("rest", 40);
			if (composing) await (await page.context().newCDPSession(page)).send("Input.imeSetComposition", { text: "ka", selectionStart: 2, selectionEnd: 2 });
			expect(await ask("composing"), "premise").toBe(composing);
			await ask("watch"); const a = await ask<Look>("look"), b = await ask<Look>("zoom", 1.39, "the zoom bar"), w = await ask("watched");
			console.log(`CELL words in the pane, ${what}: ${w.moments} moments, ${JSON.stringify(w.times)} ms, touched ${w.touched}; ${JSON.stringify(off(a, b))}; ${await ask("lineText", 101)}`);
			expect.soft([w.moments, w.touched], "moments, and the focus").toEqual([0, []]);
			if (composing) expect.soft([await ask("composing"), (await ask<string>("lineText", 101)).slice(6, 8)], "the word goes on").toEqual([true, "ka"]);
		}, [[400, 2900]]);
	}, 60_000);

	it("a letter typed into line 20 between two zooms: the text is as high as before, and the line and the ink by the fingers stay", async () => {
		await note({ lines: 160, inkTo: 0, paneH: PANE, wide: 500, canvas: false, blocks: [[9, "picture"]] }, async ask => {
			await ask("walk"); await ask("putOut", "above", 400); await ask("rest", 40);
			const high = await ask<number>("high"), a = await ask<Look>("look"), b = await ask<Look>("zoom", 2.45, "two fingers");
			await ask("letter", 20);
			const c = await ask<Look>("look"), d = await ask<Look>("zoom", 1, "two fingers"), after = await ask<number>("high");
			console.log(`CELL a letter between two zooms: ${high} px high, then ${after}; ${JSON.stringify(off(a, b))}, ${JSON.stringify(off(b, c))}, ${JSON.stringify(off(c, d))}`);
			expect.soft(after, "how high the text is, note px").toBeCloseTo(high, 0);
			expect.soft([off(a, b), off(b, c), off(c, d)], "the line and the ink by the fingers, px").toEqual([LANDS, LANDS, LANDS]);
		}, [[400, 6000]]);
	}, 60_000);

	it.each([true, false])("Infinite canvas %s: the text is as high as before, the last line and the ink of a line over the picture stay by the fingers, and a stroke written there stands there when the note is opened again", async canvas => {
		await note({ lines: 21, inkTo: 0, paneH: PANE, wide: canvas ? 3000 : 500, canvas, blocks: [[9, "picture"]] }, async ask => {
			const stood = () => ask<Record<string, number>>("stood");
			await ask("walk"); await ask("scroll", 0); await ask("rest", 40); await ask("zoom", 1.09, "the zoom bar");
			let long = "";
			if (canvas) {
				await ask("putOut", "left", 60); await ask("zoom", .5, "the zoom bar"); await ask("putOut", "left", 60); await ask("bring", 5, 60);
				const was = Object.keys(await stood());
				await ask("pen", Array.from({ length: 25 }, (_, i) => [80 + (i % 2) * 3, 96 + 25 * i]));
				long = Object.keys(await stood()).find(id => !was.includes(id)) ?? "";
				expect((await ask<Record<string, [number, number]>>("ties"))[long]?.[0], "premise: the long stroke hangs on a line over the picture").toBe(7);
				await ask("rest", 40); await ask("zoom", 1.09, "the zoom bar"); await ask("putOut", "left", 60);
			}
			await ask("putOut", "above", 60); await ask("rest", 40);
			const high = await ask<number>("high"), a = await ask<Look>("look"), b = await ask<Look>("zoom", 3.7, "two fingers"), c = await ask<Look>("zoom", 1.32, "two fingers");
			const y = 20 + PANE / 2, went = (l: Look, m: Look, of: (k: Look) => number | undefined) => Math.round((of(m)! - (y + (of(l)! - y) * m.k / l.k)) * 10) / 10;
			const last = went(b, c, l => (l.lines as Record<string, number>)[21]), ink = long ? went(b, c, l => (l.ink as Record<string, number>)[long]) : 0, after = await ask<number>("high");
			const id = await ask<string>("write", 40), now = await stood();
			await ask("rest", 60); await ask("openAgain"); await ask("rest", 60); await ask("walk"); await ask("rest", 60);
			const anew = await stood();
			console.log(`CELL a picture far up, canvas ${canvas ? "on" : "off"}: ${a.out}, ${b.out}, ${c.out}; ${high} px high, then ${after}; the last line ${last}, the long stroke ${ink}; written at ${now[id]}, opened again ${anew[id]}${long && `, the long one ${now[long]} and ${anew[long]}`}`);
			expect([a, b, c].map(l => l.out.includes("above")), "premise: the text is above the pane all the time").toEqual([true, true, true]);
			expect.soft(after, "how high the text is, note px").toBeCloseTo(high, 0);
			expect.soft([Math.abs(last) < 2, Math.abs(ink) < 2], `the last line and the long stroke by the fingers, px: ${last}, ${ink}`).toEqual([true, true]);
			expect.soft(anew[id], "where the stroke stands, opened again").toBeCloseTo(now[id]!, 0);
		}, [[canvas ? 2900 : 400, 6000]]);
	}, 120_000);

	it("the text out at the left, in the middle of a long note: the text is as high as before, and a stroke written there stands there when the note is opened again", async () => {
		await note({ lines: 120, inkTo: 0, paneH: PANE, wide: 3000, canvas: true, blocks: [[22, "picture"]] }, async ask => {
			const drawn = (l: Look) => { const n = Object.keys(l.lines).map(Number).filter(n => n > 1); return [Math.min(...n), Math.max(...n)]; };
			await ask("walk"); await ask("bring", 42, 340); expect(await ask("putOut", "left", 60), "premise").toBe("left"); await ask("rest", 40);
			const high = await ask<number>("high"), a = await ask<Look>("look"), b = await ask<Look>("zoom", 2, "two fingers"), c = await ask<Look>("zoom", 1, "two fingers"), after = await ask<number>("high");
			const id = await ask<string>("write", 40), now = await ask<Record<string, number>>("stood"), s = await ask<Saved>("saved", id);
			await ask("rest", 60); await ask("openAgain"); await ask("rest", 60); await ask("toTop"); await ask("walk"); await ask("rest", 60);
			const anew = await ask<Record<string, number>>("stood");
			console.log(`CELL a picture far up, in the middle: ${a.out}, ${b.out}, ${c.out}; lines ${drawn(a)}, ${drawn(b)}, ${drawn(c)} drawn; ${high} px high, then ${after}; ${JSON.stringify(off(a, b))}, ${JSON.stringify(off(b, c))}; ${JSON.stringify(s)}; written at ${now[id]}, opened again ${anew[id]}`);
			expect([drawn(a)[0]! > 2 && drawn(a)[0]! < 42, drawn(a)[1]! < 120, c.out], "premise: the first lines are not drawn, nor the last ones, and the text is out").toEqual([true, true, "left"]);
			expect.soft(after, "how high the text is, note px").toBeCloseTo(high, 0);
			expect.soft([off(a, b), off(b, c)], "the line and the ink by the fingers, px").toEqual([LANDS, LANDS]);
			expect.soft(anew[id], "where the stroke stands, opened again").toBeCloseTo(now[id]!, 0);
		}, [[2900, 1000]]);
	}, 60_000);

	it.each([
		["the caret in the last line, the pane near the top", 50, [4, 12, 20], 7, 50, 50],
		["the caret in the first line, the pane near the end", 50, [31, 39, 47], 44, 1, 1],
		["all lines selected, the pane in the middle", 100, [44, 50, 56], 52, 1, 100],
	] as [string, number, number[], number, number, number][])("the text out at the left, %s: the line and the ink by the fingers stay, and a stroke written there stands there when the note is opened again", async (what, lines, pictures, by, from, to) => {
		await note({ lines, inkTo: 0, paneH: PANE, wide: 3000, canvas: true, blocks: pictures.map((n): [number, "picture"] => [n, "picture"]) }, async ask => {
			const drawn = (l: Look) => Object.keys(l.lines).map(Number).sort((p, q) => p - q).reduce<number[][]>((runs, n) => { const r = runs.at(-1); if (r && n - r[1]! <= 1 + (pictures.includes(n - 1) ? 1 : 0)) r[1] = n; else runs.push([n, n]); return runs; }, []);
			await ask("walk"); await ask("select", from, to); await ask("bring", by, 340); expect(await ask("putOut", "left", 60), "premise").toBe("left"); await ask("rest", 40);
			const high = await ask<number>("high"), a = await ask<Look>("look"), b = await ask<Look>("zoom", 1.8, "two fingers"), between = await ask<number>("high"), c = await ask<Look>("zoom", 1, "two fingers"), after = await ask<number>("high");
			const id = await ask<string>("write", 40), now = await ask<Record<string, number>>("stood");
			await ask("rest", 60); await ask("openAgain"); await ask("rest", 60); await ask("toTop"); await ask("walk"); await ask("rest", 60);
			const anew = await ask<Record<string, number>>("stood");
			console.log(`CELL a line drawn apart, ${what}: lines ${[a, b, c].map(l => JSON.stringify(drawn(l))).join(", ")} drawn; ${high} px high, then ${between} and ${after}; ${JSON.stringify(off(a, b))}, ${JSON.stringify(off(b, c))}; written at ${now[id]}, opened again ${anew[id]}`);
			expect([drawn(a).length > 1, a.out, b.out, c.out], "premise: a line is drawn apart, and the text is out").toEqual([true, "left", "left", "left"]);
			expect.soft([off(a, b), off(b, c)], "the line and the ink by the fingers, px").toEqual([LANDS, LANDS]);
			expect.soft(anew[id], "where the stroke stands, opened again").toBeCloseTo(now[id]!, 0);
		}, Array.from({ length: Math.ceil(lines * .4) }, (_, i): [number, number] => [2900, 40 + i * 100]));
	}, 60_000);

	it("a long text of short lines above the pane, the caret in line 1, and four zooms: a stroke written under it has its line's own top, and stands there when the note is opened again", async () => {
		await note({ lines: 90, inkTo: 0, paneH: PANE, wide: 3000, canvas: true }, async ask => {
			await ask("walk"); await ask("putOut", "above", 200); await ask("rest", 40);
			const high = await ask<number>("high"), looks: Look[] = [];
			for (const k of [1.39, 3.8, .7, 1]) looks.push(await ask<Look>("zoom", k, "two fingers"));
			const after = await ask<number>("high"), s = await ask<Saved>("saved", await ask<string>("write", 40)), now = await ask<Record<string, number>>("stood");
			await ask("rest", 60); await ask("openAgain"); await ask("rest", 60); await ask("toTop"); await ask("walk"); await ask("rest", 60);
			const anew = await ask<Record<string, number>>("stood");
			console.log(`CELL a line drawn apart, the caret in line 1, the text above: ${looks.map(l => l.out).join(", ")}; ${high} px high, then ${after}; ${JSON.stringify(s)}; written at ${now[s.id]}, opened again ${anew[s.id]}`);
			expect(looks.every(l => l.out.includes("above")), "premise: the text is above the pane all the time").toBe(true);
			expect.soft(s.top, "the top saved with the stroke's line").toBeCloseTo(s.paintedTop, 0);
			expect.soft(anew[s.id], "where the stroke stands, opened again").toBeCloseTo(now[s.id]!, 0);
		}, [[2900, 6000]]);
	}, 60_000);
});

describe("a zoom out that brings the text left of the pane back into it", () => {
	it.each([.6, .25])("from %s: the words at the fingers' height stay there", async from => {
		await note({ ...LONG, lines: 160, inkTo: 0 }, async ask => {
			await ask("bring", 120, 340); await ask("zoom", from, "the zoom bar"); await ask("putOut", "left", 60); await ask("rest", 20);
			const a = await ask<Look>("look"), b = await ask<Look>("zoom", from * .4, "two fingers"), l = off(a, b).line;
			console.log(`CELL the text comes in, from ${from}: ${a.out}, then ${b.out} at ${b.k}; lines ${Object.keys(a.lines)[0]}-${Object.keys(a.lines).at(-1)} drawn before, the line by the fingers ${l} px off; the ink ${off(a, b).ink} px`);
			expect([a.out, b.out], "premise: the text is out before and in the pane after").toEqual(["left", "in"]);
			expect.soft(Math.abs(l), "the line by the fingers, px").toBeLessThan(.5);
		}, [[6000, 20]]);
	}, 60_000);
});

describe("the text left of the pane, and no line drawn at the fingers' height", () => {
	it.each([["ink that hangs on a line", true], ["ink that hangs on none", false]])("the first zoom: %s stays by the fingers", async (what, tied) => {
		await note({ ...LONG, lines: 160, inkTo: 0 }, async ask => {
			const room = await ask<boolean>("jump", 3000, 5000), id = tied ? await ask<string>("write", 40) : "put-1", s = await ask<Saved>("saved", id), a = await ask<Look>("look"), b = await ask<Look>("zoom", .6, "two fingers"), l = off(a, b);
			console.log(`CELL the first zoom beside room not drawn, ${what}: ${JSON.stringify(s)}; ${room}, ${a.out}, then ${b.out} at ${b.k}; the ink by the fingers ${l.ink} px off`);
			expect([room, a.out, b.out, s.line !== null], "premise: room for lines not drawn, the text out, and whether the ink hangs on a line").toEqual([true, "left", "left", tied]);
			expect.soft(Math.abs(l.ink), "the ink by the fingers, px").toBeLessThan(.5);
		}, [[6000, 20], ...(tied ? [] : [[3500, 5365] as [number, number]])]);
	}, 60_000);
});

describe("other ways to a zoom with the text out of the pane", () => {
	const sound = async (ask: Ask, what: string): Promise<void> => {
		const b = await ask<Look>("look"), s = await ask<Saved>("saved", await ask("write")), by = await ask<number>("putIn", "left");
		console.log(`CELL ${what}: heights ${b.heights}, ${JSON.stringify(s)}, back ${by}`);
		expect(b.out).toBe("left");
		expect.soft(b.heights).toBeCloseTo(1, 2);
		expect.soft([s.line, s.top]).toEqual([s.painted, expect.closeTo(s.paintedTop, 0)]);
		expect.soft(by, "the way back").toBeLessThan(WHOLE);
	};
	it("the note opened at the zoom and the place it was left at", async () => {
		await open(LEFT, async ask => { await goOut(ask, LEFT); await ask("zoom", 0.7, "two fingers"); await ask("openAgain"); await ask("rest", 90); expect((await ask<Look>("look")).k, "premise: its zoom").toBeCloseTo(0.7, 2); await sound(ask, "opened there"); });
	}, 120_000);
	it("the pane made narrower at that zoom", async () => {
		await open(LEFT, async ask => { await goOut(ask, LEFT); await ask("zoom", 0.7, "two fingers"); await ask("size", 600, PANE); await sound(ask, "narrower"); });
	}, 120_000);
	it("a zoom with the text in the pane after two with it out", async () => {
		await open(LEFT, async ask => {
			await goOut(ask, LEFT); await ask("zoom", 0.5, "two fingers"); await ask("zoom", 0.7, "the zoom bar"); await ask("putIn", "left");
			const a = await ask<Look>("look"), b = await ask<Look>("zoom", 1.1, "two fingers"); console.log(`CELL in after out: ${JSON.stringify(off(a, b))} ${b.out}`);
			expect(off(a, b)).toEqual(LANDS);
		});
	}, 120_000);
	it("automatic attaching: ink written beside a paragraph is tied to that one", async () => {
		await open(LEFT, async ask => {
			await ask("autoAttach", true);
			await goOut(ask, LEFT); await ask("zoom", 0.7, "two fingers");
			const l = await ask<number>("besideText"), id = await ask<string>("write", l), s = await ask<Saved>("saved", id);
			await ask("rest", 160); const tied = await ask<number[]>("attached");
			console.log(`CELL attached: ${JSON.stringify(tied)} ${JSON.stringify(s)}`);
			expect.soft(tied).toEqual([s.painted]);
		});
	}, 120_000);
	it("a line typed above a stroke written out there", async () => {
		await open(LEFT, async ask => {
			await goOut(ask, LEFT); await ask("zoom", 0.7, "two fingers");
			const id = await ask<string>("write"), s = await ask<Saved>("saved", id), y = (await ask("stood"))[id];
			await ask("typeAbove", 3); await ask("write", 0, 60);
			const t = await ask<Saved>("saved", id); console.log(`CELL typed above: ${JSON.stringify([s, t])}`);
			expect.soft([t.line, t.top]).toEqual([s.painted + 1, expect.closeTo(s.paintedTop + 24, 0)]);
			expect.soft((await ask("stood"))[id], "it stands still").toBeCloseTo(y, 0);
		});
	}, 120_000);
});
