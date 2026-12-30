import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const PAGE = `
import { Platform } from "obsidian";
import { installPluginOnloadReload } from "../../src/PluginOnloadReload";
import { inlineInk } from "../../src/inline/InkOverlayRegistry";
import { newBlockPage } from "../../src/blocks/BlockMake";
import { registerPlacedBlockPictures } from "../../src/blocks/BlockPlaceRead";
import { BlockPlaceRunner } from "../../src/blocks/BlockEmbedExtension";
import { Text } from "@codemirror/state";
import { installObsidianDom } from "./obsidianDom";
Object.assign(Platform, { isMobile: false, isDesktop: true, isDesktopApp: true, isMobileApp: false });
installObsidianDom();
const NOTE = "Rain.md", ID = "n.block1";
const make = function (tag, o) { const e = document.createElement(tag); if (o?.cls) e.className = o.cls; for (const [k, v] of Object.entries(o?.attr ?? {})) e.setAttribute(k, v); if (o?.text) e.textContent = o.text; this.appendChild(e); return e; };
HTMLElement.prototype.createEl = make;
HTMLElement.prototype.createDiv = function (o) { return make.call(this, "div", o); };
HTMLElement.prototype.setCssStyles = SVGElement.prototype.setCssStyles = function (s) { for (const k of Object.keys(s)) this.style[k] = s[k]; };
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const block = newBlockPage(ID, { width: 600, rowPx: 24 });
block.blockBox.height = 72;
const picture = "data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='600' height='72'><rect width='600' height='72' fill='#0050c8'/></svg>");
const partsIn = text => {
	const lines = text.split("\\n"), out = [];
	lines.forEach((line, i) => { if (line.trim()) out.push({ type: line.startsWith("#") ? "heading" : "paragraph", from: i, to: i, words: line }); });
	return out;
};
const loc = line => ({ line, col: 0, offset: 0 });
const cacheOf = text => {
	const parts = partsIn(text), at = p => ({ start: loc(p.from), end: loc(p.to) });
	return { sections: parts.map(p => ({ type: p.type, position: at(p) })), headings: parts.filter(p => p.type === "heading").map(p => ({ heading: p.words.replace(/^#+ /, ""), level: 1, position: at(p) })), blocks: {} };
};
const partOf = (text, sub, titled) => {
	if (!sub) return text;
	const lines = text.split("\\n"), from = lines.indexOf("# " + sub), end = lines.findIndex((l, i) => i > from && l.startsWith("# "));
	return lines.slice(from + (titled ? 1 : 0), end < 0 ? undefined : end).join("\\n");
};
let file = "", places = [], told = null, post = null, leaf = null;
const events = {}, on = (name, run) => (void (events[name] ??= []).push(run), {});
inlineInk.blockPlaces = () => [];
class Renderer {
	constructor(sizer) { Object.assign(this, { sizer, sections: [], text: "", lastText: null, runs: [], waits: 0, times: 0 }); }
	set(text) { this.text = text; this.draw(); }
	draw() {
		const old = this.sections;
		if (this.lastText !== this.text) {
			this.sections = partsIn(this.text).map(p => { const k = old.findIndex(s => s.words === p.words), s = k < 0 ? { el: document.createElement("div"), rendered: false, resetCompute() {} } : old.splice(k, 1)[0]; return Object.assign(s, p, { start: loc(p.from), end: loc(p.to) }); });
			for (const s of old) s.el.remove();
			this.lastText = this.text;
		}
		for (const s of this.sections) {
			if (!s.rendered) {
				s.rendered = true; this.times++; this.waits++;
				s.el.replaceChildren(Object.assign(document.createElement(s.type === "heading" ? "h1" : "p"), { textContent: s.words.replace(/^# /, "") }));
				const info = el => { const has = this.sections.find(o => o.el.contains(el)); return has ? { text: this.lastText, lineStart: has.from, lineEnd: has.to } : null; };
				Promise.resolve(post(s.el, { sourcePath: NOTE, containerEl: this.sizer, getSectionInfo: info })).then(() => { if (--this.waits === 0) for (const run of this.runs.splice(0)) run(); });
			}
			this.sizer.appendChild(s.el);
		}
	}
	rerender(full) { if (full) for (const s of this.sections) { s.rendered = false; s.el.replaceChildren(); } requestAnimationFrame(() => this.draw()); }
	onRendered(run) { if (this.waits) this.runs.push(run); else run(); }
}
const cards = new Map(), none = () => {};
const plugin = { registerMarkdownPostProcessor: none, registerEvent: none, settings: {}, app: { workspace: { getLeavesOfType: type => (type === "canvas" ? [{ view: {} }, { view: { canvas: { nodes: cards } } }] : []) }, metadataCache: { on: none } } };
installPluginOnloadReload(plugin);
plugin.onloadEmbeds();
registerPlacedBlockPictures({
	registerMarkdownPostProcessor: f => (post = f), store: { latestUnlanded: id => (id === ID ? block : null) }, register: () => {}, registerEvent: () => {},
	blockPlaced: { read: () => ({ places: places.map(from => ({ pageId: ID, from })), twice: [], unplaced: [] }), watch: run => { told = run; return () => {}; }, ownPicture: async () => "one.svg" },
	app: {
		workspace: { on, getLeavesOfType: type => (type === "markdown" && leaf ? [leaf] : []) },
		vault: { on, getFileByPath: p => (p === NOTE || p === "one.svg" ? { path: p } : null), getResourcePath: () => picture, cachedRead: async () => file },
		metadataCache: { getFileCache: () => cacheOf(file), getFirstLinkpathDest: () => null, on },
	},
});
const HELD = {}, FILE = { path: NOTE };
let views = [], runner = null;
const edit = (text, at) => {
	runner?.destroy();
	runner = text === null ? null : new BlockPlaceRunner({ state: { doc: Text.of(text.split("\\n")), field: f => (f === HELD ? { placed: [{ pageId: ID, from: at }] } : { file: FILE, getMode: () => "source" }) }, dispatch: () => {} }, { places: { watch: () => () => {}, move: () => {} } }, HELD);
};
const open = (kind) => {
	const sub = kind.startsWith("whole") || kind === "reading" ? null : "Noon", card = kind.includes("card"), hover = kind.includes("hover");
	const host = document.body.createDiv({ cls: kind === "reading" ? "view-content" : card ? "canvas-node" : hover ? "popover hover-popover" : "markdown-preview-view" });
	if (card) cards.set(host, { nodeEl: host, getData: () => ({ type: "file", file: NOTE, ...(sub ? { subpath: "#" + sub } : {}) }) });
	const content = kind === "reading" ? host.createDiv({ cls: "markdown-reading-view" }) : card ? host.createDiv({ cls: "canvas-node-content markdown-embed is-loaded" }).createDiv({ cls: "markdown-embed-content" }) : hover ? host.createDiv({ cls: "markdown-embed is-loaded" }).createDiv({ cls: "markdown-embed-content" }) : host.createEl("span", { cls: "internal-embed markdown-embed inline-embed is-loaded", attr: { src: sub ? "Rain#" + sub : "Rain" } }).createDiv({ cls: "markdown-embed-content" });
	const sizer = content.createDiv({ cls: "markdown-preview-view markdown-rendered" }).createDiv({ cls: "markdown-preview-sizer markdown-preview-section" }), renderer = new Renderer(sizer), v = { kind, host, renderer, sync: () => renderer.set(partOf(file, sub, card || hover)) };
	if (kind === "reading") {
		content.isShown = () => true;
		leaf = { view: { file: { path: NOTE }, previewMode: { containerEl: content, renderer, rerender: full => renderer.rerender(full) }, getMode: () => "preview", getViewData: () => file } };
	}
	v.sync();
	return v;
};
window.half = {
	edit,
	start: (text, at) => { edit(null); file = text; places = [at]; views = ["heading embed", "heading card", "whole embed", "whole embed beside it", "whole card", "heading hover", "reading"].map(open); },
	text: text => { file = text; for (const run of events.modify ?? []) run({ path: NOTE }); for (const run of events.changed ?? []) run({ path: NOTE }); for (const v of views) v.sync(); },
	places: at => { places = [at]; told?.(NOTE); },
	whole: () => { for (const v of views) if (v.kind !== "reading") v.renderer.rerender(true); },
	anew: () => { const kinds = views.map(v => v.kind); for (const v of views) v.host.remove(); leaf = null; views = kinds.map(open); },
	shown: () => Object.fromEntries(views.map(v => [v.kind, [...v.renderer.sizer.querySelectorAll("h1, p, .handwriting-block-picture")].map(e => (e.classList.contains("handwriting-block-picture") ? "[block " + Math.round(e.getBoundingClientRect().height) + " px]" : e.textContent))])),
};
`;

let browser: Browser, page: Page;
const errors: string[] = [];
beforeAll(async () => {
	const out = await build({ stdin: { contents: PAGE, resolveDir: here("."), loader: "js", sourcefile: "halfASyncPage.js" }, bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "silent", alias: { obsidian: here("../obsidian-stub.ts") } });
	browser = await chromium.launch({ headless: true });
	page = await browser.newPage({ viewport: { width: 900, height: 1400 } });
	page.on("pageerror", (e) => errors.push(e.message));
	await page.setContent("<!doctype html><html><head></head><body></body></html>");
	await page.addStyleTag({ content: readFileSync(here("../../styles.css"), "utf8") });
	await page.addStyleTag({ content: "body{margin:0;background:white}.markdown-preview-view{font:16px/24px sans-serif;position:relative;width:700px}.markdown-preview-view p{margin:16px 0}.markdown-preview-view h1{font:24px/32px sans-serif;margin:16px 0}.internal-embed{display:block}" });
	await page.addScriptTag({ content: out.outputFiles[0]!.text });
});
afterAll(async () => {
	await browser?.close();
});

const A = "# Noon\n\nSoup.\n\nBread.\n\n# Night\n\nSleep.\n";
const CASES: [string, string][] = [
	["many words typed over the block", A.replace("Soup.", "Soup and a lot more words than before.")],
	["a paragraph typed over the block", A.replace("Bread.", "Milk.\n\nBread.")],
	["a paragraph on top of the note", `Early.\n\n${A}`],
	["the text over the block gone", A.replace("Soup.\n\n", "")],
];
type Half = { start(text: string, at: number): void; edit(text: string | null, at: number): void; whole(): void; text(text: string): void; places(at: number): void; anew(): void; shown(): Record<string, string[]> };
const half = <K extends keyof Half>(fn: K, ...args: Parameters<Half[K]>): Promise<ReturnType<Half[K]>> => page.evaluate(([f, a]) => ((window as unknown as { half: Record<string, (...x: unknown[]) => unknown> }).half[f as string]!(...(a as unknown[]))), [fn, args] as const) as never;
const SCREEN = ["heading embed", "heading card", "whole embed", "whole embed beside it", "whole card"];
function rowsOf(kind: string, text: string, over: string): string[] {
	const rows = text.split("\n").filter((line) => line.trim() !== ""), at = rows.indexOf("# Noon"), end = rows.indexOf("# Night");
	const part = kind === "heading embed" ? rows.slice(at, end) : kind === "heading card" ? rows.slice(at + 1, end) : rows;
	return part.flatMap((row) => (row === over ? ["[block]", row] : [row.replace(/^# /, "")]));
}
async function shown(what: string, when: string, ms: number): Promise<Record<string, string[]>> {
	await page.waitForTimeout(ms);
	const got = await half("shown");
	for (const [kind, rows] of Object.entries(got)) console.log(`HALF | ${what} | ${when} | ${kind} | ${rows.join(" / ")}`);
	return Object.fromEntries(Object.entries(got).map(([kind, rows]) => [kind, rows.map((row) => row.replace(/^\[block [1-9]\d* px\]$/, "[block]"))]));
}
const right = (got: Record<string, string[]>, text: string, over = "Bread."): void => expect(Object.fromEntries(SCREEN.map((kind) => [kind, got[kind]]))).toEqual(Object.fromEntries(SCREEN.map((kind) => [kind, rowsOf(kind, text, over)])));
const inReading = (got: Record<string, string[]>): number => got.reading!.filter((row) => row === "[block]").length;
async function opened(what: string): Promise<void> {
	errors.length = 0;
	await page.evaluate(() => document.body.replaceChildren());
	await half("start", A, A.indexOf("Bread."));
	right(await shown(what, "before", 1500), A);
}

it.each(CASES)("the text first, then the places: %s", async (what, text) => {
	await opened(what);
	await half("text", text);
	right(await shown(what, "the text alone", 300), text);
	await half("places", text.indexOf("Bread."));
	right(await shown(what, "both, 1 s later", 1000), text);
	const late = await shown(what, "both, 10 s later", 9000);
	right(late, text);
	expect(inReading(late), "Reading view").toBe(1);
	await half("anew");
	right(await shown(what, "opened anew", 1500), text);
	expect(errors).toEqual([]);
}, 60_000);

it.each(CASES)("the places first, then the text: %s", async (what, text) => {
	await opened(what);
	await half("places", text.indexOf("Bread."));
	await page.waitForTimeout(300);
	await half("text", text);
	right(await shown(what, "places, then text", 1000), text);
	const late = await shown(what, "places, then text, 10 s later", 9000);
	right(late, text);
	expect(inReading(late), "Reading view").toBe(1);
	expect(errors).toEqual([]);
}, 60_000);

it("the places first, the block now over words that changed too: it goes there, out of the section it stood in", async () => {
	const what = "moved", text = A.replace("Sleep.", "Sleep well.");
	await opened(what);
	await half("places", text.indexOf("Sleep well."));
	await page.waitForTimeout(300);
	await half("text", text);
	const got = await shown(what, "places, then text", 1000);
	for (const kind of ["whole embed", "whole embed beside it", "whole card"]) expect(got[kind], kind).toEqual(rowsOf(kind, text, "Sleep well."));
	expect(errors).toEqual([]);
}, 60_000);

const WORDS = CASES[0]![1], GONE = WORDS.replace("Bread.\n\n", ""), MOVED = A.replace("Sleep.", "Sleep well.");
const HEELS: [string, string[], string, string[]][] = [
	["the row under the block is drawn again", [WORDS, WORDS.replace("Bread.", "Bread and salt.")], "", SCREEN],
	["the row under the block goes", [WORDS, GONE], "", SCREEN],
	["a row more over it, then that one and the row under the block go", [WORDS, WORDS.replace("# Noon\n\n", "# Noon\n\nA long new row on top.\n\n"), GONE], "", SCREEN],
	["the block goes to another row, and that one is drawn again", [MOVED, `Early.\n\n${A.replace("Sleep.", "Sleep very well.")}`], "Sleep well.", SCREEN.slice(2)],
	["the block goes to another row, and that one goes", [MOVED, A.replace("Sleep.\n", "")], "Sleep well.", SCREEN.slice(2)],
];
it.each(HEELS)("more texts on its heels, ahead of the places: %s: the block stands once, it never goes from the view", async (what, texts, over, kinds) => {
	for (const wait of [0, 400]) {
		await opened(`${what}, ${wait} ms between`);
		if (over) await half("places", texts[0]!.indexOf(over));
		for (const text of texts) {
			await half("text", text);
			await page.waitForTimeout(wait);
		}
		const got = await shown(`${what}, ${wait} ms between`, "the last text", 1000);
		expect(Object.fromEntries(kinds.map((kind) => [kind, got[kind]!.filter((row) => row === "[block]").length])), `${wait} ms between`).toEqual(Object.fromEntries(kinds.map((kind) => [kind, 1])));
	}
	expect(errors).toEqual([]);
}, 60_000);

const TYPED: [string, string, string, string][] = [
	["one sign in the row over the block", A.replace("Soup.", "Soup.x"), "Bread.", A.replace("Soup.", "Soup.xyz")],
	["a word in the row over the block", A.replace("Soup.", "Soup and tea."), "Bread.", A.replace("Soup.", "Soup and tea and jam.")],
	["a word in the row under the block", A.replace("Bread.", "Bread and salt."), "Bread and salt.", A.replace("Bread.", "Bread and salt and jam.")],
	["a new row over the block", A.replace("Bread.", "Milk.\n\nBread."), "Bread.", A.replace("Bread.", "Milk and jam.\n\nBread.")],
	["a new row right under the block", A.replace("Bread.", "Milk.\n\nBread."), "Milk.", A.replace("Bread.", "Milk and jam.\n\nBread.")],
	["a word in the last row", A.replace("Sleep.", "Sleep well."), "Bread.", A.replace("Sleep.", "Sleep well and long.")],
];
const under = (text: string, over: string): number => text.indexOf(over.replace(/\.$/, ""));
const rowAt = (text: string, at: number): string => text.slice(at).split("\n")[0]!;

it.each(TYPED)("the note open in an editor, typed and at rest, the places saved before the text: %s", async (what, text, over) => {
	await opened(what);
	await half("edit", text, under(text, over));
	await half("places", under(text, over));
	await page.waitForTimeout(300);
	await half("text", text);
	right(await shown(what, "at rest, 1 s later", 1000), text, over);
	expect(errors).toEqual([]);
}, 60_000);

it.each(TYPED)("the note open in an editor, the text saved before the places: %s", async (what, text, over) => {
	await opened(what);
	await half("edit", text, under(text, over));
	await half("text", text);
	right(await shown(what, "typed on, the text alone", 300), text, over);
	await half("places", under(text, over));
	right(await shown(what, "typed on, both, 1 s later", 1000), text, over);
	right(await shown(what, "typed on, both, 10 s later", 9000), text, over);
	expect(errors).toEqual([]);
}, 60_000);

it.each(TYPED)("the note open in an editor, more typed by the time the text saved before is drawn: %s", async (what, text, over, more) => {
	const at = under(more, over);
	await opened(what);
	await half("edit", more, at);
	await half("text", text);
	right(await shown(what, "ahead, the text alone", 300), text, over);
	await half("places", at);
	right(await shown(what, "ahead, both", 700), text, over);
	await half("text", more);
	right(await shown(what, "ahead, all of it, 1 s later", 1000), more, rowAt(more, at));
	expect(errors).toEqual([]);
}, 60_000);

it("the note open in an editor, the row under its one heading taken out: a hover of that heading, which tells no link, keeps the block it had", async () => {
	const text = "# Noon\n\nSoup.\n\nBread.\n", now = "# Noon\n\n\nBread.\n", at = text.indexOf("Soup.");
	errors.length = 0;
	await page.evaluate(() => document.body.replaceChildren());
	await half("start", text, at);
	await shown("hover", "before", 1500);
	await half("edit", now, at);
	await half("text", now);
	expect((await shown("hover", "the text alone", 300))["heading hover"]).toEqual(["[block]", "Bread."]);
	await half("places", at);
	expect((await shown("hover", "both", 1000))["heading hover"]).toEqual(["[block]", "Bread."]);
	expect(errors).toEqual([]);
}, 60_000);
