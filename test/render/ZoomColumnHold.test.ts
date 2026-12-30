import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { CDPSession, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { penStroke } from "./cdpPen";
import { launch, stylesCss, type Browser } from "./harness";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Look, Mount, Off, Saved, ZoomColumnPage } from "./zoomColumnHoldPage";

const HOST_CSS = `
body { margin: 0; background: #fff; color: #222; --font-ui-smaller: 12px; --file-folding-offset: 24px; --background-primary: #fff; --text-normal: #222; --text-faint: #aaa; }
.markdown-source-view.mod-cm6 .cm-scroller { padding: 32px; overflow-y: auto; overflow-x: hidden; }
.markdown-source-view.mod-cm6 .cm-content { font-family: Arial, sans-serif; font-size: var(--test-font, 16px); line-height: 1.5; }
.markdown-source-view.mod-cm6 .cm-gutters { flex: 0 0 auto; background-color: transparent; color: var(--text-faint) !important; border-right: none !important; margin-inline-end: var(--file-folding-offset); font-size: var(--font-ui-smaller); z-index: 1; font-variant: tabular-nums; }
.markdown-source-view.mod-cm6 .cm-line { position: relative; padding: 0; }
.inline-title { font-size: 2em; font-weight: 700; line-height: 1.2; margin-block-end: 0.5em; }
`;
const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");

let browser: Browser;
let script = "";
const open: Page[] = [];

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./zoomColumnHoldPage.ts", import.meta.url))],
		bundle: true, write: false, platform: "browser", format: "iife", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
	});
	script = out.outputFiles[0]!.text;
	browser = await launch();
}, 120_000);
afterEach(async () => {
	for (const p of open.splice(0)) await p.context().close();
});
afterAll(async () => {
	await browser?.close();
});

interface Note {
	cdp: CDPSession;
	errors: string[];
	zc: <K extends keyof ZoomColumnPage>(k: K, ...a: Parameters<ZoomColumnPage[K]>) => Promise<Awaited<ReturnType<ZoomColumnPage[K]>>>;
}

async function note(m: Mount, minimal = false): Promise<Note> {
	const context = await browser.newContext({ viewport: { width: 1100, height: 640 }, deviceScaleFactor: 2 });
	const p = await context.newPage();
	open.push(p);
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(String(e)));
	await p.setContent('<!doctype html><meta charset=utf-8><body class="theme-light">');
	await p.addStyleTag({ content: REAL_OBSIDIAN_CSS + HOST_CSS });
	if (minimal) await p.addStyleTag({ content: MINIMAL_CSS });
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	const zc = ((k: string, ...a: unknown[]) =>
		p.evaluate(([key, args]) => (window as unknown as { zc: Record<string, (...x: unknown[]) => unknown> }).zc[key]!(...args), [k, a] as const)) as Note["zc"];
	await zc("mount", m);
	return { cdp: await context.newCDPSession(p), errors, zc };
}

async function ink(n: Note, green = false): Promise<void> {
	await n.zc("pen", green);
	const [x, y, w, h] = (await n.zc("box", green ? "coffees" : await n.zc("circled"))) as [number, number, number, number];
	const at = (i: number): { x: number; y: number } => {
		if (green) return { x: x + (w * i) / 24, y: y + h - 1 };
		const a = -2.2 + (i / 24) * Math.PI * 2.1;
		return { x: x + w / 2 + (w / 2 + 6) * Math.cos(a), y: y + h / 2 + 13 * Math.sin(a) };
	};
	await penStroke(n.cdp, Array.from({ length: 25 }, (_, i) => at(i)), { pressure: 0.5 });
	await n.zc("quiet", 700);
}

async function written(m: Mount, first: number, minimal = false): Promise<{ n: Note; was: Look }> {
	const n = await note({ ...m, pane: first }, minimal);
	await ink(n);
	if (first !== m.pane) await n.zc("width", m.pane);
	const was = await n.zc("look");
	expect(was.circle, "premise: the circle is drawn and in view").toBeInstanceOf(Array);
	return { n, was };
}

type Step = readonly ["fingers", number] | readonly ["wheel", number] | readonly ["button", "+" | "-" | "100%" | "Fit"];
async function go(n: Note, step: Step): Promise<Look> {
	if (step[0] === "fingers") await n.zc("pinch", step[1]);
	else if (step[0] === "button") await n.zc("button", step[1]);
	else {
		for (let i = 0; i < Math.abs(step[1]); i++) await n.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 400, y: 300, deltaX: 0, deltaY: step[1] > 0 ? -100 : 100, modifiers: 2 });
		await n.zc("quiet");
	}
	return n.zc("look");
}

const stays = (now: Off, was: Off): boolean => now === "away" || (Array.isArray(now) && Array.isArray(was) && Math.abs(now[0] - was[0]) <= 3 && Math.abs(now[1] - was[1]) <= 3);
const crossed = (now: Look, was: Look, names: readonly string[]): string[] => names.filter((_, i) => now.rows[i] !== was.rows[i]);
const said = (words: readonly string[]): string => (words.length ? `, ${words.length} WORDS ON ANOTHER ROW, from "${words[0]}" on` : "");

const CLEAR = 2;
async function clear<T extends { was: Look }>(at: (font: number) => Promise<T>): Promise<T> {
	const tried: string[] = [];
	for (const font of [16, 15, 17, 14, 18, 13, 19]) {
		const w = await at(font);
		tried.push(`${font} px: ${w.was.spare}`);
		if (w.was.spare < CLEAR) continue;
		console.log(`ZOOM_COLUMN text ${w.was.column} px wide, nearest row by text size: ${tried.join(", ")}`);
		return w;
	}
	throw new Error(`no text size keeps every row ${CLEAR} px from wrapping another way (${tried.join(", ")}): this cell needs another pane or text`);
}

async function holds(n: Note, was: Look, steps: readonly Step[]): Promise<void> {
	expect(was.circle, "premise: the circle stands to its word before the first step").toBeInstanceOf(Array);
	const names = await n.zc("names"), seen: string[] = [], wrong: string[] = [];
	let zoomed = 0, seenCircle = 0;
	for (const step of steps) {
		const s = await go(n, step), gone = crossed(s, was, names);
		const name = `${step.join(" ")}: at ${Math.round(s.k * 100)} percent, text ${s.column} px, circle off by ${JSON.stringify(s.circle)}${said(gone)}`;
		seen.push(name);
		zoomed = Math.max(zoomed, s.k);
		if (Array.isArray(s.circle)) seenCircle++;
		if (gone.length || s.column !== was.column || !stays(s.circle, was.circle)) wrong.push(name);
	}
	expect(zoomed, `premise: the note was zoomed (${seen.join("; ")})`).toBeGreaterThan(1.3);
	expect(wrong, `text ${was.column} px before the first zoom, its nearest row ${was.spare} px from wrapping another way`).toEqual([]);
	expect(seenCircle, `premise: the circle's word was in view (${seen.join("; ")})`).toBeGreaterThanOrEqual(3);
	expect(n.errors).toEqual([]);
}

const IN_AND_BACK: readonly Step[] = [["fingers", 1.6], ["fingers", 1.1], ["fingers", 1], ["fingers", 0.6], ["fingers", 1]];
const EVERY_ROAD: readonly Step[] = [
	["fingers", 1.4], ["fingers", 3], ...IN_AND_BACK, ["wheel", 4], ["wheel", -3], ["button", "100%"],
	["button", "+"], ["button", "+"], ["button", "-"], ["button", "-"], ["button", "Fit"], ["fingers", 1.6], ["button", "100%"],
];

describe("a zoomed regular note keeps every word on its row", () => {
	for (const minimal of [false, true]) for (const readable of [true, false]) {
		const theme = `${minimal ? "Minimal" : "Obsidian's theme"}, readable line length ${readable ? "on" : "off"}`, road = minimal || !readable ? IN_AND_BACK : EVERY_ROAD;
		it(`${theme}: written on in a narrower pane`, async () => {
			const { n, was } = await clear((font) => written({ pane: 800, numbers: false, readable, font }, 620, minimal));
			await holds(n, was, road);
		});
		it(`${theme}: with line numbers, in its own pane`, async () => {
			const { n, was } = await clear((font) => written({ pane: 900, numbers: true, readable, font }, 900, minimal));
			await holds(n, was, road);
		});
	}

	it("Infinite canvas on, written on in a narrower pane", async () => {
		const { n, was } = await clear((font) => written({ pane: 800, numbers: false, readable: true, canvas: true, font }, 620));
		await holds(n, was, IN_AND_BACK);
	});

	it("a pane with no room for the ink's width: the pane's own lines, zoomed or not", async () => {
		const { n, was } = await clear((font) => written({ pane: 620, numbers: false, readable: true, font }, 900));
		expect(was.column, "premise: narrower than the 700 px it was written at").toBeLessThan(600);
		const names = await n.zc("names"), wrong: string[] = [];
		for (const step of IN_AND_BACK) {
			const gone = crossed(await go(n, step), was, names);
			if (gone.length) wrong.push(`${step.join(" ")}${said(gone)}`);
		}
		expect(wrong).toEqual([]);
	});
});

it("KNOWN FAULT, pinned as it is: zoomed out a row may wrap another way, and a circle there stands on other words; one drawn then is saved beside its word", async () => {
	const OUT: Step = ["fingers", 0.6133];
	const m: Mount = { pane: 640, numbers: false, readable: true }, n = await note(m), beside = m.pane - (await n.zc("look")).column;
	const names = await n.zc("names"), near = (await n.zc("near", 440, 690, 0.4)).slice(0, 12);
	let found: { pane: number; word: string; by: number } | undefined;
	for (const width of near) {
		await n.zc("width", width + beside);
		const was = await n.zc("look"), out = await go(n, OUT);
		await go(n, ["button", "100%"]);
		const i = names.findIndex((w, j) => w.length > 4 && names.findIndex((x) => x.includes(w)) === j && out.rows[j] === was.rows[j] && Math.abs(out.lefts[j]! - was.lefts[j]!) > 20);
		if (i < 0) continue;
		found = { pane: width + beside, word: names[i]!, by: out.lefts[i]! - was.lefts[i]! };
		break;
	}
	if (!found) throw new Error(`THIS CELL PROVES NOTHING HERE: zoomed out, no row wrapped another way and carried a word along at any of the ${near.length} text widths tried (${near.join(", ")} px). Either the known fault is mended: then this cell goes, and the cells above need no \`clear\`. Or this browser's letters need other widths`);
	const { pane, word, by } = found, at = (o: Off, x: number): boolean => Array.isArray(o) && Math.abs(o[0] - x) <= 3 && Math.abs(o[1]) <= 3;
	console.log(`ZOOM_COLUMN KNOWN FAULT: a pane of ${pane} px, "${word}" carried ${by.toFixed(1)} px along its row while zoomed out`);

	const look = async (x: Note, step?: Step): Promise<Look> => {
		if (step) await go(x, step);
		await x.zc("top");
		return x.zc("look");
	};
	const { n: before, was } = await written({ ...m, pane, word }, pane), out = await look(before, OUT), back = await look(before, ["button", "100%"]);
	expect(out.k, "premise: zoomed out").toBeLessThan(0.9);
	expect([was.circle, back.circle].map((o) => at(o, 0)), `drawn at 100 percent: on its word there, before and after (${JSON.stringify([was.circle, back.circle])})`).toEqual([true, true]);
	expect(at(out.circle, by), `and zoomed out the word stands ${by.toFixed(1)} px from its circle: ${JSON.stringify(out.circle)}`).toBe(true);

	const small = await note({ ...m, pane, word });
	await look(small, OUT);
	await ink(small);
	const drawn = await look(small), full = await look(small, ["button", "100%"]), again = await note({ ...m, pane, word, saved: await small.zc("saved") });
	await again.zc("quiet", 700);
	const opened = await look(again);
	expect(at(drawn.circle, 0), `drawn zoomed out: on its word there (${JSON.stringify(drawn.circle)})`).toBe(true);
	expect([full.circle, opened.circle].map((o) => at(o, -by)), `and at 100 percent, and opened again, the word stands ${(-by).toFixed(1)} px from it: ${JSON.stringify([full.circle, opened.circle])}`).toEqual([true, true]);
	expect([...n.errors, ...before.errors, ...small.errors, ...again.errors]).toEqual([]);
});

describe("back at 100 percent by any road, the text starts where it did", () => {
	for (const minimal of [false, true]) for (const numbers of [false, true]) for (const pane of [800, 960]) it(`${minimal ? "Minimal" : "Obsidian's theme"}, line numbers ${numbers ? "on" : "off"}, a pane of ${pane}, written on in a narrower one`, async () => {
		const { n } = await written({ pane, numbers, readable: true }, 620, minimal);
		const was = await n.zc("left"), roads: Record<string, readonly Step[]> = {
			"fingers in and back": [["fingers", 1.6], ["fingers", 1.1], ["fingers", 1]], "fingers out and back": [["fingers", 0.6], ["fingers", 1]],
			"plus and minus": [["button", "+"], ["button", "-"]], "fingers in, the 100% button": [["fingers", 1.6], ["button", "100%"]],
		};
		const seen: Record<string, number> = {};
		for (const [road, steps] of Object.entries(roads)) {
			let k = 0;
			for (const s of steps) k = (await go(n, s)).k;
			expect(k, `premise: ${road} ends at 100 percent`).toBeCloseTo(1, 6);
			seen[road] = Math.round(await n.zc("left") - was);
		}
		expect(Object.entries(seen).filter(([, by]) => Math.abs(by) > 1), `moved by, px, from ${was}`).toEqual([]);
	});

	for (const minimal of [false, true]) it(`${minimal ? "Minimal" : "Obsidian's theme"}: and stays there after the 100% button, Fit, a theme switch and a pane resize`, async () => {
		const m: Mount = { pane: 960, numbers: false, readable: true };
		const { n } = await written(m, 620, minimal), { n: plain } = await written(m, 620, minimal);
		await go(n, ["fingers", 1.6]);
		await go(n, ["fingers", 1.1]);
		expect((await go(n, ["fingers", 1])).k, "premise: back at 100 percent").toBeCloseTo(1, 6);
		const off: string[] = [], check = async (name: string): Promise<void> => {
			const [a, b] = [await n.zc("left"), await plain.zc("left")];
			if (Math.abs(a - b) > 1) off.push(`${name}: ${a}, never zoomed ${b}`);
		};
		await check("after the pinch");
		for (const on of [true, false]) {
			for (const x of [n, plain]) await x.zc("dark", on);
			await check(on ? "dark" : "light again");
		}
		for (const px of [860, 960]) {
			for (const x of [n, plain]) await x.zc("width", px);
			await check(`a pane of ${px}`);
		}
		await go(n, ["button", "100%"]);
		await check("the 100% button");
		await go(n, ["fingers", 1.6]);
		await go(n, ["button", "Fit"]);
		await go(n, ["button", "100%"]);
		await check("Fit, then the 100% button");
		expect(off).toEqual([]);
	});
});

describe("something changes while the note is zoomed", () => {
	const narrow: Mount = { pane: 800, numbers: false, readable: true };

	it("the pane gets narrower and still has room, then loses it, then has it again", async () => {
		const { n, was } = await written(narrow, 620);
		await go(n, ["fingers", 1.6]);
		await n.zc("width", 700);
		expect((await n.zc("look")).rows, "700 px has room for 541").toBe(was.rows);
		await n.zc("width", 560);
		await go(n, ["button", "100%"]);
		const small = await n.zc("look");
		const { n: plain, was: before } = await written(narrow, 620);
		await plain.zc("width", 560);
		const never = await plain.zc("look");
		expect(never.rows, "premise: 560 px has no room for 541").not.toBe(before.rows);
		expect(small.rows, "no room: the lines of that pane").toBe(never.rows);
		await go(n, ["fingers", 1.6]);
		await n.zc("width", 800);
		expect((await n.zc("look")).rows, "room again, while zoomed").toBe(was.rows);
		expect((await go(n, ["button", "100%"])).rows, "and at 100 percent").toBe(was.rows);
	});

	it("line numbers go on and off", async () => {
		const { n, was } = await written({ ...narrow, pane: 900 }, 620);
		await go(n, ["fingers", 1.6]);
		for (const on of [true, false]) {
			await n.zc("lineNumbers", on);
			expect((await n.zc("look")).rows, `numbers ${on ? "on" : "off"}, zoomed`).toBe(was.rows);
			expect((await go(n, ["button", "100%"])).rows, `numbers ${on ? "on" : "off"}, 100 percent`).toBe(was.rows);
			await go(n, ["fingers", 1.6]);
		}
	});

	it("the text size: the lines wrap as they did, larger", async () => {
		const { n, was } = await written(narrow, 620);
		await go(n, ["fingers", 1.6]);
		await n.zc("font", 18);
		const big = await n.zc("look");
		expect(big.column, "premise: the text is held wider at a larger size").toBeGreaterThan(was.column + 40);
		expect(big.rows, "zoomed").toBe(was.rows);
		expect((await go(n, ["button", "100%"])).rows, "at 100 percent").toBe(was.rows);
	});

	it("the note's first ink, with line numbers", async () => {
		const { n, was } = await clear(async (font) => {
			const n = await note({ pane: 900, numbers: true, readable: true, font });
			await go(n, ["fingers", 1.5709]);
			await n.zc("pick");
			return { n, was: await n.zc("look") };
		});
		await ink(n);
		const drawn = await n.zc("look");
		expect(drawn.rows, "right after the ink").toBe(was.rows);
		await holds(n, drawn, IN_AND_BACK);
	});
});

describe("ink written while zoomed, and a note that opens zoomed", () => {
	const wide: Mount = { pane: 800, numbers: false, readable: true };

	it("a word underlined at 160 percent is the word underlined at 100, and after the note is opened again", async () => {
		const { n } = await written(wide, 620);
		await go(n, ["fingers", 1.5709]);
		await ink(n, true);
		const at = (await n.zc("look")).line;
		expect(at, "premise: the line is drawn and in view").toBeInstanceOf(Array);
		const close = (l: Look): boolean => Array.isArray(l.line) && stays(l.line, at);
		const back = await go(n, ["button", "100%"]);
		expect(close(back), `at 100 percent: off by ${JSON.stringify(back.line)}, was ${JSON.stringify(at)}`).toBe(true);
		const saved: Saved = await n.zc("saved");
		for (const pane of [800, 620]) {
			const again = await note({ ...wide, pane, saved });
			await again.zc("quiet", 700);
			const l = await again.zc("look");
			expect(close(l), `opened again in ${pane} px: off by ${JSON.stringify(l.line)}`).toBe(true);
		}
	});

	for (const [name, first] of [["in this pane", 900], ["in a narrower pane", 640]] as const) it(`line numbers on, written ${name}, left at 120 percent and come back to: its ink and what is written there`, async () => {
		const { n, was } = await written({ pane: 900, numbers: true, readable: true }, first);
		await go(n, ["fingers", 1.3]);
		await n.zc("open", "other.md");
		await n.zc("open", "trip.md");
		const back = await n.zc("look");
		expect(back.k, "premise: it opens zoomed, as it was left").toBeGreaterThan(1.1);
		expect(back.rows).toBe(was.rows);
		expect(stays(back.circle, was.circle) && back.circle !== "away", `the circle off by ${JSON.stringify(back.circle)}`).toBe(true);
		await ink(n, true);
		const at = (await n.zc("look")).line;
		expect(at, "premise: the line is drawn and in view").toBeInstanceOf(Array);
		const end = (await go(n, ["button", "100%"])).line;
		expect(end !== "away" && stays(end, at), `at 100 percent: off by ${JSON.stringify(end)}, was ${JSON.stringify(at)}`).toBe(true);
	});

	it("opened at 160 percent: the rows it has at 100", async () => {
		const { n, was, font } = await clear(async (font) => ({ ...(await written({ ...wide, font }, 620)), font }));
		const saved: Saved = await n.zc("saved");
		const again = await note({ ...wide, font, saved, zoom: 1.6 });
		await again.zc("quiet", 700);
		const l = await again.zc("look");
		expect(l.k, "premise: it opened zoomed").toBeCloseTo(1.6, 2);
		expect(l.rows).toBe(was.rows);
		expect(stays(l.circle, was.circle), `circle off by ${JSON.stringify(l.circle)}`).toBe(true);
		await holds(again, was, IN_AND_BACK);
	});

	it("opened at 160 percent, then the 100% button: ink written there keeps its line of text", async () => {
		const { n } = await written(wide, 620);
		const again = await note({ ...wide, saved: await n.zc("saved"), zoom: 1.6 });
		await again.zc("quiet", 700);
		expect((await again.zc("look")).k, "premise: it opened zoomed").toBeCloseTo(1.6, 2);
		const { k, column } = await go(again, ["button", "100%"]);
		expect(k, "premise: at 100 percent").toBe(1);
		expect(await again.zc("goesBy"), "the lines go by the text's width").toBe(column);
		await ink(again, true);
		const at = (await again.zc("look")).line;
		expect(at, "premise: the line is drawn and in view").toBeInstanceOf(Array);
		expect((await again.zc("stored")).strokes, "both inks are written down with a line of that width").toEqual([column, column]);
		const last = await note({ ...wide, saved: await again.zc("saved") });
		await last.zc("quiet", 700);
		const { line } = await last.zc("look");
		expect(line !== "away" && stays(line, at), `opened again: off by ${JSON.stringify(line)}, was ${JSON.stringify(at)}`).toBe(true);
	});
});

describe("the pane changes while the note is zoomed, then ink is written", () => {
	for (const numbers of [false, true]) for (const [how, from, to] of [["wider", 700, 1000], ["narrower", 900, 620]] as const) it(`the note's first ink, the pane ${how}, line numbers ${numbers ? "on" : "off"}`, async () => {
		const m: Mount = { pane: from, numbers, readable: true }, n = await note(m);
		await go(n, ["fingers", 1.3]);
		await n.zc("width", to);
		const word = await n.zc("pick"), bare = await n.zc("look");
		await ink(n);
		const drawn = await n.zc("look");
		expect(drawn.circle, "premise: the circle is drawn and in view").toBeInstanceOf(Array);
		expect(drawn.rows, "the ink wraps nothing anew").toBe(bare.rows);
		const end = await go(n, ["button", "100%"]), width = end.column;
		expect(await n.zc("stored"), `the text is ${width} px wide at 100 percent`).toMatchObject({ note: width, strokes: [width] });
		const on = (o: Off): boolean => Array.isArray(o) && Math.abs(o[0]) <= 3 && Math.abs(o[1]) <= 3;
		expect(on(end.circle), `at 100 percent: off by ${JSON.stringify(end.circle)}`).toBe(true);
		const saved: Saved = await n.zc("saved");
		for (const pane of [to, 1000]) {
			const again = await note({ ...m, pane, saved, word });
			await again.zc("quiet", 700);
			const l = await again.zc("look");
			expect(on(l.circle), `opened again in ${pane} px: off by ${JSON.stringify(l.circle)}`).toBe(true);
		}
	});

	it("the note's first ink at 300 percent, the pane 16 px wider in one step", async () => {
		const n = await note({ pane: 700, numbers: false, readable: true });
		const small = await n.zc("letter"), k = (await go(n, ["fingers", 3.3])).k;
		expect(k, "premise: far zoomed in").toBeGreaterThan(2.5);
		await n.zc("width", 716);
		expect(await n.zc("letter"), "premise: the editor measures a character as large as it is drawn").toBeGreaterThan(small * 2);
		await n.zc("pick");
		await ink(n);
		const { column } = await go(n, ["button", "100%"]);
		expect(await n.zc("stored"), `the text is ${column} px wide at 100 percent`).toMatchObject({ note: column, strokes: [column] });
		expect(await n.zc("goesBy"), "and so do the lines the ink is on").toBe(column);
	});

	it("the same as a slow drag: written down as in a note that is not zoomed", async () => {
		const widths = async (zoom: boolean): Promise<unknown> => {
			const n = await note({ pane: 700, numbers: false, readable: true });
			if (zoom) await go(n, ["fingers", 3.3]);
			for (let px = 702; px <= 716; px += 2) await n.zc("width", px);
			await n.zc("pick");
			await ink(n);
			return n.zc("stored");
		};
		expect(await widths(true)).toEqual(await widths(false));
	});

	for (const font of [20, 14]) it(`the text size goes from 16 to ${font}, then the note's first ink`, async () => {
		const m: Mount = { pane: 1000, numbers: false, readable: true }, n = await note(m);
		await go(n, ["fingers", 1.6]);
		await n.zc("font", font);
		const word = await n.zc("pick"), bare = await n.zc("look");
		await ink(n);
		const drawn = await n.zc("look");
		expect(drawn.circle, "premise: the circle is drawn and in view").toBeInstanceOf(Array);
		expect(drawn.rows, "the ink wraps nothing anew").toBe(bare.rows);
		const end = await go(n, ["button", "100%"]);
		expect(end.rows, "at 100 percent").toBe(bare.rows);
		expect(await n.zc("stored"), `the text is ${end.column} px wide at ${font} px`).toMatchObject({ strokes: [end.column], sizes: [font] });
		const again = await note({ ...m, font, word, saved: await n.zc("saved") });
		await again.zc("quiet", 700);
		const l = await again.zc("look");
		expect(l.rows, "opened again").toBe(bare.rows);
		expect(Array.isArray(l.circle) && Math.abs(l.circle[0]) <= 3 && Math.abs(l.circle[1]) <= 3, `opened again: off by ${JSON.stringify(l.circle)}`).toBe(true);
	});

	for (const [how, from, to, first] of [["the first ink, a wider pane", 700, 1000, 0], ["the first ink, a narrower pane", 900, 620, 0], ["the first ink, a pane 16 px wider", 700, 716, 0], ["ink beside older ink, a narrower pane", 800, 560, 620]] as const) it(`${how}, then a line typed above it: as in a note that is not zoomed`, async () => {
		const walk = async (zoom: boolean): Promise<{ typed: Off; undone: Off; again: Off; left: Off }> => {
			const m: Mount = { pane: from, numbers: false, readable: true };
			const n = first ? (await written(m, first)).n : await note(m);
			if (zoom) await go(n, ["fingers", 1.3]);
			await n.zc("width", to);
			const word = await n.zc("pick");
			await ink(n, first > 0);
			const at = async (x: Note): Promise<Off> => (await x.zc("look"))[first ? "line" : "circle"];
			expect(await at(n), "premise: the ink is drawn, its word in view").toBeInstanceOf(Array);
			const down = await n.zc("stored");
			await n.zc("type", "Bring a warm coat.");
			expect(await n.zc("stored"), "written down as before the line was typed").toEqual(down);
			const left: Saved = await n.zc("saved");
			if (zoom) await go(n, ["button", "100%"]);
			const typed = await at(n), saved: Saved = await n.zc("saved");
			if (zoom) await go(n, ["fingers", 1.3]);
			await n.zc("type", null);
			if (zoom) await go(n, ["button", "100%"]);
			const undone = await at(n), opened: Off[] = [];
			for (const file of [saved, left]) {
				const again = await note({ ...m, pane: to, saved: file, word });
				await again.zc("quiet", 700);
				opened.push(await at(again));
			}
			return { typed, undone, again: opened[0]!, left: opened[1]! };
		};
		const zoomed = await walk(true), never = await walk(false);
		for (const k of ["typed", "undone", "again", "left"] as const) {
			expect(never[k], `premise: in view, ${k}`).toBeInstanceOf(Array);
			expect(stays(zoomed[k], never[k]), `${k}: off by ${JSON.stringify(zoomed)}, never zoomed ${JSON.stringify(never)}`).toBe(true);
		}
	});

	it("a note that has ink: the next ink is written down with the width the text stands at", async () => {
		const { n } = await written({ pane: 800, numbers: false, readable: true }, 620);
		await go(n, ["fingers", 1.6]);
		await n.zc("width", 560);
		await ink(n, true);
		const end = await go(n, ["button", "100%"]);
		expect((await n.zc("stored")).strokes[1], "the second stroke's width").toBe(end.column);
	});
});

it("a note that is never zoomed: its hold is asked four times and written as before, and nothing is laid out for it", async () => {
	const n = await note({ pane: 620, numbers: true, readable: true });
	await n.zc("meter");
	await ink(n);
	await n.zc("width", 800);
	await n.zc("width", 700);
	const c = await n.zc("count");
	console.log("ZOOM_COLUMN never zoomed " + JSON.stringify(c));
	expect(c.natural).toBe(0);
	expect(c.asked).toBeLessThanOrEqual(4);
	expect(c.paneWrites).toBeLessThanOrEqual(7);
});
