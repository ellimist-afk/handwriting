import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { targetAt } from "../../src/inline/InkAttachments";
import { penStroke } from "./cdpPen";

const LINE = "The chemist wrote benzene at the end of the page.", BELOW = "Then a keeper of lighthouse ten drew one more.";
const TEXT = ["A first line of the note.", "", LINE, "", BELOW].join("\n");
const AT = TEXT.indexOf(LINE), WORD = TEXT.indexOf("benzene"), WORD_END = WORD + "benzene".length;
const CUT = TEXT.replace("benzene", ""), CUT_END = CUT.indexOf("the page.") + "the page.".length;
const PAGE_ID = "low-underline-0001";

const PEN: readonly (readonly [number, number])[] = [
	[0, 0.414], [0.05, 0.303], [0.115, 0.181], [0.166, 0.215], [0.218, 0.289], [0.302, 0.305], [0.407, 0.267], [0.48, 0.269],
	[0.543, 0.326], [0.623, 0.443], [0.709, 0.521], [0.803, 0.42], [0.872, 0.331], [0.885, 0.447], [0.948, 0.351], [1, 0.314],
];

const PAGE = String.raw`
import { EditorState, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap } from "@codemirror/view";
import { history, historyKeymap, defaultKeymap } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import { instances } from "../../src/inline/InkOverlayRegistry";
import { setPenInk } from "../../src/inline/PenInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { tintOf } from "../../src/inline/AttachSelection";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

installObsidianDom();
markPenHardwareSeen();
const path = "Low underline.md", ids = new Map(), sidecars = new Map();
const keep = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => parsePage(sidecars.get(id), id), scheduleSidecar: keep, scheduleSidecarNow: async (id, page) => keep(id, page), notify: () => {} });
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async n => { for (let i = 0; i < n; i++) await frame(); };
const measured = view => new Promise(res => view.requestMeasure({ read: () => null, write: () => res() }));
const quiet = async () => { await settle(8); await measured(view); await settle(8); };
let view = null, overlay = null, pane = null;
const lit = [];
class Hung extends WidgetType { constructor(h) { super(); this.h = h; } toDOM() { const d = document.createElement("div"); d.style.height = this.h + "px"; return d; } get estimatedHeight() { return this.h; } }
const hangs = (pos, h) => StateField.define({ create: () => Decoration.set([Decoration.widget({ widget: new Hung(h), block: true, side: 1 }).range(pos)]), update: (v, tr) => v.map(tr.changes), provide: f => EditorView.decorations.from(f) });

class Pic extends WidgetType { constructor(w) { super(); this.w = w; } eq(o) { return o.w === this.w; } toDOM() { const d = document.createElement("div"); d.className = "internal-embed media-embed image-embed is-loaded"; d.style.display = "inline-block"; const i = d.appendChild(document.createElement("div")); i.style.cssText = "width:" + this.w + "px;height:" + this.w * 0.625 + "px"; return d; } }
const shownAs = state => {
	const out = [], at = state.doc.lineAt(state.selection.main.head).number;
	for (let n = 1; n <= state.doc.lines; n++) {
		const l = state.doc.line(n), pic = /^!\[\[[^|\]]+\.png(?:\|(\d+))?\]\]$/.exec(l.text);
		if (pic) out.push(Decoration.replace({ widget: new Pic(pic[1] ? Number(pic[1]) : 320) }).range(l.from, l.to));
		else if (n !== at) for (const m of l.text.matchAll(/\[\[[^\]|]+\||\]\]/g)) out.push(Decoration.replace({}).range(l.from + m.index, l.from + m.index + m[0].length));
	}
	return Decoration.set(out, true);
};
const livePreview = StateField.define({ create: shownAs, update: (v, tr) => (tr.docChanged || tr.selection ? shownAs(tr.state) : v), provide: f => EditorView.decorations.from(f) });

window.low = {
	async open(sidecar, pageId, text, width, block, live, canvas) {
		setPenInk(true); setScrollExpansionEnabled(canvas); setInlineTool("pen"); setAutoAttach(true);
		sidecars.set(pageId, sidecar); ids.set(path, pageId);
		pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6";
		pane.style.cssText = "position:absolute;left:20px;top:40px;width:" + width + "px;height:600px;overflow:hidden";
		view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [block ? hangs(block.pos, block.height) : [], live ? livePreview : [], history(), keymap.of([...historyKeymap, ...defaultKeymap]), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false }, vault: { getConfig: () => undefined } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: "600px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		void view.scrollDOM.clientWidth;
		await settle(40); await measured(view); await settle(8);
		overlay = [...instances].find(o => o.view === view);
		if (!overlay) throw new Error("no overlay for the pane");
		view.focus();
		await quiet();
		new MutationObserver(() => {
			const s = [...view.contentDOM.querySelectorAll(".hw-attach-target")].map(e => e.textContent).join("");
			if (s && lit[lit.length - 1] !== s) lit.push(s);
		}).observe(view.contentDOM, { subtree: true, childList: true, characterData: true, attributes: true });
		return true;
	},
	async zoom(k) {
		const s = view.scrollDOM, near = v => Math.abs(v - k) < 1e-3;
		const until = async (what, ready) => {
			for (let i = 0, held = 0; held < 2; i++) {
				if (i > 240) throw new Error("not reached: " + what);
				held = ready() ? held + 1 : 0;
				await frame();
			}
		};
		if (!overlay.zoomNoteBy(k)) throw new Error("the zoom step was refused");
		await until("the zoom at rest", () => overlay.pinchScaleNow === k && overlay.panAnchorHold === null && !overlay.pinchPreview && !overlay.repaintQueued && near(overlay.cssScale) && near(view.scaleY));
		s.scrollLeft = 0; s.scrollTop = 0; s.dispatchEvent(new Event("scroll", { bubbles: true }));
		await until("the scroll at the top left", () => s.scrollLeft === 0 && s.scrollTop === 0 && overlay.lastSyncScrollLeft === 0 && overlay.lastSyncScrollTop === 0 && !overlay.repaintQueued && overlay.panAnchorHold === null);
		await quiet();
		return true;
	},
	async font(px) {
		document.head.appendChild(document.createElement("style")).textContent = ".markdown-source-view.mod-cm6 .cm-scroller { font-size: " + px + "px !important; }";
		await quiet(); pane.style.width = "860px"; await quiet(); await quiet();
		return true;
	},
	tool(name, size) { setInkSizeMult("pen", size); setInlineTool(name); return true; },
	pic() { const r = view.contentDOM.querySelector(".image-embed").getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; },
	async edit(from, to, insert) { view.dispatch({ changes: { from, to, insert }, userEvent: "input" }); await quiet(); return true; },
	async saved(pageId) { inlineInk.save(path); await settle(6); return sidecars.get(pageId); },
	foot(pos) { const b = view.lineBlockAt(pos); return view.documentTop + b.bottom; },
	async width(w) { pane.style.width = w + "px"; await quiet(); return true; },
	place(line, from, to) {
		const a = view.coordsAtPos(from, 1), b = view.coordsAtPos(to, -1), l = view.coordsAtPos(line, 1);
		return { left: a.left, right: b.right, top: a.top, bottom: a.bottom, lineLeft: l.left, lineHeight: view.defaultLineHeight };
	},
	ref: pos => new Promise(res => view.requestMeasure({ read: () => { const r = overlay.followRefAt(pos), s = overlay.lineAnchors.sig; return { x: r.x, y: r.y, width: s.width, font: s.fontPx }; }, write: res })),
	attached: n => inlineInk.attachments(path).length === n && lit.length > 0,
	tied: () => inlineInk.attachments(path).length === 1,
	async quiet() { await quiet(); return true; },
	async caret(pos) { view.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" }); await quiet(); return true; },
	async type(pos, text) { view.dispatch({ changes: { from: pos, insert: text }, userEvent: "input.type" }); await quiet(); return true; },
	async clip(type, put) {
		const data = new DataTransfer();
		if (type === "paste") for (const [k, v] of Object.entries(put)) data.setData(k, v);
		view.contentDOM.dispatchEvent(new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }));
		await quiet();
		return Object.fromEntries(Array.from(data.types, k => [k, data.getData(k)]));
	},
	read() {
		const main = view.state.selection.main, t = tintOf(overlay), doc = view.state.doc.toString();
		return { doc, sel: view.state.sliceDoc(main.from, main.to), tint: t ? view.state.sliceDoc(t.from, t.to) : null, lit: lit.slice(),
			recs: inlineInk.attachments(path).map(a => ({ id: a.id, kind: a.target.kind, text: doc.slice(a.target.from, a.target.to), strokes: a.strokeIds.length })),
			raw: JSON.stringify(inlineInk.attachments(path)), points: JSON.stringify(inlineInk.strokes(path).map(s => [s.id, s.points])),
			ink: overlay.noteStrokes(path).map(s => ({ id: s.id, x: s.bbox.x, y: s.bbox.y })) };
	},
};
`;

type Place = { left: number; right: number; top: number; bottom: number; lineLeft: number; lineHeight: number };
type Read = { doc: string; sel: string; tint: string | null; lit: string[]; recs: { id: string; kind: string; text: string; strokes: number }[]; raw: string; points: string; ink: { id: string; x: number; y: number }[] };

let browser: Browser, script: string;
beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "attachLowUnderlinePage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const call = (p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).low[m](...a), [method, args] as const);
const sidecar = (strokes: unknown[] = [], attachments: unknown[] = []) => JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes, textBoxes: [], images: [], attachments });

async function opened(font: number, file = sidecar(), block: { pos: number; height: number } | null = null, text = TEXT, { live = false, canvas = false } = {}) {
	const page = await browser.newPage({ viewport: { width: 1000, height: 720 }, deviceScaleFactor: 2 }), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addStyleTag({ content: `.markdown-source-view.mod-cm6 .cm-scroller { font-size: ${font}px; }` });
	await page.addScriptTag({ content: script });
	await call(page, "open", file, PAGE_ID, text, 900, block, live, canvas);
	const cdp = await page.context().newCDPSession(page);
	const read = async () => (await call(page, "read")) as Read;
	const place = async (line: number, from: number, to: number) => (await call(page, "place", line, from, to)) as Place;
	const stroke = async (pts: { x: number; y: number }[], records: number) => {
		await penStroke(cdp, pts);
		await page.waitForFunction((n) => (window as any).low.attached(n), records, { timeout: 20_000 });
		await call(page, "quiet");
	};
	const underline = async (line: number, from: number, to: number, records: number) => {
		const w = await place(line, from, to), foot = (w.top + w.bottom) / 2 + w.lineHeight / 2;
		await stroke(PEN.map(([u, v]) => ({ x: w.left + u * (w.right - w.left), y: foot + v * w.lineHeight })), records);
	};
	const drawn = async (...strokes: { x: number; y: number }[][]) => {
		for (const pts of strokes) await penStroke(cdp, pts);
		await page.waitForFunction(() => (window as any).low.tied(), undefined, { timeout: 20_000 });
		await call(page, "quiet");
		return (await read()).recs.map((r) => [r.kind, r.text]);
	};
	return { page, errors, read, place, stroke, underline, drawn };
}

describe("a pen underline a third of a line under its row", () => {
	for (const font of [10, 16, 20]) {
		it(`at ${font} px the word lights up, a double-click tints its line, and a cut and a paste carry the line with the word`, async () => {
			const t = await opened(font);
			try {
				await t.underline(AT, WORD, WORD_END, 1);
				const drawn = await t.read(), w = await t.place(AT, WORD, WORD_END);
				expect(w.lineHeight, "premise: the row is one and a half times the font").toBeCloseTo(font * 1.5, 0);
				expect([drawn.recs.map((r) => [r.kind, r.text]), drawn.lit], "attached: [the target, what lit up]").toEqual([[["range", "benzene"]], ["benzene"]]);
				await t.page.mouse.dblclick((w.left + w.right) / 2, (w.top + w.bottom) / 2);
				await call(t.page, "quiet");
				const picked = await t.read();
				expect([picked.sel, picked.tint], "double-click: [the selection, the tint's word]").toEqual(["benzene", "benzene"]);
				const data = await call(t.page, "clip", "cut", {});
				const cut = await t.read();
				expect([cut.doc === CUT, cut.ink.length, cut.recs.length], "cut: [the word gone, strokes left, records left]").toEqual([true, 0, 0]);
				await call(t.page, "caret", CUT_END);
				await call(t.page, "clip", "paste", data);
				const end = await t.read(), now = await t.place(AT, CUT_END, CUT_END + 7);
				expect(end.doc, "the word stands at the line's end").toBe(CUT.slice(0, CUT_END) + "benzene" + CUT.slice(CUT_END));
				expect(end.recs.map((r) => [r.kind, r.text]), "its record on it").toEqual([["range", "benzene"]]);
				expect(end.ink.length, "one stroke").toBe(1);
				expect([end.ink[0]!.x - drawn.ink[0]!.x - (now.left - w.left), end.ink[0]!.y - drawn.ink[0]!.y].map((d) => Math.abs(d) < 1), `the line under the word as it was, [across, down]\n${JSON.stringify({ drawn: drawn.ink, end: end.ink, w, now })}`).toEqual([true, true]);
				expect(t.errors, "page errors").toEqual([]);
			} finally { await t.page.close(); }
		}, 120_000);
	}
});

it("two pen underlines drawn in one go, one a little under the other, both take the word and go with it", async () => {
	const t = await opened(16);
	try {
		const w = await t.place(AT, WORD, WORD_END), foot = (w.top + w.bottom) / 2 + w.lineHeight / 2;
		const line = (down: number) => PEN.map(([u, v]) => ({ x: w.left + u * (w.right - w.left), y: foot + (v + down) * w.lineHeight }));
		expect(await t.drawn(line(0), line(0.14)), "attached to").toEqual([["range", "benzene"]]);
		const drawn = await t.read();
		await t.page.mouse.dblclick((w.left + w.right) / 2, (w.top + w.bottom) / 2);
		await call(t.page, "quiet");
		const data = await call(t.page, "clip", "cut", {}), cut = await t.read();
		expect([drawn.recs[0]!.strokes, cut.doc === CUT, cut.ink.length], "[strokes on the word, the word gone, strokes left]").toEqual([2, true, 0]);
		await call(t.page, "caret", CUT_END);
		await call(t.page, "clip", "paste", data);
		const end = await t.read(), now = await t.place(AT, CUT_END, CUT_END + 7);
		expect(end.recs.map((r) => [r.kind, r.text, r.strokes]), "pasted: their record on the word").toEqual([["range", "benzene", 2]]);
		expect(end.ink.map((s, i) => [s.x - drawn.ink[i]!.x - (now.left - w.left), s.y - drawn.ink[i]!.y].map(Math.round)), "each line under the word as it was").toEqual([[0, 0], [0, 0]]);
		expect(t.errors, "page errors").toEqual([]);
	} finally { await t.page.close(); }
}, 60_000);

const flat = (x0: number, x1: number, y: number, n = 12) => Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, y: y + (i % 2) }));

describe("a mark that is no low line keeps the tie it had", () => {
	const LIST = ["Shopping today.", "", "- apples for the cake", "- butter for the cake", "- cherries on the top", "", "Last line."].join("\n");
	for (const [name, tool, size, down, line] of [["the highlighter", "highlighter", 1, -0.15, "- apples for the cake"], ["a bold pen's underlines", "pen", 1.8, 0.42, "- butter for the cake"]] as const)
		for (const word of ["apples", "butter"]) {
			it(`two list items marked one after the other with ${name}: "${word}" double-clicked and deleted, the mark on the other word stays`, async () => {
				const t = await opened(16, sidecar(), null, LIST);
				try {
					await call(t.page, "tool", tool, size);
					const marks = [];
					for (const w of ["apples", "butter"]) {
						const p = await t.place(LIST.indexOf(w), LIST.indexOf(w), LIST.indexOf(w) + w.length);
						marks.push(flat(p.left + 1, p.right - 1, (p.top + p.bottom) / 2 + down * p.lineHeight));
					}
					const tied = await t.drawn(...marks), before = await t.read(), at = LIST.indexOf(word), p = await t.place(at, at, at + word.length);
					expect(before.ink.length, "premise: two strokes").toBe(2);
					await t.page.mouse.dblclick((p.left + p.right) / 2, (p.top + p.bottom) / 2);
					await call(t.page, "quiet");
					expect((await t.read()).sel, "premise: the word picked").toBe(word);
					await t.page.keyboard.press("Backspace");
					await call(t.page, "quiet");
					const after = await t.read(), other = before.ink[word === "apples" ? 1 : 0]!.id;
					expect(after.doc, "premise: the word gone").toBe(LIST.replace(word, ""));
					expect([tied, after.ink.some((s) => s.id === other)], "[tied to, the other word's mark is there]").toEqual([[["paragraph", line]], true]);
					expect(t.errors, "page errors").toEqual([]);
				} finally { await t.page.close(); }
			}, 60_000);
		}

	for (const [name, tool, inset] of [["highlighter", "highlighter", 20], ["pen", "pen", 3]] as const) {
		it(`a ${name} line across a picture whose name has spaces is on the picture's whole link, and goes with the picture after a resize`, async () => {
			const PIC = "![[Pasted image 20261222.png]]", text = ["A first line.", "", PIC, "", "Last line."].join("\n"), at = text.indexOf(PIC);
			const t = await opened(16, sidecar(), null, text, { live: true }), pic = async () => (await call(t.page, "pic")) as Place;
			try {
				await call(t.page, "tool", tool, 1);
				const p = await pic(), tied = await t.drawn(flat(p.left + 20, p.right - inset, (p.top + p.bottom) / 2));
				await call(t.page, "edit", at, at + PIC.length, "![[Pasted image 20261222.png|200]]");
				const sized = await t.read(), p0 = await pic();
				await call(t.page, "edit", 0, 0, "Typed above.\n\n");
				const typed = await t.read(), moved = (await pic()).top - p0.top;
				expect(moved, "premise: the picture moved down by two lines").toBe(48);
				expect([tied, Math.round(typed.ink[0]!.y - sized.ink[0]!.y)], "[tied to, the ink moved]").toEqual([[["range", PIC]], moved]);
				expect(t.errors, "page errors").toEqual([]);
			} finally { await t.page.close(); }
		}, 60_000);
	}
});

describe("a mark on a link's shown words holds through a rename of the linked note", () => {
	const LINK = "[[Long Note Name|shown words]]", text = ["A first line.", "", `He wrote ${LINK} there.`, "", "Last line."].join("\n"), renamed = (s: string) => s.replace("Long Note Name", "New Name");
	for (const [name, tool, start, down, kind, on] of [
		["a pen line close under, from 2 px inside them", "pen", 2, 0.4, "range", LINK],
		["the highlighter through, from 6 px inside them", "highlighter", 6, 0, "range", LINK],
		["a pen line a third of a line low, from 2 px inside them", "pen", 2, 0.85, "range", LINK],
	] as const) {
		it(name, async () => {
			const t = await opened(16, sidecar(), null, text, { live: true });
			try {
				await call(t.page, "tool", tool, 1);
				const at = text.indexOf("shown words"), w = await t.place(at, at, at + "shown words".length);
				const tied = await t.drawn(flat(w.left + start, w.right - 1, (w.top + w.bottom) / 2 + down * w.lineHeight));
				const r = await opened(16, (await call(t.page, "saved", PAGE_ID)) as string, null, renamed(text), { live: true });
				try {
					const again = await r.read();
					await call(r.page, "edit", 0, 0, "Typed above.\n\n");
					const typed = await r.read();
					expect([tied, again.recs.map((x) => [x.kind, x.text]), Math.round(typed.ink[0]!.y - again.ink[0]!.y)], "[tied to, after the rename, the ink moved]").toEqual([[[kind, on]], [[kind, renamed(on)]], 2 * w.lineHeight]);
					expect([...t.errors, ...r.errors], "page errors").toEqual([]);
				} finally { await r.page.close(); }
			} finally { await t.page.close(); }
		}, 60_000);
	}
});

const loopAt = (cx: number, cy: number, wide: number, high: number) => Array.from({ length: 37 }, (_, i) => ({ x: cx + (wide / 2) * Math.sin((i * Math.PI) / 18), y: cy - (high / 2) * Math.cos((i * Math.PI) / 18) }));

describe("a circle round one word on the second row of a link", () => {
	const text = ["A first line.", "", "Go and read [[Paper|long title of the paper that really matters to us]] today, please.", "", "Last line."].join("\n"), at = text.indexOf("Go and");
	for (const [name, size, high] of [["a thin pen, 22 px tall", 1, 22], ["a thick pen, 30 px tall", 3, 30]] as const) {
		it(`${name}: the ink stays on the word when words are typed in front and when the pane changes its width`, async () => {
			const t = await opened(16, sidecar(), null, text, { live: true });
			try {
				await call(t.page, "width", 330);
				const l = text.indexOf("long title"), start = await t.place(at, l, l + 4);
				let word = "", w = start;
				for (const x of ["title", "paper", "really", "matters"]) {
					const i = text.indexOf(` ${x} `) + 1, p = await t.place(at, i, i + x.length);
					if (p.top > start.top + p.lineHeight / 2) { word = x; w = p; break; }
				}
				expect(word, "premise: a word of the link on its second row").not.toBe("");
				expect(Math.round((w.top - start.top) / w.lineHeight), "premise: one row under the link's start").toBe(1);
				const off = async () => {
					const r = await t.read(), i = r.doc.indexOf(` ${word} `) + 1, p = await t.place(at, i, i + word.length), s = r.ink[0]!;
					return { x: Math.round(s.x - p.left), y: Math.round(s.y - p.top) };
				};
				await call(t.page, "tool", "pen", size);
				const tied = await t.drawn(loopAt((w.left + w.right) / 2, (w.top + w.bottom) / 2, w.right - w.left + 8, high)), was = await off(), seen: Record<string, unknown> = {};
				for (const [step, method, ...args] of [
					["five letters typed in front", "type", at + 3, "then "], ["nine more", "type", at + 3, "sit down "], ["seven more: the link starts on the second row", "type", at + 3, "please "],
					["the pane 190 px wider", "width", 520], ["and narrow again", "width", 330],
				] as const) {
					await call(t.page, method, ...args);
					seen[step] = await off();
				}
				expect(seen, `tied to ${JSON.stringify(tied)}: the ink's place on the word`).toEqual(Object.fromEntries(Object.keys(seen).map((k) => [k, was])));
				expect(t.errors, "page errors").toEqual([]);
			} finally { await t.page.close(); }
		}, 120_000);
	}
});

describe("one word of a link that stands on one row, the pane made narrow so that the link wraps before it", () => {
	const text = ["A first line.", "", "Go and read [[Paper|long title of the paper that really matters to us]] today, please.", "", "Last line."].join("\n"), at = text.indexOf("Go and");
	const circle = (high: number) => (w: Place) => loopAt((w.left + w.right) / 2, (w.top + w.bottom) / 2, w.right - w.left + 8, high);
	for (const [name, size, mark, on] of [
		["a circle 24 px tall: the ink stays on its word", 1, circle(24), "paper"],
		["an underline: the ink stays on its word", 1, (w: Place) => flat(w.left + 1, w.right - 1, (w.top + w.bottom) / 2 + 0.4 * w.lineHeight), "paper"],
		["a thick circle 30 px tall, on the paragraph before: known limit, it stays with the link's start, and is on its word again in a wide pane", 3, circle(30), "long"],
	] as const) {
		it(name, async () => {
			const t = await opened(16, sidecar(), null, text, { live: true });
			try {
				const place = async (word: string) => {
					const i = (await t.read()).doc.indexOf(`${word} `, at);
					return t.place(at, i, i + word.length);
				};
				const off = async (word: string) => {
					const s = (await t.read()).ink[0]!, p = await place(word);
					return { x: Math.round(s.x - p.left), y: Math.round(s.y - p.top) };
				};
				const rows = async () => { const a = await place("long"), b = await place("paper"); return Math.round((b.top - a.top) / a.lineHeight); };
				expect(await rows(), "premise: the link on one row").toBe(0);
				await call(t.page, "tool", "pen", size);
				const tied = await t.drawn(mark(await place("paper"))), was = await off(on), onWord = await off("paper"), seen: unknown[] = [];
				await call(t.page, "type", at + 3, "then ");
				seen.push(await off(on));
				await call(t.page, "width", 330);
				expect(await rows(), "premise: the word one row under the link's start").toBe(1);
				seen.push(await off(on));
				await call(t.page, "width", 900);
				seen.push(await off(on));
				expect(seen, `tied to ${JSON.stringify(tied)}: the ink's place on "${on}" with letters typed in front, in the narrow pane, in the wide one`).toEqual([was, was, was]);
				expect(await off("paper"), "in the wide pane: on its word").toEqual(onWord);
				expect(t.errors, "page errors").toEqual([]);
			} finally { await t.page.close(); }
		}, 60_000);
	}
});

describe("one loop round two list items' words, two rows tall", () => {
	const LIST = ["Shopping today.", "", "- apples for the cake", "- butter for the cake", "- cherries on the top", "", "Last line."].join("\n");
	for (const middle of [-2, 2]) {
		it(`its middle ${middle} px off the edge between them: one word deleted by a double-click, the loop round the other stays`, async () => {
			const t = await opened(16, sidecar(), null, LIST);
			try {
				const A = LIST.indexOf("apples"), B = LIST.indexOf("butter"), a = await t.place(A, A, A + 6), b = await t.place(B, B, B + 6);
				const tied = await t.drawn(loopAt((a.left + a.right) / 2, (a.top + a.bottom + b.top + b.bottom) / 4 + middle, 62, 2 * a.lineHeight));
				const [word, p] = middle < 0 ? ["apples", a] as const : ["butter", b] as const;
				await t.page.mouse.dblclick((p.left + p.right) / 2, (p.top + p.bottom) / 2);
				await call(t.page, "quiet");
				expect((await t.read()).sel, "premise: the word picked").toBe(word);
				await t.page.keyboard.press("Backspace");
				await call(t.page, "quiet");
				expect([tied[0]![0], (await t.read()).ink.length], "[tied to, the loop is there]").toEqual(["paragraph", 1]);
				expect(t.errors, "page errors").toEqual([]);
			} finally { await t.page.close(); }
		}, 60_000);
	}
});

describe("a low line is measured in the note's own lines, whatever the zoom and the text size", () => {
	for (const [name, step, k, line] of [["the note at 60 percent", "zoom", 0.6, 14.4], ["the note at 200 percent", "zoom", 2, 48], ["the text size from 16 to 10", "font", 10, 15], ["the text size from 16 to 24", "font", 24, 36]] as const)
		for (const [down, kind, on] of [[0.35, "range", "benzene"], [0.4, "range", "benzene"], [0.6, "paragraph", BELOW]] as const) {
			it(`${name}, a level line ${down} of a line under the row: ${kind === "range" ? "its word" : "too low, the line below"}`, async () => {
				const t = await opened(16, sidecar(), null, TEXT, { canvas: true });
				try {
					await call(t.page, step, k);
					const w = await t.place(AT, WORD, WORD_END);
					expect(Math.abs(w.lineHeight - line), "premise: a line on the screen is as high as this step makes it").toBeLessThan(0.1);
					expect(await t.drawn(flat(w.left, w.right, (w.top + w.bottom) / 2 + (0.5 + down) * w.lineHeight))).toEqual([[kind, on]]);
					await t.page.mouse.dblclick((w.left + w.right) / 2, (w.top + w.bottom) / 2);
					await call(t.page, "quiet");
					const picked = await t.read();
					expect([picked.sel, picked.tint], "double-click: [the selection, the tint's word]").toEqual(["benzene", kind === "range" ? "benzene" : null]);
					expect(t.errors, "page errors").toEqual([]);
				} finally { await t.page.close(); }
			}, 60_000);
		}
});

describe("one blank line between two texts: a flat line in its upper half is the upper row's, in its lower half the lower one's", () => {
	const TWO = TEXT.replace(`${LINE}\n\n`, `${LINE}\n\n\n`), END = TEXT.slice(0, AT + LINE.length);
	for (const [name, text, down, tied] of [
		["one blank line", TEXT, 0.3, ["range", "benzene"]], ["one blank line", TEXT, 0.45, ["range", "benzene"]],
		["one blank line", TEXT, 0.5, ["paragraph", BELOW]], ["one blank line", TEXT, 0.6, ["paragraph", BELOW]], ["one blank line", TEXT, 0.7, ["paragraph", BELOW]],
		["two blank lines", TWO, 0.6, ["range", "benzene"]], ["the note's end", END, 0.6, ["range", "benzene"]],
	] as const)
		it(`${name} beneath, the line ${down} of a line under the row: ${tied[0] === "range" ? "the upper row's word" : "the lower paragraph"}`, async () => {
			const t = await opened(16, sidecar(), null, text);
			try {
				const w = await t.place(AT, WORD, WORD_END), foot = (await call(t.page, "foot", AT)) as number;
				expect(await t.drawn(flat(w.left, w.right, foot + down * w.lineHeight))).toEqual([[...tied]]);
				expect(t.errors, "page errors").toEqual([]);
			} finally { await t.page.close(); }
		}, 60_000);
});

describe("handwriting in the blank line under a row, and a mark on it, stay together when the typed word above them moves", () => {
	const ROW = "Homework for Monday is short", text = ["A first line.", "", ROW, "", "", "", "Last line."].join("\n"), at = text.indexOf("Monday"), last = text.indexOf("Last");
	const letters = (x0: number, x1: number, top: number, high: number) => [0, 1, 2].map((k) => {
		const w = (x1 - x0) / 3;
		return Array.from({ length: 13 }, (_, i) => ({ x: x0 + k * w + 1 + ((w - 4) * i) / 12, y: top + high * (1 - Math.abs((i % 6) / 3 - 1)) }));
	});
	const MOVES = ["cut and pasted", "dragged", "typed in front of"] as const;
	const move = async (t: Awaited<ReturnType<typeof opened>>, how: (typeof MOVES)[number]) => {
		if (how === "typed in front of") return void (await call(t.page, "type", at, "the second "));
		const w = await t.place(at, at, at + 6), x = (w.left + w.right) / 2, y = (w.top + w.bottom) / 2;
		await t.page.mouse.dblclick(x, y);
		await call(t.page, "quiet");
		expect((await t.read()).sel, "premise: the word picked").toBe("Monday");
		if (how === "cut and pasted") {
			const data = await call(t.page, "clip", "cut", {});
			await call(t.page, "caret", (await t.read()).doc.length);
			return void (await call(t.page, "clip", "paste", data));
		}
		const to = await t.place(last, last, last + 4);
		await t.page.mouse.move(x, y);
		await t.page.mouse.down();
		await t.page.mouse.move(x + 10, y + 10, { steps: 4 });
		await t.page.mouse.move(to.left - 2, (to.top + to.bottom) / 2, { steps: 12 });
		await t.page.mouse.up();
		await call(t.page, "quiet");
	};
	for (const [name, tool, high, down] of [["the highlighter over it", "highlighter", 14, 7], ["a strike through it", "pen", 20, 10], ["an underline beneath it", "pen", 10, 13]] as const)
		for (const how of MOVES) {
			it(`${name}, the typed word above it ${how}: the mark stays on the handwriting`, async () => {
				const t = await opened(16, sidecar(), null, text);
				try {
					const w = await t.place(at, at, at + 6), top = ((await call(t.page, "foot", at)) as number) + 3;
					await t.drawn(...letters(w.left, w.right, top, high));
					await call(t.page, "tool", tool, 1);
					await t.stroke(flat(w.left - 2, w.right + 2, top + down), 2);
					const drawn = await t.read(), ids = drawn.ink.map((s) => s.id);
					expect(ids.length, "premise: three letters and a mark").toBe(4);
					await move(t, how);
					const end = await t.read(), mark = end.ink.find((s) => s.id === ids[3]) ?? end.ink.find((s) => !ids.includes(s.id)), letter = end.ink.find((s) => s.id === ids[0]);
					const apart = mark && letter ? [mark.x - letter.x - (drawn.ink[3]!.x - drawn.ink[0]!.x), mark.y - letter.y - (drawn.ink[3]!.y - drawn.ink[0]!.y)].map(Math.round) : null;
					expect(end.doc, "premise: the typed word moved").not.toBe(text);
					expect([drawn.recs.map((r) => [r.kind, r.text]), end.ink.length, apart], "[tied to, strokes, the mark off the handwriting]").toEqual([[["paragraph", ROW], ["paragraph", ROW]], 4, [0, 0]]);
					expect(t.errors, "page errors").toEqual([]);
				} finally { await t.page.close(); }
			}, 60_000);
		}

	const arches = (wide: number, high: number, n: number) => (x: number, y: number) => Array.from({ length: n * 8 + 1 }, (_, i) => ({ x: x - wide / 2 + (wide * i) / (n * 8), y: y - (high / 2) * Math.cos((i / 8) * Math.PI * 2) }));
	const loops = (wide: number, high: number, n: number) => (x: number, y: number) => Array.from({ length: n * 12 + 1 }, (_, i) => ({ x: x - wide / 2 + 5 + ((wide - 10) * i) / (n * 12) + 5 * Math.sin((i / 12) * Math.PI * 2), y: y + (high / 2) * Math.cos((i / 12) * Math.PI * 2) }));
	for (const [name, word] of [["six arches, 62 by 8 px", arches(62, 8, 6)], ["six arches, 62 by 11 px", arches(62, 11, 6)], ["four arches, 44 by 10 px", arches(44, 10, 4)], ["six loops, 62 by 10 px", loops(62, 10, 6)], ["four loops, 48 by 11 px", loops(48, 11, 4)]] as const)
		for (const how of MOVES) {
			it(`one small flat word of ${name}, the typed word above it ${how}: the handwriting stays where it is`, async () => {
				const t = await opened(16, sidecar(), null, text);
				try {
					const w = await t.place(at, at, at + 6), foot = (await call(t.page, "foot", at)) as number;
					const tied = await t.drawn(word((w.left + w.right) / 2, foot + w.lineHeight / 2)), drawn = await t.read();
					await move(t, how);
					const end = await t.read(), s = end.ink[0], s0 = drawn.ink[0]!;
					expect(end.doc, "premise: the typed word moved").not.toBe(text);
					expect([tied, end.ink.length, s && [s.x - s0.x, s.y - s0.y].map(Math.round)], "[tied to, strokes, the handwriting's move]").toEqual([[["paragraph", ROW]], 1, [0, 0]]);
					expect(t.errors, "page errors").toEqual([]);
				} finally { await t.page.close(); }
			}, 60_000);
		}
});

it("a flat line just under a block that hangs under a row is no underline of that row: its paragraph, not the word through the block", async () => {
	const t = await opened(16, sidecar(), { pos: AT + LINE.length, height: 80 });
	try {
		const w = await t.place(AT, WORD, WORD_END), foot = (await call(t.page, "foot", AT)) as number, n = 12;
		expect(foot - w.bottom, "premise: the block stands under the row, counted into its line").toBeGreaterThan(80);
		expect(await t.drawn(Array.from({ length: n + 1 }, (_, i) => ({ x: w.left + ((w.right - w.left) * i) / n, y: foot + 4 })))).toEqual([["paragraph", LINE]]);
		expect(t.errors, "page errors").toEqual([]);
	} finally { await t.page.close(); }
}, 60_000);

it("control: a note saved with such a line on its whole paragraph opens, is typed in and is made narrower with the record and the ink as saved; the same line drawn now takes its word", async () => {
	const bare = await opened(16);
	const w = await bare.place(AT, WORD, WORD_END), ref = (await call(bare.page, "ref", AT)) as { x: number; y: number; width: number; font: number };
	await bare.page.close();
	const x0 = ref.x + w.left - w.lineLeft, foot = ref.y + (w.bottom - w.top) / 2 + w.lineHeight / 2;
	const pts = PEN.flatMap(([u, v], i) => [x0 + u * (w.right - w.left), foot + v * w.lineHeight, 0.5, i * 8]);
	const strokes = [{ id: "old", tool: "pen", color: "#ffffff", width: 3, createdAt: 1, pts }];
	const record = { v: 1, id: "att-old", strokeIds: ["old"], target: targetAt(TEXT, AT, AT + LINE.length, "paragraph"), ref: { x: ref.x, y: ref.y }, layout: { width: ref.width, font: ref.font }, probe: { id: "old", x: pts[0], y: pts[1] } };
	const t = await opened(16, sidecar(strokes, [record]));
	try {
		const open = await t.read(), old = (r: Read) => r.recs.find((x) => x.id === "att-old"), points = (r: Read) => (JSON.parse(r.points) as [string, unknown][]).find(([id]) => id === "old")![1];
		expect([old(open)?.kind, old(open)?.text, open.recs.length], "opened: on its paragraph").toEqual(["paragraph", LINE, 1]);
		expect(JSON.parse(open.raw), "opened: the record as saved").toEqual([record]);
		await call(t.page, "type", 0, "Typed above.\n");
		await call(t.page, "width", 700);
		const after = await t.read();
		expect([old(after)?.kind, old(after)?.text, after.recs.length], "typed above and narrower: still on its paragraph").toEqual(["paragraph", LINE, 1]);
		expect(points(after), "the saved points").toEqual(points(open));
		const shift = "Typed above.\n".length, from = TEXT.indexOf(BELOW) + shift;
		await t.underline(from, from, from + 4, 2);
		const now = await t.read();
		expect(now.recs.filter((r) => r.id !== "att-old").map((r) => [r.kind, r.text]), "the same line drawn now").toEqual([["range", "Then"]]);
		expect([old(now)?.kind, old(now)?.text], "the saved one after it").toEqual(["paragraph", LINE]);
		expect(t.errors, "page errors").toEqual([]);
	} finally { await t.page.close(); }
}, 120_000);
