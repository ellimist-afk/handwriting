import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Gone, Height, Seen } from "./headingsDressedPage";

declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.HW_HEADINGS_OUT ?? "";
const SAY = "words of a paragraph that runs over several rows of the page, so that its height is a guess until it is drawn, ";
const PLAIN = Array.from({ length: 240 }, (_, i) => (i % 20 === 3 ? `# Heading ${i} of the note` : i % 5 === 0 ? "" : `paragraph ${i}: ${SAY.repeat(1 + (i * 7) % 8)}`)).join("\n");
const DENSE = Array.from({ length: 600 }, (_, i) => (i % 4 === 3 ? `row ${i + 1} of plain text` : `# Heading ${i + 1} of the note`)).join("\n");
const middle = (n: number, high: number) => { const tall = (m: number) => (m % 4 === 0 ? 24 : high); let top = 0; for (let m = 1; m < n; m++) top += tall(m); return top + tall(n) / 2; };
const LETTERS = ".cm-content{letter-spacing:calc(8.796875px - 1ch)}";
const EXTRA_CSS = `${LETTERS} body { --size-4-8: 32px; --file-margins: 32px 32px; --file-folding-offset: 24px; margin: 0; background: #fff; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
.markdown-source-view.mod-cm6 .cm-content>*{margin:0!important;display:block}`;

const TELLS = "if (tell) tellLines(view); ", FINDS = "\t\t\t\tif (!again && linesUntold(view) && tellLines(view)) { view.dispatch({}); again = true; }\n", ENDS = "\t\t\tif (o.regularPage) o.syncRegularPage(true);\n\t\t\tlate.left = at.scrollTop;\n";
const BUILDS = {
	real: [],
	untold: [[TELLS, ""], [FINDS, ""]],
	"not looked for": [[FINDS, ""]],
	late: [[TELLS, ""], [FINDS, ""], [ENDS, ENDS + "\t\t\tif (linesUntold(view) && tellLines(view)) { view.dispatch({}); measure(); }\n"]],
	"no such list": [["viewState?: { visibleRanges?: unknown } }).viewState;", "viewState?: { visibleRanges?: unknown }; gone?: { visibleRanges?: unknown } }).gone;"]],
} satisfies Record<string, string[][]>;
type Build = keyof typeof BUILDS;
const REAL = (process.env.HW_HEADINGS_BREAK || "real") as Build;
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const scripts = new Map<Build, Promise<string>>();
const script = (of: Build): Promise<string> => {
	let changed = 0;
	if (!scripts.has(of)) scripts.set(of, build({ entryPoints: [here("./headingsDressedPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") },
		plugins: [{ name: "a-line-less", setup(b) {
			if (BUILDS[of].length) b.onLoad({ filter: /[\\/](InkOverlayPenSupport|ToldLines)\.ts$/ }, a => {
				let s = readFileSync(a.path, "utf8").replace(/\r\n/g, "\n");
				for (const [from, to] of BUILDS[of]) { const at = s.split(from!).length - 1; changed += at; if (at) s = s.replace(from!, () => to!); }
				return { contents: s, loader: "ts" };
			});
		} }] }).then(b => { if (changed !== BUILDS[of].length) throw new Error(`${of}: ${changed} places changed`); return b.outputFiles[0]!.text; }));
	return scripts.get(of)!;
};
let browser: Browser;
beforeAll(async () => { await script(REAL); browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] }); }, 180_000);
afterAll(() => browser?.close());

type Note = { page: Page; hd: <T>(what: string, ...a: unknown[]) => Promise<T> };
async function opened<T>(o: { text: string; canvas?: boolean; build?: Build; warned?: string[] }, then: (note: Note) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: true });
	try {
		const page = await context.newPage(), hd = <T>(what: string, ...a: unknown[]): Promise<T> => page.evaluate(([what, a]) => (window as any).hd[what](...a), [what, a] as const) as Promise<T>;
		page.on("console", m => { if (m.type() === "warning") o.warned?.push(m.text()); });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + EXTRA_CSS });
		await page.addScriptTag({ content: await script(o.build ?? REAL) });
		await page.evaluate(m => (window as any).zc.mount(m), { text: o.text, theme: "stock", readable: false, gutter: false, blocks: true, history: false, paneX: 60, paneW: 1300, paneH: 840 });
		await hd("dress");
		const wide = await page.evaluate(() => {
			const line = Array.from(document.querySelectorAll(".cm-line")).find(l => /^(paragraph|row) /.test(l.textContent!))!, text = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()!, range = document.createRange();
			range.setStart(text, 0); range.setEnd(text, 8);
			return range.getBoundingClientRect().width / 8;
		});
		expect(wide, "premise: a letter's width at 100 percent, px, on this machine").toBeCloseTo(8.796875, 1);
		if (o.canvas) await page.evaluate(() => (window as any).zc.canvas(true));
		return await then({ page, hd });
	} finally { await context.close(); }
}
const aimed = ({ page }: Note, nth: number): Promise<number> => page.evaluate(async nth => (await (window as any).zl.aimOn("a heading far from any block", nth, "middle")).y, nth);
const nthOf = (n: number) => n - 1 - Math.floor((n - 1) / 4);
const tell = (what: string, seen: Seen, more: object = {}) => {
	const { frames, ...rest } = seen, k = seen.rest.k, after = frames.filter(f => Math.abs(f.k / k - 1) < 0.01), line = { what, ...rest, painted: after.length, first: after[0], second: after[1], ...more };
	if (OUT) appendFileSync(OUT, JSON.stringify(line) + "\n");
	return { after, say: JSON.stringify(line).slice(0, 1800) };
};
function dressed(what: string, at: number, seen: Seen): void {
	const { after, say } = tell(what, seen, { at }), end = seen.ends.at(-1);
	expect(end, `premise: the zoom's settle ended: ${say}`).toBeDefined();
	expect(end!.behind && end!.untold, `premise: the editor has lines it chose, drew not and told nobody of: ${say}`).toBe(true);
	expect(after.length && after[0]!.heads, `premise: a painted frame at the new zoom has a heading in the pane: ${say}`).toBeGreaterThan(0);
	expect(after.filter(f => f.bare.length > 0).map(f => f.bare.length), `how many headings stand in the pane as plain text, frame by frame: ${say}`).toEqual([]);
	expect(seen.rest.drawnBare, `headings drawn as plain text just off the pane, a little scroll away: ${say}`).toBe(0);
	expect(after.filter(f => f.white > 0).map(f => f.white), `px of the pane that are white, frame by frame: ${say}`).toEqual([]);
	expect(Math.max(...after.map(f => (f.y === null ? 1e6 : Math.abs(f.y - at)))), `the furthest off its place, px, the heading stood in a painted frame: ${say}`).toBeLessThanOrEqual(1);
}

describe("one press from 50 to 150 percent on a heading", () => {
	const press = (nth: number, build?: Build) => opened({ text: PLAIN, build }, async note => {
		await note.page.evaluate(() => (window as any).zc.zoom(0.5));
		const at = await aimed(note, nth);
		await note.hd("press", 1.5);
		await note.page.waitForTimeout(1000);
		return { at, seen: await note.hd<Seen>("seen") };
	});
	for (const nth of [5, 6, 7, 8]) it(`heading number ${nth}: every heading in the pane has its look in every painted frame, and that one stays where it was`, async () => {
		const { at, seen } = await press(nth);
		dressed(`50 to 150 on ${nth}`, at, seen);
	}, 120_000);
	it("with nobody told of the lines the heading stands there as plain text, so these cells see it", async () => {
		const { seen } = await press(6, "untold"), { after, say } = tell("50 to 150 on 6, untold", seen);
		expect(after.every(f => f.bare.length > 0), say).toBe(true);
	}, 120_000);
	it("an editor that keeps no such list draws the lines as with nobody told of them, nothing is thrown, and the console says it once", async () => {
		const land = (build: Build) => opened({ text: PLAIN, build }, async note => {
			const said: string[] = [];
			note.page.on("pageerror", e => said.push(`thrown: ${e.message}`));
			note.page.on("console", m => { if (m.type() === "error" || m.text().startsWith("Handwriting:")) said.push(m.text()); });
			await note.page.evaluate(() => (window as any).zc.zoom(0.5));
			await aimed(note, 6);
			await note.hd("press", 1.5);
			await note.page.waitForTimeout(1000);
			const seen = await note.hd<Seen>("seen"), { after } = tell(`50 to 150 on 6, ${build}`, seen, { said });
			return { said, page: { asked: seen.asked, scroll: seen.rest.scroll, bare: seen.rest.bare, white: Math.max(...after.map(f => f.white)) } };
		});
		const is = await land("no such list"), was = await land("untold");
		expect(is.page).toEqual(was.page);
		expect([is.page.white, is.page.bare.length], "no white strip in any painted frame, and the heading is plain").toEqual([0, 1]);
		expect([was.said, is.said.length, is.said[0]]).toEqual([[], 1, expect.stringContaining("viewState.visibleRanges")]);
	}, 120_000);
	it("the eraser down as the zoom lands, over nothing: the headings have their look under it and after it, and the page stands still", async () => {
		const under = (build: Build) => opened({ text: PLAIN, build }, async note => {
			await note.page.evaluate(() => (window as any).zc.zoom(0.5));
			const at = await aimed(note, 6), pen = await note.hd<{ down: boolean; behind: boolean; asked: number; scrolled: number }>("pressUnder", 1.5);
			await note.page.waitForTimeout(1000);
			return { at, pen, ...tell(`the eraser, ${build}`, await note.hd<Seen>("seen"), { at, pen }) };
		});
		const { at, pen, after, say } = await under(REAL), was = await under("untold");
		expect([was.pen.down, was.after.every(f => f.bare.length > 0)], `premise: with nobody told of the lines the heading stands there as plain text: ${was.say}`).toEqual([true, true]);
		expect([pen.down, pen.scrolled], `the contact was the plugin's, and the page stood still under it: ${say}`).toEqual([true, 0]);
		expect(after.filter(f => f.bare.length > 0 || f.white > 0).map(f => [f.bare.length, f.white]), `headings plain and px white, frame by frame: ${say}`).toEqual([]);
		expect(Math.max(...after.map(f => (f.y === null ? 1e6 : Math.abs(f.y - at)))), `the furthest off its place, px, the heading stood in a painted frame: ${say}`).toBeLessThanOrEqual(1);
	}, 120_000);
});

const HIGH = 142, NEAR = 62, FAR = 130, ABOUT = 61;
const WITHIN = 6000;
const STILL = 3500;
type Line = { line: number; top: number; y: number } | null;
async function outAndBack(o: { build?: Build; canvas?: boolean; lost?: boolean; rest?: number; first?: "drawn" | "drawn and measured"; unheld?: boolean; type?: number; warned?: string[]; down?: boolean }) {
	return opened({ text: DENSE, canvas: o.canvas, build: o.build, warned: o.warned }, async note => {
		const { page, hd } = note, rest = o.rest ?? 1000, lines = async () => ({ high: await hd<Line>("line", "high"), near: await hd<Line>("line", "near"), far: await hd<Line>("line", "far") });
		const high = (await hd<{ heads: Height[] }>("record")).heads[0]!.height;
		await hd("old", "near", "pen", 40, middle(NEAR, high));
		await hd("readTo", 1800);
		await page.waitForTimeout(1000);
		const nearBefore = await hd<number | null>("inkOff", NEAR), at = await aimed(note, nthOf(ABOUT));
		await hd("old", "far", "pen", 40, middle(FAR, high));
		await hd("old", "high", "highlighter", 40, middle(HIGH, high));
		await page.waitForTimeout(500);
		const before = await lines();
		if (o.lost ?? true) await hd("lose");
		await hd("press", 0.25, { unheld: o.unheld, first: o.first, hurry: rest === 0 });
		if (rest) await page.waitForTimeout(rest);
		const seen = await hd<Seen>("seen"), out = await hd<{ through: number; passed: number; heads: Height[] }>("record"), outLines = await lines();
		if (o.type) { await hd("type", o.type); await page.waitForTimeout(1000); }
		await hd("press", 1);
		await page.waitForTimeout(1000);
		const back = await hd<{ through: number; passed: number; heads: Height[] }>("record"), backLines = await lines(), returned = await hd<Seen>("seen");
		let gone: { before: Awaited<ReturnType<typeof lines>>; far: Gone; high: Gone } | null = null;
		if (o.down) { await hd("still", STILL); gone = { before: await lines(), far: await hd<Gone>("goneTo", "far", FAR, WITHIN), high: await hd<Gone>("goneTo", "high", HIGH, WITHIN) }; }
		const off = { high: await hd<number | null>("inkOff", HIGH), near: await hd<number | null>("inkOff", NEAR), far: await hd<number | null>("inkOff", FAR) };
		const drawn = new Set(out.heads.filter(h => h.drawn).map(h => h.line)), low = (h: Height) => Math.abs(h.height - high) > 1, wrong = back.heads.filter(h => drawn.has(h.line) && low(h));
		return { high, at, seen, returned, before, nearBefore, outLines, backLines, gone, off, drawn: drawn.size, through: [out.through, back.through], passed: [out.passed, back.passed],
			wrongOut: out.heads.filter(h => h.drawn && low(h)).length, wrong: wrong.map(h => [h.line, Math.round(h.height * 100) / 100, h.mark] as const) };
	});
}
type Trip = Awaited<ReturnType<typeof outAndBack>>;
const told = (what: string, t: Trip) => tell(what, t.seen, { high: t.high, at: t.at, before: t.before, nearBefore: t.nearBefore, outLines: t.outLines, backLines: t.backLines, gone: t.gone, off: t.off, drawn: t.drawn, through: t.through, passed: t.passed, back: { ends: t.returned.ends, asked: t.returned.asked, bare: t.returned.rest.bare.length, drawnBare: t.returned.rest.drawnBare }, wrongOut: t.wrongOut, wrong: t.wrong.length, someWrong: t.wrong.slice(0, 6) }).say;

describe("one press from 100 to 25 percent in a note full of headings, and back", () => {
	for (const canvas of [false, true]) it(`Infinite canvas ${canvas ? "on" : "off"}: the pane is dressed in every painted frame, every height on record is the headings' own, and old ink is on its line, or waits for it until its row is drawn at 100 percent`, async () => {
		const warned: string[] = [], t = await outAndBack({ canvas, warned, down: true }), clean = await outAndBack({ canvas, lost: false, down: true }), say = told(`100 to 25, canvas ${canvas}`, t) + told(`100 to 25, canvas ${canvas}, not lost`, clean);
		dressed(`100 to 25, canvas ${canvas}, frames`, t.at, t.seen);
		expect([t.before.high, t.before.near?.line, t.before.far], `premise: the near stroke has its line, the far one and the highlight have none: ${say}`).toEqual([null, NEAR, null]);
		expect(Math.abs(t.nearBefore ?? 1e6), `premise: before the zoom the near stroke is painted on its line's middle, px: ${say}`).toBeLessThanOrEqual(1);
		expect(t.high, `premise: a heading in its look is higher than a line of plain text: ${say}`).toBeGreaterThan(35);
		expect(t.drawn, `premise: headings drawn at 25 percent: ${say}`).toBeGreaterThan(80);
		expect(warned.filter(w => w.startsWith("Handwriting:")), "the plugin had the editor's list to write").toEqual([]);
		expect(t.wrongOut, `headings drawn at 25 percent whose height on record there is not their own: ${say}`).toBe(0);
		expect(t.wrong, `those a second after the way back to 100: line, height, mark: ${say}`).toEqual([]);
		expect([t.outLines.high, t.outLines.near?.line, t.outLines.far], `the lines the strokes ride at 25 percent, the highlight and the far one none: ${say}`).toEqual([null, NEAR, null]);
		expect([t.backLines, t.gone!.before].map(l => [l.high, l.near?.line, l.far]), `and back at 100, a second after it and ${STILL} ms later, where nobody has drawn those two rows yet: ${say}`).toEqual([[null, NEAR, null], [null, NEAR, null]]);
		expect([t.gone!.high.line, t.gone!.far.line], `the lines of those two within ${WITHIN} ms once somebody has gone down to their rows: ${say}`).toEqual([HIGH, FAR]);
		expect([t.gone!.high.off, t.gone!.far.off].map(px => Math.abs(px ?? 1e6) <= 1), `each within 1 px of its row's middle: ${say}`).toEqual([true, true]);
		expect(Math.abs(t.off.near ?? 1e6), `how far the near stroke is painted off its line's middle, px: ${say}`).toBeLessThanOrEqual(1.5);
		expect([t.off.far, clean.off.far].map(px => Math.abs(px ?? 1e6) <= 1.5), `and the far one, there and with nothing lost: ${say}`).toEqual([true, true]);
	}, 120_000);
	it("with nobody told of the lines the headings go on record as low as plain text, so the cells above see it", async () => {
		const t = await outAndBack({ build: "untold" }), say = told("100 to 25, untold", t);
		expect(t.seen.rest.bare.length, say).toBeGreaterThan(0);
		expect(t.wrongOut, say).toBeGreaterThan(0);
		expect(t.wrong.length, `some of them still a second after the way back: ${say}`).toBeGreaterThan(0);
	}, 120_000);
	it("told only when the look is over, the headings are dressed and the page jumps: the word belongs into the look", async () => {
		const t = await outAndBack({ build: "late" }), { after, say } = tell("100 to 25, late", t.seen, { at: t.at });
		expect(after[0]!.bare, say).toEqual([]);
		expect(Math.max(...after.map(f => (f.y === null ? 1e6 : Math.abs(f.y - t.at)))), say).toBeGreaterThan(3);
	}, 120_000);
	it("a zoom that leaves the editor nothing to draw is as it was: no transaction for its look", async () => {
		const t = await outAndBack({ lost: false }), was = await outAndBack({ lost: false, build: "untold" }), say = told("100 to 25, not lost", t) + told("100 to 25, not lost, untold", was);
		expect(t.seen.ends.at(-1)!.behind || t.seen.ends.at(-1)!.untold, `premise: the editor told of its lines: ${say}`).toBe(false);
		expect([t.seen.asked, t.seen.rest.bare, t.seen.rest.scroll], say).toEqual([was.seen.asked, [], was.seen.rest.scroll]);
		expect(Math.abs(t.seen.rest.y! - t.at), say).toBeLessThanOrEqual(1);
	}, 120_000);
	for (const about of [581, 597]) it(`Infinite canvas off, about line ${about} of 600: the held line stands in the first painted frame where it stays, and where it is with nothing lost`, async () => {
		const land = (lost: boolean) => opened({ text: DENSE }, async note => {
			await note.hd("cursor", 4);
			const at = await aimed(note, nthOf(about));
			if (lost) await note.hd("lose");
			await note.hd("press", 0.25);
			await note.page.waitForTimeout(1000);
			return { at, seen: await note.hd<Seen>("seen") };
		});
		const t = await land(true), clean = await land(false), { after, say: first } = tell(`100 to 25 at the end, about ${about}`, t.seen, { at: t.at }), say = first + tell(`100 to 25 at the end, about ${about}, not lost`, clean.seen, { at: clean.at }).say;
		const end = t.seen.ends.at(-1)!;
		expect([end.behind, end.untold, clean.seen.ends.at(-1)!.untold], `premise: chosen, not drawn, not told; and the control told: ${say}`).toEqual([true, true, false]);
		expect([after.filter(f => f.bare.length > 0).length, t.seen.rest.drawnBare], `frames with a heading as plain text: ${say}`).toEqual([0, 0]);
		expect(Math.max(...after.map(f => (f.y === null ? 1e6 : Math.abs(f.y - t.seen.rest.y!)))), `the furthest off its last place, px, in a painted frame: ${say}`).toBeLessThanOrEqual(1);
		expect(Math.abs(t.seen.rest.y! - clean.seen.rest.y!), `beside where it is with nothing lost, px: ${say}`).toBeLessThanOrEqual(2);
	}, 120_000);
	it("a zoom that holds no line: the headings are dressed and the page keeps the scroll its settle ended at", async () => {
		const t = await outAndBack({ unheld: true }), say = told("100 to 25, no line held", t), end = t.seen.ends.at(-1)!;
		expect([end.held, end.behind], `premise: no line held, lines not drawn: ${say}`).toEqual([false, true]);
		expect(t.seen.frames.filter(f => Math.abs(f.k - 0.25) < 0.01 && f.bare.length > 0).length, say).toBe(0);
		expect(Math.abs(t.seen.rest.scroll - end.scroll), say).toBeLessThanOrEqual(1);
	}, 120_000);
	for (const first of ["drawn", "drawn and measured"] as const) it(`the lines ${first} by somebody else before the look: it tells of them all the same`, async () => {
		const t = await outAndBack({ first }), say = told(`100 to 25, ${first} by somebody else`, t);
		dressed(`100 to 25, ${first} by somebody else, frames`, t.at, t.seen);
		expect(t.wrong, say).toEqual([]);
	}, 120_000);
	it("and with only the lines the look draws itself told of, those stand there as plain text, so these two cells see it", async () => {
		const t = await outAndBack({ first: "drawn", build: "not looked for" }), say = told("100 to 25, drawn by somebody else, not looked for", t);
		expect(t.seen.rest.bare.length, say).toBeGreaterThan(0);
	}, 120_000);
	it("a letter typed on a heading above a stroke after the zoom leaves the stroke on its line", async () => {
		const t = await outAndBack({ type: 15 }), say = told("100 to 25, a letter", t);
		expect(t.backLines.near?.line, say).toBe(NEAR);
		expect(Math.abs(t.off.near ?? 1e6), `how far the stroke is painted off its line's middle, px: ${say}`).toBeLessThanOrEqual(1.5);
	}, 120_000);
});

it.runIf(OUT)("the heights on record after a quick way back", async () => {
	for (const build of ["real", "untold"] as const) for (const rest of [0, 1000]) told(`not lost, ${rest} ms at 25, ${build}`, await outAndBack({ lost: false, rest, build }));
	for (const build of ["real", "untold"] as const) told(`a letter, ${build}`, await outAndBack({ type: 15, build }));
	told("lost, 0 ms at 25, real", await outAndBack({ rest: 0 }));
}, 300_000);
