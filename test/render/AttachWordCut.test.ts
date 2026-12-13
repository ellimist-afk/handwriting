/**
 * Double-click a word, then cut, delete or copy it: its attached ink goes with the word in one step and comes back with
 * it, and a paste of the cut word in the same note brings the ink back over the pasted word.
 *
 * Cut, copy and paste are sent as the browser sends them for Ctrl+X, Ctrl+C and Ctrl+V: a clipboard event on the editor
 * with its own DataTransfer, so the machine's clipboard is never read or written.
 *
 * Run: npx vitest run --config vitest.render.mts test/render/AttachWordCut.test.ts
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
const PAGE_ID = "word-cut-0001";
const P1 = "The chemist wrote benzene here.", P2 = "Then beside the ring she drew more.", P3 = "Paragraph target words.", P4 = "A last line with plain words.";
const TEXT = "A first line of the note.\n\n" + P1 + "\n\n" + P2 + "\n\n" + P3 + "\n\n" + P4;
const at = (w: string) => TEXT.indexOf(w);
/** Each group: its id and its target. g-word is the one the tests double-click. */
const GROUPS = [
	{ id: "g-word", target: targetAt(TEXT, at("benzene"), at("benzene") + 7, "range") },
	{ id: "g-long", target: targetAt(TEXT, at("beside the ring"), at("beside the ring") + 15, "range") },
	{ id: "g-para", target: targetAt(TEXT, at(P3), at(P3) + P3.length, "paragraph") },
];
const WIDE = 900;
/** Where a text-only paste goes, the note whole: before "plain" on the last line, below the word's own line. */
const PASTE_AT = at("plain");
/** Where the cut word is pasted, the note less the word: the start of the last line, so its line and its column both differ from the cut's. */
const PASTE_CUT = TEXT.replace("benzene", "").indexOf(P4);
/** What the other pane types above the word: one new line at the top. */
const TYPED = "Typed in the other pane.\n\n";
/** What the other pane puts at the top for the not-found test: a line, then the word's lines again, its context and all. */
const TWIN = "Typed above.\n\n" + TEXT.slice(0, at(P3));

const PAGE = `
import { Annotation, EditorState, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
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
const path = "Word cut.md";
let p = null, q2 = null, linked = false;
// Obsidian's vim setting as the vault gives it, and the keys vim's own handler took.
let vimMode = false, vimKeys = 0;
// Stands in for vim's keys at their own precedence: with vim on, Backspace or Delete moves the caret left one place and edits nothing.
const vimStandIn = EditorView.domEventHandlers({ keydown(e, view) {
	if (!vimMode || (e.key !== "Backspace" && e.key !== "Delete")) return false;
	vimKeys++;
	view.dispatch({ selection: { anchor: Math.max(0, view.state.selection.main.from - 1) }, userEvent: "select" });
	e.preventDefault();
	return true;
} });
// Two panes on the note share its text when linked: a change in one is put into the other, outside that one's history.
const synced = Annotation.define();
const link = EditorView.updateListener.of(u => {
	if (!linked || !u.docChanged || u.transactions.some(tr => tr.annotation(synced))) return;
	const other = p && u.view === p.view ? q2 : q2 && u.view === q2.view ? p : null;
	if (other) other.view.dispatch({ changes: u.changes, annotations: [synced.of(true), Transaction.addToHistory.of(false)] });
});

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth;
}

async function openPane(text, width, top) {
	const pane = document.body.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view mod-cm6";
	pane.style.cssText = "position:absolute;left:20px;top:" + top + "px;width:" + width + "px;height:700px;overflow:hidden";
	const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [history(), keymap.of(historyKeymap), link, EditorView.lineWrapping,
		editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false }, vault: { getConfig: k => (k === "vimMode" ? vimMode : undefined) } }, file: { path }, editor: {} })), inkOverlayExtension(), vimStandIn,
		EditorView.theme({ "&": { width: "100%", height: "700px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
	installSizer(view);
	for (let i = 0; i < 200 && inlineInk.strokes(path).length === 0; i++) await settle(2);
	await settle(12); await measured(view); await settle(8);
	const overlay = [...instances].find(o => o.view === view);
	if (!overlay) throw new Error("no overlay for the pane");
	return { pane, view, overlay };
}

const readRef = (q, pos) => new Promise(res => q.view.requestMeasure({ read: () => q.overlay.followRefAt(pos), write: res }));
function shownBox(q, idsOf) {
	const want = new Set(idsOf), ms = q.overlay.noteStrokes(path).filter(s => want.has(s.id));
	if (ms.length === 0) return null;
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const s of ms) { x0 = Math.min(x0, s.bbox.x); y0 = Math.min(y0, s.bbox.y); x1 = Math.max(x1, s.bbox.x + s.bbox.width); y1 = Math.max(y1, s.bbox.y + s.bbox.height); }
	return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
/** The tint's sign, read as the tint tests read it: translucent pixels near the selection colour in the group's box. */
function tintIn(idsOf) {
	const box = shownBox(p, idsOf);
	if (!box) return 0;
	const o = p.overlay, cam = o.camera, c = o.committedCanvas, cr = c.getBoundingClientRect(), wrap = o.container.getBoundingClientRect();
	const a = cam.worldToScreen(box.x, box.y), b = cam.worldToScreen(box.x + box.width, box.y + box.height), k = c.width / cr.width;
	const dev = (sx, sy) => ({ x: (wrap.left + sx * o.cssScale - cr.left) * k, y: (wrap.top + sy * o.cssScale - cr.top) * k });
	const p0 = dev(a.x, a.y), p1 = dev(b.x, b.y);
	const raw = getComputedStyle(p.view.dom).getPropertyValue("--text-selection").trim();
	const g0 = document.createElement("canvas").getContext("2d"); g0.fillStyle = "#000000"; g0.fillStyle = raw;
	const s = String(g0.fillStyle), hex = /^#([0-9a-f]{6})$/i.exec(s), rgba = /^rgba?\\((\\d+), (\\d+), (\\d+)(?:, ([\\d.]+))?\\)$/.exec(s);
	const rgb = hex ? [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16)) : rgba ? [1, 2, 3].map(i => Number(rgba[i])) : null;
	const x = Math.max(0, Math.floor(p0.x)), y = Math.max(0, Math.floor(p0.y)), w = Math.min(c.width - x, Math.ceil(p1.x) - x), h = Math.min(c.height - y, Math.ceil(p1.y) - y);
	if (w <= 0 || h <= 0 || !rgb) return 0;
	const img = c.getContext("2d").getImageData(x, y, w, h).data;
	let n = 0;
	for (let i = 0; i < img.length; i += 4) {
		const al = img[i + 3];
		if (al < 10 || al > 220) continue;
		if (Math.abs(img[i] - rgb[0]) <= 30 && Math.abs(img[i + 1] - rgb[1]) <= 30 && Math.abs(img[i + 2] - rgb[2]) <= 30) n++;
	}
	return n;
}
function center(pos) {
	const a = p.view.coordsAtPos(pos), b = p.view.coordsAtPos(pos + 1);
	return { x: (a.left + b.right) / 2, y: (a.top + a.bottom) / 2 };
}
const recsOf = list => list.map(a => ({ id: a.id, strokeIds: a.strokeIds, target: a.target ? [a.target.from, a.target.to] : null }));

window.awc = {
	async prepare(sidecar, pageId, text, froms) {
		setPenInk(true); setScrollExpansionEnabled(true); setInlineTool("pen");
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		const q = await openPane(text, ${WIDE}, 40);
		const refs = []; for (const f of froms) refs.push(await readRef(q, f));
		const sig = q.overlay.lineAnchors.sig;
		return { refs, sig: sig ? { width: sig.width, fontPx: sig.fontPx } : null };
	},
	/** The note in one pane, or in two (the second below the first, the same width; their text linked or not); the first has the focus. */
	async open(sidecar, pageId, text, two, link) {
		setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen");
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		p = await openPane(text, ${WIDE}, 40);
		if (two) q2 = await openPane(text, ${WIDE}, 780);
		linked = !!(two && link);
		await quiet(p.view);
		p.view.focus();
		await quiet(p.view);
		saves = 0;
		return true;
	},
	/** The middle of the character at this offset, client px. */
	at(pos) { return center(pos); },
	async quiet() { await quiet(p.view); if (q2) await quiet(q2.view); return true; },
	/** Obsidian's vim setting switched, read by the editor at its next key. */
	vim(on) { vimMode = !!on; return true; },
	/** The text from this offset to that one selected, as a drag across it selects it. */
	async select(from, to) { p.view.dispatch({ selection: { anchor: from, head: to }, userEvent: "select.pointer" }); await quiet(p.view); return true; },
	/** One transaction of these changes, each in the note's offsets before it. */
	async change(parts, userEvent) { p.view.dispatch({ changes: parts, userEvent }); await quiet(p.view); return true; },
	/** The caret put at this offset, as a click there puts it. */
	async caret(pos) { p.view.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" }); await quiet(p.view); return true; },
	/** Text typed in the second pane at this offset, the focus left in the first. */
	async typeOther(pos, text) {
		q2.view.dispatch({ changes: { from: pos, insert: text }, userEvent: "input.type" });
		await quiet(q2.view); await quiet(p.view);
		return q2.view.state.doc.toString() === p.view.state.doc.toString();
	},
	/** A cut, copy or paste as the browser sends it to the focused editor. A paste's clipboard: a string is plain text alone, an object every type a cut or copy left. Returns the text and every type the event left. */
	async clip(type, put) {
		const data = new DataTransfer();
		if (type === "paste") for (const [k, v] of Object.entries(typeof put === "string" ? { "text/plain": put } : put)) data.setData(k, v);
		const ev = new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true });
		p.view.contentDOM.dispatchEvent(ev);
		await quiet(p.view);
		if (q2) await quiet(q2.view);
		return { text: data.getData("text/plain"), prevented: ev.defaultPrevented, data: Object.fromEntries(Array.from(data.types, k => [k, data.getData(k)])) };
	},
	/** Where a group's ink is shown against the start of the word at pos: its shown box less the word's top-left, world units. */
	async place(idsOf, pos) {
		const box = shownBox(p, idsOf), ref = await readRef(p, pos);
		return box && ref ? { box, dx: box.x - ref.x, dy: box.y - ref.y } : null;
	},
	read(word) {
		const list = inlineInk.attachments(path), main = p.view.state.selection.main, rec = list.find(r => r.id === "g-word");
		return {
			sel: [main.from, main.to], doc: p.view.state.doc.toString(), recs: recsOf(list),
			ids: inlineInk.strokes(path).map(s => s.id).sort(), strokes: inlineInk.strokes(path).length,
			tint: tintIn(word), follows: list.map(a => p.overlay.lineAnchors.follow.followsText(a.id)),
			reader: q2 ? recsOf(q2.overlay.lineAnchors.follow.attachments) : null,
			readerFollows: q2 ? q2.overlay.lineAnchors.follow.attachments.map(a => [a.id, q2.overlay.lineAnchors.follow.followsText(a.id)]) : null,
			readerDoc: q2 ? q2.view.state.doc.toString() : null,
			gword: rec ? JSON.stringify(rec) : null, saves, vimKeys,
		};
	},
};
`;

let browser: Browser, script: string;
let prep: { refs: Array<{ x: number; y: number }>; sig: { width: number; fontPx: number } };

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "attachWordCutPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	const page = await openPage(800);
	try { prep = await call(page, "prepare", sidecarText(), PAGE_ID, TEXT, GROUPS.map((g) => g.target.from)) as typeof prep; } finally { await page.close(); }
}, 180_000);
afterAll(async () => { await browser?.close(); });

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).awc[m](...a), [method, args] as const);
async function openPage(height: number) {
	const page = await browser.newPage({ viewport: { width: 1200, height }, deviceScaleFactor: 2 });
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
/** The records as saved; the group named `held` saved with context that is not in the note, so it opens held. */
function records(held = "") {
	return GROUPS.map((g, gi) => {
		const strokes = strokesOf(gi), first = strokes[0]!, target = g.id === held ? { ...g.target, after: "words this note does not hold" } : g.target;
		return { v: 1, id: g.id, strokeIds: strokes.map((s) => s.id), target, ref: { ...prep.refs[gi]! }, layout: { width: prep.sig.width, font: prep.sig.fontPx }, probe: { id: first.id, x: first.pts[0]!, y: first.pts[1]! } };
	});
}
function sidecarText(held = "") {
	const strokes = GROUPS.flatMap((_, gi) => strokesOf(gi));
	return JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes, textBoxes: [], images: [], attachments: prep ? records(held) : [] });
}

type Rec = { id: string; strokeIds: string[]; target: number[] | null };
type Read = { sel: number[]; doc: string; recs: Rec[]; ids: string[]; strokes: number; tint: number; follows: boolean[]; reader: Rec[] | null; readerFollows: Array<[string, boolean]> | null; readerDoc: string | null; gword: string | null; saves: number; vimKeys: number };
type Place = { box: { x: number; y: number; width: number; height: number }; dx: number; dy: number } | null;

const range = (w: string) => [at(w), at(w) + w.length];
const CUT_DOC = TEXT.replace("benzene", "");
const near = (a: Place, b: Place, eps = 0.5) => !!a && !!b && Math.abs(a.dx - b.dx) <= eps && Math.abs(a.dy - b.dy) <= eps;
const sameBox = (a: Place, b: Place, eps = 0.5) => !!a && !!b && Math.abs(a.box.x - b.box.x) <= eps && Math.abs(a.box.y - b.box.y) <= eps;

/** A fresh page with the three groups open (one pane, or two; the group named `held` opened held), the read at open, and helpers on it. */
async function opened(two = false, linked = false, held = "") {
	const page = await openPage(two ? 1600 : 800), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	await call(page, "open", sidecarText(held), PAGE_ID, TEXT, two, linked);
	const wordIds = records()[0]!.strokeIds;
	const read = async (ids: readonly string[] = wordIds) => (await call(page, "read", ids)) as Read;
	const place = async (ids: readonly string[], pos: number) => (await call(page, "place", ids, pos)) as Place;
	const quiet = () => call(page, "quiet");
	const key = async (k: string) => { await page.keyboard.press(k); await quiet(); };
	/** A paste of a string is plain text alone, as another place leaves it; a paste of a cut's `data` is that cut's own clipboard. */
	const clip = async (type: "cut" | "copy" | "paste", put: string | Record<string, string> = "") => (await call(page, "clip", type, put)) as { text: string; prevented: boolean; data: Record<string, string> };
	const caret = (pos: number) => call(page, "caret", pos);
	const typeOther = async (pos: number, text: string) => (await call(page, "typeOther", pos, text)) as boolean;
	const vim = (on: boolean) => call(page, "vim", on);
	const select = (from: number, to: number) => call(page, "select", from, to);
	const change = (parts: Array<{ from: number; to?: number; insert?: string }>, userEvent: string) => call(page, "change", parts, userEvent);
	/** The selection dragged from the character at `from` and dropped just left of the one at `to`; Control held at the drop copies. */
	const drag = async (from: number, to: number, copy = false) => {
		const a = (await call(page, "at", from)) as { x: number; y: number }, b = (await call(page, "at", to)) as { x: number; y: number };
		await page.mouse.move(a.x, a.y);
		await page.mouse.down();
		await page.mouse.move(a.x + 10, a.y + 10, { steps: 4 });
		await page.mouse.move(b.x - 2, b.y, { steps: 12 });
		if (copy) await page.keyboard.down("Control");
		await page.mouse.up();
		if (copy) await page.keyboard.up("Control");
		await quiet();
	};
	const dbl =async () => { const c = (await call(page, "at", at("benzene") + 1)) as { x: number; y: number }; await page.mouse.dblclick(c.x, c.y); await quiet(); };
	const r0 = await read(), place0 = await place(wordIds, at("benzene"));
	expect([r0.recs.length, r0.follows, r0.strokes, !!place0], `premise: three groups, each following its text unless opened held, twelve strokes, the word's ink shown\n${JSON.stringify(r0)}`).toEqual([3, GROUPS.map((g) => g.id !== held), 12, true]);
	return { page, errors, read, place, quiet, key, clip, caret, typeOther, vim, select, change, drag, dbl, r0, place0, wordIds };
}

/** The word's group as the read lists it, or undefined. */
const gword = (r: Read) => r.recs.find((x) => x.id === "g-word");
/** The record a paste made: one not in the first three. */
const pasted = (r: Read) => r.recs.find((x) => !GROUPS.some((g) => g.id === x.id));

it("Backspace after a double-click takes the word and its ink in one step; undo, redo and undo again each give the first target and place", async () => {
	const t = await opened();
	try {
		await t.dbl();
		const premise = await t.read();
		await t.key("Backspace");
		const del = await t.read();
		await t.key("Control+z");
		const undo1 = await t.read(), p1 = await t.place(t.wordIds, at("benzene"));
		await t.key("Control+y");
		const redo = await t.read();
		await t.key("Control+z");
		const undo2 = await t.read(), p2 = await t.place(t.wordIds, at("benzene"));
		console.log(`[word-cut backspace] ${JSON.stringify({ del: gword(del), undo1: gword(undo1), redo: gword(redo), undo2: gword(undo2), place0: t.place0, p1, p2 })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.sel, premise.tint > 20], `premise: the word selected and its group tinted\n${JSON.stringify(premise.tint)}`).toEqual([range("benzene"), true]);
		const gone = (r: Read) => [r.doc === CUT_DOC, r.strokes, r.ids.some((id) => t.wordIds.includes(id)), !!gword(r)];
		expect(gone(del), "Backspace: [the word gone, strokes left, any of its strokes left, its record left]").toEqual([true, 8, false, false]);
		const back = (r: Read) => [r.doc === t.r0.doc, r.ids, gword(r)?.target];
		expect(back(undo1), "one undo: the text, the same strokes and the record on its word").toEqual([true, t.r0.ids, range("benzene")]);
		expect([near(p1, t.place0), sameBox(p1, t.place0)], `one undo: the ink shown where it was\n${JSON.stringify({ place0: t.place0, p1 })}`).toEqual([true, true]);
		expect(gone(redo), "redo: [the word gone, strokes left, any of its strokes left, its record left]").toEqual([true, 8, false, false]);
		expect(back(undo2), "undo again: the text, the same strokes and the record on its word").toEqual([true, t.r0.ids, range("benzene")]);
		expect([near(p2, t.place0), sameBox(p2, t.place0)], `undo again: the ink shown where it was\n${JSON.stringify({ place0: t.place0, p2 })}`).toEqual([true, true]);
	} finally { await t.page.close(); }
}, 120_000);

it("With vim on, Backspace after a double-click goes to vim: the word, its ink and its record stay; with vim off again the next Backspace takes them", async () => {
	const t = await opened();
	try {
		await t.vim(true);
		await t.dbl();
		const premise = await t.read();
		await t.key("Backspace");
		const on = await t.read();
		await t.vim(false);
		await t.dbl();
		const premise2 = await t.read();
		await t.key("Backspace");
		const off = await t.read();
		console.log(`[word-cut vim] ${JSON.stringify({ premise: [premise.sel, premise.tint], on: { sel: on.sel, vimKeys: on.vimKeys, strokes: on.strokes, gword: on.gword, saves: on.saves }, premise2: [premise2.sel, premise2.tint], off: { vimKeys: off.vimKeys, strokes: off.strokes, gword: off.gword } })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.sel, premise.tint > 20], `premise: with vim on, the word selected and its group tinted\n${premise.tint}`).toEqual([range("benzene"), true]);
		expect([on.vimKeys, on.doc === t.r0.doc, on.ids, on.gword === t.r0.gword, on.saves], `vim on, Backspace: [keys vim took, the text whole, the strokes, the record byte-equal, saves asked]\n${JSON.stringify(on.gword)}`).toEqual([1, true, t.r0.ids, true, 0]);
		expect([premise2.sel, premise2.tint > 20], `premise: with vim off, a second double-click tints the group again\n${premise2.tint}`).toEqual([range("benzene"), true]);
		expect([off.vimKeys, off.doc === CUT_DOC, off.strokes, !!gword(off)], "vim off, Backspace: [keys vim took, the word gone, strokes left, its record left]").toEqual([1, true, 8, false]);
	} finally { await t.page.close(); }
}, 120_000);

it("With vim on, Delete after a double-click goes to vim: the word, its ink and its record stay; with vim off again the next Delete takes them", async () => {
	const t = await opened();
	try {
		await t.vim(true);
		await t.dbl();
		const premise = await t.read();
		await t.key("Delete");
		const on = await t.read();
		await t.vim(false);
		await t.dbl();
		const premise2 = await t.read();
		await t.key("Delete");
		const off = await t.read();
		console.log(`[word-cut vim delete] ${JSON.stringify({ premise: [premise.sel, premise.tint], on: { sel: on.sel, vimKeys: on.vimKeys, strokes: on.strokes, gword: on.gword, saves: on.saves }, premise2: [premise2.sel, premise2.tint], off: { vimKeys: off.vimKeys, strokes: off.strokes, gword: off.gword } })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.sel, premise.tint > 20], `premise: with vim on, the word selected and its group tinted\n${premise.tint}`).toEqual([range("benzene"), true]);
		expect([on.vimKeys, on.doc === t.r0.doc, on.ids, on.gword === t.r0.gword, on.saves], `vim on, Delete: [keys vim took, the text whole, the strokes, the record byte-equal, saves asked]\n${JSON.stringify(on.gword)}`).toEqual([1, true, t.r0.ids, true, 0]);
		expect([premise2.sel, premise2.tint > 20], `premise: with vim off, a second double-click tints the group again\n${premise2.tint}`).toEqual([range("benzene"), true]);
		expect([off.vimKeys, off.doc === CUT_DOC, off.strokes, !!gword(off)], "vim off, Delete: [keys vim took, the word gone, strokes left, its record left]").toEqual([1, true, 8, false]);
	} finally { await t.page.close(); }
}, 120_000);

/** Whether the word's group follows its text, as the read lists it. */
const fw = (r: Read) => r.follows[r.recs.findIndex((x) => x.id === "g-word")];
/** The note after the text from `lo` to `hi` is dragged to the start of the last line. */
const dropped = (lo: number, hi: number) => TEXT.slice(0, lo) + TEXT.slice(hi, at(P4)) + TEXT.slice(lo, hi) + TEXT.slice(at(P4));

it("Drag-drop the double-clicked word to the start of the last line: the group follows it there and its ink is over the word", async () => {
	const t = await opened();
	try {
		await t.dbl();
		const premise = await t.read();
		await t.drag(at("benzene") + 3, at(P4));
		const r = await t.read(), p1 = await t.place(t.wordIds, PASTE_CUT);
		console.log(`[word-cut drop] ${JSON.stringify({ gword: gword(r), follows: r.follows, place0: t.place0, p1 })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.sel, premise.tint > 20], "premise: the word selected and its group tinted").toEqual([range("benzene"), true]);
		expect([r.doc === dropped(at("benzene"), at("benzene") + 7), r.ids], `premise: the word moved once, to the last line's start; the strokes as they were\n${r.doc}`).toEqual([true, t.r0.ids]);
		expect([fw(r), gword(r)?.target], "the group follows its word at its new place").toEqual([true, [PASTE_CUT, PASTE_CUT + 7]]);
		expect(near(p1, t.place0), `the ink over the word as before the drag\n${JSON.stringify({ place0: t.place0, p1 })}`).toBe(true);
	} finally { await t.page.close(); }
}, 120_000);

it("Drop, undo, redo: the group follows the word at each, its ink over it, back at the first place after the undo", async () => {
	const t = await opened();
	try {
		await t.dbl();
		await t.drag(at("benzene") + 3, at(P4));
		const drop = await t.read();
		await t.key("Control+z");
		const undo = await t.read(), pu = await t.place(t.wordIds, at("benzene"));
		await t.key("Control+y");
		const redo = await t.read(), pr = await t.place(t.wordIds, PASTE_CUT);
		console.log(`[word-cut drop undo] ${JSON.stringify({ drop: gword(drop), undo: gword(undo), redo: gword(redo), follows: [fw(drop), fw(undo), fw(redo)], place0: t.place0, pu, pr })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([drop.doc === dropped(at("benzene"), at("benzene") + 7), fw(drop), gword(drop)?.target], "drop: [the word moved, the group following, on the word]").toEqual([true, true, [PASTE_CUT, PASTE_CUT + 7]]);
		expect([undo.doc === TEXT, fw(undo), gword(undo)?.target, undo.ids], "undo: [the text, the group following, on the word, the strokes]").toEqual([true, true, range("benzene"), t.r0.ids]);
		expect([near(pu, t.place0), sameBox(pu, t.place0)], `undo: the ink where it was\n${JSON.stringify({ place0: t.place0, pu })}`).toEqual([true, true]);
		expect([redo.doc === drop.doc, fw(redo), gword(redo)?.target], "redo: [the word moved again, the group following, on the word]").toEqual([true, true, [PASTE_CUT, PASTE_CUT + 7]]);
		expect(near(pr, t.place0), `redo: the ink over the word\n${JSON.stringify({ place0: t.place0, pr })}`).toBe(true);
	} finally { await t.page.close(); }
}, 120_000);

it("Control: a copy-drop (Control held at the drop) copies the word as text only; the records, the strokes and the ink stay as they were", async () => {
	const t = await opened();
	try {
		await t.dbl();
		await t.drag(at("benzene") + 3, at(P4), true);
		const r = await t.read(), p1 = await t.place(t.wordIds, at("benzene"));
		expect(t.errors, "page errors").toEqual([]);
		expect(r.doc, "premise: the word copied to the last line's start, the first one left in place").toBe(TEXT.slice(0, at(P4)) + "benzene" + TEXT.slice(at(P4)));
		expect([r.recs, r.gword, r.ids, r.follows], "[the records, the word's record byte-equal, the strokes, which groups follow]").toEqual([t.r0.recs, t.r0.gword, t.r0.ids, t.r0.follows]);
		expect([near(p1, t.place0), sameBox(p1, t.place0)], `the ink where it was\n${JSON.stringify({ place0: t.place0, p1 })}`).toEqual([true, true]);
	} finally { await t.page.close(); }
}, 120_000);

it("A drag of several words holding the word moves the word's group with them, its ink over the word", async () => {
	const t = await opened();
	try {
		const lo = at("chemist"), hi = at("benzene") + 7, from = at(P4) - (hi - lo) + (at("benzene") - lo);
		await t.select(lo, hi);
		await t.drag(at("wrote") + 2, at(P4));
		const r = await t.read(), p1 = await t.place(t.wordIds, from);
		console.log(`[word-cut drop words] ${JSON.stringify({ gword: gword(r), from, place0: t.place0, p1 })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect(r.doc === dropped(lo, hi), `premise: "chemist wrote benzene" moved to the last line's start\n${r.doc}`).toBe(true);
		expect([fw(r), gword(r)?.target], "the word's group follows it inside the moved words").toEqual([true, [from, from + 7]]);
		expect(near(p1, t.place0), `the ink over the word\n${JSON.stringify({ place0: t.place0, p1 })}`).toBe(true);
	} finally { await t.page.close(); }
}, 120_000);

it("Control: a drag whose edge cuts through the word leaves the word's target off the moved text", async () => {
	const t = await opened();
	try {
		const lo = at("chemist"), hi = at("benzene") + 3, ins = at(P4) - (hi - lo);
		await t.select(lo, hi);
		await t.drag(at("wrote") + 2, at(P4));
		const r = await t.read(), g = gword(r)?.target;
		console.log(`[word-cut drop edge] ${JSON.stringify({ g, ins, len: hi - lo })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect(r.doc === dropped(lo, hi), `premise: "chemist wrote ben" moved to the last line's start\n${r.doc}`).toBe(true);
		expect(!!g && (g[1]! <= ins || g[0]! >= ins + (hi - lo)), `the word's target not on the moved text\n${JSON.stringify(g)}`).toBe(true);
	} finally { await t.page.close(); }
}, 120_000);

it("Control: one change that deletes the word and puts different words of the same length elsewhere is not a move; the word's target stays collapsed, off the new words", async () => {
	const t = await opened();
	try {
		const lo = at("benzene"), ins = at(P4) - 7;
		await t.change([{ from: lo, to: lo + 7 }, { from: at(P4), insert: "toluene" }], "move.drop");
		const r = await t.read(), g = gword(r)?.target;
		console.log(`[word-cut not a move] ${JSON.stringify({ g, ins, follows: r.follows })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect(r.doc, "premise: the word deleted and \"toluene\" put at the last line's start, in one change").toBe(TEXT.slice(0, lo) + TEXT.slice(lo + 7, at(P4)) + "toluene" + TEXT.slice(at(P4)));
		expect([!!g && g[0] === g[1], !!g && g[0]! < ins + 7 && g[1]! > ins, fw(r), r.ids], `[the word's target collapsed, on the new words, following, the strokes]\n${JSON.stringify(g)}`).toEqual([true, false, false, t.r0.ids]);
	} finally { await t.page.close(); }
}, 120_000);

it("Control: a held group inside a dragged range is not moved with it; it stays held, off the moved text", async () => {
	const t = await opened(false, false, "g-long");
	try {
		const lo = at("beside the ring"), hi = lo + "beside the ring she".length, ins = at(P4) - (hi - lo);
		const long = (r: Read) => r.recs.find((x) => x.id === "g-long")?.target;
		const fl = (r: Read) => r.follows[r.recs.findIndex((x) => x.id === "g-long")];
		await t.select(lo, hi);
		await t.drag(at("the ring") + 1, at(P4));
		const r = await t.read(), g = long(r);
		console.log(`[word-cut drop held] ${JSON.stringify({ g0: long(t.r0), g, ins, len: hi - lo, follows: r.follows })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([long(t.r0), fl(t.r0)], "premise: the long group opened held on its words").toEqual([[lo, lo + 15], false]);
		expect(r.doc === dropped(lo, hi), `premise: "beside the ring she" moved to the last line's start\n${r.doc}`).toBe(true);
		expect([!!g && (g[1]! <= ins || g[0]! >= ins + (hi - lo)), fl(r), r.ids], `[the held group's target off the moved text, following, the strokes]\n${JSON.stringify(g)}`).toEqual([true, false, t.r0.ids]);
	} finally { await t.page.close(); }
}, 120_000);

it("Ctrl+X after a double-click takes the word and its ink in one step; Ctrl+V lower in the note brings both, the ink over the pasted word; undo and redo one step each", async () => {
	const t = await opened();
	try {
		await t.dbl();
		const premise = await t.read();
		const cut = await t.clip("cut");
		const afterCut = await t.read();
		await t.caret(PASTE_CUT);
		const pos = PASTE_CUT;
		const paste = await t.clip("paste", cut.data);
		const pastedRead = await t.read(), rec = pasted(pastedRead), pp = rec ? await t.place(rec.strokeIds, pos) : null;
		await t.key("Control+z");
		const undo = await t.read();
		await t.key("Control+y");
		const redo = await t.read(), recR = pasted(redo), pr = recR ? await t.place(recR.strokeIds, pos) : null;
		await t.key("Control+z");
		await t.key("Control+z");
		const back = await t.read(), pb = await t.place(t.wordIds, at("benzene"));
		console.log(`[word-cut cut-paste] ${JSON.stringify({ cut, paste, rec, pp, recR, pr, place0: t.place0, pb, back: gword(back) })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.sel, premise.tint > 20], `premise: the word selected and its group tinted\n${JSON.stringify(premise.tint)}`).toEqual([range("benzene"), true]);
		expect([cut.text, afterCut.doc === CUT_DOC, afterCut.strokes, afterCut.ids.some((id) => t.wordIds.includes(id)), !!gword(afterCut)], "cut: [the clipboard text, the word gone, strokes left, any of its strokes left, its record left]").toEqual(["benzene", true, 8, false, false]);
		const want = CUT_DOC.slice(0, pos) + "benzene" + CUT_DOC.slice(pos);
		const lineCol = (doc: string, at: number) => [doc.slice(0, at).split("\n").length, at - doc.lastIndexOf("\n", at - 1) - 1];
		expect([lineCol(TEXT, at("benzene")), lineCol(want, pos)], "premise: the paste's line and column are not the cut's").toEqual([[3, 18], [9, 0]]);
		expect([pastedRead.doc === want, pastedRead.strokes, !!rec, rec?.strokeIds.some((id) => t.wordIds.includes(id))], "paste: [the word in, strokes, a new record, any old stroke id reused]").toEqual([true, 12, true, false]);
		expect([rec?.target, pastedRead.follows[pastedRead.recs.indexOf(rec!)]], "paste: the new record on the pasted word, following it").toEqual([[pos, pos + 7], true]);
		expect(near(pp, t.place0, 1), `paste: the ink over the pasted word as it sat over the cut one\n${JSON.stringify({ place0: t.place0, pp })}`).toBe(true);
		expect([undo.doc === CUT_DOC, undo.strokes, !!pasted(undo)], "one undo of the paste: [the text as after the cut, strokes, the pasted record]").toEqual([true, 8, false]);
		expect([redo.doc === want, redo.strokes, recR?.target, recR?.strokeIds], "redo of the paste: the word, the same new strokes and the record on it").toEqual([true, 12, [pos, pos + 7], rec?.strokeIds]);
		expect(near(pr, t.place0, 1), `redo: the ink over the pasted word\n${JSON.stringify({ place0: t.place0, pr })}`).toBe(true);
		expect([back.doc === t.r0.doc, back.ids, gword(back)?.target, near(pb, t.place0)], "two undos: the paste, then the cut, each one step: the note as it opened").toEqual([true, t.r0.ids, range("benzene"), true]);
	} finally { await t.page.close(); }
}, 120_000);

it("Cut, undo (word and ink back), then paste lower in the note: text only, the ink stays once", async () => {
	const t = await opened();
	try {
		await t.dbl();
		const premise = await t.read();
		const cut = await t.clip("cut");
		const afterCut = await t.read();
		await t.key("Control+z");
		const undone = await t.read();
		await t.caret(PASTE_AT);
		await t.clip("paste", cut.data);
		const r = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.tint > 20, cut.text, afterCut.strokes], "premise: tinted, the cut took the word and its ink").toEqual([true, "benzene", 8]);
		expect([undone.doc === t.r0.doc, undone.ids, gword(undone)?.target], "premise: one undo put the word and its ink back").toEqual([true, t.r0.ids, range("benzene")]);
		expect([r.doc.split("benzene").length, r.strokes, r.ids, r.recs.length, gword(r)?.target], "the paste: the text in, no ink added, no record added, the first one where it was").toEqual([3, 12, t.r0.ids, 3, range("benzene")]);
	} finally { await t.page.close(); }
}, 120_000);

it("Ctrl+C after a double-click copies the word as text only: no ink change, and a paste lower in the note is text only", async () => {
	const t = await opened();
	try {
		await t.dbl();
		const premise = await t.read();
		const copy = await t.clip("copy");
		const copied = await t.read();
		await t.caret(PASTE_AT);
		await t.clip("paste", copy.text);
		const r = await t.read();
		expect(t.errors, "page errors").toEqual([]);
		expect(premise.tint > 20, `premise: the word's group tinted\n${JSON.stringify(premise.tint)}`).toBe(true);
		expect([copy.text, copied.doc === t.r0.doc, copied.ids, copied.gword === t.r0.gword, copied.saves], "copy: [the clipboard text, the text, the strokes, the record, saves asked]").toEqual(["benzene", true, t.r0.ids, true, 0]);
		expect([r.doc.split("benzene").length, r.strokes, r.recs.length, gword(r)?.target], "the paste: text only").toEqual([3, 12, 3, range("benzene")]);
	} finally { await t.page.close(); }
}, 120_000);

it("A word cut with its ink, then the same word typed, copied as plain text and pasted: text only, the cut ink stays out", async () => {
	const t = await opened();
	try {
		await t.dbl();
		const premise = await t.read();
		const cut = await t.clip("cut");
		const afterCut = await t.read();
		// The same word typed as plain text at the start of the last line, selected without a double-click, copied.
		await t.change([{ from: PASTE_CUT, insert: "benzene " }], "input.type");
		await t.select(PASTE_CUT, PASTE_CUT + 7);
		const copy = await t.clip("copy");
		const copied = await t.read();
		const typedDoc = CUT_DOC.slice(0, PASTE_CUT) + "benzene " + CUT_DOC.slice(PASTE_CUT);
		await t.caret(typedDoc.length);
		await t.clip("paste", copy.text);
		const r = await t.read();
		console.log(`[word-cut typed-copy paste] ${JSON.stringify({ cut, copy, afterCut: { strokes: afterCut.strokes, recs: afterCut.recs.length }, copied: { strokes: copied.strokes, recs: copied.recs.length, doc: copied.doc === typedDoc }, after: { strokes: r.strokes, recs: r.recs, doc: r.doc === typedDoc + "benzene" } })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.tint > 20, cut.text, afterCut.strokes, !!gword(afterCut)], "premise: tinted, the cut took the word, its ink and its record").toEqual([true, "benzene", 8, false]);
		const recsAfterCut = afterCut.recs.length;
		expect([copy.text, copied.doc === typedDoc, copied.strokes, copied.recs.length], "premise: the typed word copied as plain text, no ink change").toEqual(["benzene", true, 8, recsAfterCut]);
		expect([r.doc === typedDoc + "benzene", r.strokes, r.recs.length, !!pasted(r)], "the paste of the typed word's copy: the text in, no ink added, no record added").toEqual([true, 8, recsAfterCut, false]);
	} finally { await t.page.close(); }
}, 120_000);

it("After a word cut, the same word on the clipboard from another place, no copy in the editor, pastes as text only; the cut's own clipboard then still brings its ink back", async () => {
	const t = await opened();
	try {
		await t.dbl();
		const premise = await t.read();
		const cut = await t.clip("cut");
		const afterCut = await t.read();
		// The clipboard as another place leaves it: the same word, plain text alone.
		await t.caret(PASTE_CUT);
		await t.clip("paste", "benzene");
		const plain = await t.read();
		const plainDoc = CUT_DOC.slice(0, PASTE_CUT) + "benzene" + CUT_DOC.slice(PASTE_CUT);
		// Then the cut's own clipboard, at the note's end.
		await t.caret(plainDoc.length);
		await t.clip("paste", cut.data);
		const own = await t.read(), rec = pasted(own);
		console.log(`[word-cut other-place paste] ${JSON.stringify({ cut, afterCut: { strokes: afterCut.strokes, recs: afterCut.recs.length }, plain: { strokes: plain.strokes, recs: plain.recs, doc: plain.doc === plainDoc }, own: { strokes: own.strokes, rec, doc: own.doc === plainDoc + "benzene" } })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.tint > 20, cut.text, afterCut.strokes, !!gword(afterCut)], "premise: tinted, the cut took the word, its ink and its record").toEqual([true, "benzene", 8, false]);
		const recsAfterCut = afterCut.recs.length;
		expect([plain.doc === plainDoc, plain.strokes, plain.recs.length, !!pasted(plain)], "the plain paste of the same word: the text in, no ink added, no record added").toEqual([true, 8, recsAfterCut, false]);
		expect([own.doc === plainDoc + "benzene", own.strokes, !!rec, rec?.target], "the paste of the cut's own clipboard: the text in, its 4 strokes back, a new record on the pasted word").toEqual([true, 12, true, [plainDoc.length, plainDoc.length + 7]]);
	} finally { await t.page.close(); }
}, 120_000);

it("A Backspace's undo and a cut's paste in two panes on the note: the other pane's list holds the same target after the undo and after the paste", async () => {
	const t = await opened(true);
	try {
		await t.dbl();
		const premise = await t.read();
		await t.key("Backspace");
		await t.key("Control+z");
		const undone = await t.read();
		await t.dbl();
		const cut = await t.clip("cut");
		const pos = PASTE_CUT;
		await t.caret(pos);
		await t.clip("paste", cut.data);
		const pasteRead = await t.read(), rec = pasted(pasteRead);
		const inReader = (r: Read, id: string | undefined) => r.reader?.find((x) => x.id === id)?.target;
		console.log(`[word-cut panes] ${JSON.stringify({ undone: [gword(undone), undone.reader], paste: [rec, pasteRead.reader] })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.tint > 20, !!premise.reader], "premise: tinted in the first pane, a second pane open").toEqual([true, true]);
		expect([gword(undone)?.target, inReader(undone, "g-word")], "after the undo: [this pane's target, the other pane's]").toEqual([range("benzene"), range("benzene")]);
		expect([rec?.target, inReader(pasteRead, rec?.id)], "after the paste: [this pane's target, the other pane's]").toEqual([[pos, pos + 7], [pos, pos + 7]]);
	} finally { await t.page.close(); }
}, 180_000);

/** A record's target in the other pane's list, and whether that pane follows it with the text. */
const readerTarget = (r: Read, id: string | undefined) => r.reader?.find((x) => x.id === id)?.target;
const readerFollows = (r: Read, id: string | undefined) => r.readerFollows?.find(([x]) => x === id)?.[1];
const followsOf = (r: Read, id: string | undefined) => r.follows[r.recs.findIndex((x) => x.id === id)];

it("Backspace with the other pane typing a line above between the Backspace and its undo: the record takes the word's new place, the ink over it, both panes the same", async () => {
	const t = await opened(true, true);
	try {
		await t.dbl();
		const premise = await t.read();
		await t.key("Backspace");
		const del = await t.read();
		const same = await t.typeOther(0, TYPED);
		await t.key("Control+z");
		const now = TYPED.length + at("benzene"), want = [now, now + 7];
		const undone = await t.read(), p1 = await t.place(t.wordIds, now);
		console.log(`[word-cut typed-above undo] ${JSON.stringify({ undone: gword(undone), follows: undone.follows, reader: undone.reader, readerFollows: undone.readerFollows, place0: t.place0, p1 })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.tint > 20, premise.readerDoc === TEXT], "premise: tinted, the other pane on the same text").toEqual([true, true]);
		expect([del.doc === CUT_DOC, !!gword(del), same], "premise: [Backspace took the word, its record left, the other pane's line reached this one]").toEqual([true, false, true]);
		expect([undone.doc === TYPED + TEXT, undone.readerDoc === TYPED + TEXT, undone.ids], "undo: the word back below the typed line in both panes, the same strokes").toEqual([true, true, t.r0.ids]);
		expect([gword(undone)?.target, followsOf(undone, "g-word")], "undo: [the record's target, followed with the text]").toEqual([want, true]);
		expect(near(p1, t.place0, 1), `undo: the ink over the word\n${JSON.stringify({ place0: t.place0, p1 })}`).toBe(true);
		expect([readerTarget(undone, "g-word"), readerFollows(undone, "g-word")], "the other pane: [the target, followed with the text]").toEqual([want, true]);
	} finally { await t.page.close(); }
}, 180_000);

it("Cut and paste with the other pane typing a line above between the paste's undo and its redo: the record takes the pasted word's new place, the ink over it, both panes the same", async () => {
	const t = await opened(true, true);
	try {
		await t.dbl();
		const premise = await t.read();
		const cut = await t.clip("cut");
		await t.caret(PASTE_CUT);
		await t.clip("paste", cut.data);
		const pastedRead = await t.read(), rec = pasted(pastedRead);
		await t.key("Control+z");
		const undo = await t.read();
		const same = await t.typeOther(0, TYPED);
		await t.key("Control+y");
		const pos = TYPED.length + PASTE_CUT, want = TYPED + CUT_DOC.slice(0, PASTE_CUT) + "benzene" + CUT_DOC.slice(PASTE_CUT);
		const redo = await t.read(), recR = pasted(redo), pr = recR ? await t.place(recR.strokeIds, pos) : null;
		console.log(`[word-cut typed-above redo] ${JSON.stringify({ rec, recR, follows: redo.follows, reader: redo.reader, readerFollows: redo.readerFollows, place0: t.place0, pr })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.tint > 20, cut.text, rec?.target, !!pasted(undo), same], "premise: [tinted, the cut text, the pasted record's target, a pasted record after the undo, the other pane's line reached this one]").toEqual([true, "benzene", [PASTE_CUT, PASTE_CUT + 7], false, true]);
		expect([redo.doc === want, redo.readerDoc === want, redo.strokes, recR?.strokeIds], "redo: the word back below the typed line in both panes, with the pasted strokes").toEqual([true, true, 12, rec?.strokeIds]);
		expect([recR?.target, followsOf(redo, recR?.id)], "redo: [the record's target, followed with the text]").toEqual([[pos, pos + 7], true]);
		expect(near(pr, t.place0, 1), `redo: the ink over the pasted word\n${JSON.stringify({ place0: t.place0, pr })}`).toBe(true);
		expect([readerTarget(redo, recR?.id), readerFollows(redo, recR?.id)], "the other pane: [the target, followed with the text]").toEqual([[pos, pos + 7], true]);
	} finally { await t.page.close(); }
}, 180_000);

it("Backspace's undo with its word standing twice: the other pane puts the word's lines in again above, so its words and context stand twice; the undo's record is held where the step wrote it, the ink does not move, both panes hold it", async () => {
	const t = await opened(true, true);
	try {
		await t.dbl();
		const premise = await t.read();
		await t.key("Backspace");
		const same = await t.typeOther(0, TWIN);
		await t.key("Control+z");
		const undone = await t.read(), p1 = await t.place(t.wordIds, 0);
		console.log(`[word-cut twin undo] ${JSON.stringify({ undone: gword(undone), follows: undone.follows, reader: undone.reader, readerFollows: undone.readerFollows, place0: t.place0, p1 })}`);
		expect(t.errors, "page errors").toEqual([]);
		expect([premise.tint > 20, same], "premise: [tinted, the other pane's lines reached this one]").toEqual([true, true]);
		const twice = undone.doc.split("of the note.\n\nThe chemist wrote benzene here.\n\nThen beside the ring sh").length - 1;
		expect([undone.doc === TWIN + TEXT, twice, undone.ids], "undo: [the word back, its words with their context in the note, the same strokes]").toEqual([true, 2, t.r0.ids]);
		expect([gword(undone)?.target, followsOf(undone, "g-word")], "undo: [the record where the step wrote it, followed with the text]").toEqual([range("benzene"), false]);
		expect(sameBox(p1, t.place0), `undo: the ink shown where it was\n${JSON.stringify({ place0: t.place0, p1 })}`).toBe(true);
		expect([readerTarget(undone, "g-word"), readerFollows(undone, "g-word")], "the other pane: [the target, followed with the text]").toEqual([range("benzene"), false]);
	} finally { await t.page.close(); }
}, 180_000);
