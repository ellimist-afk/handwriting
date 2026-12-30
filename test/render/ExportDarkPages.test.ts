import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import { inflate } from "../../src/pdf/Flate";
import type { Export, ExportDarkPagesApi, Note } from "./exportDarkPagesPage";

declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.HW_DP_OUT ?? "", OLD = process.env.HW_CHROMIUM_142 ?? "";
const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; }
.theme-light { --background-primary: #ffffff; --text-normal: #222222; }
.theme-dark { --background-primary: #262626; --text-normal: #dadada; }
.markdown-preview-view { font: 16px/24px Arial, sans-serif; color: var(--text-normal); }
.markdown-preview-view h1 { font-size: 24px; line-height: 32px; margin: 0 0 16px; }
.markdown-preview-view p, .callout { margin: 16px 0; }
.callout-title, .callout-icon { display: flex; }`;

let script = "", browser: Browser, engine = "";
beforeAll(async () => {
	if (OUT) mkdirSync(OUT, { recursive: true });
	const here = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
	script = (await build({ entryPoints: [here("./exportDarkPagesPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("../obsidian-stub.ts") } })).outputFiles[0]!.text;
});

interface Sheet {
	paper: string | null;
	words: [string, number][];
	fills: [string, number][];
}
type Matrix = [number, number, number, number, number, number];

function sheetsOf(pdf: Uint8Array): Sheet[] {
	const file = Array.from(pdf, (c) => String.fromCharCode(c)).join(""), objects = new Map([...file.matchAll(/(\d+) 0 obj\s([\s\S]*?)\sendobj/g)].map((m) => [Number(m[1]), m[2]!]));
	const drawing = (n: number): string => {
		const body = objects.get(n)!, at = body.indexOf("stream"), data = body.slice(at + 6, body.lastIndexOf("endstream")).replace(/^\r?\n/, "");
		if (!body.slice(0, at).includes("/FlateDecode")) return data;
		return Array.from(inflate(Uint8Array.from(data, (c) => c.charCodeAt(0)))!, (c) => String.fromCharCode(c)).join("");
	};
	const named = (body: string, kind: string): Map<string, number> => new Map([...(new RegExp(`/${kind} <<([^>]*)>>`).exec(body)?.[1] ?? "").matchAll(/\/(\w+) (\d+) 0 R/g)].map((m) => [m[1]!, Number(m[2])]));
	const letters = (font: number): Map<number, string> => {
		const table = drawing(Number(/\/ToUnicode (\d+)/.exec(objects.get(font)!)![1])), out = new Map<number, string>(), hex = (s: string): number => Number.parseInt(s, 16);
		for (const [, rows] of table.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const [, glyph, letter] of rows!.matchAll(/<(\w+)> <(\w+)>/g)) out.set(hex(glyph!), String.fromCharCode(hex(letter!)));
		for (const [, rows] of table.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) for (const [, a, b, letter] of rows!.matchAll(/<(\w+)> <(\w+)> <(\w+)>/g)) for (let g = hex(a!); g <= hex(b!); g++) out.set(g, String.fromCharCode(hex(letter!) + g - hex(a!)));
		return out;
	};
	const sheet = (page: string): Sheet => {
		const [, , wide, high] = /\/MediaBox \[([^\]]*)\]/.exec(page)![1]!.split(" ").map(Number), out: Sheet = { paper: null, words: [], fills: [] };
		const rows = new Map<number, string>(), fills = new Map<string, number>();
		let filled = 0;
		const draw = (n: number, body: string, from: Matrix): void => {
			const fonts = new Map([...named(body, "Font")].map(([name, font]) => [name, letters(font)])), forms = named(body, "XObject"), held: { m: Matrix; colour: string }[] = [];
			let m = from, colour = "", font: Map<number, string> | undefined, row = 0, path: [number, number][] = [];
			const at = (x: number, y: number): [number, number] => [(m[0] * x + m[2] * y + m[4]) / 0.75, (high! - (m[1] * x + m[3] * y + m[5])) / 0.75];
			for (const said of drawing(n).split("\n")) {
				const word = said.trim().split(/\s+/), op = word[word.length - 1]!, v = word.map(Number);
				if (op === "q") held.push({ m, colour });
				else if (op === "Q") ({ m, colour } = held.pop()!);
				else if (op === "cm") m = [m[0] * v[0]! + m[2] * v[1]!, m[1] * v[0]! + m[3] * v[1]!, m[0] * v[2]! + m[2] * v[3]!, m[1] * v[2]! + m[3] * v[3]!, m[0] * v[4]! + m[2] * v[5]! + m[4], m[1] * v[4]! + m[3] * v[5]! + m[5]];
				else if (op === "rg") colour = word.slice(-4, -1).join(" ");
				else if (op === "Tf") font = fonts.get(word[0]!.slice(1));
				else if (op === "Tm") row = Math.round(at(v[4]!, v[5]!)[1]);
				else if (op === "re") path.push(at(v[0]!, v[1]!), at(v[0]! + v[2]!, v[1]! + v[3]!));
				else if (op === "m" || op === "l") path.push(at(v[0]!, v[1]!));
				else if (op === "c") path.push(at(v[4]!, v[5]!));
				else if (op === "n") path = [];
				else if (op === "Do" && forms.has(word[0]!.slice(1))) {
					const form = forms.get(word[0]!.slice(1))!;
					if (objects.get(form)!.includes("/Form")) draw(form, objects.get(form)!, m);
					else if (/\/Subtype \/Image/.test(objects.get(form)!)) fills.set("raster", Math.min(fills.get("raster") ?? Infinity, at(0, 0)[1], at(0, 1)[1]));
				} else if (/^(f|S)\*?$/.test(op) && path.length > 0) {
					const xs = path.map((p) => p[0]), ys = path.map((p) => p[1]), [r, g, b] = colour.split(" ").map(Number);
					const over = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)) * 0.75 * 0.75 / (wide! * high!);
					if (filled++ === 0 && over > 0.7) out.paper = over > 0.999 ? colour : `${colour}, not to the edges`;
					const name = Math.max(r!, g!, b!) - Math.min(r!, g!, b!) < 0.25 ? "" : g! > r! ? "green" : r! > g! + 0.1 ? "ink" : "blue";
					if (name) fills.set(name, Math.min(fills.get(name) ?? Infinity, ...ys));
					path = [];
				}
				for (const [, glyphs] of said.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) rows.set(row, (rows.get(row) ?? "") + glyphs!.match(/.{4}/g)!.map((g) => font?.get(Number.parseInt(g, 16)) ?? "?").join(""));
			}
		};
		draw(Number(/\/Contents (\d+)/.exec(page)![1]), page, [1, 0, 0, 1, 0, 0]);
		out.words = [...rows].sort((a, b) => a[0] - b[0]).map(([top, words]) => [words, top]);
		out.fills = [...fills].sort().map(([name, top]) => [name, Math.round(top)]);
		return out;
	};
	return [...file.matchAll(/\/Kids \[([^\]]*)\]/g)].flatMap((kids) => [...kids[1]!.matchAll(/(\d+) 0 R/g)]).map((kid) => objects.get(Number(kid[1]))!).filter((body) => /\/Type \/Page\b/.test(body)).map(sheet);
}

let seq = 0;
async function exported(what: string, note: Note, o: Export, theme = "", before?: Export): Promise<{ made: Awaited<ReturnType<ExportDarkPagesApi["mount"]>>; sheets: Sheet[] }> {
	const page = await browser.newPage({ viewport: { width: 1100, height: 900 } }), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	try {
		await page.setContent("<!doctype html><html><head></head><body></body></html>");
		for (const content of theme ? [APP_CSS + css, theme] : [APP_CSS + css]) await page.addStyleTag({ content });
		await page.addScriptTag({ content: script });
		const print = async (x: Export): Promise<{ made: Awaited<ReturnType<ExportDarkPagesApi["mount"]>>; pdf: Uint8Array }> => {
			const made = await page.evaluate(([n, e]) => (window as unknown as { darkPages: ExportDarkPagesApi }).darkPages.mount(n, e), [note, x] as const);
			return { made, pdf: await page.pdf({ format: x.pageSize, margin: { top: "0.4in", right: "0.4in", bottom: "0.4in", left: "0.4in" }, printBackground: true }) };
		};
		if (before) await print(before);
		const { made, pdf } = await print(o);
		if (OUT) writeFileSync(`${OUT}/${String(++seq).padStart(2, "0")}-${what.replace(/[^a-z0-9]+/gi, "-")}-${o.pageSize}-${o.page}-${engine}.pdf`, pdf);
		expect(errors, "page errors").toEqual([]);
		return { made, sheets: sheetsOf(pdf) };
	} finally {
		await page.close();
	}
}

async function same(what: string, note: Note, pages: number, pageSize: Export["pageSize"] = "Letter", theme = "", paper: string | null = null): Promise<void> {
	const light = await exported(what, note, { page: "white", pageSize }, theme), dark = await exported(what, note, { page: "dark", pageSize }, theme);
	console.log("DARK PAGES", JSON.stringify({ engine, what, pageSize, light, dark }));
	expect({ dark: [light.made.dark, dark.made.dark], rooms: light.made.rooms }, "premise: one light and one dark export, the same rooms in both").toEqual({ dark: [false, true], rooms: dark.made.rooms });
	expect(light.sheets, "premise: the light PDF's pages").toHaveLength(pages);
	expect(light.sheets.flatMap((s) => s.words).length, "premise: every line of the note is in it").toBe(note.source.filter((words, line) => (note.html?.[line] ?? words).replace(/<[^>]*>/g, "")).length + 1);
	expect(light.sheets.map((s) => s.paper), "a light PDF's sheets have the theme's colour or none").toEqual(light.sheets.map(() => paper));
	const stands = (sheets: Sheet[]): unknown => sheets.map(({ words, fills }) => ({ words, fills }));
	expect(stands(dark.sheets), "the dark PDF's pages and what stands on each").toEqual(stands(light.sheets));
	expect(dark.sheets.map((s) => s.paper), "each sheet dark to its edges").toEqual(dark.sheets.map(() => ".149 .149 .149"));
}

const SHORT = ["The first line.", "", "The words over the ink.", "", "", "", "", "", "The words under the ink.", "", "The last line."];
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#008000"/></svg>`;
const bare = (style: string): string => `<img src="data:image/svg+xml,${encodeURIComponent(SVG)}" style="${style}">`;
const embed = (style: string): string => `<span class="internal-embed image-embed is-loaded">${bare(style)}</span>`;
const NOTES: [string, Partial<Note>][] = [
	["words alone", {}],
	["ink on the words", { ink: [2, 8] }],
	["ink in blank lines", { ink: [4, 5] }],
	["a handwriting block", { block: 4 }],
	["a handwriting block and ink in blank lines", { block: 3, ink: [5] }],
	["a picture placed over blank lines", { picture: { x: 300, y: 80, width: 120, height: 90 } }],
	["a picture in the text", { html: { 2: embed("") } }],
	["a picture in the text on a line of its own", { html: { 2: embed("display: block") } }],
	["a picture in the text as a block after words", { html: { 2: `Words before it.${bare("display: block")}` } }],
	["a drawing in the text as a block after words", { html: { 2: `Words before it.${SVG.replace("<svg", '<svg style="display: block"')}` } }],
];

const LONG = [...Array.from({ length: 60 }, (_, i) => [`Line ${i + 1} of a long note.`, ""]).flat()];
LONG.splice(48, 0, "", "", "", "");
LONG.splice(100, 0, "", "", "", "");
const RICH = {
	6: "<table><tbody><tr><td>One cell</td><td>and another</td></tr></tbody></table>",
	10: `<div class="callout"><div class="callout-title"><div class="callout-icon"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#008000"/></svg></div><div>A callout</div></div></div>`,
	70: `Words before it.${embed("display: block")}`,
};

const cells = (): void => {
	for (const pageSize of ["Letter", "A5"] as const) it.each(NOTES)(`a short note prints on one dark page, ${pageSize}: %s`, (what, note) => same(what, { source: SHORT, ...note }, 1, pageSize));

	it("a long note's dark pages end where its light ones do", () => same("a long note", { source: LONG, ink: [49, 50, 101, 102], block: 20, html: RICH }, 3));

	it("a page break the note asks for is kept, and is the only one", () => same("a break of its own", { source: SHORT, ink: [4], html: { 8: `<div style="break-after: page"></div>` } }, 2));

	it.each(["background-color: #ffe0c0", "background: #ffe0c0"])("a theme's own page colour stays in a light PDF and off a dark one: %s", (rule) =>
		same("a theme's page colour", { source: SHORT, ink: [4], html: { 8: `<div style="break-after: page"></div>` } }, 2, "Letter", `@page { ${rule}; }`, "1 .8784 .7529"));

	it("a window that can make no style sheet object prints a dark page inside the margins, not light words on white", async () => {
		const note = { source: SHORT, ink: [4, 5] }, whole = await exported("with a sheet object", note, { page: "dark", pageSize: "Letter" }), without = await exported("without one", note, { page: "dark", pageSize: "Letter", noSheets: true });
		expect([whole, without].map((e) => e.sheets.map((s) => s.paper))).toEqual([[".149 .149 .149"], [".149 .149 .149, not to the edges"]]);
		expect(without.sheets.map(({ words, fills }) => ({ words, fills }))).toEqual(whole.sheets.map(({ words, fills }) => ({ words, fills })));
	});

	it("a light export after a dark one in the same window is as light as one alone", async () => {
		const note = { source: SHORT, ink: [4, 5] }, light: Export = { page: "white", pageSize: "Letter" }, theme = "@page { background-color: #ffe0c0; }";
		const alone = await exported("light alone", note, light, theme), after = await exported("light after dark", note, light, theme, { page: "dark", pageSize: "Letter" });
		expect(alone.sheets.map((s) => s.paper)).toEqual(["1 .8784 .7529"]);
		expect(after.sheets).toEqual(alone.sheets);
	});

	it("a theme's own page margins are the same in both", () => same("a theme's page margins", { source: SHORT, ink: [4, 5] }, 1, "Letter", "@page { margin: 1.5in; }"));
};
const ENGINES: [string, string | undefined][] = [["this Chromium", undefined]];
if (existsSync(OLD)) ENGINES.push(["Chromium 142, as in Obsidian", OLD]);
else it.skip("SKIPPED, NOT RUN: every cell in Chromium 142, as in Obsidian. HW_CHROMIUM_142 names no program", () => {});
describe.each(ENGINES)("%s", (_, executablePath) => {
	beforeAll(async () => {
		browser = await chromium.launch({ headless: true, executablePath });
		engine = browser.version();
		if (executablePath) expect(engine, "premise: the older engine").toMatch(/^142\./);
	});
	afterAll(async () => void (await browser?.close()));
	cells();
});
