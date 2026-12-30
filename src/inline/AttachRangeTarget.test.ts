import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { BlockType, type ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { computeBBox, settleLineAnchors, type InkStroke } from "../ink/Stroke";
import { unionBounds } from "../objects/Selection";
import { SelectionModel } from "../objects/SelectionModel";
import { targetAt, type AttachmentRecord } from "./InkAttachments";
import { ATTACH_STRINGS, attachChrome, groupBoxes, setAttachTarget } from "./AttachDecoration";
import { shownStrokes, type LineSpans } from "./EmbedInkLines";
import realInk from "../../test/render/fixtures/drift-test-ink-a0af7bc7.json";

const CW = 14, LH = 40, FH = 26, COLS = 30, TALL = 160, BIG = 2 * LH, BIG_FH = 1.6 * LH;
const SIG = { width: COLS * CW, fontPx: 26, charWidth: CW };
const LINES = ["the quick brown fox jumps", "a second plain line", "third line here", "fourth line here"];

function rowsOf(text: string): { start: number; end: number }[] {
	const rows: { start: number; end: number }[] = [];
	let start = 0;
	for (const m of text.matchAll(/\S+\s*/g)) {
		const at = m.index!, len = m[0].trimEnd().length;
		if (at > start && at - start + len > COLS) {
			rows.push({ start, end: at });
			start = at;
		}
	}
	rows.push({ start, end: text.length });
	return rows;
}

const xAt = (text: string, start: number, o: number) => {
	let x = 0;
	for (let i = start; i < o; i++) x += text[i] === "W" ? 2 * CW : CW;
	return x;
};

function strokeOf(id: string, pts: [number, number][]): InkStroke {
	const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

const loop = (id: string, x0: number, x1: number, y0: number, y1: number) =>
	strokeOf(id, [[x0, (y0 + y1) / 2], [(x0 + x1) / 2, y0], [x1, (y0 + y1) / 2], [(x0 + x1) / 2, y1], [x0 + 2, (y0 + y1) / 2]]);

function rig(path: string, strokes: InkStroke[], opts: { lines?: string[]; tall?: number[]; widget?: number[]; big?: number[]; bigFh?: number; widgetH?: number; hung?: { n: number; h: number; side: -1 | 1 }; follow?: boolean; saved?: AttachmentRecord[] } = {}) {
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: opts.saved ?? [] };
	rec.attachments = undefined as unknown as typeof rec.attachments;
	rec.strokes = strokes;
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const state = { doc: Text.of(opts.lines ?? LINES) };
	const rowsAt = (n: number) => rowsOf(state.doc.line(n).text);
	const whole = (n: number) => !!opts.tall?.includes(n) || !!opts.widget?.includes(n);
	const wholeH = (n: number) => opts.widget?.includes(n) && opts.widgetH ? opts.widgetH : TALL;
	const bigFh = (opts.bigFh ?? BIG_FH / LH) * LH;
	const textH = (n: number) => whole(n) ? wholeH(n) : opts.big?.includes(n) ? BIG : rowsAt(n).length * LH;
	const hung = (n: number, side: -1 | 1) => opts.hung?.n === n && opts.hung.side === side ? opts.hung.h : 0;
	const heightOf = (n: number) => hung(n, -1) + textH(n) + hung(n, 1);
	const topOf = (n: number) => {
		let top = 0;
		for (let i = 1; i < n; i++) top += heightOf(i);
		return top;
	};
	const blockOf = (n: number) => {
		const line = state.doc.line(n), top = topOf(n), type = opts.widget?.includes(n) ? BlockType.WidgetRange : BlockType.Text;
		const part = (from: number, to: number, at: number, height: number, type: BlockType) => ({ from, to, top: at, bottom: at + height, height, type });
		if (opts.hung?.n !== n) return part(line.from, line.to, top, heightOf(n), type);
		const text = part(line.from, line.to, top + hung(n, -1), textH(n), type);
		const parts = opts.hung.side < 0 ? [part(line.from, line.from, top, opts.hung.h, BlockType.WidgetBefore), text] : [text, part(line.to, line.to, text.bottom, opts.hung.h, BlockType.WidgetAfter)];
		return { from: line.from, to: line.to, top, bottom: top + heightOf(n), height: heightOf(n), type: parts };
	};
	const layout = (): LineLayout => ({ lines: state.doc.lines, lineText: (n) => state.doc.line(n).text, lineTop: (n) => topOf(n), pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature(SIG);
	anchors.drawn(1, state.doc.lines);
	anchors.drawn(1, state.doc.lines, true, true);
	const selection = new SelectionModel();
	const sent: unknown[] = [];
	const noop = () => {};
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
			if (whole(line.number)) {
				const left = xAt(line.text, 0, o), top = topOf(line.number);
				return { left, right: left, top, bottom: top + wholeH(line.number) };
			}
			if (opts.big?.includes(line.number)) {
				const left = xAt(line.text, 0, o), top = topOf(line.number) + (BIG - bigFh) / 2;
				return { left, right: left, top, bottom: top + bigFh };
			}
			let r = 0;
			if (side < 0) while (r < rows.length - 1 && o > rows[r]!.end) r++;
			else while (r < rows.length - 1 && o >= rows[r + 1]!.start) r++;
			const left = xAt(line.text, rows[r]!.start, o), top = topOf(line.number) + hung(line.number, -1) + r * LH + (LH - FH) / 2;
			return { left, right: left, top, bottom: top + FH };
		},
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
		dispatch: (spec: unknown) => sent.push(spec),
		hasFocus: true,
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
		followMoved: noop,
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
	const queue: { key?: unknown; read: () => unknown; write: (m: unknown) => void }[] = [];
	if (opts.follow) {
		Object.assign(view, { requestMeasure: (req: (typeof queue)[number]) => { if (!queue.some((q) => q.key === req.key)) queue.push(req); } });
		Object.assign(overlay, {
			followMoved: InkOverlayPlugin.prototype.followMoved,
			armLineAnchorPass: noop,
			lineWindowMeasure: { key: {}, read: () => null, write: () => overlay.lineWindowMeasured() },
		});
	}
	const cycle = () => {
		const now = queue.splice(0), reads = now.map((q) => q.read());
		now.forEach((q, i) => q.write(reads[i]));
	};
	const edit = (from: number, to: number, insert: string) => {
		const changes = ChangeSet.of([{ from, to, insert }], state.doc.length);
		const startState = { doc: state.doc };
		state.doc = changes.apply(state.doc);
		const u = { changes, startState, state: { doc: state.doc }, docChanged: true } as unknown as ViewUpdate;
		if (!opts.follow) {
			overlay.followDocChanged(path, u);
			overlay.requestFollowMeasure();
			return;
		}
		const src = inlineInk.strokes(path);
		if (anchors.tracks(path, src)) {
			anchors.docChanged(path, src, startState.doc, changes, state.doc);
			if (anchors.windowOpen) view.requestMeasure(overlay.lineWindowMeasure);
		}
		overlay.followDocChanged(path, u);
		overlay.requestFollowMeasure();
		const changed = anchors.changedLines, first = Math.max(1, changed.from), last = Math.min(state.doc.lines, changed.to);
		if (first <= last) anchors.drawn(first, last, false);
		cycle();
		anchors.drawn(1, state.doc.lines, true, true);
	};
	const quiet = () => {
		anchors.drawn(1, state.doc.lines);
		anchors.drawn(1, state.doc.lines, true, true);
		return anchors.anchorMeasured(path, inlineInk.strokes(path));
	};
	const spans = (): LineSpans => {
		const lines = state.doc.toString().split("\n");
		return {
			lines,
			skip: [],
			blocks: lines.map((_, i) => ({ lineStart: i, lineEnd: i, box: () => ({ top: topOf(i + 1), height: heightOf(i + 1) }), lineHeight: () => LH })),
		};
	};
	const reading = (id: string) => {
		settleLineAnchors();
		const list = inlineInk.strokes(path), s = list.find((x) => x.id === id)!;
		const v = shownStrokes(list, spans(), 1, null, inlineInk.attachments(path)).find((x) => x.id === id)!;
		return { dx: v.bbox.x - s.bbox.x, dy: v.bbox.y - s.bbox.y };
	};
	const attach = async (ids: string[]) => {
		selection.selectExactly(ids);
		expect(overlay.attachSelected(), "Attach is offered").toBe(true);
		cycle();
		await Promise.resolve();
		cycle();
		const list = inlineInk.attachments(path);
		expect(list, "Attach made one record").toHaveLength(1);
		return list[0] as AttachmentRecord;
	};
	const tryAttach = (ids: string[]) => {
		selection.selectExactly(ids);
		return overlay.attachSelected();
	};
	const offset = (id: string) => anchors.follow.groupOffset(id);
	const text = () => state.doc.toString();
	return { overlay, anchors, attach, tryAttach, edit, offset, text, sent, quiet, reading };
}

const X = (c: number) => c * CW;
const L1 = LINES[0]!, FOX = L1.indexOf("fox");

describe("a circle around a mid-line word targets that word", () => {
	it("the record targets the circled word as a range", async () => {
		const { attach } = rig("range-pick.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 36)]);
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text, r.target.from, r.target.to]).toEqual(["range", "fox", FOX, FOX + 3]);
	});

	it("typing in front of the word moves the circle right by the width of the insert", async () => {
		const { attach, edit, offset } = rig("range-type.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 36)]);
		const r = await attach(["c"]);
		expect(offset(r.id), "premise: no correction at Attach").toEqual({ dx: 0, dy: 0 });
		edit(L1.indexOf("quick"), L1.indexOf("quick"), "big ");
		expect(offset(r.id), "the circle slides with its word").toEqual({ dx: 4 * CW, dy: 0 });
	});

	it("a same-length replace in front of the word moves the circle by the new width", async () => {
		const { attach, edit, offset } = rig("range-same.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 36)]);
		const r = await attach(["c"]);
		const Q = L1.indexOf("quick");
		edit(Q, Q + 5, "qWick");
		expect((inlineInk.attachments("range-same.md")[0] as AttachmentRecord).target.from, "premise: the word's start does not move").toBe(FOX);
		expect(offset(r.id), "the circle slides by the wider letter").toEqual({ dx: CW, dy: 0 });
	});

	it("a same-length replace from the end of the line above into the word's line moves the circle by the new width", async () => {
		const lines = ["a second plain line", L1];
		const { attach, edit, offset } = rig("range-same-across.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, LH + 4, LH + 36)], { lines });
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text], "premise: the word on line 2").toEqual(["range", "fox"]);
		const end = lines[0]!.length;
		edit(end - 1, end + 2, "e\nW");
		expect((inlineInk.attachments("range-same-across.md")[0] as AttachmentRecord).target.from, "premise: the word's start does not move").toBe(end + 1 + FOX);
		expect(offset(r.id), "the circle slides by the wider letter").toEqual({ dx: CW, dy: 0 });
	});

	it("a wrap of the word to the next row moves the circle there", async () => {
		const { attach, edit, offset, text } = rig("range-wrap.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 36)]);
		const r = await attach(["c"]);
		edit(0, 0, "and then a big ");
		const now = text().split("\n")[0]!, rows = rowsOf(now), at = now.indexOf("fox");
		expect(rows.length, "premise: the line now wraps before the word").toBe(2);
		expect(at >= rows[1]!.start, "premise: the word is on the second row").toBe(true);
		expect(offset(r.id), "the circle goes with the word").toEqual({ dx: X(at - rows[1]!.start) - X(FOX), dy: LH });
	});

	it("deleting the word leaves the group needing reattachment", async () => {
		const { anchors, attach, edit } = rig("range-delete.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 36)]);
		const r = await attach(["c"]);
		expect(anchors.follow.followsText(r.id), "premise: follows").toBe(true);
		edit(FOX, FOX + 4, "");
		expect(anchors.follow.followsText(r.id), "the word is gone: Needs reattachment").toBe(false);
	});
});

describe("Reading view and PDF draw a moved group where the editor shows it", () => {
	const anchorOf = (path: string, id: string) => inlineInk.strokes(path).find((s) => s.id === id)!.lineAnchor;

	it("control: a wrap of the word to the next row: Reading view draws the circle on the second row", async () => {
		const { attach, edit, offset, quiet, reading, text } = rig("range-wrap-read.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 36)], { follow: true });
		const r = await attach(["c"]);
		quiet();
		expect(anchorOf("range-wrap-read.md", "c"), "premise: the member is anchored").toBeDefined();
		expect(reading("c"), "premise: Reading view draws it where it was drawn").toEqual({ dx: 0, dy: 0 });
		edit(0, 0, "and then a big ");
		const now = text().split("\n")[0]!, rows = rowsOf(now), at = now.indexOf("fox");
		expect(at >= rows[1]!.start, "premise: the word is on the second row").toBe(true);
		const shown = { dx: X(at - rows[1]!.start) - X(FOX), dy: LH };
		expect(offset(r.id), "premise: the editor shows the circle on the second row").toEqual(shown);
		quiet();
		expect(reading("c"), "Reading view draws it where the editor shows it").toEqual(shown);
	});

	it("control: an unwrap of the word back to the first row: Reading view draws the circle on the first row", async () => {
		const lines = ["and then a big " + L1, ...LINES.slice(1)];
		const was = lines[0]!, wasRows = rowsOf(was), wasAt = was.indexOf("fox"), x0 = X(wasAt - wasRows[1]!.start);
		expect(wasAt >= wasRows[1]!.start, "premise: the word starts on the second row").toBe(true);
		const { attach, edit, offset, quiet, reading } = rig("range-unwrap-read.md", [loop("c", x0 - 4, x0 + X(3) + 4, LH + 4, LH + 36)], { lines, follow: true });
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text], "premise: the word").toEqual(["range", "fox"]);
		quiet();
		expect(anchorOf("range-unwrap-read.md", "c"), "premise: the member is anchored").toBeDefined();
		edit(0, "and then a big ".length, "");
		const shown = { dx: X(FOX) - x0, dy: -LH };
		expect(offset(r.id), "premise: the editor shows the circle on the first row").toEqual(shown);
		quiet();
		expect(reading("c"), "Reading view draws it where the editor shows it").toEqual(shown);
	});

	const paragraph = async (path: string) => {
		const t = rig(path, [loop("c", X(2) - 4, X(8) + 4, LH - 32, LH + 72)], { follow: true });
		const r = await t.attach(["c"]);
		expect([r.target.kind, r.target.text], "premise: the paragraph").toEqual(["paragraph", LINES[1]!]);
		t.quiet();
		expect(anchorOf(path, "c"), "premise: the member is anchored").toBeDefined();
		expect(t.reading("c"), "premise: Reading view draws it where it was drawn").toEqual({ dx: 0, dy: 0 });
		t.edit(0, 0, "a new first line\n");
		expect(t.offset(r.id), "premise: the editor shows it one line down").toEqual({ dx: 0, dy: LH });
		return { ...t, id: r.id };
	};

	it("a paragraph group under a line typed above: once the editor is quiet, Reading view draws it one line down", async () => {
		const { quiet, reading } = await paragraph("range-para-read.md");
		quiet();
		expect(reading("c"), "Reading view draws it where the editor shows it").toEqual({ dx: 0, dy: LH });
	});

	it("a paragraph group under a line typed above: before the editor is quiet, Reading view draws it where the editor shows it", async () => {
		const { id, offset, reading } = await paragraph("range-para-gap.md");
		expect(reading("c"), "Reading view draws it where the editor shows it, before the editor is quiet").toEqual(offset(id));
	});

	it("a word group that wraps to the next row, read before the editor is quiet: Reading view draws both moves or neither, never the sideways move alone", async () => {
		const { attach, edit, offset, quiet, reading, text } = rig("range-wrap-gap.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 36)], { follow: true });
		const r = await attach(["c"]);
		quiet();
		expect(anchorOf("range-wrap-gap.md", "c"), "premise: the member is anchored").toBeDefined();
		edit(0, 0, "and then a big ");
		const now = text().split("\n")[0]!, rows = rowsOf(now), at = now.indexOf("fox");
		expect(at >= rows[1]!.start, "premise: the word is on the second row").toBe(true);
		const shown = { dx: X(at - rows[1]!.start) - X(FOX), dy: LH };
		expect(offset(r.id), "premise: the editor shows the circle on the second row").toEqual(shown);
		expect(shown.dx !== 0, "premise: the wrap moves the circle sideways too").toBe(true);
		const drawn = reading("c");
		expect([shown, { dx: 0, dy: 0 }], `Reading view draws both moves or neither (${JSON.stringify(drawn)})`).toContainEqual(drawn);
	});

	it("control: free ink under a line typed above stays where it was drawn in Reading view", () => {
		const path = "range-free-read.md";
		const { anchors, edit, quiet, reading } = rig(path, [loop("c", X(2) - 4, X(8) + 4, LH + 4, LH + 36)], { follow: true });
		anchors.tracks(path, inlineInk.strokes(path));
		quiet();
		expect(anchorOf(path, "c"), "premise: the stroke is anchored").toBeDefined();
		expect(inlineInk.attachments(path), "premise: it is attached to nothing").toHaveLength(0);
		edit(0, 0, "a new first line\n");
		expect(reading("c"), "before the editor is quiet").toEqual({ dx: 0, dy: 0 });
		quiet();
		expect(reading("c"), "once the editor is quiet").toEqual({ dx: 0, dy: 0 });
	});
});

describe("which words the box takes", () => {
	it("a circle wider than its word takes only that word, not the neighbours it clips", async () => {
		const { attach } = rig("range-wide.md", [loop("c", X(FOX) - 20, X(FOX + 3) + 20, 2, 38)]);
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("an underline just below a word takes that word", async () => {
		const { attach } = rig("range-underline.md", [strokeOf("u", [[X(FOX), 35], [X(FOX + 1.5), 36], [X(FOX + 3), 35]])]);
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("a loop taller than the letters, up to one and a half rows, takes the word", async () => {
		const c = loop("c", X(FOX) - 4, X(FOX + 3) + 4, -6, 46);
		expect(c.bbox.height > FH && c.bbox.height <= 1.5 * LH, "premise: taller than the letters, within 1.5 rows").toBe(true);
		const { attach } = rig("range-loop-tall.md", [c]);
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("an underline a little below the last row of its line takes that word, not the one on the line below", async () => {
		const u = strokeOf("u", [[X(FOX), 47], [X(FOX + 1.5), 48], [X(FOX + 3), 47]]);
		const cy = u.bbox.y + u.bbox.height / 2;
		expect(cy > LH && cy <= LH + LH / 4, "premise: centred below the row, within a quarter row").toBe(true);
		const { attach } = rig("range-underline-low.md", [u]);
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("a circle around two words takes both", async () => {
		const B = L1.indexOf("brown");
		const { attach } = rig("range-two.md", [loop("c", X(B) - 4, X(FOX + 3) + 4, 4, 36)]);
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "brown fox"]);
	});

	it("a loop taller than one row takes the word", async () => {
		const { attach } = rig("range-tall.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 70)]);
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("a box 1.6 rows tall takes the word", async () => {
		const c = loop("c", X(FOX) - 4, X(FOX + 3) + 4, -2, 58);
		expect(c.bbox.height, "premise: 1.6 rows").toBe(1.6 * LH);
		const { attach } = rig("range-tall-16.md", [c]);
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("control: a loop over two and a half rows tall keeps the paragraph", async () => {
		const { attach } = rig("range-tall-26.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, -32, 72)]);
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["paragraph", L1]);
	});

	it("control: a box over no word's middle keeps the paragraph", async () => {
		const { attach } = rig("range-none.md", [loop("c", X(L1.length) + 20, X(L1.length) + 60, 4, 36)]);
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["paragraph", L1]);
	});
});

describe("a widget on the line above never wins the row", () => {
	it("a circle around a word on the first row under a tall embed takes the word", async () => {
		const lines = ["![[pic.png]] tall embed", L1];
		const c = loop("c", X(FOX) - 4, X(FOX + 3) + 4, TALL + 4, TALL + 36);
		const { attach } = rig("range-under-embed.md", [c], { lines, tall: [1] });
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("a circle around a heading word, its letters 1.6 lines tall, on its own line, takes the word", async () => {
		const lines = ["# Big heading", L1], B = lines[0]!.indexOf("Big");
		const c = loop("c", X(B) - 4, X(B + 3) + 4, 4, BIG - 4);
		expect(BIG_FH > 1.5 * LH && c.bbox.height <= 1.5 * BIG_FH, "premise: letters over 1.5 lines, the circle within 1.5 of them").toBe(true);
		const { attach } = rig("range-heading.md", [c], { lines, big: [1] });
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "Big"]);
	});

	it("an underline under a heading word, a text line straight under the heading, takes the word", async () => {
		const lines = ["# Big heading", L1], B = lines[0]!.indexOf("Big");
		const u = strokeOf("u", [[X(B), 84], [X(B + 1.5), 86], [X(B + 3), 84]]);
		const cy = u.bbox.y + u.bbox.height / 2;
		expect(cy > BIG && cy - (BIG + BIG_FH) / 2 <= BIG / 4 + 8, "premise: in the next line's block, within the band's quarter-row slack").toBe(true);
		const { attach } = rig("range-heading-underline.md", [u], { lines, big: [1] });
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "Big"]);
	});

	it("the same underline under heading letters 2.2 lines tall takes the word", async () => {
		const lines = ["# Big heading", L1], B = lines[0]!.indexOf("Big");
		const u = strokeOf("u", [[X(B), 84], [X(B + 1.5), 86], [X(B + 3), 84]]);
		const cy = u.bbox.y + u.bbox.height / 2;
		expect(cy > BIG, "premise: in the next line's block").toBe(true);
		const { attach } = rig("range-heading-underline-22.md", [u], { lines, big: [1], bigFh: 2.2 });
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "Big"]);
	});

	it("a widget block above, its rect 2 lines tall, is not read: a circle on the first row under it takes the word", async () => {
		const lines = ["tags: one two", L1];
		const c = loop("c", X(0) - 4, X(3) + 4, 2 * LH + 4, 2 * LH + 24);
		const { attach } = rig("range-under-props-2.md", [c], { lines, widget: [1], widgetH: 2 * LH });
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "the"]);
	});

	it("control: the same underline centred inside the heading's block takes the word", async () => {
		const lines = ["# Big heading", L1], B = lines[0]!.indexOf("Big");
		const u = strokeOf("u", [[X(B), 74], [X(B + 1.5), 76], [X(B + 3), 74]]);
		const { attach } = rig("range-heading-underline-in.md", [u], { lines, big: [1] });
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "Big"]);
	});

	it("control: with no line above, the same circle takes the word", async () => {
		const { attach } = rig("range-under-embed-none.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 36)]);
		const r = await attach(["c"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});
});

describe("an underline on the blank line under a paragraph", () => {
	const under = (id: string, y: number, x0 = X(FOX), x1 = X(FOX + 3)) => strokeOf(id, [[x0, y], [(x0 + x1) / 2, y], [x1, y]]);
	const centre = (s: InkStroke) => s.bbox.y + s.bbox.height / 2;

	it("an underline centred an eighth of a line below a one-line paragraph, a blank line under it, takes the word", async () => {
		const u = under("u", LH + LH / 8);
		expect(centre(u), "premise: centred L/8 below the line, in the blank line").toBe(LH + LH / 8);
		const { attach } = rig("blank-under.md", [u], { lines: [L1, "", "third line here"] });
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("an underline centred an eighth of a line below the note's last line takes the word", async () => {
		const u = under("u", 2 * LH + LH / 8);
		const { attach } = rig("blank-under-last.md", [u], { lines: ["a second plain line", L1] });
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("a quarter line and 2 px below, the space under the row blank, still takes the word", async () => {
		const { attach } = rig("blank-under-low.md", [under("u", LH + LH / 4 + 2)], { lines: [L1, "", "third line here"] });
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("below the note's last line, a quarter line and 2 px below, still takes the word", async () => {
		const { attach } = rig("blank-under-last-low.md", [under("u", 2 * LH + LH / 4 + 2)], { lines: ["a second plain line", L1] });
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["range", "fox"]);
	});

	it("control: under no word's middle gives the paragraph", async () => {
		const u = under("u", LH + LH / 8, X(L1.length) + 20, X(L1.length) + 60);
		const { attach } = rig("blank-under-none.md", [u], { lines: [L1, "", "third line here"] });
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["paragraph", L1]);
	});

	it("control: under Properties, a widget block, the line below in reach: takes that paragraph, not Properties", async () => {
		const { attach } = rig("blank-under-props.md", [under("u", TALL + LH / 8, X(0), X(4))], { lines: ["tags: one two", "", L1], widget: [1] });
		const r = await attach(["u"]);
		expect([r.target.kind, r.target.text]).toEqual(["paragraph", L1]);
	});
});

describe("a flat line low under a row with no text beneath it", () => {
	const PEN: readonly (readonly [number, number])[] = [
		[0, 0.414], [0.05, 0.303], [0.115, 0.181], [0.166, 0.215], [0.218, 0.289], [0.302, 0.305], [0.407, 0.267], [0.48, 0.269],
		[0.543, 0.326], [0.623, 0.443], [0.709, 0.521], [0.803, 0.42], [0.872, 0.331], [0.885, 0.447], [0.948, 0.351], [1, 0.314],
	];
	const pen = (id: string, foot: number, x0: number, x1: number) => {
		const k = Math.min(1, (x1 - x0) / (3.2 * LH));
		return strokeOf(id, PEN.map(([u, v]) => [x0 + u * (x1 - x0), foot + (0.35 + (v - 0.35) * k) * LH]));
	};
	const level = (id: string, foot: number, lines: number, x0 = X(FOX), x1 = X(FOX + 3)) => {
		const y = foot + lines * LH;
		return strokeOf(id, [[x0, y], [(x0 + x1) / 2, y], [x1, y]]);
	};
	const pick = async (path: string, strokes: InkStroke[], opts: Parameters<typeof rig>[2]) => {
		const r = await rig(path, strokes, opts).attach(strokes.map((s) => s.id));
		return [r.target.kind, r.target.text];
	};
	const BLANK = [L1, "", "third line here"], LAST = ["a second plain line", L1];

	it("a pen's own underline, its middle a third of a line under the row, takes the word", async () => {
		expect(await pick("low-pen.md", [pen("u", LH, X(FOX), X(FOX + 3))], { lines: BLANK })).toEqual(["range", "fox"]);
	});

	it("the same underline with a broad pen takes the word: the pen's width does not count as height", async () => {
		const u = pen("u", LH, X(FOX), X(FOX + 3));
		u.bbox = computeBBox(u.points, 14);
		expect(u.bbox.height, "premise: the box with the pen's width is taller than half a line").toBeGreaterThan(LH / 2);
		expect(await pick("low-pen-broad.md", [u], { lines: BLANK })).toEqual(["range", "fox"]);
	});

	it("the same underline under the note's last line takes the word", async () => {
		expect(await pick("low-pen-last.md", [pen("u", 2 * LH, X(FOX), X(FOX + 3))], { lines: LAST })).toEqual(["range", "fox"]);
	});

	it("just inside three quarters of a line under the note's last line takes the word", async () => {
		expect(await pick("low-inside.md", [level("u", 2 * LH, 0.74)], { lines: LAST })).toEqual(["range", "fox"]);
	});

	it("control: just outside three quarters of a line under the note's last line keeps the paragraph", async () => {
		expect(await pick("low-outside.md", [level("u", 2 * LH, 0.76)], { lines: LAST })).toEqual(["paragraph", L1]);
	});

	for (const down of [0.3, 0.45, 0.5]) {
		it(`${down} of a line down the one blank line between two texts, no nearer to the lower one, takes the row's word`, async () => {
			expect(await pick(`low-shared-${down}.md`, [level("u", LH, down)], { lines: BLANK })).toEqual(["range", "fox"]);
		});
	}

	for (const down of [0.51, 0.6, 0.7, 0.74]) {
		it(`${down} of a line down the one blank line between two texts, nearer to the lower one, goes to that one, as before`, async () => {
			expect(await pick(`low-shared-${down}.md`, [level("u", LH, down)], { lines: BLANK })).toEqual(["paragraph", "third line here"]);
		});
	}

	for (const [name, lines] of [
		["two blank lines beneath", [L1, "", "", "third line here"]], ["one blank line at the note's end beneath", [L1, ""]], ["one blank line and an empty bullet beneath", [L1, "", "- "]],
		["an empty bullet beneath and a full one under it", [`- ${L1}`, "- ", "- third line here"]],
	] as [string, string[]][]) for (const down of [0.6, 0.74]) {
		it(`control: ${down} of a line down with ${name} takes the row's word`, async () => {
			const at = lines[0]!.indexOf("fox");
			expect(await pick(`low-free-${down}-${name}.md`, [level("u", LH, down, X(at), X(at + 3))], { lines })).toEqual(["range", "fox"]);
		});
	}

	it("control: just outside three quarters down a single blank line attaches to the line below, as before", async () => {
		expect(await pick("low-blank-outside.md", [level("u", LH, 0.76)], { lines: BLANK })).toEqual(["paragraph", "third line here"]);
	});

	it("control: past halfway down the blank line and under no word of the row above attaches to the line below, as before", async () => {
		expect(await pick("low-no-word.md", [level("u", LH, 0.6, X(8), X(12))], { lines: ["the fox", "", "third line here"] })).toEqual(["paragraph", "third line here"]);
	});

	it("a line of spaces beneath the row is blank too", async () => {
		expect(await pick("low-spaces.md", [pen("u", LH, X(FOX), X(FOX + 3))], { lines: [L1, "   ", "third line here"] })).toEqual(["range", "fox"]);
	});

	it("under the row's last word, a little past its end, takes the word", async () => {
		const J = L1.indexOf("jumps");
		expect(await pick("low-over-end.md", [level("u", LH, 0.35, X(J), X(L1.length) + 0.4 * LH)], { lines: BLANK })).toEqual(["range", "jumps"]);
	});

	it("control: low under a table's last row in Source mode takes the cell's text, as before", async () => {
		const lines = ["| name | what |", "| --- | --- |", "| fox | big red bun |", "", "third line here"], R = lines[2]!.indexOf("red");
		expect(await pick("low-table.md", [level("u", 3 * LH, 0.35, X(R), X(R + 3))], { lines })).toEqual(["range", "big red bun"]);
	});

	it("under the last row of a wrapped paragraph takes that row's word", async () => {
		const wrapped = "the quick brown fox jumps over the lazy dog and runs";
		expect(rowsOf(wrapped).map((r) => wrapped.slice(r.start, r.end).trim()), "premise: two rows").toEqual(["the quick brown fox jumps over", "the lazy dog and runs"]);
		expect(await pick("low-wrap-last.md", [pen("u", 2 * LH, X(9), X(12))], { lines: [wrapped, "", "third line here"] })).toEqual(["range", "dog"]);
	});

	it("under two words of a wrapped paragraph's last row takes those two, nothing of the row above", async () => {
		const wrapped = "the quick brown fox jumps over the lazy dog and runs";
		expect(await pick("low-wrap-two.md", [pen("u", 2 * LH, X(4), X(12))], { lines: [wrapped, "", "third line here"] })).toEqual(["range", "lazy dog"]);
	});

	it("control: under the first letters of a word, short of its middle, keeps the paragraph", async () => {
		expect(await pick("low-part.md", [level("u", LH, 0.35, X(4), X(4) + 25)], { lines: BLANK })).toEqual(["paragraph", L1]);
	});

	it("control: between two rows of a wrapped paragraph a line past the quarter line is still the lower row's", async () => {
		const wrapped = "the quick brown fox jumps over the lazy dog and runs";
		expect(await pick("low-wrap-between.md", [level("u", LH, 0.3, X(16), X(19))], { lines: [wrapped, "", "third line here"] })).toEqual(["range", "runs"]);
	});

	it("under a heading word, a blank line beneath, takes the word", async () => {
		const lines = ["# Big heading", "", "third line here"], B = lines[0]!.indexOf("Big");
		expect(await pick("low-heading.md", [pen("u", BIG, X(B), X(B + 3))], { lines, big: [1] })).toEqual(["range", "Big"]);
	});

	it("control: under a heading word, just past the middle of the one blank line before the text, goes to that text, as before", async () => {
		const lines = ["# Big heading", "", "third line here"], B = lines[0]!.indexOf("Big");
		expect(await pick("low-heading-past.md", [level("u", BIG, 0.52, X(B), X(B + 3))], { lines, big: [1] })).toEqual(["paragraph", "third line here"]);
	});

	it("under a list item's word, a blank line beneath the list, takes the word", async () => {
		const lines = ["- buy bread", "- feed the fox", "", "third line here"], F = lines[1]!.indexOf("fox");
		expect(await pick("low-list-last.md", [pen("u", 2 * LH, X(F), X(F + 3))], { lines })).toEqual(["range", "fox"]);
	});

	for (const [name, lines, word] of [
		["an empty bullet", ["- milk", "- ", "- eggs"], "milk"], ["an empty bullet at the note's end", ["- milk", "- "], "milk"], ["an empty number", ["1. milk", "2. ", "3. eggs"], "milk"],
		["an empty task", ["- [ ] milk", "- [ ] ", "- [ ] eggs"], "milk"], ["an empty quote line", ["> text", ">", "> more"], "text"], ["an empty bullet in a quote", ["> - text", "> - ", "> more"], "text"],
	] as const) {
		it(`with ${name} right beneath, nothing written in it, takes the word`, async () => {
			const at = lines[0].indexOf(word);
			expect(await pick(`low-empty-${name}.md`, [pen("u", LH, X(at), X(at + word.length))], { lines: [...lines] })).toEqual(["range", word]);
		});
	}

	it("control: under a list item with the next item straight beneath, a line past the quarter line is still the next item's", async () => {
		const lines = ["- feed the fox", "- buy a big bun", "", "third line here"], F = lines[0]!.indexOf("fox");
		expect(await pick("low-list-next.md", [level("u", LH, 0.3, X(F), X(F + 3))], { lines })).toEqual(["range", "bun"]);
	});

	it("under two words takes both", async () => {
		expect(await pick("low-two.md", [pen("u", LH, X(L1.indexOf("brown")), X(FOX + 3))], { lines: BLANK })).toEqual(["range", "brown fox"]);
	});

	it("a double underline, two strokes, takes the word", async () => {
		expect(await pick("low-double.md", [level("u1", LH, 0.3), level("u2", LH, 0.45)], { lines: BLANK })).toEqual(["range", "fox"]);
	});

	it("control: two flat lines more than half a line apart are no one underline and keep the paragraph", async () => {
		expect(await pick("low-apart.md", [level("u1", LH, 0.08), level("u2", LH, 0.66)], { lines: BLANK })).toEqual(["paragraph", L1]);
	});

	it("control: a strike through the word takes the word, as before", async () => {
		expect(await pick("low-strike.md", [level("u", 0, 0.5)], { lines: BLANK })).toEqual(["range", "fox"]);
	});

	it("control: a circle where the underline would be is not flat and keeps the paragraph", async () => {
		const c = loop("c", X(FOX) - 20, X(FOX + 3) + 20, LH + 2, LH + 26);
		expect(c.bbox.height, "premise: under one and a half rows").toBeLessThan(1.5 * LH);
		expect(await pick("low-circle.md", [c], { lines: BLANK })).toEqual(["paragraph", L1]);
	});

	it("control: a short tick, as tall as a third of its width, is not flat and keeps the paragraph", async () => {
		const v = strokeOf("v", [[X(FOX), LH + 8], [X(FOX + 1.5), LH + 22], [X(FOX + 3), LH + 8]]);
		expect(await pick("low-tick.md", [v], { lines: BLANK })).toEqual(["paragraph", L1]);
	});

	it("control: a dot under the word keeps the paragraph", async () => {
		expect(await pick("low-dot.md", [strokeOf("d", [[X(FOX + 1.5), LH + 14]])], { lines: BLANK })).toEqual(["paragraph", L1]);
	});

	it("control: a line that runs well past the row's last word is no underline of its words and keeps the paragraph", async () => {
		expect(await pick("low-rule.md", [level("u", LH, 0.35, X(0), X(L1.length) + LH)], { lines: BLANK })).toEqual(["paragraph", L1]);
	});

	it("control: a line that starts well before the row's first word keeps the paragraph", async () => {
		expect(await pick("low-rule-left.md", [level("u", LH, 0.35, -LH, X(9))], { lines: BLANK })).toEqual(["paragraph", L1]);
	});

	const SHORT = ["the light is on now", "", "third line here"], IS = SHORT[0]!.indexOf("is");
	const mark = (cx: number, w: number, h: number) => strokeOf("m", [[cx - w / 2, 1.35 * LH - h / 2], [cx, 1.35 * LH + h / 2], [cx + w / 2, 1.35 * LH - h / 4]]);

	it("under a two-letter word a line that wobbles by a third of its width, under a quarter of a line, takes the word", async () => {
		expect(await pick("low-short.md", [mark(X(IS + 1), 2 * CW, (2 * CW) / 3)], { lines: SHORT })).toEqual(["range", "is"]);
	});

	it("control: a mark as low and as small, less than twice as wide as high, is not flat and keeps the paragraph", async () => {
		expect(await pick("low-short-round.md", [mark(X(IS + 1), 17, 9.5)], { lines: SHORT })).toEqual(["paragraph", SHORT[0]!]);
	});

	it("a line under a little more than half of a word, its middle too, takes the word", async () => {
		expect(await pick("low-over-half.md", [level("u", LH, 0.35, X(4), X(4) + 0.55 * 5 * CW)], { lines: BLANK })).toEqual(["range", "quick"]);
	});

	it("a line under a little less than half of a word, its middle too, keeps the paragraph", async () => {
		expect(await pick("low-under-half.md", [level("u", LH, 0.35, X(6.5) - 0.225 * 5 * CW, X(6.5) + 0.225 * 5 * CW)], { lines: BLANK })).toEqual(["paragraph", L1]);
	});

	const MARKS: Record<string, [number, number][]> = {
		"a dash": [[-4, 0.5], [0, 0], [4, -0.5]],
		"a tick": [[-4, 0], [-1.5, 3.5], [4.5, -4.5]],
		"an i-dot": [[-1, -0.5], [0.5, 0.5], [1, 0]],
		"a comma": [[0.5, -2.5], [0.8, 0], [-1, 2.5]],
		"the top stroke of a letter": [[-3.5, 0.7], [0, 0], [3.5, -0.6]],
	};
	const small = (name: string, text: number, cx: number) => strokeOf("m", MARKS[name]!.map(([x, y]) => [cx + (x * LH) / (1.5 * text), 1.35 * LH + (y * LH) / (1.5 * text)]));

	for (const text of [10, 16]) for (const name of Object.keys(MARKS)) {
		it(`text ${text}: ${name} written on the blank line under a word's middle is no underline and keeps the paragraph`, async () => {
			expect(await pick(`low-mark-${text}-${name}.md`, [small(name, text, X(12.5))], { lines: BLANK })).toEqual(["paragraph", L1]);
		});
	}

	it("control: three dots in a row under a word are no line and keep the paragraph", async () => {
		const dots = [-22, 0, 22].map((dx, i) => strokeOf(`d${i}`, [[X(12.5) + dx - 0.5, 1.35 * LH], [X(12.5) + dx + 0.5, 1.35 * LH]]));
		expect(await pick("low-dots.md", dots, { lines: BLANK })).toEqual(["paragraph", L1]);
	});

	it("text 10: a dash as wide as the two-letter word over it cannot be told from its underline and takes the word", async () => {
		expect(await pick("low-dash-short.md", [small("a dash", 10, X(IS + 1))], { lines: SHORT })).toEqual(["range", "is"]);
	});

	it("the ends are the drawn line's, not the stored box's: a line that starts just short of the middle of the word before takes its own word alone", async () => {
		const u = level("u", LH, 0.35, X(12.5) + 4);
		u.bbox = computeBBox(u.points, (4.4 * LH) / 24);
		expect(u.bbox.x < X(12.5), "premise: the stored box passes that middle").toBe(true);
		expect(await pick("low-ends.md", [u], { lines: BLANK })).toEqual(["range", "fox"]);
	});

	for (const [name, link, piece] of [["a link's shown words", "[[Big Note|two words]]", "Note|two"], ["a web link's words", "[two words](a b.md)", "words](a"], ["a picture's link", "![[big pic one.png|9]]", "pic"]] as const) {
		it(`under a piece of ${name} takes the whole link`, async () => {
			const lines = [`go ${link} now`, "", "third line here"], at = lines[0]!.indexOf(piece);
			expect(rowsOf(lines[0]!).length, "premise: one row").toBe(1);
			expect(await pick(`low-link-${name}.md`, [level("u", LH, 0.35, X(at), X(at + piece.length))], { lines })).toEqual(["range", link]);
		});
	}

	it("control: under the word after a link takes that word, nothing of the link", async () => {
		const lines = ["go [[Big Note|two words]] now", "", "third line here"], at = lines[0]!.indexOf("now");
		expect(await pick("low-link-after.md", [level("u", LH, 0.35, X(at), X(at + 3))], { lines })).toEqual(["range", "now"]);
	});

	it("control: a low line already attached to its paragraph in a saved note keeps that record through the open, an edit above and the quiet pass; the same line drawn now takes the word", async () => {
		const lines = [L1, "", "third line here", "", "fourth line here"], doc = lines.join("\n");
		const old = pen("old", LH, X(FOX), X(FOX + 3)), first = old.points[0]!;
		const saved: AttachmentRecord = {
			v: 1, id: "att-old", strokeIds: ["old"], target: targetAt(doc, 0, L1.length, "paragraph"),
			ref: { x: 0, y: (LH - FH) / 2 }, layout: { width: SIG.width, font: SIG.fontPx }, probe: { id: "old", x: first.x, y: first.y },
		};
		const at = "low-saved.md", t = rig(at, [old], { lines, follow: true, saved: [saved] });
		const points = JSON.stringify(old.points), record = () => inlineInk.attachments(at).find((a) => a.id === "att-old") as AttachmentRecord;
		t.anchors.follow.setList(inlineInk.attachments(at));
		t.quiet();
		expect(JSON.stringify(record()), "opened: the record as saved").toBe(JSON.stringify(saved));
		const answers: unknown[] = [];
		t.overlay.attachInBox(["old"], old.bbox, { now: true, attached: (target) => answers.push(target) });
		expect([answers, JSON.stringify(record())], "the automatic road leaves attached ink alone").toEqual([[], JSON.stringify(saved)]);
		t.edit(0, 0, "a new first line\n");
		t.quiet();
		expect([record().target.kind, t.text().slice(record().target.from, record().target.to), record().strokeIds], "after an edit above: the same paragraph").toEqual(["paragraph", L1, ["old"]]);
		expect(JSON.stringify(inlineInk.strokes(at).find((s) => s.id === "old")!.points), "the saved points").toBe(points);
		const now = pen("now", 4 * LH, X(0), X(5));
		inlineInk.record(at).strokes = [...inlineInk.strokes(at), now];
		t.overlay.attachInBox(["now"], now.bbox, { now: true, attached: (target) => answers.push(target) });
		expect(answers.map((a) => [(a as { kind: string }).kind, (a as { text: string }).text]), "a low line drawn now, under the third line").toEqual([["range", "third"]]);
	});

	const drawNow = (t: ReturnType<typeof rig>, path: string, piece: InkStroke[]) => {
		const took: string[][] = [];
		inlineInk.record(path).strokes = [...inlineInk.strokes(path), ...piece];
		t.overlay.attachInBox(piece.map((s) => s.id), unionBounds(piece.map((s) => s.bbox)), { now: true, attached: (g) => took.push([g.kind, g.text]) });
		return took[0];
	};
	const inTurn = (path: string, pieces: InkStroke[][], loose: InkStroke[] = [], lines = [L1, "", "", "", "third line here"]) => {
		const t = rig(path, loose, { lines });
		return pieces.map((piece) => drawNow(t, path, piece));
	};
	const letters = (top: number, high: number, x0 = X(FOX)) => [0, 1, 2].map((k) => strokeOf(`w${k}`, [[1, 0], [4, high], [8, 0], [12, high]].map(([x, y]) => [x0 + k * CW + x!, top + y!])));
	const highlighter = (s: InkStroke): InkStroke => ({ ...s, tool: "highlighter", width: 26, bbox: computeBBox(s.points, 52) });
	const THE_ROW = ["paragraph", L1], THE_WORD = ["range", "fox"];

	for (const [name, high, mark] of [["the highlighter over", 23, highlighter(level("m", LH, 0.35))], ["a strike through", 23, level("m", LH, 0.35)], ["an underline beneath", 14, level("m", LH, 0.6)]] as const) {
		it(`${name} handwriting in the blank line goes where the handwriting is tied, the paragraph`, () => {
			expect(inTurn(`other-${high}-${mark.tool}.md`, [letters(LH + 5, high), [mark]])).toEqual([THE_ROW, THE_ROW]);
		});
	}

	it("control: with a single blank line a line beneath the handwriting, past halfway down, is nearer to the line below and goes to it, as before", () => {
		expect(inTurn("other-one-blank.md", [letters(LH + 5, 14), [level("m", LH, 0.6)]], [], BLANK)).toEqual([THE_ROW, ["paragraph", "third line here"]]);
	});

	it("a strike through handwriting that is tied to nothing keeps the paragraph", () => {
		expect(inTurn("other-loose.md", [[level("m", LH, 0.35)]], letters(LH + 5, 23))).toEqual([THE_ROW]);
	});

	it("a mark counts as broad as it is drawn: the highlighter covers the tops of the letters below its middle, a pen line there is over them and takes the word", () => {
		const below = () => letters(LH + 22, 14);
		expect([inTurn("other-broad.md", [[highlighter(level("m", LH, 0.35))]], below()), inTurn("other-thin.md", [[level("m", LH, 0.35)]], below())]).toEqual([[THE_ROW], [THE_WORD]]);
	});

	it("a quick stroke that crosses the line with no point near it is on it all the same", () => {
		expect(inTurn("other-slash.md", [[level("m", LH, 0.35)]], [strokeOf("s", [[X(FOX) + 10, LH / 2], [X(FOX) + 20, LH + 30]])])).toEqual([THE_ROW]);
	});

	it("control: handwriting beside the line, past its end, is not under it: the word", () => {
		expect(inTurn("other-beside.md", [[level("m", LH, 0.35)]], letters(LH + 5, 23, X(FOX + 3)))).toEqual([THE_WORD]);
	});

	it("control: a second underline under the first takes the word too, and so does one that a neighbour's underline runs into", () => {
		expect(inTurn("other-second.md", [[level("u1", LH, 0.3)], [level("u2", LH, 0.5)]])).toEqual([THE_WORD, THE_WORD]);
		expect(inTurn("other-neighbour.md", [[level("u1", LH, 0.3, X(L1.indexOf("brown")), X(FOX) + 4)], [level("u2", LH, 0.4)]])).toEqual([["range", "brown"], THE_WORD]);
	});

	const shape = (id: string, pts: [number, number][]) => strokeOf(id, pts.map(([x, y]) => [X(FOX + 1.5) + (x * LH) / 24, 1.5 * LH + (y * LH) / 24]));
	const along = (n: number, f: (u: number) => [number, number]) => Array.from({ length: n + 1 }, (_, i) => f(i / n));
	const arches = (w: number, h: number, n: number, x = 0) => along(n * 8, (u) => [x - w / 2 + w * u, (-h / 2) * Math.cos(u * n * Math.PI * 2)]);
	const loops = (w: number, h: number, n: number) => along(n * 12, (u) => [5 - w / 2 + (w - 10) * u + 5 * Math.sin(u * n * Math.PI * 2), (h / 2) * Math.cos(u * n * Math.PI * 2)]);

	for (const [name, ...strokes] of [
		["six arches, 62 by 8 px", arches(62, 8, 6)], ["six arches, 62 by 11 px", arches(62, 11, 6)], ["four arches, 44 by 10 px", arches(44, 10, 4)], ["six loops, 62 by 10 px", loops(62, 10, 6)], ["four loops, 48 by 11 px", loops(48, 11, 4)],
		["two strokes, three arches and one", arches(36, 6, 3, -14), arches(24, 6, 1, 18)],
	] as [string, ...[number, number][][]][]) {
		it(`one small flat handwritten word with no tall letter is writing, no line, and keeps the paragraph: ${name}`, () => {
			expect(inTurn(`word-${name}.md`, [strokes.map((pts, i) => shape(`w${i}`, pts))])).toEqual([THE_ROW]);
		});
	}

	for (const [name, pts] of [
		["slanted by a third of a line", along(12, (u) => [60 * u - 30, 8 * u - 4])], ["bowed by a quarter of a line", along(12, (u) => [60 * u - 30, 3 - 6 * Math.sin(u * Math.PI)])],
		["there and back in one stroke", [...along(12, (u) => [60 * u - 30, -2]), ...along(12, (u) => [30 - 60 * u, 2])]], ["trembling by 3 px", along(30, (u) => [60 * u - 30, Math.round(u * 30) % 2 ? 1.5 : -1.5])],
		["the pen's own, which turns twice", PEN.map(([u, v]) => [58 * u - 29, (v - 0.35) * 24])], ["one wave and a half, 5 px high, which turns twice", arches(60, 5, 1.5)],
	] as [string, [number, number][]][]) {
		it(`a drawn line is one all the same and takes the word: ${name}`, () => {
			expect(inTurn(`line-${name}.md`, [[shape("u", pts)]])).toEqual([THE_WORD]);
		});
	}

	it("two of the pen's own underlines drawn in one go are lines each by itself, however often the pen turns in both together, and take the word", () => {
		const own = (id: string, y: number) => shape(id, PEN.map(([u, v]) => [58 * u - 29, (v - 0.35) * 24 + y]));
		expect(inTurn("line-two.md", [[own("u1", -1.7), own("u2", 1.7)]])).toEqual([THE_WORD]);
	});

	for (const n of [2, 6]) {
		it(`control: a wavy underline of ${n} waves, 5 px high, cannot be told from a word and keeps the paragraph, as before`, () => {
			expect(inTurn(`line-wavy-${n}.md`, [[shape("u", arches(60, 5, n))]])).toEqual([THE_ROW]);
		});
	}

	it("the w of a word really written with a pen, 1.3 by 0.4 lines, keeps the paragraph, and so it does drawn a quarter wider, as flat as a line", () => {
		const pts = realInk.strokes.find((s) => s.id.startsWith("5b035ebd"))!.pts;
		const w = Array.from({ length: pts.length / 4 }, (_, i) => ({ x: pts[4 * i]!, y: pts[4 * i + 1]!, pressure: pts[4 * i + 2]!, t: pts[4 * i + 3]! }));
		const line = realInk.fontRefPx * 1.5, box = computeBBox(w, 0);
		expect([w.length, box.width / line, box.height / line].map((v) => Math.round(v * 10) / 10), "premise: 62 points, 1.3 by 0.4 lines").toEqual([62, 1.3, 0.4]);
		const drawn = (wider: number) => shape("w", w.map(({ x, y }) => [((x - box.x - box.width / 2) * 24 * wider) / line, ((y - box.y - box.height / 2) * 24) / line]));
		expect(computeBBox(drawn(1.25).points, 0), "premise: four times as wide as high").toSatisfy((b: { width: number; height: number }) => b.width >= 4 * b.height && b.height <= LH / 2);
		expect([1, 1.25].map((wider) => inTurn(`word-real-${wider}.md`, [[drawn(wider)]]))).toEqual([[THE_ROW], [THE_ROW]]);
	});

	it("attached handwriting that went down with text typed above it counts where it is shown, not where it is stored", () => {
		const path = "other-moved.md", writing = letters(LH + 5, 23), t = rig(path, [], { lines: BLANK, follow: true });
		expect(drawNow(t, path, writing)).toEqual(THE_ROW);
		t.quiet();
		t.edit(0, 0, "a new first line\n");
		const shown = t.anchors.strokesFor(path, inlineInk.strokes(path));
		expect(shown[0]!.bbox.y - writing[0]!.bbox.y, "premise: shown one line lower than stored").toBe(LH);
		expect(drawNow(t, path, [level("m", 2 * LH, 0.35)])).toEqual(THE_ROW);
	});

	it("loose handwriting that went down when the picture above it was drawn counts where it is shown, not where it is stored", () => {
		const path = "other-moved-loose.md", writing = letters(2 * LH + 5, 23), opts: NonNullable<Parameters<typeof rig>[2]> = { lines: ["![[pic.png]]", ...BLANK] };
		const t = rig(path, writing, opts);
		t.quiet();
		t.quiet();
		opts.tall = [1];
		t.anchors.layoutChanged(path, inlineInk.strokes(path), "measure");
		const shown = t.anchors.strokesFor(path, inlineInk.strokes(path));
		expect(shown[0]!.bbox.y - writing[0]!.bbox.y, "premise: shown lower than stored by what the picture gained").toBe(TALL - LH);
		expect(drawNow(t, path, [level("m", TALL + LH, 0.35)])).toEqual(THE_ROW);
	});

	it("control: the look at the ink beside a line changes none of it: a stroke that keeps a line anchor for this width is left as it is", async () => {
		const path = "other-kept.md", writing = letters(LH + 5, 23), s = writing[0]!, m = level("m", LH, 0.35), t = rig(path, writing, { lines: BLANK });
		t.quiet();
		t.quiet();
		t.anchors.setSignature({ ...SIG, width: SIG.width / 2 });
		t.quiet();
		t.anchors.setSignature(SIG);
		t.anchors.detached();
		const was = s.lineAnchor, bytes = JSON.stringify(was);
		expect([was?.width, was?.kept?.map((k) => k.width)], "premise: taken at the other width, one kept for this one").toEqual([SIG.width / 2, [SIG.width]]);
		inlineInk.record(path).strokes = [...inlineInk.strokes(path), m];
		t.overlay.attachInBox(["m"], m.bbox);
		expect([s.lineAnchor === was, JSON.stringify(s.lineAnchor)], "the line's words are read, nothing is attached yet").toEqual([true, bytes]);
		t.anchors.shownOne(s);
		expect(s.lineAnchor === was, "premise: asked for its place now, it changes its anchor").toBe(false);
		await Promise.resolve();
		expect((inlineInk.attachments(path) as AttachmentRecord[]).map((a) => [a.target.kind, a.target.text]), "premise: the writing was seen").toEqual([THE_ROW]);
	});
});

describe("a block between the row and a low flat line: the line is not that row's underline", () => {
	const flat = (y: number) => strokeOf("u", [[X(FOX), y], [X(FOX + 1.5), y], [X(FOX + 3), y]]);
	const pick = async (path: string, y: number, opts: Parameters<typeof rig>[2]) => {
		const r = await rig(path, [flat(y)], opts).attach(["u"]);
		return [r.target.kind, r.target.text];
	};
	const BLANK = [L1, "", "third line here"], LAST = ["a second plain line", L1];

	it("just under a tall block hung under the row, a blank line beneath, keeps the paragraph", async () => {
		expect(await pick("block-tall.md", LH + 60 + 0.2 * LH, { lines: BLANK, hung: { n: 1, h: 60, side: 1 } })).toEqual(["paragraph", L1]);
	});

	it("under a block so low that the line is within three quarters of a line of the row keeps the paragraph", async () => {
		expect(await pick("block-low.md", LH + 12 + 0.3 * LH, { lines: BLANK, hung: { n: 1, h: 12, side: 1 } })).toEqual(["paragraph", L1]);
	});

	it("under a block that hangs over the blank line's own text keeps the paragraph", async () => {
		expect(await pick("block-before.md", LH + 12 + 0.3 * LH, { lines: BLANK, hung: { n: 2, h: 12, side: -1 } })).toEqual(["paragraph", L1]);
	});

	it("under a block at the note's end keeps the paragraph", async () => {
		expect(await pick("block-last.md", 2 * LH + 12 + 0.3 * LH, { lines: LAST, hung: { n: 2, h: 12, side: 1 } })).toEqual(["paragraph", L1]);
	});

	it("control: a block over the row's own text is not between: the word", async () => {
		expect(await pick("block-over.md", 60 + LH + 0.35 * LH, { lines: BLANK, hung: { n: 1, h: 60, side: -1 } })).toEqual(["range", "fox"]);
	});

	it("control: under a picture's line the text over the picture is not taken", async () => {
		expect(await pick("block-picture.md", LH + TALL + 0.35 * LH, { lines: [L1, "![[pic.png]]", "", "third line here"], tall: [2] })).toEqual(["paragraph", "![[pic.png]]"]);
	});
});

describe("a mark that is no low line goes by the ink as drawn, not by its stored box", () => {
	const inked = (s: InkStroke, width: number): InkStroke => ({ ...s, bbox: computeBBox(s.points, (2 * width * LH) / 24) });
	const line = (id: string, x0: number, x1: number, y: number) => strokeOf(id, [[x0, y - 1], [(x0 + x1) / 2, y + 1], [x1, y]]);
	const pick = async (path: string, strokes: InkStroke[], lines: string[]) => {
		const r = await rig(path, strokes, { lines }).attach(strokes.map((s) => s.id));
		return [r.target.kind, r.target.text];
	};
	const HIGHLIGHTER = 16, BOLD = 3.96, MEDIUM = 2.2;
	const LIST = ["- buy apples", "- buy butter", "- buy plums"], A = 6;

	it("the highlighter through one word: the word", async () => {
		expect(await pick("tie-highlight.md", [inked(line("h", X(FOX), X(FOX + 3), LH / 2), HIGHLIGHTER)], [L1, "", "third line here"])).toEqual(["range", "fox"]);
	});

	it("two words marked on two rows, one under the other: a paragraph, never one of the two words", async () => {
		const both = (width: number, y: number) => [line("a", X(A), X(A + 6), y), line("b", X(A), X(A + 6), y + LH)].map((s) => inked(s, width));
		expect([(await pick("tie-rows-highlight.md", both(HIGHLIGHTER, LH / 2), LIST))[0], (await pick("tie-rows-bold.md", both(BOLD, 0.92 * LH), LIST))[0]]).toEqual(["paragraph", "paragraph"]);
	});

	it("an underline a fifth of a line under the row, over the blank line, that starts just short of the middle of the word before: its own word", async () => {
		const u = inked(line("u", X(12.5) + 4, X(FOX + 3), 1.2 * LH), MEDIUM);
		expect(u.bbox.x < X(12.5), "premise: the stored box passes that middle").toBe(true);
		expect(await pick("tie-close.md", [u], [L1, "", "third line here"])).toEqual(["range", "fox"]);
	});

	it("a loop on loose ink that went down when the picture above it was drawn: the word where the loop is shown, not where it is stored", async () => {
		const path = "tie-shown.md", c = loop("c", X(FOX) - 4, X(FOX + 3) + 4, LH + 3, 2 * LH + 21), opts: NonNullable<Parameters<typeof rig>[2]> = { lines: ["![[pic.png]]", L1, "", "third line here"] };
		const was = c.bbox.y, t = rig(path, [c], opts);
		t.quiet();
		t.quiet();
		opts.tall = [1];
		t.anchors.layoutChanged(path, inlineInk.strokes(path), "measure");
		expect([t.anchors.shownOne(c)!.bbox.y - was, c.bbox.y - was], "premise: shown lower by what the picture gained, stored where it was").toEqual([TALL - LH, 0]);
		const { target } = await t.attach(["c"]);
		expect([target.kind, target.text]).toEqual(["range", "fox"]);
	});
});

describe("how the user sees the target", () => {
	it("selecting the group marks exactly the target words", async () => {
		const { overlay, attach, sent } = rig("range-mark.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 36)]);
		await attach(["c"]);
		const { attachChromeOf } = await import("./AttachDecoration");
		sent.length = 0;
		attachChromeOf(overlay as never, inlineInk.attachments("range-mark.md"), inlineInk.strokes("range-mark.md"), 1);
		await Promise.resolve();
		const marks = sent.flatMap((s) => [(s as { effects?: unknown }).effects ?? []].flat())
			.filter((e) => (e as { is(t: unknown): boolean }).is(setAttachTarget)).map((e) => (e as { value: unknown }).value);
		expect(marks.at(-1)).toEqual({ from: FOX, to: FOX + 3 });
	});

	it("selecting a paragraph group marks its whole paragraph, every wrapped row of it", async () => {
		const long = "the quick brown fox jumps over the lazy dog by the river bank";
		const path = "range-mark-para.md", lines = [long, "a second plain line", "third line here"];
		const { overlay, attach, sent } = rig(path, [loop("p", X(FOX) - 4, X(FOX + 3) + 4, -32, 72)], { lines });
		expect(rowsOf(long).length, "premise: the paragraph wraps").toBeGreaterThan(1);
		const r = await attach(["p"]);
		expect([r.target.kind, r.target.from, r.target.to], "premise: a paragraph group on the whole first line").toEqual(["paragraph", 0, long.length]);
		const { attachChromeOf } = await import("./AttachDecoration");
		sent.length = 0;
		attachChromeOf(overlay as never, inlineInk.attachments(path), inlineInk.strokes(path), 1);
		await Promise.resolve();
		const marks = sent.flatMap((s) => [(s as { effects?: unknown }).effects ?? []].flat())
			.filter((e) => (e as { is(t: unknown): boolean }).is(setAttachTarget)).map((e) => (e as { value: unknown }).value);
		expect(marks.at(-1)).toEqual({ from: 0, to: long.length });
	});

	it("the label reads Attached on a word group and on a paragraph group", async () => {
		const word = rig("range-label-word.md", [loop("c", X(FOX) - 4, X(FOX + 3) + 4, 4, 36)]);
		const w = await word.attach(["c"]);
		const para = rig("range-label-para.md", [loop("p", X(FOX) - 4, X(FOX + 3) + 4, -32, 72)]);
		const p = await para.attach(["p"]);
		expect([w.target.kind, p.target.kind], "premise: one word group, one paragraph group").toEqual(["range", "paragraph"]);
		const label = (r: ReturnType<typeof rig>, rec: AttachmentRecord, path: string) => {
			const follow = r.anchors.follow;
			const boxes = groupBoxes([rec], r.anchors.freeFor(path, inlineInk.strokes(path)).members, (id) => follow.groupOffset(id), (id) => follow.followsText(id), () => undefined);
			return attachChrome(boxes, [rec.id]).labels.map((l) => l.text);
		};
		expect(label(word, w, "range-label-word.md"), "the word group's label").toEqual(["Attached"]);
		expect(label(para, p, "range-label-para.md"), "the paragraph group's label").toEqual(["Attached"]);
		expect(ATTACH_STRINGS.attached).toBe("Attached");
	});
});
