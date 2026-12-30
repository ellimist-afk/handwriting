import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, Transaction, type ChangeSet, type Text, type TransactionSpec } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import type { InlineInkHost } from "./InlineInkStore";
import { serializePage, type PageData } from "../model/PageData";
import type { InkStroke } from "../ink/Stroke";
import { LineAnchors } from "./LineAnchor";
import { insertSpaceMembers, normalizeText, resolveTarget, standsAt, targetAt, type AttachmentRecord } from "./InkAttachments";
import { rowsOf, strokeIdsBelow } from "./InsertSpace";
import { inkApplied, inkEffect, invertInkOp, type InkOp } from "./InkHistory";
import { inkToSvg } from "../ink/SvgExport";
import { inkToPdf } from "../ink/InkPdf";
import { bytesOf } from "../pdf/PdfSyntax";
import { shiftedStroke } from "./LineAnchor";
import { installRegisterExportCommands } from "../commands/RegisterExportCommands";

let serial = 0;
const paths = new Set<string>();
beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	for (const p of paths) inlineInk.handleDelete(p);
	paths.clear();
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function stroke(id: string, y: number): InkStroke {
	return {
		id, tool: "pen", color: "#000000", width: 2,
		points: [{ x: 300, y, pressure: 0.5, t: 0 }, { x: 320, y: y + 8, pressure: 0.5, t: 8 }],
		bbox: { x: 300, y, width: 20, height: 8 }, createdAt: 1,
	} as InkStroke;
}

const BODY = 24;
const H1 = 1.2 * 1.618 * 16;
const HEADING_PAD = 16;

interface Row { n: number; from: number; to: number; top: number; pad: number; lh: number; height: number; textTop: number; kind: "h1" | "body"; el: FakeLine }
interface FakeLine { nodeType: 1; kind: "h1" | "body"; top: number; closest(sel: string): FakeLine | null; getBoundingClientRect(): { top: number; left: number } }

function layout(state: EditorState): Row[] {
	const doc = state.doc;
	const rows: Row[] = [];
	let top = 0;
	for (let n = 1; n <= doc.lines; n++) {
		const line = doc.line(n);
		const isH1 = /^# /.test(line.text);
		const blank = line.text.trim() === "";
		const prev = n > 1 ? doc.line(n - 1).text : null;
		const prev2 = n > 2 ? doc.line(n - 2).text : null;
		let pad = 0;
		if (isH1) pad = prev !== null && prev.trim() === "" && prev2 !== null && /^#{1,6} /.test(prev2) ? 0 : HEADING_PAD;
		else if (!blank && prev !== null && /^#{1,6} /.test(prev)) pad = 0;
		const lh = isH1 ? H1 : BODY;
		const kind = isH1 ? "h1" : "body";
		const el: FakeLine = {
			nodeType: 1, kind, top,
			closest(sel: string) { return sel === ".cm-line" ? this : null; },
			getBoundingClientRect() { return { top: this.top, left: 0 }; },
		};
		rows.push({ n, from: line.from, to: line.to, top, pad, lh, height: pad + lh, textTop: top + pad, kind, el });
		top += pad + lh;
	}
	return rows;
}

async function rig(text: string, full = false) {
	const path = `space-attached-${++serial}.md`;
	paths.add(path);
	const pageId = `space-attached-id-${serial}`;
	const written: PageData[] = [];
	inlineInk.attachHost({
		readPageId: (p) => (p === path ? pageId : null),
		claimId: async () => ({ pageId }),
		loadSidecar: async () => null,
		scheduleSidecar: (_id, page) => void written.push(page),
		notify() {},
	});
	await inlineInk.ensureLoaded(path);
	let failDispatch = false;
	let fromHistory = false;
	const inkOps: InkOp[] = [];
	const steps: { ops: InkOp[]; changes: ChangeSet; startDoc: Text }[] = [];
	let state = EditorState.create({ doc: text });
	const rowAtY = (y: number) => {
		const rows = layout(state);
		return rows.find(r => y >= r.top && y < r.top + r.height) ?? (y < 0 ? rows[0]! : rows[rows.length - 1]!);
	};
	const rowAtPos = (pos: number) => {
		const n = state.doc.lineAt(pos).number;
		return layout(state)[n - 1]!;
	};
	const fakeWin = {
		getComputedStyle: (el: FakeLine) => ({ lineHeight: `${el.kind === "h1" ? H1 : BODY}px` }),
		requestAnimationFrame: () => 0, cancelAnimationFrame() {},
	};
	const view = {
		get state() { return state; },
		dom: { isConnected: true, ownerDocument: { defaultView: fakeWin } },
		contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
		documentTop: 0, scaleX: 1, scaleY: 1, defaultLineHeight: BODY,
		posAtCoords: ({ y }: { x: number; y: number }) => rowAtY(y).from,
		coordsAtPos: (pos: number) => { const r = rowAtPos(pos); return { top: r.textTop, bottom: r.textTop + r.lh, left: 0, right: 0 }; },
		domAtPos: (pos: number) => ({ node: rowAtPos(pos).el, offset: 0 }),
		lineBlockAt: (pos: number) => { const r = rowAtPos(pos); return { from: r.from, to: r.to, top: r.top, bottom: r.top + r.height, height: r.height }; },
		dispatch: (input: Transaction | TransactionSpec) => {
			if (failDispatch) throw new Error("injected dispatch failure");
			const tr = input instanceof Transaction ? input : state.update(input);
			state = tr.state;
			const ops = tr.effects.filter((e) => e.is(inkEffect)).map((e) => e.value as InkOp);
			inkOps.push(...ops);
			if (tr.docChanged) steps.push({ ops, changes: tr.changes, startDoc: tr.startState.doc });
			if (fromHistory && !tr.annotation(inkApplied)) {
				if (ops.length > 1) overlay.endLiveGestureForHistory();
				if (ops.length <= 1 || ops.every((op) => overlay.inkOpStands(op, tr.docChanged))) for (const op of ops) overlay.applyInkOp(op, tr.docChanged);
			}
			if (tr.docChanged) overlay.followDocChanged(path, (full ? { changes: tr.changes, startState: tr.startState, state: tr.state } : { changes: tr.changes }) as unknown as ViewUpdate);
		},
	};
	const overlay = Object.create(InkOverlayPlugin.prototype) as any;
	Object.assign(overlay, {
		view, container: {}, scale: 1, cssScale: 1, contentStyle: undefined,
		spaceTextEnd: null, spacePreview: null, spacePlan: null, spaceHoverY: null, spaceFeedbackRaf: null,
		spaceIds: [], spaceBounds: null, spaceLineY: null, spaceTotalDy: 0, spaceFromY: 0,
		filePath: () => path,
		fontZoom: 1,
		lineAnchorState: new LineAnchors(() => null),
		shownSteps: Array.from({ length: 16 }, () => ({ step: 0, bound: null })),
		camera: { screenToWorld: (x: number, y: number) => ({ x, y }) },
		damage: { addRect() {}, addAll() {} },
		selection: { prune() {} },
		frontierCache: { invalidate() {} },
		showSpaceCursor() {}, scheduleRepaint() {}, repaintPath() {}, redrawSelectionUI() {},
	});
	return {
		overlay, path, written, inkOps, steps,
		failNextEdit: () => void (failDispatch = true),
		history(spec: TransactionSpec) {
			fromHistory = true;
			try { view.dispatch(spec); } finally { fromHistory = false; }
		},
		get state() { return state; },
		rows: () => layout(state),
		inkY: (id: string) => inlineInk.strokes(path).find(s => s.id === id)!.points[0]!.y,
		gesture(y: number, drag: number) {
			overlay.spaceDown({ x: 300, y, pressure: 0.5, t: 0 }, {} as PointerEvent);
			const plan = overlay.spacePlan;
			const n = 8;
			for (let i = 1; i <= n; i++) overlay.spaceMove([{ x: 300, y: y + drag * i / n, pressure: 0.5, t: i * 8 }]);
			overlay.spaceUp();
			return plan as { y: number; from: number; lineHeight: number; doc: unknown };
		},
	};
}


const TEXT = "Intro paragraph\nSecond line\nThird line\nFourth line\n";

function attach(r: Awaited<ReturnType<typeof rig>>, id: string, ids: string[], line: string): void {
	const from = TEXT.indexOf(line);
	const top = r.rows()[r.state.doc.lineAt(from).number - 1]!.top;
	const record: AttachmentRecord = { v: 1, id, strokeIds: ids, target: targetAt(TEXT, from, from + line.length, "paragraph"), ref: { x: 0, y: top }, layout: { width: 600, font: 16 }, probe: { id: ids[0]!, x: 300, y: 0 } };
	inlineInk.setAttachments(r.path, [...inlineInk.attachments(r.path), record], false);
	r.overlay.lineAnchors.follow.setList(inlineInk.attachments(r.path));
	r.overlay.lineAnchors.follow.attached(record, top);
}

type Rig = Awaited<ReturnType<typeof rig>>;

const shownY = (r: Awaited<ReturnType<typeof rig>>, id: string) => r.inkY(id) + (r.overlay.lineAnchors.follow.offsetOf(id)?.dy ?? 0);

describe("insert space and attached ink", () => {
	it("a group whose words are below the seam moves once, with its words, even where its ink is above the seam", async () => {
		const r = await rig(TEXT);
		const thirdTop = r.rows()[2]!.textTop;
		inlineInk.applyAddLive(r.path, [stroke("free", 76), stroke("a1", thirdTop + 4), stroke("a2", 20)]);
		attach(r, "att-a", ["a1", "a2"], "Fourth line");
		const before = { free: shownY(r, "free"), a1: shownY(r, "a1"), a2: shownY(r, "a2") };
		r.gesture(46, 3 * BODY);
		expect(r.state.doc.lines, "premise: three lines opened").toBe(TEXT.split("\n").length + 3);
		expect(shownY(r, "free")).toBe(before.free + 3 * BODY);
		expect(shownY(r, "a1")).toBe(before.a1 + 3 * BODY);
		expect(shownY(r, "a2"), "a member above the seam moves with its group").toBe(before.a2 + 3 * BODY);
	});

	it("a group whose words are above the seam stays whole, even where its ink is below", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("free", 76), stroke("h1", 80)]);
		attach(r, "att-h", ["h1"], "Intro paragraph");
		const before = { free: shownY(r, "free"), h1: shownY(r, "h1") };
		r.gesture(46, 3 * BODY);
		expect(shownY(r, "free")).toBe(before.free + 3 * BODY);
		expect(shownY(r, "h1")).toBe(before.h1);
	});

	it("the drag's picture carries a moving group whole and leaves a held group, ink above or below the seam", async () => {
		const r = await rig(TEXT);
		const thirdTop = r.rows()[2]!.textTop;
		inlineInk.applyAddLive(r.path, [stroke("a1", thirdTop + 4), stroke("a2", 20), stroke("h1", 80)]);
		attach(r, "att-a", ["a1", "a2"], "Fourth line");
		attach(r, "att-h", ["h1"], "Intro paragraph");
		r.overlay.spaceDown({ x: 300, y: 46, pressure: 0.5, t: 0 }, {} as PointerEvent);
		expect([...r.overlay.spaceIds].sort()).toEqual(["a1", "a2"]);
	});

	it("a hover whose seam crosses a group's words, no ink row changing side, lists the group again", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("g", 5)]);
		attach(r, "att-g", ["g"], "Fourth line");
		const at = (y: number) => (r.overlay.spacePreview = r.overlay.previewSpace({ y } as never));
		expect(at(40).moving).toEqual(["g"]);
		expect(at(100).moving).toEqual([]);
	});

	function dragThree(r: Awaited<ReturnType<typeof rig>>): { down: string[]; last: string[] } {
		r.overlay.spaceDown({ x: 300, y: 46, pressure: 0.5, t: 0 }, {} as PointerEvent);
		const down = [...r.overlay.spaceIds].sort();
		for (let i = 1; i <= 8; i++) r.overlay.spaceMove([{ x: 300, y: 46 + 3 * BODY * i / 8, pressure: 0.5, t: i * 8 }]);
		const last = [...r.overlay.spaceIds].sort();
		r.overlay.spaceUp();
		return { down, last };
	}

	function held(r: Awaited<ReturnType<typeof rig>>, id: string, ids: string[]): void {
		attach(r, id, ids, "Fourth line");
		r.overlay.lineAnchors.follow.setList(inlineInk.attachments(r.path), new Map([[id, "needs-reattachment"]]));
	}

	it("a group whose words need reattachment, wholly below the seam, moves once as free ink, in the picture and at the lift", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("free", 76), stroke("n1", 80), stroke("n2", 90)]);
		held(r, "att-n", ["n1", "n2"]);
		const before = { free: shownY(r, "free"), n1: shownY(r, "n1"), n2: shownY(r, "n2") };
		const lists = dragThree(r);
		expect(lists, "the picture moves the group with the free ink").toEqual({ down: ["free", "n1", "n2"], last: ["free", "n1", "n2"] });
		expect(r.state.doc.lines, "premise: three lines opened").toBe(TEXT.split("\n").length + 3);
		expect(shownY(r, "free")).toBe(before.free + 3 * BODY);
		expect(shownY(r, "n1")).toBe(before.n1 + 3 * BODY);
		expect(shownY(r, "n2")).toBe(before.n2 + 3 * BODY);
	});

	it("a group whose words need reattachment, its top above the seam, does not move, in the picture or at the lift", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("free", 76), stroke("s1", 20), stroke("s2", 90)]);
		held(r, "att-s", ["s1", "s2"]);
		const before = { free: shownY(r, "free"), s1: shownY(r, "s1"), s2: shownY(r, "s2") };
		expect(dragThree(r)).toEqual({ down: ["free"], last: ["free"] });
		expect(shownY(r, "free")).toBe(before.free + 3 * BODY);
		expect(shownY(r, "s1")).toBe(before.s1);
		expect(shownY(r, "s2")).toBe(before.s2);
	});

	it("a group whose words were deleted, wholly below the seam, moves once as free ink, in the picture and at the lift", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("free", 76), stroke("c1", 90)]);
		attach(r, "att-c", ["c1"], "Fourth line");
		const [rec] = inlineInk.attachments(r.path) as AttachmentRecord[];
		inlineInk.setAttachments(r.path, [{ ...rec!, target: { ...rec!.target, to: rec!.target.from } }], false);
		r.overlay.lineAnchors.follow.setList(inlineInk.attachments(r.path));
		const before = { free: shownY(r, "free"), c1: shownY(r, "c1") };
		expect(dragThree(r)).toEqual({ down: ["c1", "free"], last: ["c1", "free"] });
		expect(shownY(r, "free")).toBe(before.free + 3 * BODY);
		expect(shownY(r, "c1")).toBe(before.c1 + 3 * BODY);
	});

	it("a group whose words need reattachment, moved by the lift, has its record's reference point and probe moved with it", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("n1", 80)]);
		held(r, "att-n", ["n1"]);
		const rec = () => inlineInk.attachments(r.path)[0] as AttachmentRecord;
		const before = { ref: rec().ref.y - r.inkY("n1"), probe: rec().probe.y - r.inkY("n1") };
		dragThree(r);
		expect(r.inkY("n1"), "premise: the lift moved the member").toBe(80 + 3 * BODY);
		expect(rec().ref.y - r.inkY("n1")).toBe(before.ref);
		expect(rec().probe.y - r.inkY("n1")).toBe(before.probe);
	});

	it("a group whose words need reattachment and whose shown top is below the seam, its stored top above, moves as free ink", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("free", 76), stroke("k1", 30)]);
		attach(r, "att-k", ["k1"], "Fourth line");
		const [rec] = inlineInk.attachments(r.path) as AttachmentRecord[];
		inlineInk.setAttachments(r.path, [{ ...rec!, ref: { x: rec!.ref.x, y: rec!.ref.y - 30 } }], false);
		r.overlay.lineAnchors.follow.setList(inlineInk.attachments(r.path));
		r.overlay.lineAnchors.follow.setList(inlineInk.attachments(r.path), new Map([["att-k", "needs-reattachment"]]));
		expect(shownY(r, "k1"), "premise: shown 30 below its points, past the seam").toBe(60);
		const before = { free: shownY(r, "free"), k1: shownY(r, "k1") };
		expect(dragThree(r)).toEqual({ down: ["free", "k1"], last: ["free", "k1"] });
		expect(shownY(r, "free")).toBe(before.free + 3 * BODY);
		expect(shownY(r, "k1")).toBe(before.k1 + 3 * BODY);
	});

	it("an undo and a redo of an Insert Space over a group whose words need reattachment, text and all, keep points, record and text together", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("n1", 80)]);
		held(r, "att-n", ["n1"]);
		const rec = () => inlineInk.attachments(r.path)[0] as AttachmentRecord;
		const at = () => ({ y: r.inkY("n1"), ref: rec().ref.y, probe: rec().probe.y, target: rec().target, text: r.state.doc.toString() });
		const before = at();
		dragThree(r);
		const lifted = at();
		expect(lifted.y, "premise: the lift moved the member").toBe(before.y + 3 * BODY);
		const { ops, changes, startDoc } = r.steps.splice(0)[0]!;
		for (const op of [...ops].reverse()) r.overlay.applyInkOp(invertInkOp(op), true);
		r.overlay.view.dispatch({ changes: changes.invert(startDoc) });
		expect(at(), "after one undo").toEqual(before);
		for (const op of ops) r.overlay.applyInkOp(op, true);
		r.overlay.view.dispatch({ changes });
		expect(at(), "after one redo").toEqual(lifted);
	});

	async function spaceOverHeld(text: string, stored: string, drag: number, seamLine?: number, after = stored) {
		const r = await rig(text, true);
		r.overlay.lineAnchors.follow.paneText = () => r.state.doc;
		const line = "Fourth line";
		const from = stored.indexOf(line), row = r.rows()[r.state.doc.lineAt(text.indexOf(line)).number - 1]!;
		inlineInk.applyAddLive(r.path, [stroke("w1", row.top + 4)]);
		const record: AttachmentRecord = { v: 1, id: "att-w", strokeIds: ["w1"], target: targetAt(stored, from, from + line.length, "paragraph"), ref: { x: 0, y: row.top }, layout: { width: 600, font: 16 }, probe: { id: "w1", x: 300, y: 0 } };
		inlineInk.setAttachments(r.path, [record], false);
		r.overlay.lineAnchors.follow.setList(inlineInk.attachments(r.path));
		r.overlay.lineAnchors.follow.attached(record, row.top);
		r.overlay.lineAnchors.follow.setList(inlineInk.attachments(r.path), new Map([["att-w", "needs-reattachment"]]));
		const t = record.target;
		expect(standsAtOwn(t, text), "premise: the stored target does not stand in the text before").toBe(false);
		expect(r.overlay.lineAnchors.follow.followsText("att-w"), "premise: held before the gesture").toBe(false);
		const at = moment(r, "att-w", "w1");
		const before = at();
		const seamRow = seamLine === undefined ? row : r.rows()[seamLine]!;
		const plan = r.gesture(seamRow.top + 4, drag);
		expect(plan.from, "premise: the seam ends at a line's start").toBe(seamLine === undefined ? text.indexOf(line) : r.state.doc.line(seamLine + 1).from);
		expect(r.state.doc.toString(), "premise: the text the gesture leaves").toBe(after);
		expect(standsAtOwn(t, after), "premise: the stored target stands in the text after, or (control) does not").toBe(after === stored);
		expect(r.inkY("w1"), "premise: the lift moved the member as free ink").toBe(before.y + drag);
		return { stored: t, ...replay(r, at, before) };
	}

	function moment(r: Rig, id: string, member: string) {
		const rec = () => inlineInk.attachments(r.path).find((a) => a.id === id) as AttachmentRecord;
		return () => ({ y: r.inkY(member), shown: shownY(r, member), ref: rec().ref.y, probe: rec().probe.y, target: rec().target, text: r.state.doc.toString(), follows: r.overlay.lineAnchors.follow.followsText(id) as boolean });
	}

	function replay(r: Rig, at: () => ReturnType<ReturnType<typeof moment>>, before: ReturnType<ReturnType<typeof moment>>) {
		const lifted = at();
		measureNow(r);
		const measured = at();
		const wordsTop = textTopAt(r, measured.target.from);
		const { ops, changes, startDoc } = r.steps.splice(0)[0]!;
		const undoOps = ops.map(invertInkOp);
		r.history({ changes: changes.invert(startDoc), effects: undoOps.map((op) => inkEffect.of(op)) });
		const undoneAtUpdate = at();
		measureNow(r);
		const undone = at();
		const undoneWordsTop = textTopAt(r, undone.target.from);
		r.history({ changes, effects: undoOps.map((op) => inkEffect.of(invertInkOp(op))) });
		const redoneAtUpdate = at();
		measureNow(r);
		const redone = at();
		return { before, lifted, measured, wordsTop, undone, undoneWordsTop, redone };
	}

	function textTopAt(r: Rig, pos: number): number {
		return r.rows()[r.state.doc.lineAt(Math.min(Math.max(pos, 0), r.state.doc.length)).number - 1]!.textTop;
	}

	function measureNow(r: Rig): void {
		const rowOf = (pos: number) => r.rows()[r.state.doc.lineAt(pos).number - 1]!;
		r.overlay.lineAnchors.follow.measure({ inView: () => true, refAt: (pos: number) => ({ x: 0, y: rowOf(pos).textTop }), blockTop: (pos: number) => rowOf(pos).top });
	}

	const sameTarget = (a: AttachmentRecord["target"], b: AttachmentRecord["target"]) =>
		a.kind === b.kind && a.from === b.from && a.to === b.to && a.text === b.text && a.before === b.before && a.after === b.after;
	const standsAtOwn = (t: AttachmentRecord["target"], doc: string) => t.to > t.from && t.to <= doc.length && sameTarget(targetAt(doc, t.from, t.to, t.kind), t);
	const words = (t: AttachmentRecord["target"]) => ({ text: t.text, before: t.before, after: t.after });

	function expectWords(label: string, stored: AttachmentRecord["target"], m: { target: AttachmentRecord["target"]; text: string; follows: boolean }): void {
		expect(words(m.target), `${label}: the record keeps its stored words`).toEqual(words(stored));
		if (m.follows) expect(standsAtOwn(m.target, m.text), `${label}: a group that follows stands on its words where its record says`).toBe(true);
	}

	function expectShown(s: { before: { y: number; shown: number; ref: number }; lifted: { shown: number }; measured: { shown: number }; wordsTop: number; undone: { shown: number; follows: boolean }; undoneWordsTop: number; redone: { shown: number } }, drag: number, rejoins: boolean): void {
		expect(s.lifted.shown, "after the lift the ink is shown moved by the gesture alone").toBe(s.before.shown + drag);
		if (rejoins) expect(s.measured.shown - s.wordsTop, "after the next measure the ink stands on its words as its record stored it").toBe(s.before.y - s.before.ref);
		else expect(s.measured.shown, "the next measure moves nothing").toBe(s.lifted.shown);
		if (rejoins) {
			expect(s.undone.follows, "after one undo the group still follows its words").toBe(true);
			expect(s.undone.shown - s.undoneWordsTop, "after one undo the ink stands on its words as its record stored it").toBe(s.before.y - s.before.ref);
		} else expect(s.undone.shown, "after one undo the ink is shown where it was").toBe(s.before.shown);
		expect(s.redone.shown, "after one redo the ink is shown as after the measure").toBe(s.measured.shown);
	}

	it("an Insert Space opening the blank lines a held group's words lost: the record keeps its words and offsets, at the lift, the undo and the redo", async () => {
		const s = await spaceOverHeld("Intro paragraph\n\nFourth line\nFifth line\n", "Intro paragraph\n\n\n\nFourth line\nFifth line\n", 2 * BODY);
		const opened = "Intro paragraph\n\n\n\nFourth line\nFifth line\n";
		expect(s.lifted, "after the lift").toEqual({ y: 100, shown: 100, ref: 96, probe: 48, target: s.stored, text: opened, follows: true });
		for (const [label, m] of [["after the lift", s.lifted], ["after the measure", s.measured], ["after one undo", s.undone], ["after one redo", s.redone]] as const) expectWords(label, s.stored, m);
		expect({ y: s.undone.y, ref: s.undone.ref, probe: s.undone.probe, text: s.undone.text }, "after one undo").toEqual({ y: 52, ref: 48, probe: 0, text: "Intro paragraph\n\nFourth line\nFifth line\n" });
		expect(s.redone, "after one redo").toEqual({ ...s.lifted, shown: s.redone.shown });
		expectShown(s, 2 * BODY, true);
	});

	it("an Insert Space closing the blank lines a held group's words gained: the record keeps its words and offsets, at the lift, the undo and the redo", async () => {
		const s = await spaceOverHeld("Intro paragraph\n\n\n\nFourth line\nFifth line\n", "Intro paragraph\n\nFourth line\nFifth line\n", -2 * BODY);
		const closed = "Intro paragraph\n\nFourth line\nFifth line\n";
		expect(s.lifted, "after the lift").toEqual({ y: 52, shown: 52, ref: 48, probe: -48, target: s.stored, text: closed, follows: true });
		for (const [label, m] of [["after the lift", s.lifted], ["after the measure", s.measured], ["after one undo", s.undone], ["after one redo", s.redone]] as const) expectWords(label, s.stored, m);
		expect({ y: s.undone.y, ref: s.undone.ref, probe: s.undone.probe, text: s.undone.text }, "after one undo").toEqual({ y: 100, ref: 96, probe: 0, text: "Intro paragraph\n\n\n\nFourth line\nFifth line\n" });
		expect(s.redone, "after one redo").toEqual({ ...s.lifted, shown: s.redone.shown });
		expectShown(s, -2 * BODY, true);
	});

	it("a held group whose words an Insert Space does not give back stays held with its stored words, at the lift, the undo and the redo", async () => {
		const s = await spaceOverHeld("Intro paragraph\n\nFourth line\nFifth line\n", "Intro paragraph\n\n\n\nFourth line\nFifth line\n", BODY, undefined, "Intro paragraph\n\n\nFourth line\nFifth line\n");
		for (const [label, m] of [["after the lift", s.lifted], ["after the measure", s.measured], ["after one undo", s.undone], ["after one redo", s.redone]] as const) {
			expect(m.follows, `${label}: still held`).toBe(false);
			expectWords(label, s.stored, m);
		}
		expectShown(s, BODY, false);
	});

	const CHORUS = "Oh the river runs down to the sea\nAnd the night is long\nOh the river runs down to the sea\n";
	const song = (gap: string) => `Song\n${gap}Verse one is here\n${CHORUS}\nVerse two is here\n${CHORUS}`;

	async function reachOverHeld(text: string, stored: string, seamLine: number, drag: number, storedLayout = false) {
		const line = "And the night is long";
		const from = stored.lastIndexOf(line);
		const r = await rig(text, true);
		const rows = r.rows(), n = r.state.doc.lineAt(text.lastIndexOf(line)).number - 1;
		const lost = storedLayout ? stored.split("\n").length - text.split("\n").length : 0;
		expect(rows[n + lost]!.top - rows[n]!.top, "premise: body rows only between the two places").toBe(lost * BODY);
		const top = rows[n + lost]!.top;
		inlineInk.applyAddLive(r.path, [stroke("s1", top + 4)]);
		const record: AttachmentRecord = { v: 1, id: "att-s", strokeIds: ["s1"], target: targetAt(stored, from, from + line.length, "paragraph"), ref: { x: 0, y: top }, layout: { width: 600, font: 16 }, probe: { id: "s1", x: 300, y: 0 } };
		inlineInk.setAttachments(r.path, [record], false);
		r.overlay.resolveAttachedText(r.path);
		expect(resolveTarget(record.target, text), "premise: two places hold the words with their context").toBeNull();
		expect(r.overlay.lineAnchors.follow.followsText("att-s"), "premise: the open holds the group").toBe(false);
		const at = moment(r, "att-s", "s1");
		const before = at();
		const plan = r.gesture(rows[seamLine]!.top + 4, drag);
		expect(plan.from, "premise: the seam ends at the first verse line's start").toBe(text.indexOf("Verse one"));
		expect(r.state.doc.toString(), "premise: the gesture gives back the stored text").toBe(stored);
		expect(resolveTarget(record.target, stored), "premise: the stored target stands at its stored offsets").toBe(record.target);
		return { stored: record.target, ...replay(r, at, before) };
	}

	it("reach: a song note's chorus twice, two blank lines gone while closed, Insert Space opens them again: the record keeps its words", async () => {
		const s = await reachOverHeld(song(""), song("\n\n"), 1, 2 * BODY);
		const t = s.lifted.target;
		expect({ text: t.text, at: normalizeText(s.lifted.text.slice(t.from, t.to)) }, "after the lift the record's words are its own, where it says").toEqual({ text: "And the night is long", at: "And the night is long" });
		for (const [label, m] of [["after the lift", s.lifted], ["after the measure", s.measured], ["after one undo", s.undone], ["after one redo", s.redone]] as const) expectWords(label, s.stored, m);
		expect(sameTarget(s.lifted.target, s.stored), "after the lift the record is the stored one").toBe(true);
		expect(s.redone, "after one redo").toEqual({ ...s.lifted, shown: s.redone.shown });
		expectShown(s, 2 * BODY, true);
	});

	it("reach, closing: a song note's chorus twice, two blank lines gained while closed, Insert Space closes them again: the record keeps its words", async () => {
		const s = await reachOverHeld(song("\n\n\n"), song("\n"), 4, -2 * BODY);
		for (const [label, m] of [["after the lift", s.lifted], ["after the measure", s.measured], ["after one undo", s.undone], ["after one redo", s.redone]] as const) expectWords(label, s.stored, m);
		expect(sameTarget(s.lifted.target, s.stored), "after the lift the record is the stored one").toBe(true);
		expect(s.lifted.follows, "after the lift the group follows its words").toBe(true);
		expect(s.redone, "after one redo").toEqual({ ...s.lifted, shown: s.redone.shown });
		expectShown(s, -2 * BODY, true);
	});

	it("reach, stored layout: the held group's ink is where the stored text laid it out; Insert Space gives the lines back: no move but the gesture's", async () => {
		const s = await reachOverHeld(song(""), song("\n\n"), 1, 2 * BODY, true);
		for (const [label, m] of [["after the lift", s.lifted], ["after the measure", s.measured], ["after one undo", s.undone], ["after one redo", s.redone]] as const) expectWords(label, s.stored, m);
		expect(sameTarget(s.lifted.target, s.stored), "after the lift the record is the stored one").toBe(true);
		expectShown(s, 2 * BODY, true);
	});

	it("a held group read here before its hold, its ink where the stored text laid it out: Insert Space gives the lines back, it rejoins its words at the next measure", async () => {
		const text = song(""), stored = song("\n\n"), line = "And the night is long", from = stored.lastIndexOf(line);
		const r = await rig(text, true);
		const rows = r.rows(), n = r.state.doc.lineAt(text.lastIndexOf(line)).number - 1, top = rows[n + 2]!.top;
		expect(top - rows[n]!.top, "premise: body rows only between the two places").toBe(2 * BODY);
		inlineInk.applyAddLive(r.path, [stroke("s1", top + 4)]);
		const record: AttachmentRecord = { v: 1, id: "att-s", strokeIds: ["s1"], target: targetAt(stored, from, from + line.length, "paragraph"), ref: { x: 0, y: top }, layout: { width: 600, font: 16 }, probe: { id: "s1", x: 300, y: 0 } };
		inlineInk.setAttachments(r.path, [record], false);
		r.overlay.lineAnchors.follow.setList(inlineInk.attachments(r.path));
		r.overlay.lineAnchors.follow.attached(record, top);
		r.overlay.resolveAttachedText(r.path);
		expect(r.overlay.lineAnchors.follow.followsText("att-s"), "premise: the open holds the group").toBe(false);
		expect(r.overlay.lineAnchors.follow.offsetOf("s1"), "premise: an entry read here, no correction").toEqual({ dx: 0, dy: 0 });
		const at = moment(r, "att-s", "s1");
		const before = at();
		const plan = r.gesture(rows[1]!.top + 4, 2 * BODY);
		expect(plan.from, "premise: the seam ends at the first verse line's start").toBe(text.indexOf("Verse one"));
		expect(r.state.doc.toString(), "premise: the gesture gives back the stored text").toBe(stored);
		const s = { stored: record.target, ...replay(r, at, before) };
		for (const [label, m] of [["after the lift", s.lifted], ["after the measure", s.measured], ["after one undo", s.undone], ["after one redo", s.redone]] as const) expectWords(label, s.stored, m);
		expect(s.lifted.follows, "after the lift the group follows its words").toBe(true);
		expectShown(s, 2 * BODY, true);
	});

	it("a group whose words need reattachment and whose target lies past the end of the note: typing and a redo throw nothing, its ink stays", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("p1", 90)]);
		held(r, "att-p", ["p1"]);
		const [rec] = inlineInk.attachments(r.path) as AttachmentRecord[];
		const past: AttachmentRecord = { ...rec!, target: { ...rec!.target, from: TEXT.length + 40, to: TEXT.length + 50 } };
		inlineInk.setAttachments(r.path, [past], false);
		r.overlay.lineAnchors.follow.setList(inlineInk.attachments(r.path), new Map([["att-p", "needs-reattachment"]]));
		const before = shownY(r, "p1");
		expect(() => r.overlay.view.dispatch({ changes: { from: 0, insert: "x" } })).not.toThrow();
		expect(shownY(r, "p1")).toBe(before);
		const now = inlineInk.attachments(r.path)[0] as AttachmentRecord;
		const redo: InkOp = { type: "attach", path: r.path, id: "att-p", before: now, after: { ...now, ref: { x: now.ref.x, y: now.ref.y + 5 }, target: past.target } } as InkOp;
		expect(() => r.overlay.applyInkOp(redo)).not.toThrow();
		expect(shownY(r, "p1")).toBe(before);
	});

	it("standsAt gives the follow's own answer (standsHere) on the texts before and after each held-words cell's gesture", async () => {
		const r = await rig(TEXT);
		let pane = EditorState.create({ doc: "" }).doc;
		r.overlay.lineAnchors.follow.paneText = () => pane;
		const cases: [string, string, string][] = [
			["Intro paragraph\n\n\n\nFourth line\nFifth line\n", "Intro paragraph\n\nFourth line\nFifth line\n", "Fourth line"],
			["Intro paragraph\n\nFourth line\nFifth line\n", "Intro paragraph\n\n\n\nFourth line\nFifth line\n", "Fourth line"],
			[song("\n\n"), song(""), "And the night is long"],
			[song("\n"), song("\n\n\n"), "And the night is long"],
		];
		const answers: boolean[] = [];
		for (const [stored, other, line] of cases) {
			const from = stored.lastIndexOf(line);
			const record: AttachmentRecord = { v: 1, id: "att-c3", strokeIds: ["c3"], target: targetAt(stored, from, from + line.length, "paragraph"), ref: { x: 0, y: 0 }, layout: { width: 600, font: 16 }, probe: { id: "c3", x: 300, y: 0 } };
			for (const doc of [stored, other, stored.slice(0, from + 4)]) {
				pane = EditorState.create({ doc }).doc;
				const here = r.overlay.lineAnchors.follow.standsHere(record) as boolean;
				expect(standsAt(record.target, pane), `standsAt = standsHere for "${line}" in ${JSON.stringify(doc.slice(0, 24))}`).toBe(here);
				answers.push(here);
			}
		}
		expect(answers, "premise: stands in its stored text only").toEqual([true, false, false, true, false, false, true, false, false, true, false, false]);
	});

	it("strokeIdsBelow with groups: held members leave, moving members join, in store order", () => {
		const strokes = [stroke("up", 10), stroke("g1", 10), stroke("down", 90), stroke("g2", 90)];
		const groups = { move: new Set(["g1"]), hold: new Set(["g2"]) };
		expect(strokeIdsBelow(strokes, 50, rowsOf(strokes), groups)).toEqual(["g1", "down"]);
		expect(strokeIdsBelow(strokes, 50, rowsOf(strokes))).toEqual(["down", "g2"]);
		expect(insertSpaceMembers([], 50, new Map())).toEqual({ move: new Set(), hold: new Set() });
	});
});

describe("export of attached ink", () => {
	it("a lasso move of attached ink, a page write, one undo: the move undoes, and the write moves no stored point", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("g1", 76)]);
		attach(r, "att-g", ["g1"], "Fourth line");
		const rec = () => inlineInk.attachments(r.path)[0] as AttachmentRecord;
		const before = { y: r.inkY("g1"), shown: shownY(r, "g1"), rec: rec() };
		r.overlay.moveLive(r.path, ["g1"], 0, 30);
		r.overlay.dispatchDrop(r.path, ["g1"], 0, 30);
		inlineInk.save(r.path);
		await Promise.resolve();
		if (r.written.length) serializePage(r.written[r.written.length - 1]!);
		expect(r.inkY("g1"), "the write moved no stored point").toBe(before.y + 30);
		const ops = r.inkOps.splice(0);
		for (const op of [...ops].reverse()) r.overlay.applyInkOp(invertInkOp(op));
		expect({ y: r.inkY("g1"), shown: shownY(r, "g1"), rec: rec() }).toEqual(before);
	});

	it("after typing above, the SVG and PDF exports show the group where it is shown, and free ink where it is shown (its line not moved: as stored)", async () => {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("free", 20), stroke("g1", 76)]);
		attach(r, "att-g", ["g1"], "Fourth line");
		r.overlay.view.dispatch({ changes: { from: 0, insert: "New first line\n" } });
		expect(shownY(r, "g1"), "premise: the group follows its words down one line").toBe(76 + BODY);
		const store = inlineInk.strokes(r.path);
		const shown = store.map((s) => (s.id === "g1" ? shiftedStroke(s, BODY) : s));
		const exported = r.overlay.exportStrokes(r.path) as InkStroke[];
		expect(exported.map((s) => s.points[0]!.y)).toEqual([20, 76 + BODY]);
		expect(exported[0], "free ink is the store's own stroke").toBe(store[0]);
		expect(inkToSvg(exported)).toBe(inkToSvg(shown));
		expect(inkToSvg(exported)).not.toBe(inkToSvg(store));
		expect(bytesOf(inkToPdf(exported)!)).toEqual(bytesOf(inkToPdf(shown)!));
	});
});

describe("export of a group this pane has not read yet", () => {
	async function reopened() {
		const r = await rig(TEXT);
		inlineInk.applyAddLive(r.path, [stroke("free", 20), stroke("g1", 76)]);
		const from = TEXT.indexOf("Fourth line");
		const record: AttachmentRecord = {
			v: 1, id: "att-g", strokeIds: ["g1"], target: targetAt(TEXT, from, from + "Fourth line".length, "paragraph"),
			ref: { x: 0, y: 72 }, layout: { width: 600, font: 16 }, probe: { id: "g1", x: 300, y: 0 }, shown: { dx: 0, dy: 40 },
		};
		inlineInk.setAttachments(r.path, [record], false);
		return r;
	}

	it("the editor's export draws the group at its record's kept correction, and free ink where it is shown (its line not moved: as stored)", async () => {
		const r = await reopened();
		const store = inlineInk.strokes(r.path);
		const exported = r.overlay.exportStrokes(r.path) as InkStroke[];
		expect(r.overlay.lineAnchors.follow.offsetOf("g1"), "premise: the group is unread here").toBeNull();
		expect.soft(exported.map((s) => s.points[0]!.y), "the group 40 below its stored points").toEqual([20, 76 + 40]);
		expect.soft(exported[0], "free ink is the store's own stroke").toBe(store[0]);
		expect.soft(inkToSvg(exported)).toBe(inkToSvg([store[0]!, shiftedStroke(store[1]!, 40)]));
	});

	it("with no editor on the note, the export draws each group at its record's kept correction, and free ink where it is stored", async () => {
		const r = await reopened();
		const store = inlineInk.strokes(r.path);
		const proto = {} as { exportedStrokes(path: string): readonly InkStroke[] };
		installRegisterExportCommands(proto as never);
		const exported = proto.exportedStrokes.call({ app: { workspace: {} } }, r.path);
		expect.soft(exported.map((s) => s.points[0]!.y), "the group 40 below its stored points").toEqual([20, 76 + 40]);
		expect.soft(exported[0], "free ink is the store's own stroke").toBe(store[0]);
		expect.soft(inkToSvg(exported)).toBe(inkToSvg([store[0]!, shiftedStroke(store[1]!, 40)]));
	});
});
