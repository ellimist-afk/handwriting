import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { BlockType } from "@codemirror/view";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { SelectionModel } from "../objects/SelectionModel";
import { targetAt, type AttachmentData, type AttachmentRecord } from "./InkAttachments";

const CW = 14, LH = 40, FH = 26, COLS = 30;
const SIG = { width: COLS * CW, fontPx: 26, charWidth: CW };
const LINES = ["the quick brown fox jumps", "a second plain line", "third line here", "fourth line here"];

function strokeOf(id: string, pts: [number, number][]): InkStroke {
	const points = pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: 1 };
}

const loop = (id: string, x0: number, x1: number, y0: number, y1: number) =>
	strokeOf(id, [[x0, (y0 + y1) / 2], [(x0 + x1) / 2, y0], [x1, (y0 + y1) / 2], [(x0 + x1) / 2, y1], [x0 + 2, (y0 + y1) / 2]]);

const mark = (id: string, x: number, y: number) => strokeOf(id, [[x, y], [x + 20, y + 10], [x + 40, y + 4]]);

function rig(path: string, strokes: InkStroke[], attachments: AttachmentData[] = [], viewTo?: number) {
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments };
	rec.attachments = undefined as unknown as typeof rec.attachments;
	rec.strokes = strokes;
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	const state = { doc: Text.of(LINES) };
	const extra = new Map<number, number>();
	const heightOf = (n: number) => LH + (extra.get(n) ?? 0);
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
	const anchors = new LineAnchors(layout);
	anchors.setSignature(SIG);
	anchors.drawn(1, state.doc.lines);
	anchors.drawn(1, state.doc.lines, true, true);
	const selection = new SelectionModel();
	const noop = () => {};
	const view = {
		scaleY: 1,
		defaultLineHeight: LH,
		state,
		get viewport() { return { from: 0, to: viewTo ? state.doc.line(viewTo).to : state.doc.length }; },
		lineBlockAt: (pos: number) => blockOf(state.doc.lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			for (let n = 1; n <= state.doc.lines; n++) if (h < blockOf(n).bottom || n === state.doc.lines) return blockOf(n);
			return blockOf(1);
		},
		coordsAtPos: (pos: number) => {
			const line = state.doc.lineAt(pos), left = (pos - line.from) * CW, top = topOf(line.number) + (LH - FH) / 2;
			return { left, right: left, top, bottom: top + FH };
		},
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
		dispatch: noop,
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
	const anchorAll = () => {
		for (const s of inlineInk.strokes(path)) anchors.anchorNew(path, s);
	};
	const attach = async (ids: string[]) => {
		selection.selectExactly(ids);
		expect(overlay.attachSelected(), "Attach is offered").toBe(true);
		await Promise.resolve();
		const list = inlineInk.attachments(path);
		expect(list, "Attach made one record").toHaveLength(1);
		return list[0] as AttachmentRecord;
	};
	const grow = (n: number, px: number) => {
		extra.set(n, (extra.get(n) ?? 0) + px);
		anchors.layoutChanged(path, inlineInk.strokes(path), "measure");
		anchors.follow.layoutChanged();
		overlay.requestFollowMeasure();
	};
	const tops = () => {
		const at = (list: readonly InkStroke[]) => new Map(list.map((s) => [s.id, s.bbox.y]));
		return { shown: at(overlay.noteStrokes(path)), exported: at(overlay.exportStrokes(path)) };
	};
	const stored = (id: string) => inlineInk.strokes(path).find((s) => s.id === id)!.bbox.y;
	const dy = (id: string) => overlay.lineAnchorDy(inlineInk.strokes(path).find((s) => s.id === id)!);
	const ids = () => ({ store: inlineInk.strokes(path).map((s) => s.id), exported: overlay.exportStrokes(path).map((s) => s.id) });
	return { overlay, anchors, anchorAll, attach, grow, tops, stored, dy, ids, topOf, doc: () => state.doc.toString() };
}

const X = (c: number) => c * CW;
const L3 = LINES[2]!.indexOf("line");
const circleL3 = () => loop("g", X(L3) - 4, X(L3 + 4) + 4, 84, 116);

describe("the drawing export takes every stroke where this pane shows it", () => {
	it("E1: lines above measured taller, no text change: each loose stroke is exported where the pane shows it, beside an attached group", async () => {
		const t = rig("export-e1.md", [mark("top", 300, 10), circleL3(), mark("f", 250, 130)]);
		t.anchorAll();
		const r = await t.attach(["g"]);
		expect(r.strokeIds, "premise: the group is the circle alone").toEqual(["g"]);
		const before = t.tops();
		for (const id of ["top", "g", "f"]) expect(before.exported.get(id), `premise: ${id} exported where shown before any change`).toBe(before.shown.get(id));
		t.grow(1, 40);
		t.grow(3, 24);
		const { shown, exported } = t.tops();
		expect(t.dy("f"), "premise: a layout was read, the line 4 stroke's correction is 64 (over one line)").toBeCloseTo(64, 6);
		expect(shown.get("g")! - t.stored("g"), "premise: the pane shows the group moved with its word").toBeCloseTo(40, 6);
		expect(shown.get("f")! - t.stored("f"), "premise: the pane shows the loose stroke on line 4 moved with its line").toBeCloseTo(64, 6);
		expect(shown.get("top")! - t.stored("top"), "premise: the loose stroke on line 1 does not move").toBeCloseTo(0, 6);
		expect(exported.get("g"), "the group's member is exported where the pane shows it (as base)").toBeCloseTo(shown.get("g")!, 6);
		expect(exported.get("top"), "the unmoved loose stroke is exported where the pane shows it").toBeCloseTo(shown.get("top")!, 6);
		expect(exported.get("f"), "the moved loose stroke is exported where the pane shows it, not where it was drawn").toBeCloseTo(shown.get("f")!, 6);
	});

	it("E2: no group in the note: a loose stroke is exported where the pane shows it after the lines above are measured taller", () => {
		const t = rig("export-e2.md", [mark("top", 300, 10), mark("f", 250, 130)]);
		t.anchorAll();
		t.grow(1, 40);
		t.grow(3, 24);
		const { shown, exported } = t.tops();
		expect(t.dy("f"), "premise: a layout was read, the line 4 stroke's correction is 64 (over one line)").toBeCloseTo(64, 6);
		expect(shown.get("f")! - t.stored("f"), "premise: the pane shows the loose stroke on line 4 moved with its line").toBeCloseTo(64, 6);
		expect(shown.get("top")! - t.stored("top"), "premise: the loose stroke on line 1 does not move").toBeCloseTo(0, 6);
		expect(exported.get("top"), "the unmoved loose stroke is exported where the pane shows it").toBeCloseTo(shown.get("top")!, 6);
		expect(exported.get("f"), "the moved loose stroke is exported where the pane shows it, not where it was drawn").toBeCloseTo(shown.get("f")!, 6);
	});

	it("E3: a group this pane has not read yet is exported at the correction its record kept, and loose ink where the pane shows it", () => {
		const g = circleL3(), doc = LINES.join("\n"), from = doc.indexOf("line", doc.indexOf("third"));
		const kept: AttachmentRecord = {
			v: 1, id: "att-e3", strokeIds: ["g"], target: targetAt(doc, from, from + 4, "range"),
			ref: { x: X(L3), y: 80 }, layout: { width: SIG.width, font: SIG.fontPx }, probe: { id: "g", x: g.points[0]!.x, y: g.points[0]!.y },
			shown: { dx: 0, dy: 40 },
		};
		const t = rig("export-e3.md", [g, mark("f", 250, 130)], [kept], 2);
		t.anchorAll();
		t.grow(1, 40);
		const { shown, exported } = t.tops();
		expect(shown.has("g"), "premise: the pane has not read the group, so it does not paint it").toBe(false);
		expect(t.dy("f"), "premise: a layout was read, the loose stroke's correction is 40 (one line)").toBeCloseTo(40, 6);
		expect(shown.get("f")! - t.stored("f"), "premise: the pane shows the loose stroke moved with its line").toBeCloseTo(40, 6);
		const order = t.ids();
		expect(order.exported, "every stored stroke is exported once, in store order, the pending member too").toEqual(order.store);
		expect(exported.get("g")! - t.stored("g"), "the pending group's member is exported at the correction its record kept").toBeCloseTo(40, 6);
		expect(exported.get("f"), "the loose stroke is exported where the pane shows it").toBeCloseTo(shown.get("f")!, 6);
	});
});
