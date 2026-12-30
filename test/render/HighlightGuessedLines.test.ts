import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const ENTRY = `
import { EditorState } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
const PATH = "guessed-heights.md";
let file = null, pageId = null, view = null, pane = null, writes = 0;
const write = (id, page) => { writes++; file = serializePage(page); };
inlineInk.attachHost({ readPageId: () => pageId, claimId: async (p, id) => { pageId = pageId ?? id; return { pageId }; },
	loadSidecar: async (id) => (file === null ? null : parsePage(file, id)), scheduleSidecar: write, scheduleSidecarNow: async (id, page) => write(id, page), notify: () => {} });
const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
const settle = async (n) => { for (let i = 0; i < n; i++) await frame(); };
const wait = async (ms) => { const end = performance.now() + ms; while (performance.now() < end) await frame(); };
const isPicture = (text) => text.startsWith("![[");

class Picture extends WidgetType {
	constructor(height) { super(); this.height = height; }
	eq(o) { return o.height === this.height; }
	toDOM() {
		const box = document.createElement("span"), img = document.createElement("img");
		box.className = "internal-embed media-embed image-embed is-loaded";
		img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAMLCwgAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==";
		img.width = 300; img.height = this.height;
		img.style.cssText = "width:300px;height:" + this.height + "px;max-width:none";
		box.appendChild(img);
		return box;
	}
}
const pictures = ViewPlugin.fromClass(class {
	constructor(v) { this.decorations = this.build(v); }
	update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
	build(v) {
		const out = [], doc = v.state.doc;
		for (let n = doc.lineAt(v.viewport.from).number; n <= doc.lineAt(v.viewport.to).number; n++) {
			const l = doc.line(n);
			if (isPicture(l.text)) out.push(Decoration.replace({ widget: new Picture(Number(l.text.split("|")[1].slice(0, -2))) }).range(l.from, l.to));
		}
		return Decoration.set(out);
	}
}, { decorations: (v) => v.decorations });

function rowsOf(n) {
	const from = view.state.doc.line(n).from;
	if (from < view.viewport.from || from > view.viewport.to) return null;
	const { node } = view.domAtPos(from), el = (node.nodeType === 1 ? node : node.parentElement).closest(".cm-line");
	if (!el) return null;
	const img = el.querySelector("img");
	if (img) return { left: img.getBoundingClientRect().left, picture: img.getBoundingClientRect(), rows: [] };
	const r = document.createRange(), rows = [];
	r.selectNodeContents(el);
	for (const q of r.getClientRects()) {
		const c = (q.top + q.bottom) / 2;
		if (q.height >= 1 && !rows.some((v) => Math.abs(v - c) < 4)) rows.push(c);
	}
	return { left: el.getBoundingClientRect().left, picture: null, rows: rows.sort((a, b) => a - b) };
}
function spot(m) {
	const at = rowsOf(m.line);
	if (!at) throw new Error("line " + m.line + " is not drawn");
	return { x: at.left + 4, y: at.picture ? at.picture.top + at.picture.height * m.share : at.rows[m.row - 1] };
}
const pen = (type, x, y, buttons) => {
	const el = document.elementFromPoint(x, y);
	if (!el) throw new Error("nothing under the pen at " + x + "," + y);
	el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: x, clientY: y, buttons, pressure: buttons ? 0.5 : 0 }));
};
async function draw(tool, x, y) {
	const before = new Set(inlineInk.strokes(PATH).map((s) => s.id)), added = () => inlineInk.strokes(PATH).filter((s) => !before.has(s.id));
	setInlineTool(tool);
	pen("pointerdown", x, y, 1);
	for (let i = 1; i <= 9; i++) pen("pointermove", x + i * 10, y, 1);
	pen("pointerup", x + 90, y, 0);
	for (let i = 0; i < 20 && added().length === 0; i++) await frame();
	if (added().length !== 1) throw new Error(added().length + " strokes were taken at " + x + "," + y);
	return added()[0].id;
}
async function goTo(n) {
	for (let i = 0; i < 40; i++) {
		const s = view.scrollDOM, goal = Math.min(Math.max(0, view.lineBlockAt(view.state.doc.line(n).from).top - 120), s.scrollHeight - s.clientHeight);
		if (Math.abs(goal - s.scrollTop) < 1 && rowsOf(n)) return;
		s.scrollTop = goal;
		await settle(3);
	}
	throw new Error("line " + n + " was not reached");
}
async function scrollThrough(way) {
	const s = view.scrollDOM;
	for (let i = 0, still = 0; i < 600 && still < 3; i++) {
		const was = s.scrollTop;
		s.scrollTop = was + way * 400;
		await frame();
		still = s.scrollTop === was ? still + 1 : 0;
	}
	await settle(3);
}
const stroke = (id) => inlineInk.strokes(PATH).find((s) => s.id === id);
const lineOf = (id) => stroke(id)?.lineAnchor?.line ?? null;
function off(m) {
	const o = overlayForPath(PATH), s = stroke(m.id), k = o.cssScale;
	return (view.contentDOM.getBoundingClientRect().top + (s.bbox.y + s.bbox.height / 2 + o.lineAnchorDy(s)) * k - spot(m).y) / k;
}

window.guessed = {
	async open(o) {
		setPenInk(true); setScrollExpansionEnabled(false);
		file = o.file; pageId = o.file === null ? null : JSON.parse(o.file).pageId;
		pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-readable-line-width";
		pane.style.cssText = "position:absolute;left:30px;top:20px;width:" + o.width + "px;height:800px;overflow:hidden";
		view = new EditorView({ parent: pane, state: EditorState.create({ doc: o.lines.join(String.fromCharCode(10)), extensions: [history(), EditorView.lineWrapping, pictures,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: "800px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontSize: o.font + "px" } })] }) });
		const sizer = document.createElement("div"), container = document.createElement("div");
		sizer.className = "cm-sizer"; container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		for (let i = 0; i < 100 && o.file !== null && inlineInk.strokes(PATH).length === 0; i++) await frame();
		await settle(12);
		if (!overlayForPath(PATH)) throw new Error("no overlay");
		const doc = view.state.doc, guess = [];
		for (let n = 1; n <= doc.lines; n++) { const b = view.lineBlockAt(doc.line(n).from); guess.push(Math.round((b.bottom - b.top) * 10) / 10); }
		return { drawnThrough: doc.lineAt(view.viewport.to).number, strokes: inlineInk.strokes(PATH).length, guess, row: view.defaultLineHeight, scrollTop: view.scrollDOM.scrollTop };
	},
	async drawAll() {
		await scrollThrough(1); await scrollThrough(-1);
		const doc = view.state.doc, marks = [], real = [];
		for (let n = 1; n <= doc.lines; n++) {
			await goTo(n);
			const b = view.lineBlockAt(doc.line(n).from), at = rowsOf(n);
			real.push(Math.round((b.bottom - b.top) * 10) / 10);
			if (doc.line(n).text === "") continue;
			const here = at.picture ? [0.25, 0.5, 0.85].map((share) => ({ line: n, kind: "picture", share }))
				: at.rows.map((_, i) => ({ line: n, kind: "text", row: i + 1, rows: at.rows.length }));
			for (const m of here) {
				const { x, y } = spot(m);
				marks.push({ ...m, tool: "highlighter", id: await draw("highlighter", x, y) });
			}
			const low = here[here.length - 1], { x, y } = spot(low);
			marks.push({ ...low, tool: "pen", id: await draw("pen", x + 110, y) });
		}
		await wait(1000);
		for (const m of marks) { await goTo(m.line); m.tied = lineOf(m.id); m.stood = off(m); }
		return { marks, real, file };
	},
	async rest() { await wait(1000); return view.scrollDOM.scrollTop; },
	ties(ids) { return ids.map(lineOf); },
	async thereAndBack() { await scrollThrough(1); await wait(500); await scrollThrough(-1); await wait(500); },
	async read(marks) {
		const out = [];
		for (const m of marks) { await goTo(m.line); out.push({ tied: lineOf(m.id), off: off(m) - m.stood }); }
		return out;
	},
	async save() {
		await goTo(1);
		const { x, y } = spot({ line: 1, row: 1 });
		file = null;
		await draw("pen", x + 230, y);
		for (let i = 0; i < 100 && file === null; i++) await frame();
		return file;
	},
	async show(n) { await goTo(n); await settle(8); },
	async close() {
		view.destroy();
		pane.remove();
		inlineInk.claimAgainAtClose();
		await inlineInk.settle();
		await wait(500);
		return { writes, file };
	},
};
`;

interface Mark { id: string; tool: "highlighter" | "pen"; line: number; kind: "picture" | "text"; row?: number; rows?: number; share?: number; tied: number | null; stood: number }
interface Seen { tied: number | null; off: number }
interface Note { name: string; width: number; font: number; lines: string[] }

function numbers(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const WORDS = ("the of and a to in is that it was for on are with as his they be at one have this from or had by hot but some what there we can out other were all your when up " +
	"use word how said each she which their time will way about many then them would write like so these her long make thing see him two has look more day could go come did " +
	"my sound no most number who over know water than call first people may down side been now find any new work part take get place made live where after back little only round " +
	"man year came show every good me give our under name very through just form much great think say help low line before turn cause same mean differ move right boy old too " +
	"does tell sentence set three want air well also play small end put home read hand port large spell add even land here must big high such follow act why ask men change went " +
	"light kind off need house picture try again animal point mother world near build self earth father").split(" ");
function sentence(next: () => number, chars: number): string {
	let out = "";
	while (out.length < chars) out += (out ? " " : "") + WORDS[Math.floor(next() * WORDS.length)];
	return out;
}
function prose(seed: number, longest: number, paragraphs: number): string[] {
	const next = numbers(seed), out: string[] = [];
	for (let k = 1; k <= paragraphs; k++) {
		out.push(sentence(next, 40 + Math.floor(next() * (longest - 40))), "");
		if (k % 8 === 0) out.push(`![[photo ${k}.png|${200 + 40 * Math.floor(next() * 8)}]]`, "");
	}
	return out;
}
function list(seed: number, lines: number): string[] {
	const next = numbers(seed), out: string[] = [];
	for (let k = 1; k <= lines; k++) {
		out.push("- " + sentence(next, 15 + Math.floor(next() * 40)));
		if (k % 20 === 0) out.push(`![[photo ${k}.png|${200 + 40 * Math.floor(next() * 8)}]]`);
	}
	return out;
}
const NOTES: Note[] = [
	{ name: "prose with pictures, a column of 700 px", width: 900, font: 16, lines: prose(7, 700, 40) },
	{ name: "prose with pictures, a narrow pane", width: 390, font: 16, lines: prose(11, 500, 40) },
	{ name: "a list with pictures", width: 900, font: 16, lines: list(3, 160) },
];

let browser: Browser, script: string;
beforeAll(async () => {
	const b = await build({ stdin: { contents: ENTRY, resolveDir: fileURLToPath(new URL("./", import.meta.url)), sourcefile: "highlightGuessedEntry.ts", loader: "ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function day<T>(note: Note, file: string | null, body: (call: (step: string, ...args: unknown[]) => Promise<any>, opened: any, page: Page) => Promise<T>): Promise<T> {
	const page = await (await browser.newContext({ viewport: { width: 1100, height: 860 } })).newPage(), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	page.on("console", (msg) => { const t = msg.text(); if (/plugin crashed|isn't allowed during an update/.test(t)) errors.push(("console: " + t).slice(0, 200)); });
	try {
		await page.setContent('<!doctype html><body class="theme-light" style="margin:0;--font-text:sans-serif"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const call = (step: string, ...args: unknown[]) => page.evaluate(([s, a]) => (window as any).guessed[s as string](...(a as unknown[])), [step, args] as const);
		const out = await body(call, await call("open", { lines: note.lines, width: note.width, font: note.font, file }), page);
		expect(errors).toEqual([]);
		return out;
	} finally {
		await page.context().close();
	}
}

const where = (m: Mark): string => (m.kind === "picture" ? `picture at ${Math.round(m.share! * 100)}%` : `row ${m.row}`);
const label = (m: Mark, s: Seen): string => `${m.tool} line ${m.line} ${where(m)}${m.rows ? " of " + m.rows : ""}: line ${s.tied}, ${s.off.toFixed(1)} px`;
const strokesIn = (file: string): Map<string, string> => new Map((JSON.parse(file).strokes as { id: string }[]).map((s) => [s.id, JSON.stringify(s)]));

it.each(NOTES)("$name: opened at the top, left a second, scrolled down and back: every stroke stays on its words, and in the file as it was", async (note) => {
	const { marks, real, file } = await day(note, null, (call) => call("drawAll") as Promise<{ marks: Mark[]; real: number[]; file: string }>);
	const notOwn = marks.filter((m) => m.tied !== m.line || Math.abs(m.stood) > 3);
	expect(notOwn.map((m) => label(m, { tied: m.tied, off: m.stood })), "premise: each stroke is drawn on its words and tied to their line").toEqual([]);

	const read = await day(note, file, async (call, opened, page) => {
		const scrollTop: number = await call("rest"), rested: (number | null)[] = await call("ties", marks.map((m) => m.id));
		await call("thereAndBack");
		const seen: Seen[] = await call("read", marks);
		const folder = process.env.HW_GUESSED_SHOTS;
		if (folder) {
			const worst = marks.map((m, i) => ({ m, px: Math.abs(seen[i]!.off) })).sort((a, b) => b.px - a.px)[0]!;
			await call("show", worst.m.line);
			await page.screenshot({ path: `${folder}/${note.name.replace(/[^a-z0-9]+/g, "-")}.png` });
		}
		return { opened, scrollTop, rested, seen, closed: (await call("close")) as { writes: number; file: string } };
	});
	const penMark = (scroll: boolean): Promise<string> => day(note, file, async (call) => {
		await call("rest");
		if (scroll) await call("thereAndBack");
		return call("save");
	});
	const wrote = await penMark(true), wroteAtTop = await penMark(false);
	const next: Seen[] = await day(note, wrote, (call) => call("read", marks));

	const { drawnThrough, guess, row } = read.opened as { drawnThrough: number; guess: number[]; row: number };
	const moved = (s: Seen, m: Mark): boolean => s.tied !== m.line || Math.abs(s.off) > 2;
	const was = strokesIn(file), other = (now: Map<string, string>) => marks.filter((m) => now.get(m.id) !== was.get(m.id));
	const found = {
		onScreen: marks.filter((m, i) => moved(read.seen[i]!, m)),
		closedNoInk: other(strokesIn(read.closed.file)),
		afterPenMark: other(strokesIn(wrote)),
		penMarkNoScroll: other(strokesIn(wroteAtTop)),
		nextOpen: marks.filter((m, i) => moved(next[i]!, m)),
	};
	const below = marks.filter((m) => m.line > drawnThrough), marker = below.filter((m) => m.tool === "highlighter"), text = marker.filter((m) => m.kind === "text");
	const count = (of: Mark[]) => ({ strokes: of.length, ...Object.fromEntries(Object.entries(found).map(([k, those]) => [k, of.filter((m) => those.includes(m)).length])) });
	const off = new Map(marks.map((m, i) => [m, read.seen[i]!.off])), far = found.onScreen.map((m) => off.get(m)!).sort((a, b) => a - b);
	const short = guess.map((g, i) => ({ g, r: real[i]! })).filter(({ g, r }, i) => i + 1 > drawnThrough && r - g > row / 2);
	console.log(`GUESSED ${note.name} ${JSON.stringify({ lines: note.lines.length, tall: Math.round(real.reduce((a, b) => a + b, 0)), drawnThrough, row, guessedTooLow: short.length,
		tiedElsewhereAfterASecond: marks.filter((m, i) => read.rested[i] !== m.line).length, writesWithNoInk: read.closed.writes, pen: count(below.filter((m) => m.tool === "pen")), highlighter: count(marker),
		pictures: count(marker.filter((m) => m.kind === "picture")), oneRow: count(text.filter((m) => m.rows === 1)), firstOfMore: count(text.filter((m) => m.rows! > 1 && m.row === 1)),
		between: count(text.filter((m) => m.row! > 1 && m.row! < m.rows!)), lastOfMore: count(text.filter((m) => m.rows! > 1 && m.row === m.rows)),
		drawnAtTheOpen: count(marks.filter((m) => m.line <= drawnThrough)), px: far.length ? { highest: far[0], middle: far[far.length >> 1], lowest: far[far.length - 1] } : null })}`);
	const worst = [...found.onScreen].sort((a, b) => Math.abs(off.get(b)!) - Math.abs(off.get(a)!)).map((m) => label(m, read.seen[marks.indexOf(m)]!));
	for (const w of worst.slice(0, 6)) console.log("GUESSED   " + w);

	expect(read.scrollTop, "premise: the note is opened at its top").toBe(0);
	expect(marker.length, "premise: highlights on lines not drawn at the open").toBeGreaterThan(20);
	expect(short.length, "premise: lines not drawn at the open stand taller than the editor guesses").toBeGreaterThan(5);
	const linesOf = (those: Mark[]) => those.map((m) => m.line);
	expect({ onScreen: worst, closedNoInk: linesOf(found.closedNoInk), afterPenMark: linesOf(found.afterPenMark), penMarkNoScroll: linesOf(found.penMarkNoScroll), nextOpen: linesOf(found.nextOpen) })
		.toEqual({ onScreen: [], closedNoInk: [], afterPenMark: [], penMarkNoScroll: [], nextOpen: [] });
}, 300_000);
