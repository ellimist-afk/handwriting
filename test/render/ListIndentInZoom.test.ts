import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Mount, Read, Word } from "./listIndentZoomPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const EXTRA_CSS = `body{--file-line-width:700px;--file-margins:32px 32px;margin:0;background:#fff;overflow:hidden;font-family:Arial,sans-serif}
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins);font-family:inherit}
.markdown-source-view.mod-cm6 .cm-line>*{text-indent:0}
.markdown-source-view.mod-cm6 .cm-indent{min-width:36px;display:inline-block}`;

const LONG = "the ferry leaves at nine and the last crates go up the steps while somebody counts them aloud, so be there before the bell rings twice";
const KINDS = [`- ${LONG}`, `\t- ${LONG}`, `\t\t- ${LONG}`, `- [ ] ${LONG}`, `1. ${LONG}`, `> ${LONG}`, `> - ${LONG}`];
const HEAD = "Notes of the day\n\n";
const MIDDLE = `Notes of the day${"\n".repeat(14)}`, AT = 15;

type Note = Mount & { minimal?: boolean };
let script = "", minimal = "";
const browsers = new Map<number, Browser>();
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./listIndentZoomPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	minimal = readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8");
	for (const dpr of [1, 2]) browsers.set(dpr, await chromium.launch({ headless: true, args: [`--force-device-scale-factor=${dpr}`] }));
}, 180_000);
afterAll(async () => { for (const b of browsers.values()) await b.close(); });

const call = <T>(p: Page, m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).lists[m](...a), [m, a] as const) as Promise<T>;
async function note<T>({ minimal: theme, ...m }: Note, run: (page: Page, start: Read) => Promise<T>, dpr = 2): Promise<T> {
	const context = await browsers.get(dpr)!.newContext({ viewport: null }), page = await context.newPage(), errors: string[] = [];
	try {
		page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + (theme ? minimal : "") + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		const got = await run(page, await call<Read>(page, "mount", m));
		expect(errors).toEqual([]);
		return got;
	} finally { await context.close(); }
}
const plain = (m: Note, dpr = 2) => note(m, async (_, start) => start, dpr);
async function type(page: Page, text: string): Promise<Read> {
	await call(page, "caretAtEnd");
	await page.keyboard.insertText(text);
	return call<Read>(page, "rest");
}

const say = (w: Word) => `line ${w.line} "${w.word}" row ${w.row} at ${w.x.toFixed(1)},${w.y.toFixed(1)}`;
function sameWords(got: Read, want: Read, what: string, px = 1): void {
	const key = (r: Read) => { const seen = new Map<string, number>(); return new Map(r.words.map(w => { const n = (seen.get(`${w.line} ${w.word}`) ?? 0) + 1; seen.set(`${w.line} ${w.word}`, n); return [`${w.line} ${w.word} ${n}`, w]; })); };
	const a = key(got), b = key(want), both = [...a.keys()].filter(k => b.has(k));
	expect(both.length, "premise: the two notes draw the same words").toBeGreaterThan(20);
	const off = both.map(k => [a.get(k)!, b.get(k)!] as const).filter(([g, w]) => g.row !== w.row || Math.abs(g.x - w.x) > px || Math.abs(g.y - w.y) > px);
	expect.soft(off.map(([g, w]) => `${say(g)}, never zoomed ${say(w)}`).slice(0, 4), `${what}: ${off.length} of ${both.length} words stand elsewhere`).toEqual([]);
}
function hangs(r: Read, what: string, px = 1): void {
	for (const line of new Set(r.words.filter(w => w.row > 0).map(w => w.line))) {
		const words = r.words.filter(w => w.line === line), first = words.find(w => w.word === "the")!;
		for (const row of new Set(words.map(w => w.row))) if (row > 0) expect.soft(Math.abs(words.find(w => w.row === row)!.x - first.x), `${what}: line ${line}, row ${row + 1} from the first letter of the text, px of the note`).toBeLessThanOrEqual(px);
	}
}

describe("typed in a zoomed note", () => {
	const WHERE: [string, Partial<Note>][] = [["", {}], [", Infinite canvas", { canvas: true }], [", a theme that centres its own lines", { minimal: true }]];
	for (const [name, on] of WHERE) for (const k of [2, 1.3, 0.5, 0.75]) it(`every kind of line at ${k * 100} percent${name}, and at 100 after it`, async () => {
		const want = await plain({ text: HEAD + KINDS.join("\n"), ...on });
		hangs(want, "premise: never zoomed");
		expect(new Set(want.words.filter(w => w.row > 0).map(w => w.line)).size, "premise: every line has two rows").toBe(KINDS.length);
		await note({ text: HEAD, ...on }, async page => {
			expect((await call<Read>(page, "bar", k)).k, "premise: zoomed").toBeCloseTo(k, 6);
			const zoomed = await type(page, KINDS.join("\n"));
			hangs(zoomed, "while zoomed", k < 1 ? 1.5 : 1);
			if (k > 1) sameWords(zoomed, want, "while zoomed");
			await call(page, "home", 60);
			sameWords(await call<Read>(page, "read"), want, "back at 100 percent");
		});
	}, 120_000);

	it("a letter more in a line that was there before the zoom", async () => {
		const text = HEAD + KINDS.join("\n"), want = await plain({ text: `${text} x` });
		await note({ text }, async page => {
			await call(page, "bar", 2);
			sameWords(await type(page, " x"), want, "while zoomed");
			await call(page, "home", 60);
			sameWords(await call<Read>(page, "read"), want, "back at 100 percent");
		});
	}, 120_000);

	it("two fingers instead of the zoom bar", async () => {
		const want = await plain({ text: HEAD + KINDS.join("\n") });
		await note({ text: HEAD }, async page => {
			expect((await call<Read>(page, "pinch", 2)).k, "premise: zoomed in").toBeGreaterThan(1.5);
			sameWords(await type(page, KINDS.join("\n")), want, "while zoomed");
			await call(page, "pinch", 0.3);
			await call(page, "home", 60);
			sameWords(await call<Read>(page, "read"), want, "back at 100 percent");
		});
	}, 120_000);

	it("a screen of whole pixels: the letters of a zoomed-out note are laid out again, and at 100 percent the indent is the true one", async () => {
		const want = await plain({ text: HEAD + KINDS.join("\n") }, 1);
		await note({ text: HEAD }, async page => {
			await call(page, "bar", 0.5);
			await type(page, KINDS.join("\n"));
			await call(page, "bar", 2);
			hangs(await call<Read>(page, "read"), "on to 200 percent");
			await call(page, "home", 60);
			const got = await call<Read>(page, "read");
			sameWords(got, want, "back at 100 percent");
			expect(got.indents, "the very indents of a note never zoomed").toEqual(want.indents);
		}, 1);
	}, 120_000);

	it("text from right to left", async () => {
		const text = `${HEAD}- ${"שלום עולם זה טקסט ארוך ".repeat(12)}`, want = await plain({ text, rtl: true });
		expect(want.indents[3], "premise: the line hangs").toBeGreaterThan(5);
		await note({ text: HEAD, rtl: true }, async page => {
			await call(page, "bar", 2);
			expect((await type(page, text.slice(HEAD.length))).indents[3], "px of the note").toBe(want.indents[3]);
		});
	}, 120_000);
});

describe("a long list", () => {
	const text = HEAD + Array.from({ length: 300 }, (_, i) => (i % 7 === 6 ? "" : `${KINDS[i % KINDS.length]!} ${i}`)).join("\n");
	for (const k of [0.5, 2]) it(`first seen at ${k * 100} percent, then read at 100`, async () => {
		const want = await note({ text }, page => call<Read>(page, "show", 200));
		await note({ text }, async page => {
			await call(page, "bar", k);
			for (const line of [60, 130, 200]) await call(page, "show", line);
			await call(page, "home", 60);
			sameWords(await call<Read>(page, "show", 200), want, "back at 100 percent");
		});
	}, 120_000);

	for (const zoom of [0.5, 2]) it(`in a note that opens at the ${zoom * 100} percent it was left at`, async () => {
		const want = await note({ text }, page => call<Read>(page, "show", 200)), top = await plain({ text });
		await note({ text, zoom }, async (page, start) => {
			expect(start.k, "premise: it opened zoomed").toBeCloseTo(zoom, 6);
			if (zoom > 1) sameWords(start, top, "as it opened");
			await call(page, "show", 200);
			await call(page, "home", 60);
			sameWords(await call<Read>(page, "show", 200), want, "back at 100 percent");
		});
	}, 120_000);

	it("the page stands still from the first frame at 100 percent on", async () => note({ text }, async page => {
		for (const k of [0.5, 2]) {
			await call(page, "bar", k);
			await call(page, "show", 150);
			const seen = await call<{ top: number; left: number }[]>(page, "home", 60), rest = seen.at(-1)!;
			for (const axis of ["top", "left"] as const) expect(Math.max(...seen.slice(1).map(f => Math.abs(f[axis] - rest[axis]))), `from ${k * 100} percent, ${axis}, px of the screen`).toBeLessThanOrEqual(1);
		}
	}), 120_000);

	it("zoomed and back with nothing typed: not a word moved", async () => {
		await note({ text }, async (page, start) => {
			for (const k of [2, 0.5, 3]) await call(page, "bar", k);
			await call(page, "home", 60);
			sameWords(await call<Read>(page, "show", 1), start, "back at 100 percent");
		});
	}, 120_000);
});

describe("ink on the second row of a bullet", () => {
	for (const k of [2, 1.3, 0.5]) it(`written at ${k * 100} percent stands on its word at 100, and once the line is measured again`, async () => note({ text: MIDDLE }, async page => {
		await call(page, "bar", k);
		await type(page, KINDS[0]!);
		const word = await call<string>(page, "pick", AT, 1);
		await call(page, "underline", AT, word);
		const before = await call<{ x: number; y: number }>(page, "inkFrom", AT, word);
		await call(page, "home", 60);
		const stays = async (when: string) => {
			const after = await call<{ x: number; y: number }>(page, "inkFrom", AT, word);
			for (const axis of ["x", "y"] as const) expect.soft(Math.abs(after[axis] - before[axis]), `${when}, ${axis}, px of the note: ${JSON.stringify({ before, after })}`).toBeLessThanOrEqual(1.5);
		};
		await stays("back at 100 percent");
		await call(page, "again");
		await stays("measured again");
	}), 120_000);
});

describe("around the way back to 100 percent", () => {
	it("ink on a line below a bullet typed a moment before stands where typing at 100 percent leaves it", async () => {
		const typed = (k: number | null) => note({ text: `${MIDDLE}\n\nbelow ${LONG}` }, async page => {
			await call(page, "underline", AT + 2, "ferry");
			if (k) await call(page, "bar", k);
			await call(page, "caretAt", AT);
			await page.keyboard.insertText(KINDS[0]!);
			if (k) await call(page, "home", 60); else await call(page, "rest", 60);
			return call<{ x: number; y: number }>(page, "inkFrom", AT + 2, "ferry");
		});
		const want = await typed(null);
		for (const k of [2, 0.5]) {
			const got = await typed(k);
			expect(Math.max(Math.abs(got.x - want.x), Math.abs(got.y - want.y)), `from ${k * 100} percent, px of the note: ${JSON.stringify({ got, want })}`).toBeLessThanOrEqual(1.5);
		}
	}, 120_000);

	for (const k of [0.5, 2]) it(`an open table cell, from ${k * 100} percent: its cursor and the page stay`, async () => note({ text: [...KINDS, ...KINDS, "TABLE", ...KINDS, ...KINDS, ...KINDS].join("\n") }, async page => {
		type Cell = { focus: boolean; at: number; pulls: number; top: number };
		await call(page, "bar", k);
		await call(page, "show", 15);
		await call(page, "openCell");
		const seen = await call<{ top: number }[]>(page, "home", 60), after = await call<Cell>(page, "cell");
		expect({ focus: after.focus, at: after.at, pulls: after.pulls }).toEqual({ focus: true, at: 5, pulls: 0 });
		expect(Math.max(...seen.slice(1).map(f => Math.abs(f.top - seen.at(-1)!.top))), "px of the screen the page moved once it was at 100 percent").toBeLessThanOrEqual(1);
	}), 120_000);
});

describe("nothing where there is nothing to do", () => {
	type StandIn = { passes: number; measured: number; own: string[]; viewOwn: boolean };
	it("a note with no list: not one line measured", async () => note({ text: HEAD + LONG }, async page => {
		await call(page, "bar", 2); await type(page, " and more"); await call(page, "bar", 0.5); await call(page, "home", 60);
		expect((await call<StandIn>(page, "standIn")).measured).toBe(0);
	}), 120_000);
	it("a list that was measured before the zoom is not measured again by a zoom in and back", async () => note({ text: HEAD + KINDS.join("\n") }, async page => {
		const { measured } = await call<StandIn>(page, "standIn");
		await call(page, "bar", 2); await call(page, "home", 60);
		expect((await call<StandIn>(page, "standIn")).measured).toBe(measured);
	}), 120_000);
	it("at 100 percent and after the plugin is taken off a zoomed note, Obsidian's own parts are as they were", async () => note({ text: HEAD + KINDS.join("\n") }, async page => {
		expect((await call<StandIn>(page, "standIn")).own, "never zoomed").toEqual([]);
		await call(page, "bar", 2);
		expect((await call<StandIn>(page, "standIn")).viewOwn, "the editor's own function").toBe(false);
		await call(page, "home", 60);
		expect((await call<StandIn>(page, "standIn")).own, "back at 100 percent").toEqual([]);
		await call(page, "bar", 2);
		expect(await call<string[]>(page, "unload"), "taken off").toEqual([]);
	}), 120_000);
});
