import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { targetAt } from "../../src/inline/InkAttachments";

const PAGE_ID = "after-zoom-0001", FAR = 220;
const TEXT = Array.from({ length: 260 }, (_, i) => (i + 1 === FAR ? "Here benzene is named." : i % 2 ? "" : `Line ${i + 1}.`)).join("\n");

const PAGE = String.raw`
import { EditorState, StateField, Transaction } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap } from "@codemirror/view";
import { history, historyKeymap, defaultKeymap, undo } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, setScrollExpansionEnabled, setInlineTool } from "../../src/inline/InkOverlay";
import { instances, setRegularNoteZoomEnabled } from "../../src/inline/InkOverlayRegistry";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

installObsidianDom();
const path = "After zoom.md", ids = new Map(), sidecars = new Map(), panes = [];
const keep = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => parsePage(sidecars.get(id), id), scheduleSidecar: keep, scheduleSidecarNow: async (id, page) => keep(id, page), notify: () => {} });
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async n => { for (let i = 0; i < n; i++) await frame(); };
const measured = view => new Promise(res => view.requestMeasure({ read: () => null, write: () => res() }));
const quiet = async view => { await settle(8); await measured(view); await settle(8); };
const until = async (what, ready) => {
	for (let i = 0, held = 0; held < 2; i++) {
		if (i > 240) throw new Error("not reached: " + what);
		held = ready() ? held + 1 : 0;
		await frame();
	}
};
const scrolled = async ({ view, overlay }, top) => {
	const s = view.scrollDOM;
	s.scrollTop = top; s.dispatchEvent(new Event("scroll", { bubbles: true }));
	await until("the scroll at rest", () => overlay.lastSyncScrollTop === s.scrollTop && !overlay.repaintQueued && overlay.panAnchorHold === null);
	await quiet(view);
};
class Tall extends WidgetType { eq() { return true; } toDOM() { const d = document.createElement("div"); d.className = "internal-embed media-embed image-embed is-loaded"; d.style.cssText = "display:inline-block;vertical-align:top;width:300px;height:380px"; return d; } }
const pictures = state => Decoration.set([...state.doc.toString().matchAll(/!\[\[tall\.png\]\]/g)].map(m => Decoration.replace({ widget: new Tall() }).range(m.index, m.index + m[0].length)));
const drawn = StateField.define({ create: pictures, update: (v, tr) => (tr.docChanged ? pictures(tr.state) : v), provide: f => EditorView.decorations.from(f) });
const carried = EditorView.updateListener.of(u => {
	if (!u.docChanged || u.transactions.some(t => t.annotation(Transaction.addToHistory) === false)) return;
	for (const p of panes) if (p.view !== u.view) p.view.dispatch({ changes: u.changes, annotations: Transaction.addToHistory.of(false) });
});

window.az = {
	async open(sidecar, pageId, text) {
		setPenInk(true); setScrollExpansionEnabled(false); setRegularNoteZoomEnabled(true); setInlineTool("pen");
		if (sidecar) sidecars.set(pageId, sidecar);
		ids.set(path, pageId);
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6";
		pane.style.cssText = "position:absolute;left:" + (20 + 720 * panes.length) + "px;top:40px;width:700px;height:600px;overflow:hidden";
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [drawn, carried, history(), keymap.of([...historyKeymap, ...defaultKeymap]), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false }, vault: { getConfig: () => undefined } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: "600px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		void view.scrollDOM.clientWidth;
		await settle(40); await quiet(view);
		const overlay = [...instances].find(o => o.view === view);
		if (!overlay) throw new Error("no overlay for the pane");
		return panes.push({ view, overlay }) - 1;
	},
	async zoom(n, k) {
		const { view, overlay } = panes[n], near = v => Math.abs(v - k) < 1e-3;
		if (!overlay.zoomNoteBy(k / overlay.pinchScaleNow)) throw new Error("the zoom step was refused");
		await until("the zoom at rest", () => near(overlay.pinchScaleNow) && overlay.panAnchorHold === null && !overlay.pinchPreview && !overlay.repaintQueued && near(overlay.cssScale) && near(view.scaleY));
		await scrolled(panes[n], 0);
	},
	async pass(n, pos) {
		const { view } = panes[n], s = view.scrollDOM;
		for (let i = 0; i < 200; i++) {
			const r = view.coordsAtPos(pos, 1), box = s.getBoundingClientRect();
			if (r && r.top > box.top && r.bottom < box.bottom) break;
			await scrolled(panes[n], s.scrollTop + 500);
		}
		const read = this.read(n);
		const ref = await new Promise(res => view.requestMeasure({ read: () => { const r = panes[n].overlay.followRefAt(pos), g = panes[n].overlay.lineAnchors.sig; return { x: r.x, y: r.y, width: g.width, font: g.fontPx }; }, write: res }));
		await scrolled(panes[n], 0);
		return { read, ref };
	},
	async type(n, pos, text) { const { view } = panes[n]; view.focus(); view.dispatch({ changes: { from: pos, insert: text }, userEvent: "input.type" }); for (const p of panes) await quiet(p.view); },
	async undo(n) { const { view } = panes[n]; view.focus(); undo(view); for (const p of panes) await quiet(p.view); },
	read(n) {
		const { view, overlay } = panes[n], a = inlineInk.attachments(path)[0], round = v => Math.round(v * 100) / 100;
		if (!a) return null;
		const own = inlineInk.strokes(path)[0].bbox.y, at = list => round(list[0].bbox.y - own), px = view.scaleY * overlay.fontZoom;
		return { drawn: a.target.from >= view.viewport.from && a.target.from <= view.viewport.to, shown: at(overlay.noteStrokes(path)), kept: round(a.shown?.dy ?? 0), printed: at(overlay.exportStrokes(path)), word: round(view.lineBlockAt(a.target.from).top / px) };
	},
};
`;

type Read = { drawn: boolean; shown: number; kept: number; printed: number; word: number };
type Passed = { read: Read | null; ref: { x: number; y: number; width: number; font: number } };

let browser: Browser, script: string;
beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "attachedInkAfterZoomPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const call = <T = void>(p: Page, method: string, ...args: unknown[]) => p.evaluate(([m, a]) => (window as any).az[m](...a), [method, args] as const) as Promise<T>;
const sidecar = (strokes: unknown[] = [], attachments: unknown[] = []) => JSON.stringify({ schemaVersion: 1, pageId: PAGE_ID, surface: "inline", strokes, textBoxes: [], images: [], attachments });

async function blank() {
	const page = await browser.newPage({ viewport: { width: 1460, height: 720 } }), errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	await page.setContent(`<!doctype html><body class="theme-dark" style="margin:0"></body>`);
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addStyleTag({ content: `.markdown-source-view.mod-cm6 .cm-scroller { font-size: 16px; }` });
	await page.addScriptTag({ content: script });
	return { page, errors };
}

async function inked(text: string, word: string): Promise<string> {
	const { page } = await blank(), from = text.indexOf(word);
	try {
		await call(page, "open", sidecar(), PAGE_ID, text);
		const { ref } = await call<Passed>(page, "pass", 0, from);
		const pts = Array.from({ length: 9 }, (_, i) => [ref.x + 4 + i * 5, ref.y + 6 + (i % 2) * 8, 0.5, i * 8]).flat();
		return sidecar([{ id: "ink", tool: "pen", color: "#ffffff", width: 3, createdAt: 1, pts }],
			[{ v: 1, id: "att-1", strokeIds: ["ink"], target: targetAt(text, from, from + word.length, "range"), ref: { x: ref.x, y: ref.y }, layout: { width: ref.width, font: ref.font }, probe: { id: "ink", x: pts[0], y: pts[1] } }]);
	} finally { await page.close(); }
}

async function opened(text: string, file: string, panes = 1, zoom = 1) {
	const { page, errors } = await blank(), word = text.indexOf("benzene");
	const t = {
		page, errors,
		zoom: (k: number, n = 0) => call(page, "zoom", n, k),
		type: (insert: string, n = 0) => call(page, "type", n, 0, insert),
		read: (n = 0) => call<Read>(page, "read", n),
		pass: async (pos: number, n = 0) => (await call<Passed>(page, "pass", n, pos)).read!,
	};
	for (let n = 0; n < panes; n++) await call(page, "open", n ? null : file, PAGE_ID, text);
	for (let n = 0; n < panes; n++) {
		if (zoom !== 1) await t.zoom(zoom, n);
		const seen = await t.pass(word, n);
		expect([seen.drawn, seen.shown], "premise: read on its word").toEqual([true, 0]);
	}
	return t;
}
const all = (dy: number) => ({ drawn: false, shown: dy, kept: dy, printed: dy });
const where = ({ drawn, shown, kept, printed }: Read) => ({ drawn, shown, kept, printed });

describe("a word read at one zoom, a letter typed at the note's top at another: its ink stays on it, on the screen, in the file and in print", () => {
	let file: string;
	beforeAll(async () => { file = await inked(TEXT, "benzene"); }, 120_000);
	for (const [read, now] of [[2, 1], [1, 0.5], [1, 1]] as const)
		for (const [name, insert, dy] of [["a letter", "a", 0], ["a letter and a new line", "a\n", 24]] as const)
			it(`read at ${read * 100} percent, typed at ${now * 100}: ${name}`, async () => {
				const t = await opened(TEXT, file, 1, read);
				try {
					if (now !== read) await t.zoom(now);
					const before = await t.read();
					expect(where(before), "premise: the word is out of the drawn part, the zoom moved nothing").toEqual(all(0));
					await t.type(insert);
					const typed = await t.read();
					expect([where(typed), typed.word - before.word], "[the ink, how far its word moved]").toEqual([all(dy), dy]);
					await call(t.page, "undo", 0);
					expect(where(await t.read()), "undone").toEqual(all(0));
					expect(t.errors, "page errors").toEqual([]);
				} finally { await t.page.close(); }
			}, 120_000);

	it("a long paragraph typed after the zoom, its rows counted once they are drawn: the ink moves by all of them", async () => {
		const t = await opened(TEXT, file, 1, 2);
		try {
			await t.zoom(1);
			const before = await t.read();
			for (let i = 0; i < 40; i++) await t.type("many words ");
			await t.type("\n");
			const typed = await t.read(), moved = typed.word - before.word;
			expect(moved, "premise: the paragraph has rows").toBeGreaterThan(4 * 24);
			expect(where(typed)).toEqual(all(moved));
			expect(t.errors, "page errors").toEqual([]);
		} finally { await t.page.close(); }
	}, 120_000);

	for (const zoom of [1, 2])
		it(`two panes, two lines typed in one, then ${zoom === 1 ? "no zoom" : "a zoom"} and a line typed in the other: the record keeps all three`, async () => {
			const t = await opened(TEXT, file, 2);
			try {
				await t.type("a\nb\n");
				expect(where(await t.read()), "premise: the pane typed in").toEqual(all(48));
				if (zoom !== 1) await t.zoom(zoom, 1);
				await t.type("c\n", 1);
				expect([where(await t.read(1)), (await t.read()).kept], "[the ink in the other pane, kept]").toEqual([all(72), 72]);
				expect(t.errors, "page errors").toEqual([]);
			} finally { await t.page.close(); }
		}, 120_000);
});

describe("a picture above the word, drawn before the zoom and counted as one row after it", () => {
	const text = TEXT.split("\n").map((l, i) => (i === 150 ? "![[tall.png]]" : l)).join("\n"), picture = text.indexOf("![[");
	let file: string;
	beforeAll(async () => { file = await inked(text, "benzene"); }, 120_000);
	for (const [read, now] of [[2, 1], [1, 0.5]] as const)
		it(`read at ${read * 100} percent, a line typed at ${now * 100}: the ink moves by the line, and by a second one typed once the picture is drawn`, async () => {
			const t = await opened(text, file, 1, read);
			try {
				const at = await t.read();
				await t.zoom(now);
				const before = await t.read();
				expect([where(before), at.word - before.word > 300], "premise: [the zoom moved nothing, the picture's height is not counted now]").toEqual([all(0), true]);
				await t.type("a\n");
				expect(where(await t.read()), "a line typed").toEqual(all(24));
				await t.pass(picture - 1);
				await t.type("b\n");
				const typed = await t.read();
				expect(typed.word - before.word, "premise: the picture's height is counted").toBeGreaterThan(300);
				expect(where(typed), "a second line typed").toEqual(all(48));
				expect(t.errors, "page errors").toEqual([]);
			} finally { await t.page.close(); }
		}, 120_000);
});
