/**
 * Double-click a word: its attached ink gets a faint tint of the selection colour, and nothing else does.
 *
 * Run: npx vitest run --config vitest.render.mts test/render/AttachWordTint.test.ts
 */
import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { targetAt } from "../../src/inline/InkAttachments";

const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");
const PAGE_ID = "word-tint-0001";
const P1 = "The chemist wrote benzene here.", P2 = "Then beside the ring she drew more.", P3 = "Paragraph target words.", P4 = "A last line with plain words.";
const TEXT = "A first line of the note.\n\n" + P1 + "\n\n" + P2 + "\n\n" + P3 + "\n\n" + P4;
const at = (w: string) => TEXT.indexOf(w);
/** Each group: its id, its target, and the word a test double-clicks. */
const GROUPS = [
	{ id: "g-word", target: targetAt(TEXT, at("benzene"), at("benzene") + 7, "range"), word: "benzene" },
	{ id: "g-long", target: targetAt(TEXT, at("beside the ring"), at("beside the ring") + 15, "range"), word: "ring" },
	{ id: "g-para", target: targetAt(TEXT, at(P3), at(P3) + P3.length, "paragraph"), word: "target" },
];
const WIDE = 900;

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances, repaintAllInkOverlays } from "../../src/inline/InkOverlayRegistry";
import { setPenInk } from "../../src/inline/PenInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage } from "../../src/model/PageData";

installObsidianDom();
// A device that has seen a pen: with mouse ink off, the mouse is the editor's, so a double-click selects a word.
markPenHardwareSeen();
const ids = new Map(), sidecars = new Map();
let saves = 0;
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: () => { saves++; }, scheduleSidecarNow: async () => { saves++; }, notify: () => {} });
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const measured = view => new Promise(res => view.requestMeasure({ read: () => null, write: () => res() }));
const quiet = async view => { await settle(8); await measured(view); await settle(8); };
const path = "Word tint.md";
let p = null;

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth;
}

async function openPane(text, width) {
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6";
	pane.style.cssText = "position:absolute;left:20px;top:40px;width:" + width + "px;height:700px;overflow:hidden";
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [history(), keymap.of(historyKeymap), EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: "700px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
	installSizer(view);
	for (let i = 0; i < 200 && inlineInk.strokes(path).length === 0; i++) await settle(2);
	await settle(12); await measured(view); await settle(8);
	const overlay = [...instances].find(o => o.view === view);
	if (!overlay) throw new Error("no overlay for the pane");
	return { pane, view, overlay };
}

const readRef = (q, pos) => new Promise(res => q.view.requestMeasure({ read: () => q.overlay.followRefAt(pos), write: res }));
function shownBox(idsOf) {
	const want = new Set(idsOf), ms = p.overlay.noteStrokes(path).filter(s => want.has(s.id));
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const s of ms) { x0 = Math.min(x0, s.bbox.x); y0 = Math.min(y0, s.bbox.y); x1 = Math.max(x1, s.bbox.x + s.bbox.width); y1 = Math.max(y1, s.bbox.y + s.bbox.height); }
	return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
function devRect(r) {
	const o = p.overlay, cam = o.camera, c = o.committedCanvas, cr = c.getBoundingClientRect(), box = o.container.getBoundingClientRect();
	const a = cam.worldToScreen(r.x, r.y), b = cam.worldToScreen(r.x + r.width, r.y + r.height), k = c.width / cr.width;
	const dev = (sx, sy) => ({ x: (box.left + sx * o.cssScale - cr.left) * k, y: (box.top + sy * o.cssScale - cr.top) * k });
	const p0 = dev(a.x, a.y), p1 = dev(b.x, b.y);
	return { x: Math.floor(p0.x), y: Math.floor(p0.y), w: Math.ceil(p1.x) - Math.floor(p0.x), h: Math.ceil(p1.y) - Math.floor(p0.y) };
}
/** The selection colour as rgb and alpha, read the way a canvas reads it. */
function selectionColour() {
	const raw = getComputedStyle(p.view.dom).getPropertyValue("--text-selection").trim();
	const g = document.createElement("canvas").getContext("2d"); g.fillStyle = "#000000"; g.fillStyle = raw;
	const s = String(g.fillStyle), hex = /^#([0-9a-f]{6})$/i.exec(s), rgba = /^rgba?\\((\\d+), (\\d+), (\\d+)(?:, ([\\d.]+))?\\)$/.exec(s);
	if (hex) return { raw, rgb: [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16)), a: 1 };
	return rgba ? { raw, rgb: [1, 2, 3].map(i => Number(rgba[i])), a: rgba[4] === undefined ? 1 : Number(rgba[4]) } : { raw, rgb: null, a: 0 };
}
/** Translucent pixels in the group's box within 30 per channel of the selection colour: the tint over the empty parts. */
function tintIn(group) {
	const d = devRect(shownBox(group.strokeIds)), c = p.overlay.committedCanvas, g = c.getContext("2d"), sel = selectionColour();
	const x = Math.max(0, d.x), y = Math.max(0, d.y), w = Math.min(c.width - x, d.w), h = Math.min(c.height - y, d.h);
	if (w <= 0 || h <= 0 || !sel.rgb) return { pixels: 0, sel };
	const img = g.getImageData(x, y, w, h).data;
	let n = 0;
	for (let i = 0; i < img.length; i += 4) {
		const al = img[i + 3];
		if (al < 10 || al > 220) continue;
		if (Math.abs(img[i] - sel.rgb[0]) <= 30 && Math.abs(img[i + 1] - sel.rgb[1]) <= 30 && Math.abs(img[i + 2] - sel.rgb[2]) <= 30) n++;
	}
	return { pixels: n, sel };
}
function center(pos) {
	const a = p.view.coordsAtPos(pos), b = p.view.coordsAtPos(pos + 1);
	return { x: (a.left + b.right) / 2, y: (a.top + a.bottom) / 2 };
}

window.awt = {
	async prepare(sidecar, pageId, text, froms) {
		setPenInk(true); setScrollExpansionEnabled(true); setInlineTool("pen");
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		const q = await openPane(text, ${WIDE});
		const refs = []; for (const f of froms) refs.push(await readRef(q, f));
		const sig = q.overlay.lineAnchors.sig;
		return { refs, sig: sig ? { width: sig.width, fontPx: sig.fontPx } : null };
	},
	async open(sidecar, pageId, text) {
		setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen");
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		p = await openPane(text, ${WIDE});
		await quiet(p.view);
		p.view.focus();
		saves = 0;
		return true;
	},
	/** The middle of the character at this offset, client px. */
	at(pos) { return center(pos); },
	async quiet() { await quiet(p.view); return true; },
	read(groups) {
		const follow = p.overlay.lineAnchors.follow, main = p.view.state.selection.main;
		return {
			sel: [main.from, main.to], ranges: p.view.state.selection.ranges.length, doc: p.view.state.doc.toString(),
			follows: groups.map(g => follow.followsText(g.id)), tint: groups.map(g => tintIn(g).pixels), sel0: selectionColour(),
			targets: groups.map(g => { const a = inlineInk.attachments(path).find(r => r.id === g.id); return a && a.target ? [a.target.from, a.target.to] : null; }),
			inkSelected: !p.overlay.selection.isEmpty, gen: inlineInk.generation(path), strokes: inlineInk.strokes(path).length,
			json: JSON.stringify({ a: inlineInk.attachments(path), s: inlineInk.strokes(path) }), saves,
		};
	},
	/** Two taps of a pen or a finger: each a pointerdown, its compatibility mousedown (detail 1, then 2), and the ups. */
	async tapTwice(pos, pointerType) {
		const c = center(pos), el = document.elementFromPoint(c.x, c.y);
		const opt = { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y, button: 0 };
		for (const detail of [1, 2]) {
			el.dispatchEvent(new PointerEvent("pointerdown", { ...opt, pointerType, pointerId: 9, isPrimary: true, buttons: 1 }));
			el.dispatchEvent(new MouseEvent("mousedown", { ...opt, detail, buttons: 1 }));
			el.dispatchEvent(new PointerEvent("pointerup", { ...opt, pointerType, pointerId: 9, isPrimary: true }));
			el.dispatchEvent(new MouseEvent("mouseup", { ...opt, detail }));
		}
		await quiet(p.view);
		return true;
	},
	/** A light/dark switch as the app's css-change handler meets it: the body class changes, then every overlay repaints. */
	async theme(cls) {
		document.body.classList.remove("theme-dark", "theme-light");
		document.body.classList.add(cls);
		repaintAllInkOverlays();
		await quiet(p.view);
		return true;
	},
};
`;

let browser: Browser, script: string;
let prep: { refs: Array<{ x: number; y: number }>; sig: { width: number; fontPx: number } };

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "attachWordTintPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	const page = await openPage();
	try { prep = await call(page, "prepare", sidecarText(), PAGE_ID, TEXT, GROUPS.map((g) => g.target.from)) as typeof prep; } finally { await page.close(); }
}, 180_000);
afterAll(async () => { await browser?.close(); });

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).awt[m](...a), [method, args] as const);
async function openPage() {
	const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2 });
	await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0; --font-text-size:19px; --background-modifier-border:#777777"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addStyleTag({ content: MINIMAL_CSS });
	await page.addScriptTag({ content: script });
	return page;
}

/** Four short strokes per group, 30 world units right of its line's start and 8 below its top. */
function strokesOf(gi: number) {
	const ref = prep?.refs[gi] ?? { x: 100, y: 100 + 60 * gi }, out: Array<{ id: string; tool: string; color: string; width: number; createdAt: number; pts: number[] }> = [];
	for (let k = 0; k < 4; k++) {
		const x0 = ref.x + 30 + 22 * k, y0 = ref.y + 8 + (k % 2) * 4, pts: number[] = [];
		for (let i = 0; i <= 8; i++) pts.push(x0 + 2 * i, y0 + Math.sin(i) * 3, 0.5, i * 8);
		out.push({ id: `${GROUPS[gi]!.id}-s${k}`, tool: "pen", color: "#ffffff", width: 3, createdAt: 1, pts });
	}
	return out;
}
function records() {
	return GROUPS.map((g, gi) => {
		const strokes = strokesOf(gi), first = strokes[0]!;
		return { v: 1, id: g.id, strokeIds: strokes.map((s) => s.id), target: g.target, ref: { ...prep.refs[gi]! }, layout: { width: prep.sig.width, font: prep.sig.fontPx }, probe: { id: first.id, x: first.pts[0]!, y: first.pts[1]! } };
	});
}
function sidecarText() {
	const strokes = GROUPS.flatMap((_, gi) => strokesOf(gi));
	return JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes, textBoxes: [], images: [], attachments: prep ? records() : [] });
}

type Read = { sel: number[]; ranges: number; doc: string; follows: boolean[]; tint: number[]; targets: Array<number[] | null>; sel0: { raw: string; rgb: number[] | null; a: number }; inkSelected: boolean; gen: number; strokes: number; json: string; saves: number };

/** A fresh page with the three groups open: the read at open, and helpers on it. */
async function opened() {
	const page = await openPage(), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	await call(page, "open", sidecarText(), PAGE_ID, TEXT);
	const groups = records().map((r) => ({ id: r.id, strokeIds: r.strokeIds }));
	const read = async () => (await call(page, "read", groups)) as Read;
	const word = async (w: string, k = 1) => (await call(page, "at", at(w) + k)) as { x: number; y: number };
	const quiet = () => call(page, "quiet");
	const dbl = async (w: string) => { const c = await word(w); await page.mouse.dblclick(c.x, c.y); await quiet(); };
	const r0 = await read();
	expect([r0.follows, r0.tint, r0.inkSelected, r0.strokes], `premise: three groups following their text, no tint, no ink selected, twelve strokes\n${JSON.stringify(r0)}`).toEqual([[true, true, true], [0, 0, 0], false, 12]);
	return { page, errors, read, word, quiet, dbl, r0 };
}

const range = (w: string) => [at(w), at(w) + w.length];

it("A mouse double-click on a word whose group targets that word selects the word and tints that group alone", async () => {
	const t = await opened();
	try {
		await t.dbl("benzene");
		const r = await t.read();
		console.log(`[word-tint pick] ${JSON.stringify({ ...r, json: undefined, doc: undefined })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect(r.sel, "the text selection is the word").toEqual(range("benzene"));
		expect([r.tint[0]! > 20, r.tint[1], r.tint[2]], `[the word's group tinted, the longer target's, the paragraph's]\n${JSON.stringify(r.tint)}`).toEqual([true, 0, 0]);
	} finally { await t.page.close(); }
}, 120_000);

it("A word inside a longer range target, or a paragraph target, gets no tint; the word's own does", async () => {
	const t = await opened();
	try {
		await t.dbl("benzene");
		const premise = await t.read();
		await t.dbl("ring");
		const r2 = await t.read();
		await t.dbl("target");
		const r3 = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect(premise.tint[0]! > 20, `premise: the word's own group tints\n${JSON.stringify(premise.tint)}`).toBe(true);
		expect([r2.sel, r2.tint], "the word inside the longer target is selected, nothing tinted").toEqual([range("ring"), [0, 0, 0]]);
		expect([r3.sel, r3.tint], "the word in the paragraph target is selected, nothing tinted").toEqual([range("target"), [0, 0, 0]]);
	} finally { await t.page.close(); }
}, 120_000);

it("Control: a word with no ink selects as a plain double-click, with no tint", async () => {
	const t = await opened();
	try {
		await t.dbl("plain");
		const r = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect([r.sel, r.tint, r.inkSelected], "the word selected, nothing tinted, no ink selected").toEqual([range("plain"), [0, 0, 0], false]);
	} finally { await t.page.close(); }
}, 120_000);

it("The tint clears on a click elsewhere, on typing and on Escape", async () => {
	const t = await opened();
	try {
		await t.dbl("benzene");
		const shown1 = await t.read();
		const away = await t.word("plain");
		await t.page.mouse.click(away.x, away.y);
		await t.quiet();
		const click = await t.read();
		await t.dbl("benzene");
		const shown2 = await t.read();
		await t.page.keyboard.press("Escape");
		await t.quiet();
		const esc = await t.read();
		await t.dbl("benzene");
		const shown3 = await t.read();
		await t.page.keyboard.type("x");
		await t.quiet();
		const typed = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect([shown1.tint[0]! > 20, shown2.tint[0]! > 20, shown3.tint[0]! > 20], "premise: each double-click tints the word's group").toEqual([true, true, true]);
		expect([click.tint[0], esc.tint[0], typed.tint[0]], `[after a click elsewhere, after Escape, after typing] the word's group's tint\n${JSON.stringify([click.tint, esc.tint, typed.tint])}`).toEqual([0, 0, 0]);
	} finally { await t.page.close(); }
}, 120_000);

it("The tint shows with no ink change: the selection's own update repaints the marks", async () => {
	const t = await opened();
	try {
		await t.dbl("benzene");
		const r = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect([r.gen, r.strokes, r.json], "premise: no ink change").toEqual([t.r0.gen, t.r0.strokes, t.r0.json]);
		expect(r.tint[0]! > 20, `the word's group tinted with nothing else repainting it\n${JSON.stringify(r.tint)}`).toBe(true);
	} finally { await t.page.close(); }
}, 120_000);

it("Triple-click, Shift+arrow and a drag across the word give no tint; a double-click there does", async () => {
	const t = await opened();
	try {
		await t.dbl("benzene");
		const premise = await t.read();
		const c = await t.word("benzene");
		await t.page.mouse.click(c.x, c.y, { clickCount: 3 });
		await t.quiet();
		const triple = await t.read();
		const start = await t.word("benzene", 0);
		await t.page.mouse.click(start.x - 4, start.y);
		await t.quiet();
		for (let i = 0; i < 7; i++) await t.page.keyboard.press("Shift+ArrowRight");
		await t.quiet();
		const shift = await t.read();
		// A press inside the selected word would drag that text; a click elsewhere first lets the drag select.
		const away = await t.word("plain");
		await t.page.mouse.click(away.x, away.y);
		await t.quiet();
		const end = await t.word("benzene", 6);
		await t.page.mouse.move(start.x - 4, start.y);
		await t.page.mouse.down();
		await t.page.mouse.move(end.x, end.y, { steps: 6 });
		await t.page.mouse.move(end.x + 6, end.y, { steps: 2 });
		await t.page.mouse.up();
		await t.quiet();
		const drag = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect(premise.tint[0]! > 20, `premise: a double-click on the word tints its group\n${JSON.stringify(premise.tint)}`).toBe(true);
		expect([shift.sel, drag.sel[0]! <= at("benzene") && drag.sel[1]! >= at("benzene") + 7], `premise: Shift+arrow took the word, the drag covers it\n${JSON.stringify({ shift: shift.sel, drag: drag.sel })}`).toEqual([range("benzene"), true]);
		expect([triple.tint[0], shift.tint[0], drag.tint[0]], `[after a triple-click, after Shift+arrow, after a drag] the word's group's tint\n${JSON.stringify([triple.tint, shift.tint, drag.tint])}`).toEqual([0, 0, 0]);
	} finally { await t.page.close(); }
}, 120_000);

it("A pen double-tap and a finger double-tap on the word give no tint; a mouse double-click does", async () => {
	const t = await opened();
	try {
		await t.dbl("benzene");
		const premise = await t.read();
		const away = await t.word("plain");
		await t.page.mouse.click(away.x, away.y);
		await t.quiet();
		await call(t.page, "tapTwice", at("benzene") + 1, "pen");
		const pen = await t.read();
		await t.page.mouse.click(away.x, away.y);
		await t.quiet();
		await call(t.page, "tapTwice", at("benzene") + 1, "touch");
		const finger = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect(premise.tint[0]! > 20, `premise: a mouse double-click tints the word's group\n${JSON.stringify(premise.tint)}`).toBe(true);
		expect([pen.tint[0], finger.tint[0]], `[after a pen double-tap, after a finger double-tap] the word's group's tint\n${JSON.stringify([pen, finger].map((r) => ({ sel: r.sel, tint: r.tint })))}`).toEqual([0, 0]);
	} finally { await t.page.close(); }
}, 120_000);

it("Drag-drop the double-clicked word to another line: its ink follows it there", async () => {
	const t = await opened();
	try {
		await t.dbl("benzene");
		const premise = await t.read();
		const from = await t.word("benzene", 3), to = await t.word("A last line", 0);
		await t.page.mouse.move(from.x, from.y);
		await t.page.mouse.down();
		await t.page.mouse.move(from.x + 10, from.y + 10, { steps: 4 });
		await t.page.mouse.move(to.x - 2, to.y, { steps: 12 });
		await t.page.mouse.up();
		await t.quiet();
		const r = await t.read();
		const moved = r.doc.indexOf("benzene");
		expect(t.errors, "page errors").toEqual([]);
		expect(premise.tint[0]! > 20, `premise: the word's group tinted before the drag\n${JSON.stringify(premise.tint)}`).toBe(true);
		expect([r.doc.split("benzene").length, moved >= at("A last line") - 7], `premise: the word moved once, to the last line\n${r.doc}`).toEqual([2, true]);
		expect([r.follows[0], r.targets[0]], "the group follows its word at its new place").toEqual([true, [moved, moved + 7]]);
	} finally { await t.page.close(); }
}, 120_000);

it("Typing over the double-clicked word keeps the ink where it is, held with its tag; one undo finds the word again", async () => {
	const t = await opened();
	try {
		await t.dbl("benzene");
		const premise = await t.read();
		await t.page.keyboard.type("x");
		await t.quiet();
		const typed = await t.read();
		await t.page.keyboard.press("Control+z");
		await t.quiet();
		const undone = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect(premise.tint[0]! > 20, `premise: the word's group tinted\n${JSON.stringify(premise.tint)}`).toBe(true);
		expect([typed.doc.includes("benzene"), typed.follows[0], typed.strokes, typed.tint[0]], "typed over: the word gone, the group held (its tag shows), every stroke kept, no tint").toEqual([false, false, 12, 0]);
		expect([undone.doc, undone.follows[0], undone.targets[0], undone.strokes], "one undo: the text back, the group on its word again").toEqual([t.r0.doc, true, range("benzene"), 12]);
	} finally { await t.page.close(); }
}, 120_000);

it("A theme switch while tinted repaints the tint in the new theme's selection colour", async () => {
	const t = await opened();
	try {
		await t.dbl("benzene");
		const dark = await t.read();
		await call(t.page, "theme", "theme-light");
		const light = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect(dark.tint[0]! > 20, `premise: tinted under the dark theme\n${JSON.stringify(dark.tint)}`).toBe(true);
		const apart = dark.sel0.rgb && light.sel0.rgb ? Math.max(...dark.sel0.rgb.map((v, i) => Math.abs(v - light.sel0.rgb![i]!))) : -1;
		expect(apart > 30, `premise: the two themes' selection colours differ by more than the count's reach (${dark.sel0.raw} / ${light.sel0.raw})`).toBe(true);
		expect([light.sel, light.tint[0]! > 20], `the word still selected, its group tinted in the light theme's selection colour\n${JSON.stringify(light.tint)}`).toEqual([range("benzene"), true]);
	} finally { await t.page.close(); }
}, 120_000);

it("Control: a double-click with no edit leaves the record and the strokes byte-equal and asks no save", async () => {
	const t = await opened();
	try {
		await t.dbl("benzene");
		await t.page.keyboard.press("Escape");
		await t.quiet();
		const r = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect([r.json === t.r0.json, r.saves, r.doc === t.r0.doc], "[records and strokes byte-equal, saves asked, text unchanged]").toEqual([true, 0, true]);
	} finally { await t.page.close(); }
}, 120_000);
