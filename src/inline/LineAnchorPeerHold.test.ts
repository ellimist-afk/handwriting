/**
 * Two editor panes on one note at different widths: the old-ink pass of one pane leaves an anchor alone while another open
 * pane's signature holds it, so the ink stays on the words the other pane shows it on. One pane alone behaves as before.
 * Rig: the two-pane rig of LineAnchorRetakeById.test.ts (fake view, one store list). HW_PEER_HOLD_RECORD=<file> writes the
 * one-pane record instead of comparing with it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { ChangeSet, Text } from "@codemirror/state";
import { BlockType, type ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, lineKey, type LineLayout } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { computeBBox, translatedAnchor, type InkStroke, type LineAnchor } from "../ink/Stroke";
import { bumpInkListRevision } from "../ink/StrokeRev";
import { SelectionModel } from "../objects/SelectionModel";
import type { AttachmentRecord } from "./InkAttachments";
import type { FollowSnapshot } from "./AttachFollow";

declare const process: { env: Record<string, string | undefined> };

const CW = 14, LH = 40, FH = 26, COLS = 30, NARROW = 20, WIDE = 40, SCALED = 35, NARROW_SCALED = 23;
const LINES = ["a first line at the top", "the quick brown fox jumps", "a second plain line", "third line here", "fifth line down here"];
const DOC = [...LINES, "a sixth line", "the seventh line"];
const RECORD = "test/fixtures/peer-hold-one-pane-kept-anchors.json";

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

/** A loop around [x0, x1] x [y0, y1]. */
const loop = (id: string, x0: number, x1: number, y0: number, y1: number) =>
	strokeOf(id, [[x0, (y0 + y1) / 2], [(x0 + x1) / 2, y0], [x1, (y0 + y1) / 2], [(x0 + x1) / 2, y1], [x0 + 2, (y0 + y1) / 2]]);

/** World x of column `c`. */
const X = (c: number) => c * CW;
const FIRST = LINES[0]!.indexOf("first"), FOX = LINES[1]!.indexOf("fox");

/** Group members on "first" and "fox", free ink on lines 3 and 5. */
function noteInk(): InkStroke[] {
	return [
		loop("b1", X(FIRST) - 4, X(FIRST + 5) + 4, 4, 36),
		strokeOf("b2", [[X(FIRST), 31], [X(FIRST + 5), 33]]),
		loop("a1", X(FOX) - 4, X(FOX + 3) + 4, LH + 4, LH + 36),
		strokeOf("a2", [[X(FOX), LH + 31], [X(FOX + 3), LH + 33]]),
		strokeOf("f1", [[X(1), 2 * LH + 10], [X(6), 2 * LH + 22]]),
		strokeOf("f2", [[X(2), 4 * LH + 8], [X(9), 4 * LH + 24]]),
	];
}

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
	const retake = anchors.retakeMembers.bind(anchors);
	anchors.retakeMembers = (p: string, src: readonly InkStroke[], before: FollowSnapshot) => retake(p, src, before);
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
	const attach = async (ids: string[]) => {
		selection.selectExactly(ids);
		expect(overlay.attachSelected(), "Attach is offered").toBe(true);
		cycle();
		await Promise.resolve();
		cycle();
		const r = inlineInk.attachments(path).find((a) => (a as AttachmentRecord).strokeIds.includes(ids[0]!)) as AttachmentRecord | undefined;
		expect(r, "Attach made a record for the selection").toBeDefined();
		return r!;
	};
	const text = () => state.doc.toString();
	const offset = (id: string) => anchors.follow.groupOffset(id);
	return { anchors, overlay, hear, cycle, settle, quiet, widen, resize, open, close, attach, text, offset };
}

/** The row top of the line holding `words` in the pane, and where the stroke shows (first point y plus dy). */
function whereIs(p: Pane, path: string, id: string, words: string) {
	const s = inlineInk.strokes(path).find((x) => x.id === id)!;
	const lines = p.text().split("\n"), n = lines.indexOf(words) + 1;
	const layout = (p.anchors as unknown as { layout: () => LineLayout }).layout();
	const top = layout.lineTop(n), dy = p.anchors.dyOf(s), y = s.points[0]!.y + dy;
	return { n, top, dy, y, on: y >= top && y < top + LH, anchor: anchorOf(s) };
}

/** The fields of a stroke's anchor a cell compares. */
const anchorOf = (s: InkStroke) => s.lineAnchor ? { line: s.lineAnchor.line, top: s.lineAnchor.top, width: s.lineAnchor.width, fontPx: s.lineAnchor.fontPx } : null;

/** Up to `n` old-ink passes in the pane. */
const passes = (p: Pane, n = 4) => {
	for (let i = 0; i < n; i++) p.quiet();
};

/** The first pane reads its lines again and runs its pass. */
const reread = (p: Pane, path: string) => {
	p.anchors.layoutChanged(path, inlineInk.strokes(path), "transaction");
	p.quiet();
};

const WORDS = DOC[4]!;

/** Free ink anchored by the first pane at 420 while the lines above were taller, so it shows on line 5's words at -2 LH. */
function corrected(path: string) {
	freshNote(path, [strokeOf("f5", [[X(2), 6 * LH + 12], [X(9), 6 * LH + 24]])]);
	const list = () => inlineInk.strokes(path);
	const s = list().find((x) => x.id === "f5")!;
	const p1 = pane(path, DOC, true);
	p1.widen(NARROW);
	p1.anchors.layoutChanged(path, list(), "transaction");
	for (let i = 0; i < 4 && !s.lineAnchor; i++) p1.quiet();
	p1.widen(COLS);
	p1.anchors.layoutChanged(path, list(), "transaction");
	p1.quiet();
	const before = whereIs(p1, path, "f5", WORDS);
	expect(before.anchor, "premise: the first pane anchored it on line 5 at its own width").toEqual({ line: 5, top: 6 * LH, width: COLS * CW, fontPx: 26 });
	expect(before.dy, `premise: a correction of -2 LH ${JSON.stringify(before)}`).toBe(-2 * LH);
	expect(before.on, `premise: on its words ${JSON.stringify(before)}`).toBe(true);
	return { s, p1 };
}

/** The first pane still shows the ink on line 5's words at -2 LH, and the anchor is its own. */
function firstPaneKept(p1: Pane, path: string, what: string) {
	reread(p1, path);
	const after = whereIs(p1, path, "f5", WORDS);
	console.log(`[peer-hold] ${what}: after=${JSON.stringify(after)}`);
	expect(after.dy, `${what}: the first pane's correction unchanged ${JSON.stringify(after)}`).toBe(-2 * LH);
	expect(after.on, `${what}: the first pane shows the ink on its words ${JSON.stringify(after)}`).toBe(true);
	expect(after.anchor, `${what}: the anchor is the first pane's`).toEqual({ line: 5, top: 6 * LH, width: COLS * CW, fontPx: 26 });
}

// Free ink corrected in one pane, then a second pane opens at the same width or a narrower one.
describe("a second pane at another width leaves the first pane's correction", () => {
	for (const arm of ["control, second pane same width", "second pane narrower"] as const) {
		it(`two panes, ${arm}`, () => {
			const path = `peer-hold-two-panes-${arm.startsWith("control") ? "same" : "narrow"}.md`;
			freshNote(path, [strokeOf("f5", [[X(2), 6 * LH + 12], [X(9), 6 * LH + 24]])]);
			const list = () => inlineInk.strokes(path);
			const s = list().find((x) => x.id === "f5")!;
			const p1 = pane(path, DOC, true);
			p1.widen(NARROW);
			p1.anchors.layoutChanged(path, list(), "transaction");
			let passes1 = 0;
			while (passes1 < 4 && !s.lineAnchor) {
				p1.quiet();
				passes1++;
			}
			const taken = s.lineAnchor ? { line: s.lineAnchor.line, top: s.lineAnchor.top, width: s.lineAnchor.width } : null;
			p1.widen(COLS);
			p1.anchors.layoutChanged(path, list(), "transaction");
			p1.quiet();
			const before = whereIs(p1, path, "f5", WORDS);
			console.log(`[peer-hold] ${arm}: passes=${passes1} taken=${JSON.stringify(taken)} before=${JSON.stringify(before)}`);
			expect(taken, "premise: the first pane anchored it on line 5 at its own width").toEqual({ line: 5, top: 6 * LH, width: COLS * CW });
			expect(before.dy, `premise: a correction of -2 LH ${JSON.stringify(before)}`).toBe(-2 * LH);
			expect(before.on, `premise: on its words ${JSON.stringify(before)}`).toBe(true);
			const p2 = pane(path, DOC, false);
			if (!arm.startsWith("control")) {
				p2.widen(NARROW);
				p2.anchors.setSignature({ width: NARROW * CW, fontPx: 26, charWidth: CW });
				p2.anchors.layoutChanged(path, list(), "signature");
			}
			let passes2 = 0;
			for (; passes2 < 4; passes2++) {
				p2.quiet();
				if (s.lineAnchor && s.lineAnchor.width !== COLS * CW) break;
			}
			const second = s.lineAnchor ? { line: s.lineAnchor.line, top: s.lineAnchor.top, width: s.lineAnchor.width } : null;
			p1.anchors.layoutChanged(path, list(), "transaction");
			p1.quiet();
			const after = whereIs(p1, path, "f5", WORDS);
			console.log(`[peer-hold] ${arm}: passes2=${passes2} second=${JSON.stringify(second)} after=${JSON.stringify(after)}`);
			expect(after.dy, `the first pane's correction unchanged: ${JSON.stringify(after)}`).toBe(-2 * LH);
			expect(after.on, `the first pane shows the ink on its words: ${JSON.stringify(after)}`).toBe(true);
		});
	}
});

describe("open, resize and close with two panes at different widths", () => {
	it("a second pane wider than the first leaves the first pane's correction", () => {
		const path = "peer-hold-wider.md";
		const { p1 } = corrected(path);
		const p2 = pane(path, DOC, false);
		p2.resize(WIDE);
		passes(p2);
		firstPaneKept(p1, path, "wider");
	});

	it("the second pane resized past one character leaves the first pane's correction", () => {
		const path = "peer-hold-resized.md";
		const { p1 } = corrected(path);
		const p2 = pane(path, DOC, false);
		passes(p2);
		p2.resize(COLS - 2);
		passes(p2);
		firstPaneKept(p1, path, "resized");
	});

	it("the second pane closed, the anchor the first pane saves is its own on line 5", () => {
		const path = "peer-hold-closed.md";
		const { s, p1 } = corrected(path);
		const p2 = pane(path, DOC, false);
		p2.resize(NARROW);
		passes(p2);
		p2.close();
		firstPaneKept(p1, path, "closed");
		expect(s.lineAnchor?.line, "the saved anchor names line 5").toBe(5);
	});

	for (const first of ["first pane", "second pane"] as const) {
		it(`a font size change, the ${first}'s pass first: it takes, the other pass replaces nothing`, () => {
			const path = `peer-hold-font-${first === "first pane" ? "a" : "b"}.md`;
			const { s, p1 } = corrected(path);
			const p2 = pane(path, DOC, false);
			p2.resize(NARROW);
			passes(p2);
			p1.resize(COLS, 30);
			p2.resize(NARROW, 30);
			const [a, b] = first === "first pane" ? [p1, p2] : [p2, p1];
			passes(a);
			const took = s.lineAnchor;
			const afterFirst = anchorOf(s);
			passes(b);
			console.log(`[peer-hold] font, ${first} first: afterFirst=${JSON.stringify(afterFirst)} afterSecond=${JSON.stringify(anchorOf(s))}`);
			expect(afterFirst?.fontPx, "the first pass took the anchor at the new size").toBe(30);
			expect(s.lineAnchor, "the second pass replaced nothing").toBe(took);
		});
	}
});

describe("records: other writers with two panes open", () => {
	it("a stroke drawn in the second pane at 280, the first pane open at 420: one take, no flip", () => {
		const path = "peer-hold-drawn.md";
		freshNote(path, []);
		const p1 = pane(path, DOC, false);
		const p2 = pane(path, DOC, true);
		p2.resize(NARROW);
		passes(p1);
		passes(p2);
		const s = strokeOf("d9", [[X(2), 4 * LH + 12], [X(9), 4 * LH + 24]]);
		(inlineInk.strokes(path) as InkStroke[]).push(s);
		bumpInkListRevision();
		p2.anchors.anchorNew(path, s);
		const drawn = s.lineAnchor, atDraw = anchorOf(s);
		passes(p1);
		const afterFirst = anchorOf(s);
		passes(p2);
		console.log(`[peer-hold] drawn: drawn=${JSON.stringify(atDraw)} afterFirstPane=${JSON.stringify(afterFirst)} afterSecondPane=${JSON.stringify(anchorOf(s))} dy1=${p1.anchors.dyOf(s)} dy2=${p2.anchors.dyOf(s)}`);
		expect(atDraw?.width, "premise: drawn at the second pane's width").toBe(NARROW * CW);
		expect(s.lineAnchor, "one take, no flip").toBe(drawn);
	});

	it("an edit in the writer pane at 420 with the second pane at 280: one take, no flip", () => {
		const path = "peer-hold-edit.md";
		const { s, p1 } = corrected(path);
		const p2 = pane(path, DOC, false);
		p2.resize(NARROW);
		passes(p2);
		const both = [p1, p2];
		const changes = ChangeSet.of([{ from: DOC[0]!.length + 1, to: DOC[0]!.length + 1, insert: "\n" }], p1.text().length);
		for (const x of both) x.hear(changes);
		for (const x of both) x.cycle();
		for (const x of both) x.settle();
		const afterEdit = anchorOf(s), held = s.lineAnchor;
		passes(p2);
		const afterSecond = anchorOf(s);
		reread(p1, path);
		console.log(`[peer-hold] edit: afterEdit=${JSON.stringify(afterEdit)} afterSecondPane=${JSON.stringify(afterSecond)} afterFirstPane=${JSON.stringify(anchorOf(s))} where1=${JSON.stringify(whereIs(p1, path, "f5", WORDS))}`);
		expect(afterSecond?.width, "the second pane's pass did not take it at its width").toBe(COLS * CW);
		expect(s.lineAnchor, "one take, no flip").toBe(held);
	});

	it("attached groups, a follow in the second pane at 280 (record)", async () => {
		const path = "peer-hold-attached.md";
		freshNote(path, noteInk());
		const p1 = pane(path, LINES, true);
		await p1.attach(["a1", "a2"]);
		passes(p1);
		const list = inlineInk.strokes(path), ids = ["a1", "a2", "f1", "f2"];
		const at = () => ids.map((id) => `${id}=${JSON.stringify(anchorOf(list.find((x) => x.id === id)!))}`).join(" ");
		const before = at();
		const p2 = pane(path, LINES, false);
		p2.open();
		p2.resize(NARROW);
		p2.cycle();
		p2.settle();
		passes(p2);
		const afterSecond = at();
		passes(p1);
		console.log(`[peer-hold] attached: before=${before} | afterSecondPane=${afterSecond} | afterFirstPane=${at()}`);
	});

	it("a lasso move in the second pane at 280, the first pane open at 420 (record)", () => {
		const path = "peer-hold-lasso.md";
		const { s, p1 } = corrected(path);
		const p2 = pane(path, DOC, true);
		p2.resize(NARROW);
		passes(p2);
		const points = s.points.map((q) => ({ ...q, y: q.y + LH }));
		Object.assign(s, { points, bbox: computeBBox(points, 2), lineAnchor: s.lineAnchor && translatedAnchor(s.lineAnchor, LH) });
		bumpInkListRevision();
		p2.anchors.retake(path, [s], undefined, inlineInk.strokes(path));
		const afterMove = anchorOf(s);
		passes(p1);
		const afterFirst = anchorOf(s);
		passes(p2);
		console.log(`[peer-hold] lasso: afterMove=${JSON.stringify(afterMove)} afterFirstPane=${JSON.stringify(afterFirst)} afterSecondPane=${JSON.stringify(anchorOf(s))} dy1=${p1.anchors.dyOf(s)} dy2=${p2.anchors.dyOf(s)}`);
	});
});

describe("one pane, and panes that hold nothing back", () => {
	it("one pane alone, open, resize, font, close and reopen: every anchor and correction is the record's", async () => {
		const path = "peer-hold-one-pane.md";
		const ink = noteInk();
		const o1 = strokeOf("o1", [[X(12), 2 * LH + 8], [X(16), 2 * LH + 20]]);
		o1.lineAnchor = { line: 3, top: 2 * LH, y: o1.bbox.y, key: lineKey(LINES[2]!), width: COLS * CW, fontPx: 26 };
		const o2 = strokeOf("o2", [[X(10), 3 * LH + 8], [X(14), 3 * LH + 20]]);
		o2.lineAnchor = { line: 4, top: 3 * LH, y: o2.bbox.y, key: lineKey(LINES[3]!), width: 300, fontPx: 24 };
		freshNote(path, [...ink, o1, o2]);
		let p = pane(path, LINES, true);
		await p.attach(["a1", "a2"]);
		await p.attach(["b1", "b2"]);
		const steps: { step: string; anchors: Record<string, LineAnchor | null>; dys: Record<string, number> }[] = [];
		const snap = (step: string) => {
			const anchors: Record<string, LineAnchor | null> = {}, dys: Record<string, number> = {};
			for (const s of inlineInk.strokes(path)) {
				anchors[s.id] = s.lineAnchor ? { ...s.lineAnchor } : null;
				dys[s.id] = p.anchors.dyOf(s);
			}
			steps.push({ step, anchors, dys });
		};
		passes(p);
		snap("open");
		p.resize(NARROW);
		passes(p);
		snap("narrow");
		p.resize(COLS);
		passes(p);
		snap("back");
		p.resize(COLS, 30);
		passes(p);
		snap("font");
		p.close();
		snap("closed");
		p = pane(path, LINES, true);
		p.resize(COLS, 30);
		p.open();
		passes(p);
		snap("reopened");
		const out = process.env.HW_PEER_HOLD_RECORD;
		if (out) {
			writeFileSync(out, JSON.stringify(steps, null, "\t") + "\n");
			return;
		}
		const record = JSON.parse(readFileSync(RECORD, "utf8")) as typeof steps;
		expect(steps.map((s) => s.step), "the same steps").toEqual(record.map((s) => s.step));
		steps.forEach((s, i) => expect(s, `step "${s.step}"`).toEqual(record[i]));
	});

	it("one pane, a correction at 420, narrowed to 280, a pass, back to 420: the ink is on its words again", () => {
		const path = "peer-hold-round-trip.md";
		const { p1 } = corrected(path);
		p1.resize(NARROW);
		passes(p1);
		const mid = whereIs(p1, path, "f5", WORDS);
		p1.resize(COLS);
		passes(p1);
		const back = whereIs(p1, path, "f5", WORDS);
		console.log(`[peer-hold] one pane: mid=${JSON.stringify(mid)} back=${JSON.stringify(back)} onWordsAtEnd=${back.on}`);
		expect(back.on, "back at 420 the ink sits on line 5's words").toBe(true);
	});

	it("an anchor at a hidden peer's width that the peer does not honour (record)", () => {
		const path = "peer-hold-hidden-peer.md";
		const s = strokeOf("h5", [[X(2), 4 * LH + 12], [X(9), 4 * LH + 24]]);
		s.lineAnchor = { line: 5, top: 4 * LH, y: s.bbox.y, key: lineKey("not this line"), width: NARROW * CW, fontPx: 26 };
		freshNote(path, [s]);
		const seeded = s.lineAnchor;
		const p2 = pane(path, DOC, false);
		p2.resize(NARROW);
		p2.anchors.tracks(path, inlineInk.strokes(path));
		const p1 = pane(path, DOC, true);
		passes(p1);
		console.log(`[peer-hold] hidden peer: kept=${s.lineAnchor === seeded} anchor=${JSON.stringify(anchorOf(s))} dy1=${p1.anchors.dyOf(s)}`);
	});

	it("an embed or hover editor, its overlay unmounted, is off the note's list and holds no pane back", () => {
		const path = "peer-hold-unmounted.md";
		freshNote(path, [strokeOf("f5", [[X(2), 6 * LH + 12], [X(9), 6 * LH + 24]])]);
		const s = inlineInk.strokes(path)[0]!;
		const p2 = pane(path, DOC, false);
		p2.resize(NARROW);
		passes(p2);
		expect(anchorOf(s)?.width, "premise: the narrow pane anchored it at its width").toBe(NARROW * CW);
		p2.close();
		expect((p2.anchors as unknown as { peers: unknown }).peers, "the unmounted surface is off the note's list").toBeNull();
		const p1 = pane(path, DOC, true);
		passes(p1);
		console.log(`[peer-hold] unmounted: anchor=${JSON.stringify(anchorOf(s))}`);
		expect(anchorOf(s)?.width, "the open pane takes it at its own width, as one pane does").toBe(COLS * CW);
	});

	it("a pane on the list with its editor hidden keeps its last signature: the other pane's pass leaves its anchors (record)", () => {
		const path = "peer-hold-hidden-pane.md";
		freshNote(path, [strokeOf("f5", [[X(2), 6 * LH + 12], [X(9), 6 * LH + 24]])]);
		const s = inlineInk.strokes(path)[0]!;
		const p2 = pane(path, DOC, false);
		p2.resize(NARROW);
		passes(p2);
		const hidden = s.lineAnchor, atHide = anchorOf(s);
		const p1 = pane(path, DOC, true);
		passes(p1);
		const shown1 = whereIs(p1, path, "f5", WORDS), shown2 = whereIs(p2, path, "f5", WORDS);
		console.log(`[peer-hold] hidden pane: atHide=${JSON.stringify(atHide)} kept=${s.lineAnchor === hidden} anchor=${JSON.stringify(anchorOf(s))} open=${JSON.stringify(shown1)} hidden=${JSON.stringify(shown2)}`);
	});

	it("an anchor at a pane's own width that it does not honour is taken again while a pane at another width is open", () => {
		const path = "peer-hold-own-width.md";
		const s = strokeOf("w5", [[X(2), 4 * LH + 12], [X(9), 4 * LH + 24]]);
		s.lineAnchor = { line: 5, top: 4 * LH, y: s.bbox.y, key: lineKey("not this line"), width: NARROW * CW, fontPx: 26 };
		freshNote(path, [s]);
		const seeded = s.lineAnchor;
		const p1 = pane(path, DOC, true);
		p1.anchors.tracks(path, inlineInk.strokes(path));
		const p2 = pane(path, DOC, false);
		p2.resize(NARROW);
		passes(p2);
		console.log(`[peer-hold] own width: anchor=${JSON.stringify(anchorOf(s))} key=${s.lineAnchor?.key}`);
		expect(s.lineAnchor, "the pane took it again").not.toBe(seeded);
		expect(s.lineAnchor?.key, "on the line under it, by that line's words").toBe(lineKey(DOC[(s.lineAnchor?.line ?? 1) - 1]!));
		expect(anchorOf(s)?.width, "at the pane's width").toBe(NARROW * CW);
	});

	it("two panes at one width, an anchor at that width that neither honours is taken again", () => {
		const path = "peer-hold-same-width.md";
		const s = strokeOf("v5", [[X(2), 4 * LH + 12], [X(9), 4 * LH + 24]]);
		s.lineAnchor = { line: 5, top: 4 * LH, y: s.bbox.y, key: lineKey("not this line"), width: NARROW * CW, fontPx: 26 };
		freshNote(path, [s]);
		const seeded = s.lineAnchor;
		const p1 = pane(path, DOC, true);
		p1.anchors.tracks(path, inlineInk.strokes(path));
		const p2 = pane(path, DOC, false);
		p1.resize(NARROW);
		p2.resize(NARROW);
		expect(s.lineAnchor, "premise: both panes open at one width, the seeded anchor still on the stroke").toBe(seeded);
		passes(p2);
		passes(p1);
		console.log(`[peer-hold] same width: anchor=${JSON.stringify(anchorOf(s))} key=${s.lineAnchor?.key}`);
		expect(s.lineAnchor, "a pane took it again").not.toBe(seeded);
		expect(s.lineAnchor?.key, "on the line under it, by that line's words").toBe(lineKey(DOC[(s.lineAnchor?.line ?? 1) - 1]!));
		expect(anchorOf(s)?.width, "at the panes' width").toBe(NARROW * CW);
	});

	// 30/26 of 420 px is 484.6 and of 280 px is 323.1: 35 and 23 columns are within the ratio's slack, 30 and 20 are not.
	it("a font size change with the first pane's column scaled: the second pane's pass leaves the anchor the first pane honours", () => {
		const path = "peer-hold-ratio-peer.md";
		const { s, p1 } = corrected(path);
		const kept = s.lineAnchor;
		p1.resize(SCALED, 30);
		passes(p1);
		expect(s.lineAnchor, "premise: the first pane at 30 px with its column scaled honours the anchor taken at 26 and leaves it").toBe(kept);
		const p2 = pane(path, DOC, false);
		p2.resize(NARROW, 30);
		passes(p2);
		passes(p1);
		const after = whereIs(p1, path, "f5", WORDS);
		console.log(`[peer-hold] ratio, peer: anchor=${JSON.stringify(anchorOf(s))} kept=${s.lineAnchor === kept} first=${JSON.stringify(after)}`);
		expect(s.lineAnchor, "the second pane's pass and then the first pane's leave the same anchor").toBe(kept);
	});

	it("two panes at one width with the column scaled for 30 px, an anchor taken at 26 that neither honours is taken again", () => {
		const path = "peer-hold-ratio-own.md";
		const s = strokeOf("r5", [[X(2), 4 * LH + 12], [X(9), 4 * LH + 24]]);
		s.lineAnchor = { line: 5, top: 4 * LH, y: s.bbox.y, key: lineKey("not this line"), width: NARROW * CW, fontPx: 26 };
		freshNote(path, [s]);
		const seeded = s.lineAnchor;
		const p1 = pane(path, DOC, true);
		p1.anchors.tracks(path, inlineInk.strokes(path));
		const p2 = pane(path, DOC, false);
		p1.resize(NARROW_SCALED, 30);
		p2.resize(NARROW_SCALED, 30);
		expect(s.lineAnchor, "premise: both panes open at one width, the seeded anchor still on the stroke").toBe(seeded);
		passes(p2);
		passes(p1);
		console.log(`[peer-hold] ratio, own: anchor=${JSON.stringify(anchorOf(s))} key=${s.lineAnchor?.key}`);
		expect(s.lineAnchor, "a pane took it again").not.toBe(seeded);
		expect(s.lineAnchor?.key, "on the line under it, by that line's words").toBe(lineKey(DOC[(s.lineAnchor?.line ?? 1) - 1]!));
		expect([anchorOf(s)?.width, anchorOf(s)?.fontPx], "at the panes' width and size").toEqual([NARROW_SCALED * CW, 30]);
	});
});
