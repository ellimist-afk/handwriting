/**
 * One editor pane, canvas off, narrowed and widened (or a font size change and back): free ink corrected on line 5 should
 * still sit on line 5's words once the pane is back at its first width, with or without a save and reload between.
 * Rig: the one-pane rig of LineAnchorPeerHold.test.ts (fake view, one store list), copied here unchanged in what it does.
 */
import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { BlockType, type ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import type { InlineInkHost } from "./InlineInkStore";
import { unsavedChanges } from "./InlineInkStoreCommit";
import { emptyPage, serializePage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { SelectionModel } from "../objects/SelectionModel";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";

declare const process: { env: Record<string, string | undefined> };

const CW = 14, LH = 40, FH = 26, COLS = 30, NARROW = 20, WRAP = 15;
const DOC = ["a first line at the top", "the quick brown fox jumps", "a second plain line", "third line here", "fifth line down here", "a sixth line", "the seventh line"];
const WORDS = DOC[4]!;
/** DOC with line 5's words on line 4 too. */
const TWIN = [...DOC.slice(0, 3), WORDS, ...DOC.slice(4)];
const LEVER = process.env.HW_ONE_PANE_LEVER ?? "none";

/** The rows of one line wrapped at `cols`: [start, end) offsets, a row's trailing spaces kept on it. */
function rowsOf(text: string, cols: number): { start: number; end: number }[] {
	const rows: { start: number; end: number }[] = [];
	let start = 0;
	for (const m of text.matchAll(/\S+\s*/g)) {
		const at = m.index!, len = m[0].trimEnd().length;
		if (at > start && at - start + len > cols) {
			rows.push({ start, end: at });
			start = at;
		}
	}
	rows.push({ start, end: text.length });
	return rows;
}

/** A stroke through the given points, its box computed. */
function strokeOf(id: string, pts: [number, number][]): InkStroke {
	const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

/** World x of column `c`. */
const X = (c: number) => c * CW;

/** The store's record for `path`, emptied and given `strokes`. */
function freshNote(path: string, strokes: InkStroke[]): void {
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.attachments = undefined as unknown as typeof rec.attachments;
	rec.strokes = strokes;
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
}

type Pane = ReturnType<typeof pane>;

/** One pane on `path`: its own document copy, anchors, follow and measure queue; the store shared. */
function pane(path: string, lines: readonly string[], focused = true) {
	const state = { doc: Text.of([...lines]) };
	let cols = COLS;
	const rowsAt = (n: number) => rowsOf(state.doc.line(n).text, cols);
	const heightOf = (n: number) => rowsAt(n).length * LH;
	const topOf = (n: number) => {
		let top = 0;
		for (let i = 1; i < n; i++) top += heightOf(i);
		return top;
	};
	const blockOf = (n: number) => {
		const line = state.doc.line(n), top = topOf(n);
		return { from: line.from, to: line.to, top, bottom: top + heightOf(n), height: heightOf(n), type: BlockType.Text };
	};
	const layout = (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: (n) => topOf(n), pxPerWorld: 1 });
	const anchors = new LineAnchors(layout, () => focused);
	anchors.setSignature({ width: cols * CW, fontPx: 26, charWidth: CW });
	anchors.drawn(1, state.doc.lines);
	anchors.drawn(1, state.doc.lines, true, true);
	const selection = new SelectionModel();
	const noop = () => {};
	const queue: { key?: unknown; read: () => unknown; write: (m: unknown) => void }[] = [];
	const view = {
		scaleY: 1,
		defaultLineHeight: LH,
		state,
		get viewport() { return { from: 0, to: state.doc.length }; },
		lineBlockAt: (pos: number) => blockOf(state.doc.lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			for (let n = 1; n <= state.doc.lines; n++) if (h < blockOf(n).bottom || n === state.doc.lines) return blockOf(n);
			return blockOf(1);
		},
		coordsAtPos: (pos: number, side: -1 | 1 = 1) => {
			const line = state.doc.lineAt(pos), o = pos - line.from, rows = rowsAt(line.number);
			let r = 0;
			if (side < 0) while (r < rows.length - 1 && o > rows[r]!.end) r++;
			else while (r < rows.length - 1 && o >= rows[r + 1]!.start) r++;
			const left = (o - rows[r]!.start) * CW, top = topOf(line.number) + r * LH + (LH - FH) / 2;
			return { left, right: left, top, bottom: top + FH };
		},
		requestMeasure: (req: (typeof queue)[number]) => { if (!queue.some((q) => q.key === req.key)) queue.push(req); },
		dispatch: noop,
		hasFocus: focused,
		focus: noop,
		dom: { isConnected: true, ownerDocument: { defaultView: { requestAnimationFrame: () => 1, cancelAnimationFrame: noop } } },
	};
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	Object.assign(overlay, {
		lineAnchorState: anchors,
		view,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }) },
		inkInputPanX: () => 0,
		inkInputPanY: () => 0,
		pinchScaleNow: 1,
		pinchRefScale: null,
		pinchPreview: false,
		cssScale: 1,
		scale: 1,
		fontZoom: 1,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		filePath: () => path,
		strokesHere: () => anchors.strokesFor(path, inlineInk.strokes(path)),
		endLiveGestureForHistory: noop,
		scheduleRepaint: noop,
		repaintPath: noop,
		redrawSelectionUI: noop,
		lineAnchorsMoved: noop,
		followMoved: InkOverlayPlugin.prototype.followMoved,
		armLineAnchorPass: noop,
		currentIndexes: () => [],
		frontierCache: { invalidate: noop },
		spaceSnapshot: null,
		selection,
		lineAnchorPassTimer: 0,
		lineDrawnAt: 0,
		frame: { end: noop, begin: noop, locked: false },
		damage: { addRect: noop },
		refreshStrip: noop,
	});
	Object.assign(overlay, { lineWindowMeasure: { key: {}, read: () => null, write: () => overlay.lineWindowMeasured() } });
	/** One measure cycle: every read made before any write. */
	const cycle = () => {
		const now = queue.splice(0), reads = now.map((q) => q.read());
		now.forEach((q, i) => q.write(reads[i]));
	};
	/** The editor's update for one change: the anchors hear it, then the follow; the changed lines are drawn. */
	const hear = (changes: ChangeSet) => {
		const startState = { doc: state.doc };
		state.doc = changes.apply(state.doc);
		const u = { changes, startState, state: { doc: state.doc }, docChanged: true } as unknown as ViewUpdate;
		const src = inlineInk.strokes(path);
		if (anchors.tracks(path, src)) {
			anchors.docChanged(path, src, startState.doc, changes, state.doc);
			if (anchors.windowOpen) view.requestMeasure(overlay.lineWindowMeasure);
		}
		overlay.followDocChanged(path, u);
		overlay.requestFollowMeasure();
		const changed = anchors.changedLines, first = Math.max(1, changed.from), last = Math.min(state.doc.lines, changed.to);
		if (first <= last) anchors.drawn(first, last, false);
	};
	/** The measure loop's update: every line read and marked. */
	const settle = () => anchors.drawn(1, state.doc.lines, true, true);
	/** The editor quiet: every line drawn and measured, then the old-ink pass. */
	const quiet = () => {
		anchors.drawn(1, state.doc.lines);
		anchors.drawn(1, state.doc.lines, true, true);
		return anchors.anchorMeasured(path, inlineInk.strokes(path));
	};
	/** The words wrap at `n` columns and the content's resize observer reads the groups. */
	const widen = (n: number) => {
		cols = n;
		overlay.followMeasureNow();
	};
	/** The pane resized to `n` columns: a new width read as a new signature. */
	const resize = (n: number, fontPx = 26) => {
		widen(n);
		anchors.setSignature({ width: n * CW, fontPx, charWidth: CW });
		anchors.layoutChanged(path, inlineInk.strokes(path), "signature");
	};
	/** The follow takes the store's list and reads the groups in view: a pane that has just opened the note. */
	const open = () => {
		anchors.tracks(path, inlineInk.strokes(path));
		anchors.follow.setList(inlineInk.attachments(path));
		overlay.requestFollowMeasure();
		cycle();
		settle();
	};
	/** The pane closed (the overlay unmounts). */
	const close = () => anchors.detached();
	const text = () => state.doc.toString();
	return { anchors, overlay, hear, cycle, settle, quiet, widen, resize, open, close, text };
}

/** The fields of a stroke's anchor a cell compares. */
const anchorOf = (s: InkStroke) => s.lineAnchor ? { line: s.lineAnchor.line, top: s.lineAnchor.top, width: s.lineAnchor.width, fontPx: s.lineAnchor.fontPx } : null;

/** The row top of the line holding `words` in the pane (its last such line when `last`), and where the stroke shows (first point y plus dy). */
function whereIs(p: Pane, path: string, words = WORDS, last = false) {
	const s = inlineInk.strokes(path).find((x) => x.id === "f5")!;
	const lines = p.text().split("\n"), n = (last ? lines.lastIndexOf(words) : lines.indexOf(words)) + 1;
	const layout = (p.anchors as unknown as { layout: () => LineLayout }).layout();
	const top = layout.lineTop(n), bottom = n < layout.lines ? layout.lineTop(n + 1) : top + LH, dy = p.anchors.dyOf(s), y = s.points[0]!.y + dy;
	return { n, top, dy, y, on: y >= top && y < bottom, anchor: anchorOf(s) };
}

/** Up to `n` old-ink passes in the pane. */
const passes = (p: Pane, n = 4) => {
	for (let i = 0; i < n; i++) p.quiet();
};

/** Free ink anchored at 420 while the lines above were taller, so it shows on line 5's words at -2 LH. */
function corrected(path: string, lines: readonly string[] = DOC, last = false) {
	freshNote(path, [strokeOf("f5", [[X(2), 6 * LH + 12], [X(9), 6 * LH + 24]])]);
	const list = () => inlineInk.strokes(path);
	const s = list().find((x) => x.id === "f5")!;
	const p1 = pane(path, lines, true);
	p1.widen(NARROW);
	p1.anchors.layoutChanged(path, list(), "transaction");
	for (let i = 0; i < 4 && !s.lineAnchor; i++) p1.quiet();
	p1.widen(COLS);
	p1.anchors.layoutChanged(path, list(), "transaction");
	p1.quiet();
	const before = whereIs(p1, path, WORDS, last);
	expect(before.anchor, "premise: anchored on line 5 at its own width").toEqual({ line: 5, top: 6 * LH, width: COLS * CW, fontPx: 26 });
	expect(before.dy, `premise: a correction of -2 LH ${JSON.stringify(before)}`).toBe(-2 * LH);
	expect(before.on, `premise: on its words ${JSON.stringify(before)}`).toBe(true);
	return { s, p1 };
}

const log = (what: string, o: Record<string, unknown>) =>
	console.log(`[one-pane ${LEVER}] ${what}: ${Object.entries(o).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(" ")}`);

/** Where base (1c08a6a9, no kept anchors) shows the ink and which anchor it holds, recorded from its run. */
const BASE = {
	narrow: { n: 5, top: 240, dy: 0, y: 252, on: true, anchor: { line: 5, top: 240, width: 280, fontPx: 26 } },
	big: { n: 5, top: 160, dy: 0, y: 252, on: false, anchor: { line: 7, top: 240, width: 420, fontPx: 30 } },
	wrap: { n: 5, top: 280, dy: 0, y: 252, on: false, anchor: { line: 4, top: 240, width: 210, fontPx: 26 } },
	edited: { n: 6, top: 280, dy: 0, y: 252, on: false, anchor: { line: 6, top: 280, width: 280, fontPx: 26 } },
	editBack: { n: 6, top: 200, dy: 0, y: 252, on: false, anchor: { line: 7, top: 240, width: 420, fontPx: 26 } },
};

/** Back at 420 the ink is on line 5's words with its correction. */
function backOnWords(back: ReturnType<typeof whereIs>, what: string) {
	expect(back.on, `${what}: back at 420 the ink sits on line 5's words ${JSON.stringify(back)}`).toBe(true);
	expect(back.dy, `${what}: the correction is -2 LH again ${JSON.stringify(back)}`).toBe(-2 * LH);
}

describe("one pane, canvas off: ink corrected on line 5 is on its words again at its first width", () => {
	it("narrowed to 280, a pass, back to 420", () => {
		const path = "one-pane-trip.md";
		const { p1 } = corrected(path);
		p1.resize(NARROW);
		passes(p1);
		const narrow = whereIs(p1, path);
		p1.resize(COLS);
		passes(p1);
		const back = whereIs(p1, path);
		log("trip", { narrow, back });
		expect(narrow, "at 280 the pane shows what base shows").toEqual(BASE.narrow);
		backOnWords(back, "trip");
	});

	it("two trips: the second visit to 280 shows what the first showed, and back at 420 it is on its words again", () => {
		const path = "one-pane-two-trips.md";
		const { p1 } = corrected(path);
		const seen: ReturnType<typeof whereIs>[] = [];
		for (const cols of [NARROW, COLS, NARROW, COLS]) {
			p1.resize(cols);
			passes(p1);
			seen.push(whereIs(p1, path));
		}
		log("two trips", { seen });
		expect(seen[0], "first visit to 280: base").toEqual(BASE.narrow);
		expect(seen[2], "second visit to 280: as the first").toEqual(BASE.narrow);
		backOnWords(seen[1]!, "first return");
		backOnWords(seen[3]!, "second return");
	});

	it("the slow walk: 420, 378, 336, 280, a pass at each, back to 420", () => {
		const path = "one-pane-slow-walk.md";
		const { p1 } = corrected(path);
		for (const cols of [27, 24, NARROW]) {
			p1.resize(cols);
			passes(p1);
		}
		p1.resize(COLS);
		const first = whereIs(p1, path);
		passes(p1);
		const back = whereIs(p1, path);
		log("slow walk", { first, back });
		backOnWords(first, "slow walk, first read back");
		backOnWords(back, "slow walk, after the passes");
	});

	it("back at 420: on its words at the first read, one lines-above read for the crossing", () => {
		const path = "one-pane-first-read.md";
		const { p1 } = corrected(path);
		p1.resize(NARROW);
		passes(p1);
		const proto = LineAnchors.prototype as unknown as { above: (...a: unknown[]) => number };
		const above = proto.above;
		let reads = 0;
		proto.above = function (this: unknown, ...a: unknown[]) {
			reads++;
			return above.apply(this, a);
		};
		try {
			p1.resize(COLS);
			const first = whereIs(p1, path);
			passes(p1);
			const back = whereIs(p1, path);
			log("first read", { first, back, reads });
			backOnWords(first, "first read back");
			backOnWords(back, "after the passes");
			expect(reads, "one lines-above read for the crossing").toBe(1);
		} finally {
			proto.above = above;
		}
	});

	it("saved narrow at 280, reloaded at 420", () => {
		const path = "one-pane-save-reload.md";
		const { p1 } = corrected(path);
		p1.resize(NARROW);
		passes(p1);
		const narrow = whereIs(p1, path);
		const saved = JSON.parse(JSON.stringify(inlineInk.strokes(path))) as InkStroke[];
		p1.close();
		freshNote(path, saved);
		const p2 = pane(path, DOC, true);
		p2.open();
		passes(p2);
		const back = whereIs(p2, path);
		log("save narrow, reload wide", { narrow, saved: anchorOf(saved[0]!), back });
		backOnWords(back, "save narrow, reload wide");
	});

	it("a font size change to 30 and back to 26 at 420", () => {
		const path = "one-pane-font.md";
		const { p1 } = corrected(path);
		p1.resize(COLS, 30);
		passes(p1);
		const big = whereIs(p1, path);
		p1.resize(COLS, 26);
		passes(p1);
		const back = whereIs(p1, path);
		log("font and back", { big, back });
		expect(big, "at 30 px the pane shows what base shows").toEqual(BASE.big);
		backOnWords(back, "font and back");
	});

	it("canvas on, the window narrowed and widened with the column held: nothing changes (control)", () => {
		const path = "one-pane-canvas-on.md";
		const { s, p1 } = corrected(path);
		const held = s.lineAnchor;
		p1.resize(COLS);
		passes(p1);
		p1.resize(COLS);
		passes(p1);
		const back = whereIs(p1, path);
		log("canvas on control", { back });
		expect(s.lineAnchor, "the anchor is the same one").toBe(held);
		backOnWords(back, "canvas on control");
	});
});

describe("records: one pane, canvas off", () => {
	it("narrowed to 210, where line 5 wraps to two rows and the ink's page place falls on line 4, then back to 420 (record)", () => {
		const path = "one-pane-wrap.md";
		const { p1 } = corrected(path);
		p1.resize(WRAP);
		passes(p1);
		const narrow = whereIs(p1, path);
		p1.resize(COLS);
		passes(p1);
		const back = whereIs(p1, path);
		log("wrap moves line 5", { narrow, back });
		expect(narrow, "at 210 the pane shows what base shows").toEqual(BASE.wrap);
		backOnWords(back, "wrap and back");
	});

	it("narrowed to 280, a line added above made narrow, then back to 420 (record)", () => {
		const path = "one-pane-edit-narrow.md";
		const { p1 } = corrected(path);
		p1.resize(NARROW);
		passes(p1);
		const narrow = whereIs(p1, path);
		p1.hear(ChangeSet.of([{ from: DOC[0]!.length + 1, to: DOC[0]!.length + 1, insert: "\n" }], p1.text().length));
		p1.cycle();
		p1.settle();
		passes(p1);
		const edited = whereIs(p1, path);
		p1.resize(COLS);
		passes(p1);
		const back = whereIs(p1, path);
		log("edit above narrow", { narrow, edited, back });
		expect({ narrow, edited, back }, "an edit above made narrow: every step as base").toEqual({ narrow: BASE.narrow, edited: BASE.edited, back: BASE.editBack });
		expect(inlineInk.strokes(path)[0]!.lineAnchor?.kept?.some((e) => e.width === COLS * CW) ?? false, "the refused 420 anchor is not kept").toBe(false);
	});

	it("narrowed to 280, a line that wraps only there typed above before the pass, then back to 420 (record)", () => {
		const path = "one-pane-typed-first.md";
		const { p1 } = corrected(path);
		p1.resize(NARROW);
		const typed = "\na new line typed in here";
		p1.hear(ChangeSet.of([{ from: DOC[0]!.length, to: DOC[0]!.length, insert: typed }], p1.text().length));
		p1.cycle();
		p1.settle();
		passes(p1);
		const edited = whereIs(p1, path);
		const kept = inlineInk.strokes(path)[0]!.lineAnchor?.kept?.map((e) => ({ line: e.line, top: e.top, width: e.width })) ?? null;
		p1.resize(COLS);
		passes(p1);
		const back = whereIs(p1, path);
		log("typed above before the pass", { edited, kept, back });
		// The typed line is one row at 420, so line 5's words moved down one row: on them the correction is -LH. Refused, the
		// pane shows what base shows. Never a third place.
		if (back.on) expect(back.dy, `on its words, the correction is -LH ${JSON.stringify(back)}`).toBe(-LH);
		else expect(back, "off its words: what base shows").toEqual(BASE.editBack);
	});
});

/** Narrowed to 280 and a pass, then an empty line added above line 2 while narrow and the passes: where the ink is at each. */
function editAboveNarrow(p1: Pane, path: string, last = false) {
	p1.resize(NARROW);
	passes(p1);
	const narrow = whereIs(p1, path, WORDS, last);
	p1.hear(ChangeSet.of([{ from: DOC[0]!.length + 1, to: DOC[0]!.length + 1, insert: "\n" }], p1.text().length));
	p1.cycle();
	p1.settle();
	passes(p1);
	return { narrow, edited: whereIs(p1, path, WORDS, last) };
}

describe("a kept 420 anchor refused after an edit above made narrow: one pane, canvas off", () => {
	it("line 5's words also on line 4: narrowed to 280, a line added above made narrow, back to 420: every step as base", () => {
		const path = "one-pane-twin-line.md";
		const { p1 } = corrected(path, TWIN, true);
		const { narrow, edited } = editAboveNarrow(p1, path, true);
		p1.resize(COLS);
		passes(p1);
		const back = whereIs(p1, path, WORDS, true);
		log("twin line, edit above narrow", { narrow, edited, back });
		expect({ narrow, edited, back }, "an edit above made narrow, the words repeated above: every step as base").toEqual({ narrow: BASE.narrow, edited: BASE.edited, back: BASE.editBack });
	});

	it("narrowed to 280, a line added above made narrow, back to 420: before the next pass the stroke holds its 280 anchor, no 420 entry, nothing restored", () => {
		const path = "one-pane-edit-narrow-held.md";
		const { s, p1 } = corrected(path);
		const { edited } = editAboveNarrow(p1, path);
		const at420 = (x: InkStroke) => x.lineAnchor?.kept?.some((e) => e.width === COLS * CW && e.fontPx === 26) ?? false;
		const keptBefore = at420(s);
		const proto = LineAnchors.prototype as unknown as { stamp: (x: InkStroke) => void };
		const stamp = proto.stamp;
		let stamped = 0;
		proto.stamp = function (this: unknown, x: InkStroke) {
			if (x === s) stamped++;
			return stamp.call(this, x);
		};
		let back: ReturnType<typeof whereIs> | undefined;
		try {
			p1.resize(COLS);
			back = whereIs(p1, path);
		} finally {
			proto.stamp = stamp;
		}
		const held = { anchor: anchorOf(s), kept420: at420(s), stamped };
		log("edit above narrow, back before the pass", { edited, keptBefore, back, held });
		expect(edited, "premise: at 280 after the edit, as base").toEqual(BASE.edited);
		expect(keptBefore, "premise: the 420 anchor is kept at 280").toBe(true);
		expect(held, "back at 420 before the next pass: the 280 anchor, no 420 entry, no stamp").toEqual({ anchor: BASE.edited.anchor, kept420: false, stamped: 0 });
	});
});

/** Offset of the end of line 5 in DOC. */
const END5 = DOC.slice(0, 5).join("\n").length;

describe("a letter typed on the ink's own line made narrow, then back to 420 before any measure: one pane, canvas off", () => {
	it("the resize back to 420 reads the stroke without throwing, and no 420 entry is left", () => {
		const path = "one-pane-own-line-edit.md";
		const { s, p1 } = corrected(path);
		p1.resize(NARROW);
		passes(p1);
		const at420 = (x: InkStroke) => x.lineAnchor?.kept?.some((e) => e.width === COLS * CW) ?? false;
		const keptBefore = at420(s);
		p1.hear(ChangeSet.of([{ from: END5, to: END5, insert: " x" }], p1.text().length));
		const pending = p1.anchors.pendingShifts;
		let err: string | null = null;
		try {
			p1.resize(COLS);
		} catch (e) {
			err = String((e as Error).stack ?? e).split("\n").slice(0, 4).join(" | ");
		}
		log("own-line edit narrow, back before a measure", { keptBefore, pending, err, anchor: anchorOf(s), kept: s.lineAnchor?.kept ?? null });
		expect(keptBefore, "premise: the 420 anchor is kept at 280").toBe(true);
		expect(pending, "premise: the edit is on the shift log, not read yet").toBeGreaterThan(0);
		expect({ err, kept420: at420(s) }, "back at 420: nothing thrown, the edit on its line took the 420 entry away").toEqual({ err: null, kept420: false });
	});
});

/** The empty line editAboveNarrow added above line 2, taken out again: the user's undo of it. */
function undoEditAbove(p1: Pane) {
	const at = DOC[0]!.length + 1;
	p1.hear(ChangeSet.of([{ from: at, to: at + 1 }], p1.text().length));
	p1.cycle();
	p1.settle();
	passes(p1);
}

/** Where base (1c08a6a9) shows the ink at each step of the cell below, recorded from its run. */
const BASE_UNDO = {
	refused: { n: 6, top: 200, dy: 0, y: 252, on: false },
	undone: { n: 5, top: 160, dy: 0, y: 252, on: false },
	narrowAgain: { n: 5, top: 240, dy: 0, y: 252, on: true },
	back: { n: 5, top: 160, dy: 0, y: 252, on: false },
};

/** Where the ink shows, without the anchor that puts it there. */
const shown = ({ n, top, dy, y, on }: ReturnType<typeof whereIs>) => ({ n, top, dy, y, on });

describe("a kept 420 entry refused, then the edit undone: one pane, canvas off (record)", () => {
	it("narrowed to 280, a line added above made narrow, back to 420 (the entry refused), the line taken out again, then 280 and back to 420: shown as base at every step", () => {
		const path = "one-pane-refused-undo.md";
		const { s, p1 } = corrected(path);
		const at420 = (x: InkStroke) => x.lineAnchor?.kept?.some((e) => e.width === COLS * CW && e.fontPx === 26) ?? false;
		const { edited } = editAboveNarrow(p1, path);
		const keptBefore = at420(s);
		p1.resize(COLS);
		passes(p1);
		const refused = { ...whereIs(p1, path), kept420: at420(s) };
		undoEditAbove(p1);
		const undone = { ...whereIs(p1, path), kept420: at420(s), sameText: p1.text() === DOC.join("\n") };
		p1.resize(NARROW);
		passes(p1);
		const narrowAgain = whereIs(p1, path);
		p1.resize(COLS);
		passes(p1);
		const back = whereIs(p1, path);
		log("refused, undone, trip", { edited, keptBefore, refused, undone, narrowAgain, back });
		expect(undone.sameText, "premise: the undo gives the first text back").toBe(true);
		expect({ refused: shown(refused), undone: shown(undone), narrowAgain: shown(narrowAgain), back: shown(back) }, "the ink shows where base shows it at every step").toEqual(BASE_UNDO);
		expect({ keptBefore, refused420: refused.kept420, undone420: undone.kept420 }, "premise: the 420 entry kept at 280, gone once refused, not back after the undo").toEqual({ keptBefore: true, refused420: false, undone420: false });
	});
});

describe("two panes at two widths: the anchor at the second pane's width, an entry kept at the first's", () => {
	it("corrected at 420, narrowed to 280 (the 420 entry kept), a second pane opened at 280, the first back to 420: the first pane's reads leave the 280 anchor and its 420 entry", () => {
		const path = "two-pane-kept-entry.md";
		const { s, p1 } = corrected(path);
		const at420 = (x: InkStroke) => x.lineAnchor?.kept?.some((e) => e.width === COLS * CW && e.fontPx === 26) ?? false;
		p1.resize(NARROW);
		passes(p1);
		const live = s.lineAnchor;
		const narrow = { ...whereIs(p1, path), kept420: at420(s) };
		const p2 = pane(path, DOC, false);
		p2.resize(NARROW);
		passes(p2);
		const second = { ...whereIs(p2, path), kept420: at420(s), same: s.lineAnchor === live };
		const listed = (p1.anchors as unknown as { peers: unknown[] | null }).peers?.length ?? 0;
		p1.resize(COLS);
		passes(p1);
		const first = { ...whereIs(p1, path), kept420: at420(s), same: s.lineAnchor === live };
		passes(p2);
		const secondAfter = { ...whereIs(p2, path), same: s.lineAnchor === live };
		log("two panes, the first back to 420", { narrow, second, listed, first, secondAfter });
		expect({ anchor: narrow.anchor, kept420: narrow.kept420 }, "premise: at 280 a 280 anchor that keeps its 420 entry").toEqual({ anchor: BASE.narrow.anchor, kept420: true });
		expect({ shown: shown(second), kept420: second.kept420, same: second.same, listed }, "premise: the second pane open at 280 on the note's list, the anchor and its 420 entry left").toEqual({ shown: shown(BASE.narrow), kept420: true, same: true, listed: 2 });
		expect({ anchor: first.anchor, kept420: first.kept420, same: first.same }, "the first pane back at 420 with the second open at 280: its reads leave the 280 anchor and its 420 entry").toEqual({ anchor: BASE.narrow.anchor, kept420: true, same: true });
		expect({ shown: shown(secondAfter), same: secondAfter.same }, "the second pane at 280 shows the ink where it did, on the same anchor").toEqual({ shown: shown(second), same: true });
	});
});

/** Where base (1c08a6a9) shows the ink at each step of the cell below, recorded from its run. */
const BASE_MERGE = {
	refused: { n: 6, top: 200, dy: 0, y: 252, on: false },
	read: { n: 6, top: 200, dy: 0, y: 252, on: false },
	narrowAgain: { n: 6, top: 280, dy: 0, y: 252, on: false },
	back: { n: 6, top: 200, dy: 0, y: 252, on: false },
};

/** A piece the other side's eraser cut from f5 as the file last held it: two points on its one segment, its time, tool, colour and width. */
function pieceOfF5(id: string, t0: number, t1: number): InkStroke {
	const a = { x: X(2), y: 6 * LH + 12 }, b = { x: X(9), y: 6 * LH + 24 };
	const at = (t: number): [number, number] => [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
	return strokeOf(id, [at(t0), at(t1)]);
}

describe("a version kept by a recolour shares the live anchor, the refusal prunes it, then a read of the note's file with its merge: one pane, canvas off (record)", () => {
	it("narrowed to 280, a line added above made narrow, the ink recoloured, back to 420 (the entry refused), the file read holding the other side's two pieces of it, then 280 and back to 420", async () => {
		const path = "one-pane-merge-read.md";
		const { s, p1 } = corrected(path);
		const at420 = (x: InkStroke | null | undefined) => x?.lineAnchor?.kept?.some((e) => e.width === COLS * CW && e.fontPx === 26) ?? false;
		const { edited } = editAboveNarrow(p1, path);
		const rec = inlineInk.record(path);
		const version = () => unsavedChanges(rec)?.get("f5") ?? null;
		inlineInk.recolourStrokes(path, ["f5"], ["#c22"]);
		const kept = { shared: version()?.lineAnchor === s.lineAnchor, version420: at420(version()), live420: at420(s), color: version()?.color ?? null };
		p1.resize(COLS);
		passes(p1);
		const refused = { ...whereIs(p1, path), shared: version()?.lineAnchor === s.lineAnchor, version420: at420(version()), live420: at420(s) };
		const fake = new FakeAdapter();
		const store = new PageStore({ vault: { adapter: fake } } as never);
		const page = emptyPage(rec.pageId!);
		page.surface = "inline";
		page.strokes = [pieceOfF5("f5-a", 0, 0.3), pieceOfF5("f5-b", 0.6, 1)];
		fake.files.set(`.handwriting/${rec.pageId}.json`, serializePage(page));
		const host: InlineInkHost = {
			readPageId: () => rec.pageId,
			claimId: async () => ({ pageId: rec.pageId! }),
			loadSidecar: (id) => store.load(id),
			scheduleSidecar: () => undefined,
			sidecarLanded: () => false,
			notify: () => undefined,
		} as InlineInkHost;
		const hosted = inlineInk as unknown as { host: InlineInkHost | null; adoptSidecar(rec: object, id: string): Promise<boolean> };
		const hostBefore = hosted.host;
		let adopted: boolean | string;
		try {
			inlineInk.attachHost(host);
			adopted = await hosted.adoptSidecar(rec, rec.pageId!);
		} catch (e) {
			adopted = String((e as Error).stack ?? e).split("\n").slice(0, 3).join(" | ");
		} finally {
			hosted.host = hostBefore;
		}
		passes(p1);
		const after = inlineInk.strokes(path);
		const read = { ...whereIs(p1, path), adopted, ids: after.map((x) => x.id), same: after.find((x) => x.id === "f5") === s, color: s.color, shared: version()?.lineAnchor === s.lineAnchor, version420: at420(version()), live420: at420(s) };
		p1.resize(NARROW);
		passes(p1);
		const narrowAgain = whereIs(p1, path);
		p1.resize(COLS);
		passes(p1);
		const back = { ...whereIs(p1, path), live420: at420(s) };
		log("recolour, refused, merge read, trip", { edited, kept, refused, read, narrowAgain, back });
		expect({ adopted: read.adopted, ids: read.ids, same: read.same, color: read.color }, "premise: the read adopts the file, and this note's recoloured stroke stands once in place of the other side's pieces").toEqual({ adopted: true, ids: ["f5"], same: true, color: "#c22" });
		expect({ refused: shown(refused), read: shown(read), narrowAgain: shown(narrowAgain), back: shown(back) }, "the ink shows where base shows it at every step").toEqual(BASE_MERGE);
		expect({ shared: kept.shared, version420: kept.version420, color: kept.color }, "premise: the recolour keeps a version that shares the live anchor and holds the 420 entry at 280, its colour as it stood").toEqual({ shared: true, version420: true, color: "#111" });
	});
});
