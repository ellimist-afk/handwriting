/** Restore onto a never-inked note in Source mode: the restored ink keeps the kept copy's heights, whenever the page id write reaches the editor. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type SelectionRange, type TransactionSpec } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import HandwritingPlugin from "../main";
import { InkOverlayPlugin, inlineInk, instances } from "./InkOverlay";
import * as reload from "./InkOverlayReload";
import type { InlineInkHost } from "./InlineInkStore";
import { claimMarkdown } from "./InlineClaim";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { lookups } from "../../test/recover/findHarness";
import { replaceHostFor } from "../recover/ReplaceInkHost";

const PATH = "restore-source-rows.md";
/** One row of text, px: the id block's three rows are 72.78 px, as the app measured. */
const ROW = 24.26;
const ID_ROWS = 3 * ROW;
/** The scroller's top on screen and its size, px; the text's left edge. */
const BOX = 100, VIEW_H = 800, VIEW_W = 1000, LEFT = 40;
/** A note of 200 short lines and no frontmatter, never inked. */
const DOC = Array.from({ length: 200 }, (_, i) => `line ${i + 1} of the note`).join("\n");
/** The scroll before Restore: line 41 at the view's top. */
const SCROLL = 40 * ROW;
/** The kept copy's stroke heights, world units: where Restore must put them. */
const KEPT = [1236.5, 1310.25];
/** A pen stroke's height, world units, drawn on line 50 before the id rows show. */
const PEN_Y = 49 * ROW + 23.6;
/** The note's font size, px: the pane's latched one and the kept copy's. */
const FONT_PX = 16;

let claims: { path: string; id: string }[] = [];
let landing: { resolve: (r: { pageId: string; futureVersion?: number }) => void; reject: (err: Error) => void }[] = [];
/** Each save handed to the host: every stroke's top as it was handed. */
let saves: Map<string, number>[] = [];
/** Restore's own ink file write, held open till the cell lets it land; null when it lands at once. */
let inkWrite: { release: () => void } | null = null;
let holdInkWrite = false;

function stroke(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2, createdAt: 0,
		points: [{ x: 60, y, pressure: 0.5, t: 0 }, { x: 120, y, pressure: 0.5, t: 8 }],
		bbox: { x: 60, y, width: 60, height: 1 },
	};
}

const saved = (page: PageData) => saves.push(new Map(page.strokes.map((s) => [s.id, s.points[0]!.y])));

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("requestAnimationFrame", () => 0);
	claims = [];
	landing = [];
	saves = [];
	inkWrite = null;
	holdInkWrite = false;
	inlineInk.attachHost({
		readPageId: () => null,
		claimId: (path, id) => {
			claims.push({ path, id });
			return new Promise((resolve, reject) => landing.push({ resolve, reject }));
		},
		loadSidecar: async (pageId): Promise<ParseResult> => {
			const page = emptyPage(pageId);
			page.surface = "inline";
			return { data: page, recovered: false };
		},
		scheduleSidecar(_id: string, page: PageData) { saved(page); },
		scheduleSidecarNow: (_id: string, page: PageData) => {
			saved(page);
			if (!holdInkWrite) return Promise.resolve();
			return new Promise<void>((resolve) => { inkWrite = { release: resolve }; });
		},
		notify() {},
	});
});
afterEach(() => {
	instances.clear();
	inlineInk.handleDelete(PATH);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/** The editor's DOM as ownsMarkdownEditorRoot reads it: inside a Markdown source view. */
function editorDom() {
	const doc = {};
	const sourceView = { ownerDocument: doc, querySelector: (sel: string) => (sel === ".cm-editor" ? dom : null) };
	const dom: Record<string, unknown> = {
		ownerDocument: doc,
		parentElement: { closest: () => null },
		closest: (sel: string) => (sel === ".markdown-source-view" ? sourceView : null),
		contains: () => true,
	};
	return dom;
}

/** One open Source mode editor of the note: one row per line, frontmatter rows shown as text, the text's top on screen is the ink layer's top. */
function sourcePane() {
	let state = EditorState.create({ doc: DOC });
	const screen = { scrollTop: SCROLL, updateState: 0 };
	const sent: Transaction[] = [];
	const docTop = () => BOX - screen.scrollTop;
	const lineTop = (n: number) => (n - 1) * ROW;
	const screenTop = (pos: number) => docTop() + lineTop(state.doc.lineAt(pos).number);
	const rect = (pos: number) => { const top = screenTop(pos); return { top, bottom: top + ROW, left: LEFT, right: LEFT + 1, width: 1, height: ROW }; };
	const posAt = (y: number) => {
		const n = Math.floor((y - docTop()) / ROW) + 1;
		return state.doc.line(Math.min(Math.max(n, 1), state.doc.lines)).from;
	};
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	const view = {
		dom: editorDom(),
		plugin: () => overlay,
		get state() { return state; },
		get updateState() { return screen.updateState; },
		get documentTop() { return docTop(); },
		lineWrapping: true,
		scrollDOM: {
			get scrollTop() { return screen.scrollTop; }, set scrollTop(v: number) { screen.scrollTop = Math.max(0, v); },
			scrollLeft: 0,
			clientHeight: VIEW_H, clientWidth: VIEW_W, offsetHeight: VIEW_H, offsetWidth: VIEW_W,
			getBoundingClientRect: () => ({ top: BOX, left: 0, width: VIEW_W, height: VIEW_H }),
		},
		contentDOM: { getBoundingClientRect: () => ({ top: docTop(), left: LEFT }), contains: () => true },
		posAtCoords: (c: { x: number; y: number }) => posAt(c.y),
		coordsAtPos: (pos: number) => rect(pos),
		domAtPos: (pos: number) => ({ node: { nodeType: 3, length: 1, nodeValue: "l", ownerDocument: { createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [rect(pos)] }) } }, offset: 0 }),
		/** The editor's measure reads are not run here: the scroll requests in the dispatch stand for its measure. */
		requestMeasure() {},
		dispatch: (input: Transaction | TransactionSpec) => {
			const tr = input instanceof Transaction ? input : state.update(input);
			const startState = state;
			state = tr.state;
			sent.push(tr);
			screen.updateState = 2;
			try {
				const u = { view, state, startState, transactions: [tr], docChanged: tr.docChanged, changes: tr.changes, geometryChanged: false, viewportChanged: false, heightChanged: false } as unknown as ViewUpdate;
				overlay.update(u);
			} finally { screen.updateState = 0; }
			// The editor's measure: its scroll handlers take a request first (the overlay's own takes the write's), else the default scroll.
			for (const e of tr.effects) {
				const t = e.value as { range?: SelectionRange; yMargin?: number; isSnapshot?: boolean } | null;
				if (!t || typeof t !== "object" || !t.range || t.yMargin === undefined || !("isSnapshot" in t)) continue;
				if (reload.scrollClaimText(view as unknown as EditorView, t.range, t)) continue;
				view.scrollDOM.scrollTop = lineTop(state.doc.lineAt(t.range.head).number) - t.yMargin;
			}
		},
	};
	Object.assign(overlay, {
		view, container: { getBoundingClientRect: () => ({ top: BOX, left: 0, width: VIEW_W, height: VIEW_H }) } as object | null,
		panAnchorHold: null, bouncedHold: null, lastPath: PATH, lastFile: null, destroyed: false,
		filePath: () => PATH, currentFile: () => null, selection: new SelectionModel(), router: { isStroking: false },
		fontZoom: 1, cssScale: 1, scale: 1, refFontPx: FONT_PX, frame: { locked: false },
		scheduleRepaint() {}, redrawSelectionUI() {}, clearSpaceFeedback() {}, updateLineAnchors() {},
		retirePanSettle: vi.fn(),
		mount() { if (!this.container) this.container = {}; },
		unmount() { this.container = null; },
	});
	instances.add(overlay);
	return {
		sent,
		/** Obsidian's reload after our write: one range replaced from the start, holding the written bytes. */
		writeLands(id: string) {
			const old = state.doc.toString();
			view.dispatch({ changes: { from: 0, to: old.length, insert: claimMarkdown(old, id).content }, userEvent: "set" });
		},
	};
}

/** A stroke's world top in the store now: its first point's height. */
function top(id: string): number {
	const s = inlineInk.strokes(PATH).find((x) => x.id === id);
	if (!s) throw new Error(`no stroke ${id} in the store`);
	return s.points[0]!.y;
}

/** Everything queued in this task runs; no timer and no frame. */
async function beforePaint() { for (let i = 0; i < 6; i++) await Promise.resolve(); }

/** The plugin's own Restore host, over the store above. */
function restoreHost() {
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		app: { vault: { adapter: {} } }, store: {},
		pdfStore: { restoreRevision: () => false }, pdfInk: new Map(), pdfIds: new Map(), pdfFiles: new Map(),
	});
	return replaceHostFor(plugin, lookups());
}

/** The kept copy's page under the note's new id. */
function keptPage(id: string): PageData {
	const page = emptyPage(id);
	page.surface = "inline";
	page.fontRefPx = FONT_PX;
	page.strokes = KEPT.map((y, i) => stroke(`r${i + 1}`, y));
	return page;
}

/** Restore's first step on a note with no id (ReplaceInk write -> host.claimNoteId): the store claims one, and the claim lands. */
async function claimLands(): Promise<string> {
	await inlineInk.ensureLoaded(PATH);
	const claimed = inlineInk.claimNoteId(PATH);
	await beforePaint();
	expect(claims, "Restore made no page id claim").toHaveLength(1);
	const id = claims[0]!.id;
	landing[0]!.resolve({ pageId: id });
	expect(await claimed, "the claim did not return its id").toBe(id);
	return id;
}

/** Restore's swap through the plugin's own call site (ReplaceInkHost restoreOpen). */
async function handOver(id: string): Promise<void> {
	expect(await restoreHost().restoreOpen!(id, keptPage(id)), "the swap found no open note").toBe(true);
}

/** The restored strokes sit at the kept copy's heights in the store, within 0.5. */
function expectRestoredHeld(where: string) {
	KEPT.forEach((y, i) => {
		const sid = `r${i + 1}`;
		expect(Math.abs(top(sid) - y), `RESTORED INK MOVED ${Math.round((top(sid) - y) * 100) / 100} in the store (${sid}) ${where}`).toBeLessThanOrEqual(0.5);
	});
}

/** A save holds the restored strokes at the kept copy's heights, within 0.5. */
function expectSaveHeld(save: Map<string, number>, where: string) {
	KEPT.forEach((y, i) => {
		const sid = `r${i + 1}`;
		const at = save.get(sid);
		expect(at, `no ${sid} in a save ${where}`).toBeDefined();
		expect(Math.abs(at! - y), `RESTORED INK SAVED ${Math.round((at! - y) * 100) / 100} off the kept copy (${sid}) ${where}`).toBeLessThanOrEqual(0.5);
	});
}

describe("Restore onto a never-inked note in Source mode", () => {
	it("the page id write reaching the editor after the restored ink is in: the restored strokes keep the kept copy's heights, in the store and in the saved file", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = sourcePane();
		const id = await claimLands();
		await handOver(id);
		KEPT.forEach((y, i) => expect(top(`r${i + 1}`), "the swap put the stroke elsewhere").toBe(y));
		// Obsidian's editor gets the page id write only now (the hold rig's h1 order).
		e.writeLands(id);
		await beforePaint();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(e.sent.length, "the page id write never reached the editor's text hold").toBeGreaterThanOrEqual(2);
		expectRestoredHeld("after the write");
		expectSaveHeld(saves[saves.length - 1]!, "last");
	});

	it("the page id write reaching the editor while Restore's ink file write is still out: the restored strokes keep the kept copy's heights", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = sourcePane();
		const id = await claimLands();
		holdInkWrite = true;
		const swap = handOver(id);
		await beforePaint();
		expect(inkWrite, "Restore's ink file write never started").not.toBeNull();
		e.writeLands(id);
		await beforePaint();
		inkWrite!.release();
		await swap;
		await vi.advanceTimersByTimeAsync(10_000);
		expect(e.sent.length, "the page id write never reached the editor's text hold").toBeGreaterThanOrEqual(2);
		expectRestoredHeld("after the write");
		expectSaveHeld(saves[saves.length - 1]!, "last");
	});

	it("the page id write reaching the editor before the restored ink is in (the unheld order): the restored strokes keep the kept copy's heights", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = sourcePane();
		const id = await claimLands();
		e.writeLands(id);
		await beforePaint();
		expect(e.sent.length, "the page id write never reached the editor's text hold").toBeGreaterThanOrEqual(2);
		await handOver(id);
		await vi.advanceTimersByTimeAsync(10_000);
		expectRestoredHeld("after the swap");
		expectSaveHeld(saves[saves.length - 1]!, "last");
	});

	it("Restore, then a pen stroke in the same wait: the restored strokes stay, the pen stroke moves down with its line", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = sourcePane();
		const id = await claimLands();
		await handOver(id);
		inlineInk.commit(PATH, stroke("p1", PEN_Y));
		e.writeLands(id);
		await beforePaint();
		await vi.advanceTimersByTimeAsync(10_000);
		expectRestoredHeld("after the write");
		const moved = top("p1") - PEN_Y;
		expect(Math.abs(moved - ID_ROWS), `PEN STROKE MOVED ${Math.round(moved * 100) / 100}, not the id rows' ${ID_ROWS}`).toBeLessThanOrEqual(0.5);
		const last = saves[saves.length - 1]!;
		expectSaveHeld(last, "last");
		expect(Math.abs(last.get("p1")! - PEN_Y - ID_ROWS), "PEN STROKE SAVED off its line").toBeLessThanOrEqual(0.5);
	});

	it("two Source editors on the note, the write reaching both after the restored ink is in: the restored strokes keep the kept copy's heights", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = sourcePane();
		const b = sourcePane();
		const id = await claimLands();
		await handOver(id);
		a.writeLands(id);
		await beforePaint();
		b.writeLands(id);
		await beforePaint();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(a.sent.length, "the write never reached editor a's text hold").toBeGreaterThanOrEqual(2);
		expect(b.sent.length, "the write never reached editor b's text hold").toBeGreaterThanOrEqual(2);
		expectRestoredHeld("after both writes");
		expectSaveHeld(saves[saves.length - 1]!, "last");
	});

	it("every save after the hand-over holds the restored ink at the kept copy's heights", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = sourcePane();
		const id = await claimLands();
		const from = saves.length;
		await handOver(id);
		e.writeLands(id);
		await beforePaint();
		await vi.advanceTimersByTimeAsync(10_000);
		const after = saves.slice(from);
		expect(after.length, "Restore saved nothing").toBeGreaterThan(0);
		after.forEach((s, n) => expectSaveHeld(s, `save ${n + 1} of ${after.length}`));
	});
});
