/** The page id write in Source mode moves neither the text nor the ink drawn before it, on screen or in the saved file. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type SelectionRange, type TransactionSpec } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin, inlineInk, instances } from "./InkOverlay";
import * as reload from "./InkOverlayReload";
import type { InlineInkHost } from "./InlineInkStore";
import { claimMarkdown, UnreadableFrontmatterError } from "./InlineClaim";
import { LineAnchors } from "./LineAnchor";
import type { FollowMeasure } from "./AttachFollow";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke, InkTool } from "../ink/Stroke";

const PATH = "page-id-write-keeps-ink.md";
/** One row of text, px: the id block's three rows are 72.78 px, as the app measured. */
const ROW = 24.26;
/** Where the pen drew in its row, px below the row's top, as the app measured. */
const DRAWN = 23.6;
/** The scroller's top on screen and its size, px; the text's left edge. */
const BOX_AT = 100, VIEW_H = 800, VIEW_W = 1000, LEFT = 40;
/** The scroller's top on screen now, px. */
let BOX = BOX_AT;
/** A note of 200 short lines and no frontmatter. */
const DOC = Array.from({ length: 200 }, (_, i) => `line ${i + 1} of the note`).join("\n");
/** The scroll before the write: line 41 at the view's top. */
const SCROLL = 40 * ROW;
/** The line the first stroke is drawn on. */
const LINE = 50;
/** Live Preview's properties block above the text once the note has frontmatter, px: not a whole number of rows. */
const PROPS = 81.5;
/** A note's own frontmatter, three rows: the id goes in as one more row at its end. */
const FRONT = "---\ntags: draft\n---\n";

let claims: { path: string; id: string }[] = [];
let landing: { resolve: (r: { pageId: string; futureVersion?: number }) => void; reject: (err: Error) => void }[] = [];
/** Each save handed to the host: every stroke's top as it was handed. */
let saves: Map<string, number>[] = [];

/** A pen stroke (or a highlighter one) along world height `y`. */
function stroke(id: string, y: number, tool: InkTool = "pen"): InkStroke {
	return {
		id, tool, color: "#000000", width: 2, createdAt: 0,
		points: [{ x: 60, y, pressure: 0.5, t: 0 }, { x: 120, y, pressure: 0.5, t: 8 }],
		bbox: { x: 60, y, width: 60, height: 1 },
	};
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal("requestAnimationFrame", () => 0);
	claims = [];
	landing = [];
	saves = [];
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
		scheduleSidecar(_id: string, page: PageData) { saves.push(new Map(page.strokes.map((s) => [s.id, s.points[0]!.y]))); },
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
	BOX = BOX_AT;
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

/** The last line of a leading frontmatter block (its closing fence), 0 when there is none. */
function fenceEnd(doc: EditorState["doc"]): number {
	if (doc.lines < 3 || doc.line(1).text !== "---") return 0;
	for (let n = 2; n < doc.lines; n++) if (doc.line(n).text === "---") return n;
	return 0;
}

interface PaneOptions {
	/** Source mode shows the frontmatter as rows; Live Preview hides it. */
	source?: boolean;
	scroll?: number;
	fontZoom?: number;
	/** Live Preview's properties block, px, shown above the text (outside it) once the note has frontmatter: the vault's "Properties in document" set to Visible. */
	props?: number;
	/** The furthest the page scrolls, px. */
	maxScroll?: number;
	/** The note's own frontmatter, put above its lines. */
	front?: string;
	/** Live Preview with the vault's "Properties in document" set to Source: the frontmatter shows as rows of text inside the text, as in Source mode. */
	propsAsSource?: boolean;
	/** Ink attached to text followed as the editor's update and measure follow it (the pane's own line anchors). */
	group?: boolean;
}

/** One open editor of the note: one row per line, the text's top on screen is the ink layer's top. */
function pane({ source = true, scroll = SCROLL, fontZoom = 1, props = 0, maxScroll = Infinity, front = "", propsAsSource = false, group = false }: PaneOptions = {}) {
	let state = EditorState.create({ doc: front + DOC });
	const screen = { scrollTop: scroll, updateState: 0 };
	/** The rows' height against ROW (a font zoom changes it) and the scroller's size now, px. */
	let rowScale = 1;
	const size = { h: VIEW_H, w: VIEW_W };
	const row = () => ROW * rowScale;
	const sent: Transaction[] = [];
	const hidden = () => (source || propsAsSource ? 0 : fenceEnd(state.doc));
	/** The properties block above the text now, px. */
	const above = () => (!source && !propsAsSource && fenceEnd(state.doc) > 0 ? props : 0);
	/** The text's top on screen, px: where the ink layer's top is. */
	const docTop = () => BOX - screen.scrollTop + above();
	/** Line `n`'s top in the text, layout px. */
	const lineTop = (n: number) => Math.max(n - 1 - hidden(), 0) * row();
	const screenTop = (pos: number) => docTop() + lineTop(state.doc.lineAt(pos).number);
	const rect = (pos: number) => { const top = screenTop(pos); return { top, bottom: top + row(), left: LEFT, right: LEFT + 1, width: 1, height: row() }; };
	const posAt = (y: number) => {
		const n = Math.floor((y - docTop()) / row()) + 1 + hidden();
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
			get scrollTop() { return screen.scrollTop; }, set scrollTop(v: number) { screen.scrollTop = Math.min(Math.max(0, v), maxScroll); },
			scrollLeft: 0,
			get clientHeight() { return size.h; }, get clientWidth() { return size.w; }, get offsetHeight() { return size.h; }, get offsetWidth() { return size.w; },
			getBoundingClientRect: () => ({ top: BOX, left: 0, width: size.w, height: size.h }),
		},
		contentDOM: { getBoundingClientRect: () => ({ top: docTop(), left: LEFT }), contains: () => true },
		posAtCoords: (c: { x: number; y: number }) => posAt(c.y),
		coordsAtPos: (pos: number) => rect(pos),
		domAtPos: (pos: number) => ({ node: { nodeType: 3, length: 1, nodeValue: "l", ownerDocument: { createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [rect(pos)] }) } }, offset: 0 }),
		dispatch: (input: Transaction | TransactionSpec) => {
			const tr = input instanceof Transaction ? input : state.update(input);
			const startState = state;
			state = tr.state;
			sent.push(tr);
			screen.updateState = 2;
			try {
				const u = { view, state, startState, transactions: [tr], docChanged: tr.docChanged, changes: tr.changes, geometryChanged: false, viewportChanged: false, heightChanged: false } as unknown as ViewUpdate;
				overlay.update(u);
				// Attached ink hears the change in the same update (updateLineAnchors' followDocChanged).
				if (group && tr.docChanged) overlay.followDocChanged(PATH, u);
			} finally { screen.updateState = 0; }
			// The editor's measure: its scroll handlers take a request first (the overlay's own takes the write's), else the default scroll.
			for (const e of tr.effects) {
				const t = e.value as { range?: SelectionRange; yMargin?: number; isSnapshot?: boolean } | null;
				if (!t || typeof t !== "object" || !t.range || t.yMargin === undefined || !("isSnapshot" in t)) continue;
				if (reload.scrollClaimText(view as unknown as EditorView, t.range, t)) continue;
				view.scrollDOM.scrollTop = above() + lineTop(state.doc.lineAt(t.range.head).number) - t.yMargin;
			}
		},
	};
	Object.assign(overlay, {
		view, container: { getBoundingClientRect: () => ({ top: BOX, left: 0, width: size.w, height: size.h }) } as object | null,
		panAnchorHold: null, bouncedHold: null, lastPath: PATH, lastFile: null, destroyed: false,
		filePath: () => PATH, currentFile: () => null, selection: new SelectionModel(), router: { isStroking: false },
		fontZoom, cssScale: 1, scale: fontZoom,
		scheduleRepaint() {}, redrawSelectionUI() {}, clearSpaceFeedback() {}, updateLineAnchors() {},
		retirePanSettle: vi.fn(),
		mount() { if (!this.container) this.container = {}; },
		unmount() { this.container = null; },
	});
	/** Line `n`'s number at `pos` now. */
	const lineAt = (pos: number) => state.doc.lineAt(pos).number;
	if (group) {
		// The height map the follow reads (one row per line, exact), and the pane's own line anchors.
		Object.assign(view, {
			scaleY: 1,
			viewport: { from: 0, to: Number.MAX_SAFE_INTEGER },
			lineBlockAt: (pos: number) => { const l = state.doc.lineAt(pos), t = lineTop(l.number); return { from: l.from, to: l.to, top: t, bottom: t + ROW, height: ROW }; },
			requestMeasure() {},
			hasFocus: true,
		});
		Object.assign(overlay, { lineAnchorState: new LineAnchors(() => null), followMoved() {}, lineAnchorsMoved() {}, repaintPath() {} });
	}
	/** The follow's measure read over this layout: a target's line top, world units. */
	const followRead: FollowMeasure = {
		inView: () => true,
		refAt: (pos: number) => ({ x: LEFT, y: lineTop(lineAt(pos)) / fontZoom }),
		blockTop: (pos: number) => lineTop(lineAt(pos)),
	};
	instances.add(overlay);
	return {
		overlay, screen, sent, followRead,
		/** The pane's font zoom now. */
		get fontZoom(): number { return overlay.scale as number; },
		/** The font zoom goes `k` times bigger: rows and ink grow, and the editor keeps the line at its top where it was. */
		zoom(k: number) {
			const p = posAt(BOX + 1), was = screenTop(p);
			rowScale *= k;
			overlay.fontZoom *= k;
			overlay.scale *= k;
			view.scrollDOM.scrollTop += screenTop(p) - was;
		},
		/** The scroller takes a new size, px; its top stays (one row per line, so no line wraps anew). */
		resize(h: number, w: number) { size.h = h; size.w = w; },
		/** The text now. */
		doc: () => state.doc,
		/** A member of an attached group: its top on screen now as the follow shows it, px; null while it is not painted. */
		groupShownTop: (id: string) => {
			const d = (overlay.lineAnchors as LineAnchors).follow.offsetOf(id);
			if (!d) return null;
			return docTop() + (top(id) + d.dy) * fontZoom;
		},
		/** Line `n`'s top in the text now, layout px. */
		lineTop,
		/** The world height under screen height `y` now. */
		worldAt: (y: number) => (y - docTop()) / fontZoom,
		/** A stroke's top on screen now, px. */
		shownTop: (id: string) => docTop() + top(id) * fontZoom,
		/** The text of the line at the view's top, and its top on screen. */
		topText: () => { const p = posAt(BOX + 1); return { text: state.doc.lineAt(p).text, at: screenTop(p) }; },
		/** Obsidian's reload after our write: one range replaced from the start, holding the written bytes. */
		writeLands(id: string) {
			const old = state.doc.toString();
			view.dispatch({ changes: { from: 0, to: old.length, insert: claimMarkdown(old, id).content }, userEvent: "set" });
		},
	};
}

/** A stroke in the store now. */
function inStore(id: string): InkStroke {
	const s = inlineInk.strokes(PATH).find((x) => x.id === id);
	if (!s) throw new Error(`no stroke ${id} in the store`);
	return s;
}

/** A stroke's world top in the store now: its first point's height. */
const top = (id: string): number => inStore(id).points[0]!.y;

/** Everything queued in this task runs; no timer and no frame. */
async function beforePaint() { for (let i = 0; i < 6; i++) await Promise.resolve(); }

/** The first stroke, drawn `DRAWN` px under line `LINE`'s top: the store claims the note's id. */
async function firstStroke(e: ReturnType<typeof pane>, id = "s1"): Promise<InkStroke> {
	await inlineInk.ensureLoaded(PATH);
	const s = stroke(id, (e.lineTop(LINE) + DRAWN) / e.fontZoom);
	inlineInk.commit(PATH, s);
	return s;
}

const firstId = () => claims[0]!.id;
const land = () => landing[0]!.resolve({ pageId: firstId() });

/** The stroke shows where it did, within 1 px. */
function expectInkHeld(e: ReturnType<typeof pane>, id: string, before: number) {
	const now = e.shownTop(id);
	expect(Math.abs(now - before), `INK MOVED ${Math.round((now - before) * 100) / 100} px on screen`).toBeLessThan(1);
}

/** The text at the view's top is the same line at the same height, within 1 px. */
function expectTextHeld(e: ReturnType<typeof pane>, before: { text: string; at: number }) {
	const now = e.topText();
	expect(now.text, "TEXT MOVED: another line at the top").toBe(before.text);
	expect(Math.abs(now.at - before.at), "TEXT MOVED within its row").toBeLessThan(1);
}

/** The stroke's height on its line, px: its top less the top of the line it was drawn on (three lines down after the write). */
const offsetOnLine = (e: ReturnType<typeof pane>, y: number, line: number) => y * e.fontZoom - e.lineTop(line);

describe("Source mode, the page id write: the text and the first stroke stay where they are", () => {
	it("the write reaching the editor before the claim settles: neither the text nor the first stroke moves on screen, and the editor gets no step for the ink", async () => {
		const e = pane();
		const text = e.topText();
		await firstStroke(e);
		const ink = e.shownTop("s1");
		expect(claims).toHaveLength(1);
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		expectInkHeld(e, "s1", ink);
		expect(e.sent.length, "the editor got a transaction past the write and the text's one request").toBe(2);
		expect(e.sent[1]!.docChanged).toBe(false);
		expect(e.sent[1]!.annotation(Transaction.addToHistory)).toBe(false);
	});

	it("the write reaching the editor 7 ms after the claim settles: neither the text nor the first stroke moves on screen", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		const text = e.topText();
		await firstStroke(e);
		const ink = e.shownTop("s1");
		land();
		await vi.advanceTimersByTimeAsync(7);
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		expectInkHeld(e, "s1", ink);
	});

	it("the saved first stroke keeps its drawn height on its line, write before the claim settles; nothing is saved before the id", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		await firstStroke(e);
		e.writeLands(firstId());
		await beforePaint();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(saves, "INK SAVED BEFORE THE ID").toHaveLength(0);
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(saves.length, "nothing saved").toBeGreaterThan(0);
		const saved = saves[saves.length - 1]!.get("s1")!;
		expect(offsetOnLine(e, saved, LINE + 3), "SAVED OFF ITS LINE: height on its line").toBeCloseTo(DRAWN, 1);
	});

	it("the saved first stroke keeps its drawn height on its line, write 7 ms after the claim settles", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		await firstStroke(e);
		land();
		await vi.advanceTimersByTimeAsync(7);
		expect(saves, "the first save is handed over when the claim settles").toHaveLength(1);
		e.writeLands(firstId());
		await beforePaint();
		await vi.advanceTimersByTimeAsync(10_000);
		const saved = saves[saves.length - 1]!.get("s1")!;
		expect(offsetOnLine(e, saved, LINE + 3), "SAVED OFF ITS LINE: height on its line").toBeCloseTo(DRAWN, 1);
	});

	it("a stroke drawn before the write and one drawn after it at the same place on screen are level", async () => {
		const e = pane();
		await firstStroke(e);
		const at = e.shownTop("s1");
		e.writeLands(firstId());
		await beforePaint();
		land();
		await beforePaint();
		inlineInk.commit(PATH, stroke("s2", e.worldAt(at)));
		expect(Math.abs(top("s1") - top("s2")), `NOT LEVEL: the first stroke sits ${Math.round((top("s2") - top("s1")) * 100) / 100} above the next`).toBeLessThan(1);
	});

	it("font zoom 1.25: neither the text nor the first stroke moves on screen", async () => {
		const e = pane({ fontZoom: 1.25 });
		const text = e.topText();
		await firstStroke(e);
		const ink = e.shownTop("s1");
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		expectInkHeld(e, "s1", ink);
	});

	it("two editors of the note: each keeps its text and the stroke, which moves once", async () => {
		const a = pane();
		const b = pane({ scroll: SCROLL + 20 * ROW });
		const ta = a.topText(), tb = b.topText();
		await firstStroke(a);
		const ia = a.shownTop("s1"), ib = b.shownTop("s1");
		a.writeLands(firstId());
		b.writeLands(firstId());
		await beforePaint();
		expectTextHeld(a, ta);
		expectTextHeld(b, tb);
		expectInkHeld(a, "s1", ia);
		expectInkHeld(b, "s1", ib);
	});

	it("a stroke given its line anchor before a slow write lands moves once, its anchor's height with it", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		const s = await firstStroke(e);
		const drawn = s.points[0]!.y;
		s.lineAnchor = { line: LINE, top: e.lineTop(LINE), y: s.bbox.y, key: 7, width: VIEW_W, fontPx: 16 };
		const ink = e.shownTop("s1");
		land();
		await vi.advanceTimersByTimeAsync(7);
		e.writeLands(firstId());
		await beforePaint();
		expectInkHeld(e, "s1", ink);
		expect(top("s1") - drawn, "MOVED OTHER THAN ONCE by the id block's rows").toBeCloseTo(3 * ROW, 2);
		const a = inStore("s1").lineAnchor!;
		expect(a.y, "the anchor no longer names the stroke's height").toBe(inStore("s1").bbox.y);
		expect({ line: a.line, top: a.top }, "the move changed the anchor's line").toEqual({ line: LINE, top: e.lineTop(LINE) });
	});

	it("the first stroke taken off and put back as it was (an undo, then a redo): it shows where it was drawn", async () => {
		const e = pane();
		const s = await firstStroke(e);
		const ink = e.shownTop("s1");
		e.writeLands(firstId());
		await beforePaint();
		inlineInk.applyRemove(PATH, ["s1"]);
		inlineInk.applyAdd(PATH, [s]);
		expectInkHeld(e, "s1", ink);
	});

	it("a second stroke drawn while the write is out: both stay where they were drawn, on screen and in the saved file", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		await firstStroke(e);
		inlineInk.commit(PATH, stroke("s2", (e.lineTop(LINE + 2) + DRAWN) / e.fontZoom));
		expect(claims, "precondition: one claim carries both strokes").toHaveLength(1);
		const i1 = e.shownTop("s1"), i2 = e.shownTop("s2");
		e.writeLands(firstId());
		await beforePaint();
		expectInkHeld(e, "s1", i1);
		expectInkHeld(e, "s2", i2);
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(saves.length, "nothing saved").toBeGreaterThan(0);
		const saved = saves[saves.length - 1]!;
		expect(offsetOnLine(e, saved.get("s1")!, LINE + 3), "SAVED OFF ITS LINE: the first stroke's height on its line").toBeCloseTo(DRAWN, 1);
		expect(offsetOnLine(e, saved.get("s2")!, LINE + 5), "SAVED OFF ITS LINE: the second stroke's height on its line").toBeCloseTo(DRAWN, 1);
	});

	it("a late claim, refused on the note's frontmatter and tried again: every stroke drawn meanwhile stays where it was drawn", async () => {
		const e = pane({ front: FRONT });
		const text = e.topText();
		await firstStroke(e);
		landing[0]!.reject(new UnreadableFrontmatterError());
		await beforePaint();
		await beforePaint();
		inlineInk.commit(PATH, stroke("s2", (e.lineTop(LINE + 2) + DRAWN) / e.fontZoom));
		inlineInk.commit(PATH, stroke("s3", (e.lineTop(LINE + 4) + DRAWN) / e.fontZoom));
		expect(claims, "precondition: no claim while refused").toHaveLength(1);
		inlineInk.retryRefusedClaim(PATH);
		expect(claims, "precondition: the retry claims again").toHaveLength(2);
		const ids = ["s1", "s2", "s3"], shown = ids.map((id) => e.shownTop(id));
		e.writeLands(claims[1]!.id);
		await beforePaint();
		expectTextHeld(e, text);
		ids.forEach((id, i) => expectInkHeld(e, id, shown[i]!));
	});

	it("two editors of the note, the write reaching the other editor first and this one a turn later: each keeps the stroke, which moves once", async () => {
		const a = pane();
		const b = pane({ scroll: SCROLL + 20 * ROW });
		await firstStroke(a);
		const ia = a.shownTop("s1"), ib = b.shownTop("s1");
		b.writeLands(firstId());
		await beforePaint();
		a.writeLands(firstId());
		await beforePaint();
		expectInkHeld(b, "s1", ib);
		expectInkHeld(a, "s1", ia);
	});

	it("a note with its own frontmatter, the view's top in the body: the id goes in as one row, and neither the text nor the first stroke moves on screen", async () => {
		const e = pane({ front: FRONT });
		const text = e.topText();
		await firstStroke(e);
		const ink = e.shownTop("s1");
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		expect(e.screen.scrollTop, "precondition: the scroll rose by one row").toBeCloseTo(SCROLL + ROW, 1);
		expectInkHeld(e, "s1", ink);
	});

	it("Live Preview with \"Properties in document\" set to Source: the id rows show as text, and neither the text nor the first stroke moves on screen", async () => {
		const e = pane({ source: false, propsAsSource: true });
		const text = e.topText();
		await firstStroke(e);
		const ink = e.shownTop("s1");
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		expect(e.screen.scrollTop, "precondition: the scroll rose by the id block's three rows").toBeCloseTo(SCROLL + 3 * ROW, 1);
		expectInkHeld(e, "s1", ink);
	});

	it("a highlighter stroke drawn before the write: it stays where it was drawn on screen", async () => {
		const e = pane();
		await inlineInk.ensureLoaded(PATH);
		inlineInk.commit(PATH, stroke("h1", (e.lineTop(LINE) + DRAWN) / e.fontZoom, "highlighter"));
		expect(claims, "precondition: the highlighter stroke claims the id").toHaveLength(1);
		const ink = e.shownTop("h1");
		e.writeLands(firstId());
		await beforePaint();
		expectInkHeld(e, "h1", ink);
	});

	it("the pen down through the write: the stroke before it stays where it was drawn, and the live stroke keeps the points the pen gave it", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		await firstStroke(e);
		const ink = e.shownTop("s1");
		// Pen down two rows under the first stroke: the pen's rect is read once here and kept till the lift.
		e.overlay.router.isStroking = true;
		const live = stroke("live", e.worldAt(ink + 2 * ROW));
		const pen = live.points.map((p) => ({ ...p }));
		e.writeLands(firstId());
		await beforePaint();
		e.overlay.router.isStroking = false;
		inlineInk.commit(PATH, live);
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(saves.length, "nothing saved").toBeGreaterThan(0);
		const saved = saves[saves.length - 1]!;
		expect(inStore("live").points, "LIVE STROKE MOVED: its points in the store are not the pen's").toEqual(pen);
		expect(saved.get("live"), "LIVE STROKE MOVED: saved off the pen's points").toBe(pen[0]!.y);
		expectInkHeld(e, "s1", ink);
		expect(offsetOnLine(e, saved.get("s1")!, LINE + 3), "SAVED OFF ITS LINE: the first stroke's height on its line").toBeCloseTo(DRAWN, 1);
	});

	it("a claim that failed on a write error, then claimed again by the next stroke: every stroke drawn meanwhile stays where it was drawn", async () => {
		const e = pane();
		const text = e.topText();
		await firstStroke(e);
		vi.spyOn(console, "error").mockImplementation(() => {});
		landing[0]!.reject(new Error("EIO: the page id write failed"));
		await beforePaint();
		await beforePaint();
		inlineInk.commit(PATH, stroke("s2", (e.lineTop(LINE + 2) + DRAWN) / e.fontZoom));
		await beforePaint();
		expect(claims, "precondition: the next stroke claims again").toHaveLength(2);
		const ids = ["s1", "s2"], shown = ids.map((id) => e.shownTop(id));
		e.writeLands(claims[1]!.id);
		await beforePaint();
		expectTextHeld(e, text);
		ids.forEach((id, i) => expectInkHeld(e, id, shown[i]!));
	});
});

describe("stays as now", () => {
	it("Source mode: the text holds and the scroll moves by the id block's three rows", async () => {
		const e = pane();
		const text = e.topText();
		await firstStroke(e);
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		expect(e.screen.scrollTop, "the scroll did not move by three rows").toBeCloseTo(SCROLL + 3 * ROW, 1);
	});

	it("Live Preview hides the id block: the scroll, the text and the stroke stay, on screen and in the store", async () => {
		const e = pane({ source: false });
		const text = e.topText();
		const s = await firstStroke(e);
		const ink = e.shownTop("s1"), y = s.points[0]!.y;
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		expectInkHeld(e, "s1", ink);
		expect(e.screen.scrollTop).toBe(SCROLL);
		expect(top("s1"), "the stroke moved in the store").toBe(y);
	});

	it("Live Preview, \"Properties in document\" Visible, a note with its own property: the block shows before the write and after it with the id row hidden; the scroll, the text and the stroke stay, on screen and in the store", async () => {
		const e = pane({ source: false, props: PROPS, front: FRONT });
		const text = e.topText();
		const s = await firstStroke(e);
		const ink = e.shownTop("s1"), y = s.points[0]!.y;
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		expect(Math.abs(e.screen.scrollTop - SCROLL), "precondition: the block kept its height and the scroll stayed").toBeLessThan(1);
		expectInkHeld(e, "s1", ink);
		expect(top("s1"), "the stroke moved in the store").toBe(y);
	});

	it("no scroll room: the text and the page stay as the write leaves them, no stroke moves", async () => {
		const e = pane({ maxScroll: SCROLL });
		const s = await firstStroke(e);
		const y = s.points[0]!.y;
		e.writeLands(firstId());
		await beforePaint();
		expect(e.screen.scrollTop, "precondition: the scroll could not move").toBe(SCROLL);
		expect(top("s1"), "the stroke moved in the store").toBe(y);
	});

	it("a claim that finds an id already in the file writes nothing: no stroke moves when that id reaches the editor", async () => {
		const e = pane();
		const s = await firstStroke(e);
		const y = s.points[0]!.y;
		landing[0]!.resolve({ pageId: "already-there" });
		await beforePaint();
		e.writeLands("already-there");
		await beforePaint();
		expect(top("s1"), "the stroke moved in the store").toBe(y);
	});

	it("an attached group, attached before the write lands: after the write and the follow's next read it shows where it did", async () => {
		const e = pane({ group: true });
		const s = await firstStroke(e);
		const line = e.doc().line(LINE);
		const record: AttachmentRecord = {
			v: 1, id: "att-1", strokeIds: ["s1"],
			target: targetAt(e.doc().toString(), line.from, line.to, "paragraph"),
			ref: e.followRead.refAt(line.from)!,
			layout: { width: VIEW_W, font: 16 },
			probe: { id: "s1", x: s.points[0]!.x, y: s.points[0]!.y },
		};
		inlineInk.setAttachments(PATH, [record], false);
		const anchors = e.overlay.lineAnchors as LineAnchors;
		anchors.tracks(PATH, inlineInk.strokes(PATH));
		anchors.follow.setList(inlineInk.attachments(PATH));
		anchors.follow.measure(e.followRead);
		const at = e.groupShownTop("s1");
		expect(at, "precondition: the group is painted").not.toBeNull();
		expect(Math.abs(at! - e.shownTop("s1")), "precondition: the group shows at its stored points").toBeLessThan(1);
		e.writeLands(firstId());
		await beforePaint();
		anchors.follow.measure(e.followRead);
		const now = e.groupShownTop("s1");
		expect(now, "the group is not painted after the follow's read").not.toBeNull();
		expect(Math.abs(now! - at!), `GROUP MOVED ${Math.round((now! - at!) * 100) / 100} px on screen`).toBeLessThan(1);
	});
});

describe("The editor's box moves, the font zooms or the scroller resizes before the page id write: the first stroke stays on its line, in the store and saved", () => {
	type Change = { box: number } | { zoom: number } | { resize: [number, number] } | null;
	/** Where the first stroke sits on its line with the text as 1.5.2 leaves it in Source after a late write, px. */
	const LATE_SOURCE = DRAWN - 3 * ROW;
	const cases: [string, boolean, number, Change, number][] = [
		["Source, the box 40 px down, write at 2900 ms", true, 2900, { box: 40 }, DRAWN],
		["Source, the box 40 px up, write at 2900 ms", true, 2900, { box: -40 }, DRAWN],
		["Live Preview, the box 40 px down, write at 2900 ms", false, 2900, { box: 40 }, DRAWN],
		["Live Preview, the box 40 px up, write at 2900 ms", false, 2900, { box: -40 }, DRAWN],
		["Live Preview, the font zoom 1.25 times, write at 2900 ms", false, 2900, { zoom: 1.25 }, DRAWN],
		["Source, the scroller resized to 600 x 700 px, write at 2900 ms", true, 2900, { resize: [600, 700] }, DRAWN],
		["Source, the box still, write at 2900 ms", true, 2900, null, DRAWN],
		["Live Preview, the box still, write at 2900 ms", false, 2900, null, DRAWN],
		["Source, the box still, write at 3500 ms (past the wait, as 1.5.2)", true, 3500, null, LATE_SOURCE],
		["Source, the box 40 px down, write at 3500 ms (past the wait, as 1.5.2)", true, 3500, { box: 40 }, LATE_SOURCE],
		["Live Preview, the box 40 px down, write at 9000 ms", false, 9000, { box: 40 }, DRAWN],
	];
	for (const [label, source, at, change, want] of cases) {
		it(label, async () => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
			const e = pane({ source });
			await firstStroke(e);
			await vi.advanceTimersByTimeAsync(at - 595);
			land();
			await vi.advanceTimersByTimeAsync(595);
			if (change && "box" in change) BOX = BOX_AT + change.box;
			else if (change && "zoom" in change) e.zoom(change.zoom);
			else if (change) e.resize(...change.resize);
			// After the write the drawn line is LINE + 3 in both modes; Live Preview hides the id rows, so its top is where LINE's was.
			const line = LINE + 3;
			e.writeLands(firstId());
			await beforePaint();
			const shown = offsetOnLine(e, top("s1"), line) / e.fontZoom;
			await vi.advanceTimersByTimeAsync(10_000);
			const saved = offsetOnLine(e, saves[saves.length - 1]!.get("s1")!, line) / e.fontZoom;
			expect(shown, `OFF ITS LINE in the store: ${shown.toFixed(2)} px, want ${want.toFixed(2)}`).toBeCloseTo(want, 1);
			expect(saved, `SAVED OFF ITS LINE: ${saved.toFixed(2)} px, want ${want.toFixed(2)}`).toBeCloseTo(want, 1);
		});
	}
});
