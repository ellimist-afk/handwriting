import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type SelectionRange, type TransactionSpec } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin, inlineInk, instances, setShapeSnap } from "./InkOverlay";
import { InlinePenRouter } from "./InlinePenRouter";
import { SnapPreviewCanvas } from "./SnapPreview";
import type { InkOp } from "./InkHistory";
import { StrokeFrame } from "./StrokeFrame";
import { Camera } from "../camera/Camera";
import { worldToScreen, type CameraState } from "../camera/coordinates";
import { StrokeIndex } from "../ink/StrokeIndex";
import { DEFAULT_PEN } from "../ink/PenStyle";
import * as reload from "./InkOverlayReload";
import type { InlineInkHost } from "./InlineInkStore";
import { claimMarkdown, UnreadableFrontmatterError } from "./InlineClaim";
import { bodyFromOf, LineAnchors, type LineLayout } from "./LineAnchor";
import type { FollowMeasure } from "./AttachFollow";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { SelectionModel } from "../objects/SelectionModel";
import { emptyPage, type PageData, type ParseResult } from "../model/PageData";
import type { InkStroke, InkTool } from "../ink/Stroke";

const PATH = "page-id-write-keeps-ink.md";
const ROW = 24.26;
const DRAWN = 23.6;
const BOX_AT = 100, VIEW_H = 800, VIEW_W = 1000, LEFT = 40;
let BOX = BOX_AT;
const DOC = Array.from({ length: 200 }, (_, i) => `line ${i + 1} of the note`).join("\n");
const SCROLL = 40 * ROW;
const LINE = 50;
const PROPS = 81.5;
const FRONT = "---\ntags: draft\n---\n";

let claims: { path: string; id: string }[] = [];
let landing: { resolve: (r: { pageId: string; futureVersion?: number }) => void; reject: (err: Error) => void }[] = [];
let saves: Map<string, number>[] = [];
let atClaim: (() => void) | null = null;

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
	atClaim = null;
	inlineInk.attachHost({
		readPageId: () => null,
		claimId: (path, id) => {
			claims.push({ path, id });
			const now = atClaim;
			atClaim = null;
			now?.();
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
	setShapeSnap(true);
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	BOX = BOX_AT;
});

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

function fenceEnd(doc: EditorState["doc"]): number {
	if (doc.lines < 3 || doc.line(1).text !== "---") return 0;
	for (let n = 2; n < doc.lines; n++) if (doc.line(n).text === "---") return n;
	return 0;
}

interface PaneOptions {
	source?: boolean;
	scroll?: number;
	fontZoom?: number;
	props?: number;
	maxScroll?: number;
	front?: string;
	propsAsSource?: boolean;
	group?: boolean;
	noMeasure?: boolean;
	noReads?: boolean;
	title?: number;
	wholePx?: boolean;
	guess?: number;
}

function pane({ source = true, scroll = SCROLL, fontZoom = 1, props = 0, maxScroll = Infinity, front = "", propsAsSource = false, group = false, noMeasure = false, noReads = false, title = 0, wholePx = false, guess = 0 }: PaneOptions = {}) {
	let state = EditorState.create({ doc: front + DOC });
	const screen = { scrollTop: scroll, updateState: 0 };
	let rowScale = 1;
	const size = { h: VIEW_H, w: VIEW_W };
	const row = () => ROW * rowScale;
	const page = { k: 1, pan: 0, from: null as number | null, held: false, guessed: 0 };
	const waiting: Transaction[] = [];
	const sent: Transaction[] = [];
	const measures: { read: () => unknown; write?: (measured: unknown) => void }[] = [];
	const hidden = () => (source || propsAsSource ? 0 : fenceEnd(state.doc));
	const above = () => (!source && !propsAsSource && fenceEnd(state.doc) > 0 ? props : 0);
	const docTop = () => BOX + page.pan + (title + above() - screen.scrollTop) * page.k;
	const lineTop = (n: number) => Math.max(n - 1 - hidden(), 0) * row() + (n > 30 ? page.guessed : 0);
	const screenTop = (pos: number) => docTop() + lineTop(state.doc.lineAt(pos).number) * page.k;
	const rect = (pos: number) => { const at = screenTop(pos), top = wholePx ? Math.floor(at) : at, height = row() * page.k; return { top, bottom: top + height, left: LEFT, right: LEFT + 1, width: 1, height }; };
	const posAt = (y: number) => {
		const n = Math.floor((y - docTop()) / (row() * page.k)) + 1 + hidden();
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
		get scaleY() { return page.k; },
		lineBlockAt: (pos: number) => { const l = state.doc.lineAt(pos), t = lineTop(l.number) * page.k; return { from: l.from, to: l.to, top: t, bottom: t + ROW * page.k, height: ROW * page.k }; },
		scrollDOM: {
			get scrollTop() { return screen.scrollTop; }, set scrollTop(v: number) { screen.scrollTop = Math.min(Math.max(0, v), maxScroll); },
			scrollLeft: 0,
			get clientHeight() { return size.h / page.k; }, get clientWidth() { return size.w / page.k; }, get offsetHeight() { return size.h / page.k; }, get offsetWidth() { return size.w / page.k; },
			getBoundingClientRect: () => ({ top: BOX, left: 0, width: size.w, height: size.h }),
		},
		contentDOM: { getBoundingClientRect: () => ({ top: docTop(), left: LEFT }), contains: () => true },
		posAtCoords: (c: { x: number; y: number }) => posAt(c.y),
		coordsAtPos: (pos: number) => rect(pos),
		domAtPos: (pos: number) => ({ node: { nodeType: 3, length: 1, nodeValue: "l", ownerDocument: { createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [rect(pos)] }) } }, offset: 0 }),
		requestMeasure: (request?: { read: () => unknown; write?: (measured: unknown) => void }) => { if (request) measures.push(request); },
		dispatch: (input: Transaction | TransactionSpec) => {
			const tr = input instanceof Transaction ? input : state.update(input);
			const startState = state;
			state = tr.state;
			sent.push(tr);
			screen.updateState = 2;
			try {
				const u = { view, state, startState, transactions: [tr], docChanged: tr.docChanged, changes: tr.changes, geometryChanged: false, viewportChanged: false, heightChanged: false } as unknown as ViewUpdate;
				overlay.update(u);
				if (group && tr.docChanged) overlay.followDocChanged(PATH, u);
			} finally { screen.updateState = 0; }
			if (page.held) waiting.push(tr); else measure(tr);
		},
	};
	const measure = (tr: Transaction) => {
		if (!noReads) for (const m of measures.splice(0)) { const measured = m.read(); m.write?.(measured); }
		if (noMeasure) return;
		for (const e of tr.effects) {
			const t = e.value as { range?: SelectionRange; yMargin?: number; isSnapshot?: boolean } | null;
			if (!t || typeof t !== "object" || !t.range || t.yMargin === undefined || !("isSnapshot" in t)) continue;
			if (reload.scrollClaimText(view as unknown as EditorView, t.range, t)) continue;
			view.scrollDOM.scrollTop = above() + lineTop(state.doc.lineAt(t.range.head).number) - t.yMargin;
		}
	};
	Object.assign(overlay, {
		view, container: { getBoundingClientRect: () => ({ top: BOX, left: 0, width: size.w, height: size.h }) } as object | null,
		panAnchorHold: null, bouncedHold: null, lastPath: PATH, lastFile: null, destroyed: false,
		filePath: () => PATH, currentFile: () => null, selection: new SelectionModel(), router: { isStroking: false },
		fontZoom, pinchScaleNow: 1, cssScale: 1, scale: fontZoom,
		scheduleRepaint() {}, redrawSelectionUI() {}, clearSpaceFeedback() {}, updateLineAnchors() {},
		retirePanSettle: vi.fn(),
		mount() { if (!this.container) this.container = {}; },
		unmount() { this.container = null; },
	});
	const lineAt = (pos: number) => state.doc.lineAt(pos).number;
	if (group) {
		Object.assign(view, {
			viewport: { from: 0, to: Number.MAX_SAFE_INTEGER },
			requestMeasure() {},
			hasFocus: true,
		});
		Object.assign(overlay, { lineAnchorState: new LineAnchors(() => null), followMoved() {}, lineAnchorsMoved() {}, repaintPath() {} });
	}
	const followRead: FollowMeasure = {
		inView: () => true,
		refAt: (pos: number) => ({ x: LEFT, y: lineTop(lineAt(pos)) / fontZoom }),
		blockTop: (pos: number) => lineTop(lineAt(pos)),
	};
	instances.add(overlay);
	return {
		overlay, screen, sent, followRead,
		get fontZoom(): number { return overlay.fontZoom as number; },
		zoom(k: number) {
			const p = posAt(BOX + 1), was = screenTop(p);
			rowScale *= k;
			overlay.fontZoom *= k;
			overlay.scale *= k;
			view.scrollDOM.scrollTop += screenTop(p) - was;
		},
		beforeFrame() { page.held = true; },
		fingers(k: number, at: number, by = 0) {
			const under = (BOX + at - docTop()) / page.k;
			page.from ??= screen.scrollTop;
			page.held = true;
			page.k = k;
			page.pan += BOX + at + by - (docTop() + under * k);
			Object.assign(overlay, { pinchPreview: true, pinchScaleNow: k, cssScale: k, scale: k * overlay.fontZoom, viewportPan: { x: 0, y: page.pan } });
		},
		lift(left = 0) {
			overlay.pinchPreview = false;
			page.held = false;
			if (page.k !== 1) page.guessed = guess;
			for (const tr of waiting.splice(0)) measure(tr);
			view.scrollDOM.scrollTop = page.from! - page.pan / page.k;
			Object.assign(page, { pan: left, from: null });
			overlay.viewportPan = { x: 0, y: left };
		},
		resize(h: number, w: number) { size.h = h; size.w = w; },
		doc: () => state.doc,
		groupShownTop: (id: string) => {
			const d = (overlay.lineAnchors as LineAnchors).follow.offsetOf(id);
			if (!d) return null;
			return docTop() + (top(id) + d.dy) * fontZoom;
		},
		lineTop,
		layout: (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop, pxPerWorld: fontZoom, bodyFrom: bodyFromOf(state.doc) }),
		worldAt: (y: number) => (y - docTop()) / fontZoom,
		shownTop: (id: string) => docTop() + top(id) * fontZoom * page.k,
		topText: () => { const p = posAt(BOX + 1); return { text: state.doc.lineAt(p).text, at: screenTop(p) }; },
		writeLands(id: string) {
			const old = state.doc.toString();
			view.dispatch({ changes: { from: 0, to: old.length, insert: claimMarkdown(old, id).content }, userEvent: "set" });
		},
	};
}

function inStore(id: string): InkStroke {
	const s = inlineInk.strokes(PATH).find((x) => x.id === id);
	if (!s) throw new Error(`no stroke ${id} in the store`);
	return s;
}

const top = (id: string): number => inStore(id).points[0]!.y;

async function beforePaint() { for (let i = 0; i < 6; i++) await Promise.resolve(); }

async function firstStroke(e: ReturnType<typeof pane>, id = "s1"): Promise<InkStroke> {
	await inlineInk.ensureLoaded(PATH);
	const s = stroke(id, (e.lineTop(LINE) + DRAWN) / e.fontZoom);
	inlineInk.commit(PATH, s);
	return s;
}

const firstId = () => claims[0]!.id;
const land = () => landing[0]!.resolve({ pageId: firstId() });

function expectInkHeld(e: ReturnType<typeof pane>, id: string, before: number) {
	const now = e.shownTop(id);
	expect(Math.abs(now - before), `INK MOVED ${Math.round((now - before) * 100) / 100} px on screen`).toBeLessThan(1);
}

function expectTextHeld(e: ReturnType<typeof pane>, before: { text: string; at: number }) {
	const now = e.topText();
	expect(now.text, "TEXT MOVED: another line at the top").toBe(before.text);
	expect(Math.abs(now.at - before.at), "TEXT MOVED within its row").toBeLessThan(1);
}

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

	it("the pen down through the write: the stroke before it stays where it was drawn, and the live stroke keeps its points, the pen's rect and the camera it began in", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		const pen = penOn(e);
		await firstStroke(e);
		const ink = e.shownTop("s1");
		const y = ink + 2 * ROW;
		pen.down(60, y);
		for (let i = 1; i <= 3; i++) pen.move(60 + i * 10, y, i * 8);
		const before = pen.held();
		expect(before.points.length, "precondition: the stroke has points").toBeGreaterThan(1);
		e.writeLands(firstId());
		await beforePaint();
		expect(pen.held(), "LIVE STROKE CHANGED AT THE WRITE: its points, the pen's rect or its camera").toEqual(before);
		expectInkHeld(e, "s1", ink);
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

describe("Two fingers zoom or move the page while the first stroke's page id write is on its way: the stroke stays on its line, in the store and saved", () => {
	type Step = { k: number; at?: number; by?: number } | { left: number } | "lift" | "write" | "before a frame";
	const TOP = { scroll: 0, title: 80 };
	const cases: [string, PaneOptions, Step[]][] = [
		["in to 200 percent, the write while the fingers are down", {}, [{ k: 1.5 }, { k: 2 }, "write", "lift"]],
		["in to 200 percent, the write in the middle of the zoom", {}, [{ k: 1.3 }, "write", { k: 2 }, "lift"]],
		["out to 50 percent, the write while the fingers are down", {}, [{ k: 0.5 }, "write", "lift"]],
		["in to 200 percent at the note's top, the write while the fingers are down", TOP, [{ k: 2 }, "write", "lift"]],
		["in to 200 percent, the write after the lift, the scroll as it was", {}, [{ k: 2, at: 0 }, "lift", "write"]],
		["out to 50 percent at the note's top, the write after the lift", TOP, [{ k: 0.5 }, "lift", "write"]],
		["the page moved up 300 px at 100 percent at the note's top, the write while the fingers are down", TOP, [{ k: 1, by: -300 }, "write", "lift"]],
		["the page moved up 300 px at 100 percent further down, the write while the fingers are down", {}, [{ k: 1, by: -300 }, "write", "lift"]],
		["the fingers down and the page not zoomed yet at the write, then in to 200 percent", {}, [{ k: 1 }, "write", { k: 2 }, "lift"]],
		["the write in the frame before the zoom's first one, then in to 200 percent", {}, ["before a frame", "write", { k: 2 }, "lift"]],
		["out to 80 percent at the note's top, the write after the lift", TOP, [{ k: 0.8 }, "lift", "write"]],
		["out to 80 and to 64 percent at the note's top, the write after the lift", TOP, [{ k: 0.8 }, "lift", { k: 0.64 }, "lift", "write"]],
		["out to 75 percent at the note's top, the write while the page springs back", TOP, [{ k: 0.75 }, { left: 6 }, "write"]],
		["out to 50 percent at the note's top, the write while the fingers are down", TOP, [{ k: 0.5 }, "write", "lift"]],
		["the page pulled down 200 px at the note's top, the write while it springs back", TOP, [{ k: 0.99, by: 200 }, { left: 73 }, "write"]],
		["out to 40 percent at the note's top, the letters painted on whole px, the write after the lift", { scroll: 0, title: 82, wholePx: true }, [{ k: 0.4 }, "lift", "write"]],
		["out to 80 percent at the note's top with no room to scroll, the write after the lift", { ...TOP, maxScroll: 0 }, [{ k: 0.8 }, "lift", "write"]],
		["a note with a property, in to 200 percent, the write while the fingers are down", { props: PROPS, front: FRONT }, [{ k: 2 }, "write", "lift"]],
		["a note with a property, in to 200 percent, the write after the lift, the scroll as it was", { props: PROPS, front: FRONT }, [{ k: 2, at: 0 }, "lift", "write"]],
		["a note with a property, out to 50 percent, the write while the fingers are down", { props: PROPS, front: FRONT }, [{ k: 0.5 }, "write", "lift"]],
	];
	for (const source of [false, true]) for (const [label, options, steps] of cases) {
		it(`${source ? "Source mode" : "Live Preview"}, ${label}`, async () => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
			const e = pane({ source, ...options });
			await firstStroke(e);
			land();
			await vi.advanceTimersByTimeAsync(400);
			expect(reload.claimAnchorHeldForTest(e.overlay), "precondition: the editor waits for the write").toBe(true);
			const lines = e.doc().lines;
			let waits = false;
			for (const step of steps) {
				const shown = e.shownTop("s1");
				if (step === "write") e.writeLands(firstId());
				else if (step === "lift") e.lift();
				else if (step === "before a frame") e.beforeFrame();
				else if ("left" in step) e.lift(step.left);
				else e.fingers(step.k, step.at ?? 400, step.by);
				if (step !== "write") waits = step === "before a frame" || (typeof step === "object" && "k" in step);
				await beforePaint();
				if (step === "write" && !waits && options.maxScroll === undefined) expectInkHeld(e, "s1", shown);
			}
			await vi.advanceTimersByTimeAsync(10_000);
			const line = LINE + e.doc().lines - lines;
			const off = offsetOnLine(e, top("s1"), line) - DRAWN, saved = offsetOnLine(e, saves[saves.length - 1]!.get("s1")!, line) - DRAWN;
			expect(Math.abs(off), `OFF ITS LINE by ${off.toFixed(1)} px`).toBeLessThan(1);
			expect(Math.abs(saved), `SAVED OFF ITS LINE by ${saved.toFixed(1)} px`).toBeLessThan(1);
		});
	}

	for (const source of [false, true]) it(`${source ? "Source mode" : "Live Preview"}, in to 200 percent, the lines out of sight above 300 px taller by the editor's new guess at the lift, the write while the fingers are down: the stroke moves in the note by the rows the write put above the text and no more`, async () => {
		const e = pane({ source, guess: 300 }), drawn = (await firstStroke(e)).points[0]!.y;
		e.fingers(2, 400);
		e.writeLands(firstId());
		e.lift();
		await beforePaint();
		expect(e.lineTop(LINE) - (LINE - 1 - (source ? 0 : 3)) * ROW, "precondition: the lines above stand taller").toBeCloseTo(300, 1);
		expect(top("s1") - drawn, "MOVED IN THE NOTE by").toBeCloseTo(source ? 3 * ROW : 0, 1);
	});

	it("Source mode, in to 200 percent and back to 100 before the write: the text and the stroke stay where they are, as with no zoom", async () => {
		const e = pane();
		const text = e.topText();
		await firstStroke(e);
		const ink = e.shownTop("s1");
		for (const k of [2, 1]) { e.fingers(k, 0); e.lift(); }
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		expectInkHeld(e, "s1", ink);
		expect(e.screen.scrollTop, "the scroll did not move by three rows").toBeCloseTo(SCROLL + 3 * ROW, 1);
	});
});

function penOn(e: ReturnType<typeof pane>) {
	setShapeSnap(false);
	const o = e.overlay;
	const ctx = { beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {}, fill() {}, stroke() {}, save() {}, restore() {} };
	const wet = { clear() {}, clearStroke() {}, countPainted: () => 0, appendPoint() {}, beginStroke() {}, contactHalfWidth: () => 1, head: () => null };
	const tail = { clear() {}, clearAll() {}, drawHead() {}, configureInlineBacking() {}, placeInline() {}, restoreFullSurface() {}, prepareLive() {} };
	const router = Object.create(InlinePenRouter.prototype) as InlinePenRouter;
	Object.assign(router, { rectEl: o.container, scaleProvider: () => o.scale, activePenId: null });
	router.refreshRect();
	Object.defineProperty(o.view, "hasFocus", { value: true });
	const paintCams: CameraState[] = [], repaintCams: CameraState[] = [];
	Object.assign(o, {
		committedCtxFor(this: typeof o) { paintCams.push({ ...this.camera.snapshot }); return ctx; },
		repaint(this: typeof o) { repaintCams.push({ ...this.camera.snapshot }); },
		router, frame: new StrokeFrame(), camera: new Camera(),
		syncCamera(this: typeof o) { if (this.frame.locked) return; this.camera.setState(0, (BOX - this.view.documentTop) / this.fontZoom, this.fontZoom); },
		mode: "ink", strokePenGesture: true, strokeRawMax: 0, mouseStroke: false, strokeGain: 1, builder: null, frameTicking: false, scrollsDuringStroke: 0,
		cssWidth: VIEW_W, cssHeight: VIEW_H, wet, activeWet: wet, highlightWet: wet, highlightWetCanvas: { setCssStyles() {} }, tail,
		penStyle: { ...DEFAULT_PEN }, highlighterStyle: { ...DEFAULT_PEN }, activeStyle: { ...DEFAULT_PEN },
		rawLastMoveT: 0, rawLastMoveX: 0, rawLastMoveY: 0, strokeIndex: new StrokeIndex(), indexDirty: true, repaintQueued: false,
		committedCtx: ctx, highlightCtx: ctx, damage: { addRect() {}, addAll() {} }, eraserEl: null, viewportPan: { x: 0, y: 0 }, previewInkOffset: 0,
		boundReadout: { floorX: 0, floorY: 0, bx: 0, width: 0, rawX: 0, cx: 0, rawY: 0, cy: 0, dragFrame: false, neverZoomed: false, steady: false, next: 0, fromScale: 0, fromScaleValid: false, restCeilX: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, bounded: false, settling: false },
		selectionDeleteKeys: { reset() {} }, erased: [], erasePieces: new Set(), eraseFrom: [], eraseWhole: false, predReal: [], predLastTail: [],
		updateHandwritingPageClass() {}, repaintPath() {}, updateExtent() {}, recordCommitDiagnostics() {}, hidePenCursor() {}, hideEraserCursor() {},
		schedulePresentProbe() {}, drawPredictedTail() {}, recordPenDownState() {}, ensurePenTools() {}, startFrameTicker() {}, probeSample() {},
		backingNow: () => 1, dispatchInk: () => {}, lineAnchorsMoved: () => {},
	});
	o.syncCamera();
	const pointerId = 9;
	const at = (x: number, y: number, t: number, type = "pointermove") =>
		({ type, clientX: x, clientY: y, pointerType: "pen", pointerId, pressure: 0.5, buttons: 1, button: 0, timeStamp: t, tiltX: 0, tiltY: 0 }) as unknown as PointerEvent;
	return {
		paintCams, repaintCams,
		held() {
			const points = (o.builder?.snapshotReleaseFiltered() ?? []).flatMap((s: InkStroke) => s.points.map((p) => ({ x: p.x, y: p.y })));
			return { points, rect: { top: router.rect.top, left: router.rect.left }, camera: { ...o.camera.snapshot } };
		},
		freshCamY: () => (BOX - o.view.documentTop) / o.fontZoom,
		cancel() {
			o.strokeAbandoned();
			(router as unknown as { activePenId: number | null }).activePenId = null;
		},
		down(x: number, y: number) {
			(router as unknown as { activePenId: number | null }).activePenId = pointerId;
			router.refreshRect();
			const ev = at(x, y, 0, "pointerdown");
			o.penDown(router.sampleFrom(ev), ev);
		},
		move(x: number, y: number, t: number) { const ev = at(x, y, t); o.penRaw([router.sampleFrom(ev)], ev); },
		up() {
			paintCams.length = 0;
			repaintCams.length = 0;
			o.penUp({ type: "pointerup", pointerType: "pen", pointerId, buttons: 0, pressure: 0 } as unknown as PointerEvent);
			(router as unknown as { activePenId: number | null }).activePenId = null;
		},
	};
}

async function drawThrough(pen: ReturnType<typeof penOn>, y: number, write: () => void) {
	pen.down(60, y);
	for (let i = 1; i <= 3; i++) pen.move(60 + i * 10, y, i * 8);
	write();
	await beforePaint();
	for (let i = 4; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
}

function liveStroke(): InkStroke {
	const live = inlineInk.strokes(PATH).filter((s) => s.id !== "s1");
	expect(live, "precondition: the lift committed one stroke").toHaveLength(1);
	return live[0]!;
}

function savedOffLine(e: ReturnType<typeof pane>, id: string, line: number): number {
	expect(saves.length, "nothing saved").toBeGreaterThan(0);
	const y = saves[saves.length - 1]!.get(id);
	expect(y, `stroke ${id} not in the last save`).toBeDefined();
	return offsetOnLine(e, y!, line) - DRAWN;
}

describe("a stroke the pen is still drawing when the page id write lands", () => {
	it("Source mode: the stroke under the pen through the write is saved where the pen drew it, on its line, unbroken", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		const pen = penOn(e);
		await firstStroke(e);
		const ink = e.shownTop("s1");
		const y = ink + 2 * ROW;
		pen.down(60, y);
		for (let i = 1; i <= 3; i++) pen.move(60 + i * 10, y, i * 8);
		const text = e.topText();
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		for (let i = 4; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = inlineInk.strokes(PATH).find((s) => s.id !== "s1");
		expect(live, "precondition: the lift committed the stroke").toBeDefined();
		const paintCam = pen.paintCams.at(-1), repaintCam = pen.repaintCams.at(-1), freshY = pen.freshCamY();
		const liftY = inStore(live!.id).points[0]!.y;
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(saves.length, "nothing saved").toBeGreaterThan(0);
		const saved = saves[saves.length - 1]!;
		expectInkHeld(e, "s1", ink);
		expect(offsetOnLine(e, saved.get("s1")!, LINE + 3), "SAVED OFF ITS LINE: the first stroke's height on its line").toBeCloseTo(DRAWN, 1);
		const ys = inStore(live!.id).points.map((p) => p.y);
		const spread = Math.max(...ys) - Math.min(...ys);
		expect(spread, `LIVE STROKE BROKEN: its points span ${Math.round(spread * 100) / 100} px`).toBeLessThan(1);
		const off = offsetOnLine(e, saved.get(live!.id)!, LINE + 2 + 3) - DRAWN;
		expect(Math.abs(off), `LIVE STROKE SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
		expect(paintCam, "precondition: the lift painted the stroke").toBeDefined();
		const painted = worldToScreen(paintCam!, 0, liftY).y + BOX;
		expect(Math.abs(painted - y), `LIFT PAINTED OFF THE PEN'S PATH by ${Math.round((painted - y) * 100) / 100} px`).toBeLessThan(1);
		expect(repaintCam, "THE LAYER WAITS FOR A FRAME: no repaint in the lift's own task").toBeDefined();
		expect(repaintCam!.y, "REPAINTED AT AN OLD CAMERA").toBeCloseTo(freshY, 2);
	});

	it("Source mode: the stroke under the pen through the write is anchored to the line it shows on", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		const anchors = new LineAnchors(() => e.layout());
		anchors.setSignature({ width: VIEW_W, fontPx: 16, charWidth: 8 });
		e.overlay.lineAnchorState = anchors;
		const pen = penOn(e);
		await firstStroke(e);
		await drawThrough(pen, e.shownTop("s1") + 2 * ROW, () => e.writeLands(firstId()));
		pen.up();
		const live = liveStroke();
		expect(live.lineAnchor, "precondition: the lift anchored the stroke").toBeDefined();
		expect(live.lineAnchor!.line, "ANCHORED TO ANOTHER LINE than the one the stroke shows on").toBe(LINE + 2 + 3);
		expect(live.lineAnchor!.y, "the anchor no longer names the stroke's height").toBe(live.bbox.y);
	});

	it("two editors of the note, the pen in the second and the write reaching the first one first: the stroke is saved on its line", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1"), ib = b.shownTop("s1");
		await drawThrough(pen, ib + 2 * ROW, () => { a.writeLands(firstId()); b.writeLands(firstId()); });
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		expectInkHeld(b, "s1", ib);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `LIVE STROKE IN THE SECOND EDITOR SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("two editors of the note, the pen put down in the second after the write reaches the first and before it reaches the second: the stroke is saved on its line", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1"), ib = b.shownTop("s1");
		const y = ib + 2 * ROW;
		a.writeLands(firstId());
		await beforePaint();
		pen.down(60, y);
		for (let i = 1; i <= 3; i++) pen.move(60 + i * 10, y, i * 8);
		b.writeLands(firstId());
		await beforePaint();
		for (let i = 4; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		expectInkHeld(b, "s1", ib);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE PUT DOWN BETWEEN THE TWO EDITORS' WRITES SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("two editors of the note, the pen put down in the second after the write reaches the first and lifted before it reaches the second: the stroke is saved on its line", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1"), ib = b.shownTop("s1");
		const y = ib + 2 * ROW;
		a.writeLands(firstId());
		await beforePaint();
		pen.down(60, y);
		for (let i = 1; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		b.writeLands(firstId());
		await beforePaint();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		expectInkHeld(b, "s1", ib);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE PUT DOWN AND LIFTED BETWEEN THE TWO EDITORS' WRITES SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("two editors of the note, the pen down in the second before the write reaches the first and lifted before it reaches the second: the stroke is saved on its line", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1"), ib = b.shownTop("s1");
		await drawThrough(pen, ib + 2 * ROW, () => a.writeLands(firstId()));
		pen.up();
		const live = liveStroke();
		b.writeLands(firstId());
		await beforePaint();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		expectInkHeld(b, "s1", ib);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE LIFTED BETWEEN THE TWO EDITORS' WRITES SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("two editors of the note, the write reaching the second first with its text not kept there, the pen put down in the second after that and still down when the write reaches the first: the stroke is saved where the pen drew it", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1");
		expect(reload.claimAnchorHeldForTest(b.overlay), "precondition: the second editor waits for the write").toBe(true);
		b.screen.scrollTop += 10;
		b.writeLands(firstId());
		await beforePaint();
		const y = b.shownTop("s1") + 5 * ROW;
		pen.down(60, y);
		for (let i = 1; i <= 3; i++) pen.move(60 + i * 10, y, i * 8);
		a.writeLands(firstId());
		await beforePaint();
		for (let i = 4; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE DRAWN AFTER ITS EDITOR'S WRITE SAVED OFF WHERE THE PEN DREW IT by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("two editors of the note, the pen in the second down through the write reaching the first and, a turn later, the second: the stroke moves once, on its line", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1"), ib = b.shownTop("s1");
		const y = ib + 2 * ROW;
		pen.down(60, y);
		for (let i = 1; i <= 2; i++) pen.move(60 + i * 10, y, i * 8);
		a.writeLands(firstId());
		await beforePaint();
		for (let i = 3; i <= 4; i++) pen.move(60 + i * 10, y, i * 8);
		b.writeLands(firstId());
		await beforePaint();
		for (let i = 5; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		expectInkHeld(b, "s1", ib);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE DOWN THROUGH BOTH EDITORS' WRITES SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("a pen hold through the write snaps the stroke to a shape: the shape and the freehand it replaced are both on the stroke's line", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
		vi.spyOn(SnapPreviewCanvas.prototype, "show").mockImplementation(() => true);
		vi.spyOn(SnapPreviewCanvas.prototype, "clear").mockImplementation(() => {});
		const e = pane();
		const pen = penOn(e);
		setShapeSnap(true);
		const ops: InkOp[] = [];
		e.overlay.dispatchInk = (op: InkOp) => ops.push(op);
		await firstStroke(e);
		const y = e.shownTop("s1") + 2 * ROW;
		await drawThrough(pen, y, () => e.writeLands(firstId()));
		pen.move(130, y, 56);
		vi.advanceTimersByTime(350);
		pen.up();
		expect(ops.map((op) => op.type), "precondition: the lift recorded the landing and the snap").toEqual(["add", "replace"]);
		const shape = liveStroke();
		const freehand = (ops[1] as Extract<InkOp, { type: "replace" }>).removed[0]!;
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		const off = savedOffLine(e, shape.id, LINE + 2 + 3);
		expect(Math.abs(off), `SHAPE SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
		const freeOff = offsetOnLine(e, freehand.points[0]!.y, LINE + 2 + 3) - DRAWN;
		expect(Math.abs(freeOff), `THE FREEHAND AN UNDO PUTS BACK IS OFF ITS LINE by ${Math.round(freeOff * 100) / 100} px`).toBeLessThan(1);
	});

	it("a contact cancelled through the write takes nothing with it: the next stroke, drawn after the write, is saved where the pen drew it", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		const pen = penOn(e);
		await firstStroke(e);
		await drawThrough(pen, e.shownTop("s1") + 2 * ROW, () => e.writeLands(firstId()));
		pen.cancel();
		expect(inlineInk.strokes(PATH).map((s) => s.id), "precondition: the cancelled contact stored nothing").toEqual(["s1"]);
		const y = e.shownTop("s1") + 4 * ROW;
		pen.down(60, y);
		for (let i = 1; i <= 6; i++) pen.move(60 + i * 10, y, 100 + i * 8);
		pen.up();
		const next = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		const off = savedOffLine(e, next.id, LINE + 4 + 3);
		expect(Math.abs(off), `NEXT STROKE SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});
});

describe("a pen put down after the page id write reaches its editor and before that editor puts its text back", () => {
	it("one editor: the stroke is saved on its line, and the lift paints it on the pen's path", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		const pen = penOn(e);
		await firstStroke(e);
		const ink = e.shownTop("s1");
		const text = e.topText();
		const y = ink + 2 * ROW;
		e.writeLands(firstId());
		expect(e.screen.scrollTop, "precondition: the text is not put back yet when the pen goes down").toBe(SCROLL);
		pen.down(60, y);
		for (let i = 1; i <= 3; i++) pen.move(60 + i * 10, y, i * 8);
		await beforePaint();
		expectTextHeld(e, text);
		for (let i = 4; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		const paintCam = pen.paintCams.at(-1), liftY = inStore(live.id).points[0]!.y;
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(e, "s1", ink);
		const off = savedOffLine(e, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE PUT DOWN BEFORE ITS EDITOR PUT THE TEXT BACK SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
		expect(paintCam, "precondition: the lift painted the stroke").toBeDefined();
		const painted = worldToScreen(paintCam!, 0, liftY).y + BOX;
		expect(Math.abs(painted - y), `LIFT PAINTED OFF THE PEN'S PATH by ${Math.round((painted - y) * 100) / 100} px`).toBeLessThan(1);
	});

	it("two editors, the first has put its text back: the pen put down in the second after its write and before it puts its text back: the stroke is saved on its line", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1"), ib = b.shownTop("s1");
		const tb = b.topText();
		const y = ib + 2 * ROW;
		a.writeLands(firstId());
		await beforePaint();
		const before = b.screen.scrollTop;
		b.writeLands(firstId());
		expect(b.screen.scrollTop, "precondition: the second editor's text is not put back yet when the pen goes down").toBe(before);
		pen.down(60, y);
		for (let i = 1; i <= 3; i++) pen.move(60 + i * 10, y, i * 8);
		await beforePaint();
		expectTextHeld(b, tb);
		for (let i = 4; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		expectInkHeld(b, "s1", ib);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE PUT DOWN IN THE SECOND EDITOR BEFORE IT PUT THE TEXT BACK SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("one editor: a stroke drawn after the editor has put its text back is saved where the pen drew it", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		const pen = penOn(e);
		await firstStroke(e);
		e.writeLands(firstId());
		await beforePaint();
		const y = e.shownTop("s1") + 2 * ROW;
		pen.down(60, y);
		for (let i = 1; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		const off = savedOffLine(e, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE DRAWN AFTER THE TEXT WAS PUT BACK SAVED OFF WHERE THE PEN DREW IT by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("two editors, the page id write does not reach the second inside the keep time: a stroke drawn in it after that is saved where the pen drew it", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1");
		a.writeLands(firstId());
		await beforePaint();
		await vi.advanceTimersByTimeAsync(3001);
		const y = b.shownTop("s1") + 2 * ROW;
		pen.down(60, y);
		for (let i = 1; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE DRAWN IN AN EDITOR THE WRITE DID NOT REACH IN TIME SAVED OFF WHERE THE PEN DREW IT by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});
});

describe("how long an editor waits for the page id write, and then for its text to be put back", () => {
	it("one editor, the pen down before the write, which reaches the editor 2990 ms after the claim, the text put back 20 ms later: the stroke is saved on its line", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		const pen = penOn(e);
		await firstStroke(e);
		const ink = e.shownTop("s1");
		const y = ink + 2 * ROW;
		const text = e.topText();
		vi.advanceTimersByTime(2990);
		pen.down(60, y);
		for (let i = 1; i <= 3; i++) pen.move(60 + i * 10, y, i * 8);
		e.writeLands(firstId());
		vi.advanceTimersByTime(20);
		await beforePaint();
		expectTextHeld(e, text);
		for (let i = 4; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(e, "s1", ink);
		const off = savedOffLine(e, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE THROUGH A WRITE AT THE END OF THE KEEP TIME SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("two editors, the first has put its text back; the second's request to put its text back is dropped: a stroke drawn in the second after its write is saved where the pen drew it", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW, noMeasure: true });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1");
		a.writeLands(firstId());
		await beforePaint();
		const before = b.screen.scrollTop;
		b.writeLands(firstId());
		await beforePaint();
		expect(b.screen.scrollTop, "precondition: the second editor did not put its text back").toBe(before);
		vi.advanceTimersByTime(100);
		const y = b.shownTop("s1") + 2 * ROW;
		pen.down(60, y);
		for (let i = 1; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE DRAWN AFTER A DROPPED REQUEST SAVED OFF WHERE THE PEN DREW IT by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("one editor, its request to put the text back taken before any measure read: a stroke drawn after that is saved where the pen drew it", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane({ noReads: true });
		const pen = penOn(e);
		await firstStroke(e);
		const text = e.topText();
		e.writeLands(firstId());
		await beforePaint();
		expectTextHeld(e, text);
		vi.advanceTimersByTime(100);
		const y = e.shownTop("s1") + 2 * ROW;
		pen.down(60, y);
		for (let i = 1; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		const off = savedOffLine(e, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE DRAWN AFTER THE TEXT WAS PUT BACK WITH NO MEASURE READ SAVED OFF WHERE THE PEN DREW IT by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("the claim made inside an editor's update that lasts 5 ms more, the write reaching the editor 3003 ms after the claim: the stroke under the pen through it stays two rows under the first stroke, as drawn", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const e = pane();
		const pen = penOn(e);
		e.screen.updateState = 2;
		atClaim = () => { vi.advanceTimersByTime(5); e.screen.updateState = 0; };
		await firstStroke(e);
		await beforePaint();
		expect(reload.claimAnchorHeldForTest(e.overlay), "precondition: the editor waits for the write").toBe(true);
		vi.advanceTimersByTime(2998);
		const y = e.shownTop("s1") + 2 * ROW;
		await drawThrough(pen, y, () => e.writeLands(firstId()));
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		const last = saves[saves.length - 1]!;
		const apart = (last.get(live.id)! - last.get("s1")!) * e.fontZoom - 2 * ROW;
		expect(Math.abs(apart), `WRITE PAST THE KEEP TIME MOVED ONE STROKE AND NOT THE OTHER: ${Math.round(apart * 100) / 100} px apart`).toBeLessThan(1);
	});
});

describe("an editor whose request to put its text back is dropped: only the stroke under its pen at the write takes the note's move", () => {
	it("two editors, the first has put its text back; the second's request is dropped and the pen goes down in the second after its write and before its measure: the stroke is saved where the pen drew it, and the lift paints it on the pen's path", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW, noMeasure: true });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1");
		a.writeLands(firstId());
		await beforePaint();
		const before = b.screen.scrollTop;
		const y = b.shownTop("s1") + 2 * ROW;
		b.writeLands(firstId());
		pen.down(60, y);
		for (let i = 1; i <= 3; i++) pen.move(60 + i * 10, y, i * 8);
		await beforePaint();
		expect(b.screen.scrollTop, "precondition: the second editor did not put its text back").toBe(before);
		for (let i = 4; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		const paintCam = pen.paintCams.at(-1), liftY = inStore(live.id).points[0]!.y;
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		expect(paintCam, "precondition: the lift painted the stroke").toBeDefined();
		const painted = worldToScreen(paintCam!, 0, liftY).y + BOX;
		expect.soft(Math.abs(painted - y), `LIFT AFTER A DROPPED REQUEST PAINTED OFF THE PEN'S PATH by ${Math.round((painted - y) * 100) / 100} px`).toBeLessThan(1);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE PUT DOWN BEFORE THE MEASURE OF A DROPPED REQUEST SAVED OFF WHERE THE PEN DREW IT by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});

	it("two editors, the pen down in the second before the write reaches it, its request dropped, and the write reaching the first after that: the stroke is saved on its line", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const a = pane();
		const b = pane({ scroll: SCROLL + 5 * ROW, noMeasure: true });
		const pen = penOn(b);
		await firstStroke(a);
		const ia = a.shownTop("s1");
		const y = b.shownTop("s1") + 2 * ROW;
		pen.down(60, y);
		for (let i = 1; i <= 2; i++) pen.move(60 + i * 10, y, i * 8);
		const before = b.screen.scrollTop;
		b.writeLands(firstId());
		await beforePaint();
		expect(b.screen.scrollTop, "precondition: the second editor did not put its text back").toBe(before);
		for (let i = 3; i <= 4; i++) pen.move(60 + i * 10, y, i * 8);
		a.writeLands(firstId());
		await beforePaint();
		for (let i = 5; i <= 6; i++) pen.move(60 + i * 10, y, i * 8);
		pen.up();
		const live = liveStroke();
		land();
		await vi.advanceTimersByTimeAsync(10_000);
		expectInkHeld(a, "s1", ia);
		const off = savedOffLine(b, live.id, LINE + 2 + 3);
		expect(Math.abs(off), `STROKE DOWN THROUGH A WRITE WHOSE REQUEST WAS DROPPED SAVED OFF ITS LINE by ${Math.round(off * 100) / 100} px`).toBeLessThan(1);
	});
});
