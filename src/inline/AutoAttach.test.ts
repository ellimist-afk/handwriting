// Automatic ink attaching, cells A1-A8 and A10-A19: a bare overlay over a fake view, fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, EditorState, Text, Transaction, type TransactionSpec } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { history, redo, undo } from "@codemirror/commands";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk, instances } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { StrokeBuilder } from "../ink/StrokeBuilder";
import { SelectionModel } from "../objects/SelectionModel";
import { KNOWN_ATTACHMENT, isOpaqueAttachment, readAttachment, type AttachmentRecord } from "./InkAttachments";
import { ATTACH_STRINGS, setAttachTarget } from "./AttachDecoration";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";

// Every notice shown, in order.
const notices = vi.hoisted(() => ({ said: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	class Notice {
		constructor(message: string) {
			notices.said.push(message);
		}
	}
	return { ...actual, Notice };
});

// The module under test, read without a static import so the red commit loads and fails on its asserts.
interface AutoApi {
	AUTO_ATTACH_PAUSE_MS: number;
	AUTO_ATTACH_REACH_LINES: number;
	AUTO_ATTACH_LIGHT_MS: number;
	setAutoAttach(on: boolean): void;
	autoAttachLifted(o: InkOverlayPlugin, path: string, strokes: readonly InkStroke[]): void;
}
// raw-imports.d.ts types only the ?raw form of glob; this eager module form is typed here.
type ModuleGlob = { glob(pattern: string, options: { eager: true }): Record<string, unknown> };
const api = (Object.values((import.meta as unknown as ModuleGlob).glob("./AutoAttach.ts", { eager: true }))[0] ?? null) as AutoApi | null;
const T = () => api?.AUTO_ATTACH_PAUSE_MS ?? 0;
const D = () => (api?.AUTO_ATTACH_REACH_LINES ?? 0) * LH;
const LIGHT = () => api?.AUTO_ATTACH_LIGHT_MS ?? 0;

const CW = 14, LH = 40, FH = 26, COLS = 30;
const SIG = { width: COLS * CW, fontPx: 26, charWidth: CW };
// Line 1 holds the words; lines 3-10 are blank (no text in reach mid-way); 11-13 a source table, 12 its separator.
const LINES = ["the quick brown fox jumps", "a second plain line", "", "", "", "", "", "", "", "", "| Name | Note |", "| --- | --- |", "| alpha | beta |", "", "last words here"];
const SURFACE = { surface: true };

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

// A short pen stroke from (x, y) to the right, lifted now: createdAt is the lift, as the stroke builder stamps it.
function penStroke(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 10, y: y + [0, -6, 4, 0][i]!, pressure: 0.5, t: i * 10 }));
	return { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: Date.now() };
}

function rig(path: string, opts: { history?: boolean } = {}) {
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.attachments = undefined as unknown as typeof rec.attachments;
	rec.strokes = [];
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	let es = EditorState.create({ doc: Text.of(LINES), extensions: opts.history ? [history(), inkHistorySupport()] : [] });
	const state = { doc: es.doc };
	const doc = () => (opts.history ? es.doc : state.doc);
	const rowsAt = (n: number) => rowsOf(doc().line(n).text);
	const heightOf = (n: number) => rowsAt(n).length * LH;
	const topOf = (n: number) => {
		let top = 0;
		for (let i = 1; i < n; i++) top += heightOf(i);
		return top;
	};
	const blockOf = (n: number) => {
		const line = doc().line(n), top = topOf(n);
		return { from: line.from, to: line.to, top, bottom: top + heightOf(n), height: heightOf(n), type: 0 };
	};
	const layout = (): LineLayout => ({ lines: doc().lines, lineText: (n) => doc().line(n).text, lineTop: (n) => topOf(n), pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	anchors.setSignature(SIG);
	anchors.drawn(1, doc().lines);
	anchors.drawn(1, doc().lines, true, true);
	const selection = new SelectionModel();
	const sent: TransactionSpec[] = [];
	const listeners = new Map<string, Set<(ev: Event) => void>>();
	// Frame callbacks wait here until frame() runs them; pause() ends with one frame.
	const frames: FrameRequestCallback[] = [];
	const frame = () => {
		for (const cb of frames.splice(0)) cb(Date.now());
	};
	const noop = () => {};
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const view = {
		scaleY: 1,
		defaultLineHeight: LH,
		get state() { return opts.history ? es : state; },
		get viewport() { return { from: 0, to: doc().length }; },
		lineBlockAt: (pos: number) => blockOf(doc().lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			for (let n = 1; n <= doc().lines; n++) if (h < blockOf(n).bottom || n === doc().lines) return blockOf(n);
			return blockOf(1);
		},
		coordsAtPos: (pos: number, side: -1 | 1 = 1) => {
			const line = doc().lineAt(pos), o = pos - line.from, rows = rowsAt(line.number);
			let r = 0;
			if (side < 0) while (r < rows.length - 1 && o > rows[r]!.end) r++;
			else while (r < rows.length - 1 && o >= rows[r + 1]!.start) r++;
			const left = (o - rows[r]!.start) * CW, top = topOf(line.number) + r * LH + (LH - FH) / 2;
			return { left, right: left, top, bottom: top + FH };
		},
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
		dispatch: (spec: TransactionSpec | Transaction) => {
			if (!opts.history) {
				sent.push(spec as TransactionSpec);
				return;
			}
			const tr = spec instanceof Transaction ? spec : es.update(spec);
			sent.push(spec as TransactionSpec);
			es = tr.state;
			for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) overlay.applyInkOp(e.value);
		},
		hasFocus: true,
		focus: noop,
		scrollDOM: { contains: (t: unknown) => t === SURFACE },
		dom: {
			isConnected: true,
			ownerDocument: {
				defaultView: { requestAnimationFrame: (cb: FrameRequestCallback) => frames.push(cb), cancelAnimationFrame: noop },
				addEventListener: (type: string, fn: (ev: Event) => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); },
				removeEventListener: (type: string, fn: (ev: Event) => void) => { listeners.get(type)?.delete(fn); },
			},
		},
	};
	Object.assign(overlay, {
		lineAnchorState: anchors,
		view,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }) },
		inkInputPanX: () => 0,
		inkInputPanY: () => 0,
		pinchScaleNow: 1,
		pinchRefScale: null,
		pinchPreview: false,
		builder: null,
		canvasMode: false,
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
	// A stroke as the lift path lands it: into the store, into the history where the rig keeps one, then the hook.
	const land = (s: InkStroke) => {
		rec.strokes = [...inlineInk.strokes(path), s];
		if (opts.history) overlay.dispatchInk({ type: "add", path, strokes: [s] });
		api?.autoAttachLifted(overlay, path, [s]);
		return s;
	};
	const lift = (id: string, x: number, y: number) => land(penStroke(id, x, y));
	// Ink that lands with no lift (a paste): into the store and the history only.
	const paste = (id: string, x: number, y: number) => {
		const s = penStroke(id, x, y);
		rec.strokes = [...inlineInk.strokes(path), s];
		return s;
	};
	const flush = async () => {
		await Promise.resolve();
		await Promise.resolve();
	};
	const pause = async (ms = T()) => {
		vi.advanceTimersByTime(ms);
		await flush();
		frame();
	};
	const fire = (type: string, ev: Record<string, unknown>) => {
		for (const fn of [...(listeners.get(type) ?? [])]) fn({ type, ...ev } as unknown as Event);
	};
	const edit = (from: number, to: number, insert: string) => {
		const changes = ChangeSet.of([{ from, to, insert }], state.doc.length);
		const startState = { doc: state.doc };
		state.doc = changes.apply(state.doc);
		const u = { changes, startState, state: { doc: state.doc }, docChanged: true } as unknown as ViewUpdate;
		overlay.followDocChanged(path, u);
		overlay.requestFollowMeasure();
	};
	const records = () => inlineInk.attachments(path).filter((a): a is AttachmentRecord => !isOpaqueAttachment(a));
	const points = () => JSON.stringify(inlineInk.strokes(path).map((s) => [s.id, s.points]));
	const lasso = async (ids: string[]) => {
		selection.selectExactly(ids);
		if (!overlay.attachSelected()) notices.said.push(ATTACH_STRINGS.noText);
		await flush();
	};
	const lights = () => sent.flatMap((s) => [s.effects ?? []].flat()).filter((e) => e.is(setAttachTarget)).map((e) => e.value);
	const undoOnce = () => undo({ state: es, dispatch: (tr: Transaction) => view.dispatch(tr) });
	const redoOnce = () => redo({ state: es, dispatch: (tr: Transaction) => view.dispatch(tr) });
	// The input listeners an open piece holds on the document: none once no piece is open.
	const listening = () => [...listeners.values()].reduce((n, set) => n + set.size, 0);
	return { overlay, anchors, rec, sent, land, lift, paste, pause, flush, frame, fire, edit, records, points, lasso, lights, undoOnce, redoOnce, listening, text: () => doc().toString() };
}

// Over "quick" on line 1: two strokes, the second starting just right of the first.
const QUICK = [["q1", 58, 20], ["q2", 92, 20]] as const;
// Over "jumps" on line 1, far right of the "quick" piece.
const JUMPS = ["j1", 284, 20] as const;
// Mid-way down the blank lines: more than two lines from any text.
const BLANK = ["b1", 60, 250] as const;
// On the table's separator line.
const SEPARATOR = ["t1", 60, 460] as const;

const targetText = (r: AttachmentRecord) => r.target.text;

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	notices.said.length = 0;
});

afterEach(() => {
	api?.setAutoAttach(false);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("A1 (CONTROL): setting off", () => {
	it("no group, no dispatch, no notice: the same as the base", async () => {
		const r = rig("auto-a1.md");
		api?.setAutoAttach(false);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		await r.pause();
		await r.pause();
		expect(r.records(), "no group").toEqual([]);
		expect(r.sent, "nothing dispatched").toEqual([]);
		expect(notices.said, "no notice").toEqual([]);
	});
});

describe("A2: setting on, a word next to text, then the pause", () => {
	it("one group attaches through lasso Attach's own pick, and every stroke's points stay as drawn", async () => {
		const r = rig("auto-a2.md");
		api?.setAutoAttach(true);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		const before = r.points();
		await r.pause();
		const list = r.records();
		expect(list.map((a) => [a.strokeIds, targetText(a), a.target.kind]), "one group on the word").toEqual([[["q1", "q2"], "quick", "range"]]);
		expect(r.points(), "zero snap: stored points unchanged").toBe(before);
		const o = r.anchors.follow.groupOffset(list[0]!.id);
		expect(o ? [o.dx, o.dy] : [0, 0], "nothing shown moves").toEqual([0, 0]);
		expect(notices.said, "no notice").toEqual([]);
		const twin = rig("auto-a2-lasso.md");
		for (const [id, x, y] of QUICK) twin.paste(id, x, y);
		await twin.lasso(["q1", "q2"]);
		expect(twin.records().map((a) => a.target), "the same target as lasso Attach on the same ink").toEqual([list[0]!.target]);
	});
});

describe("A3: no text in reach", () => {
	it("blank lines and a table's separator line: the ink stays loose, no notice; ink by text still attaches", async () => {
		const r = rig("auto-a3.md");
		api?.setAutoAttach(true);
		r.lift(...BLANK);
		await r.pause();
		r.lift(...SEPARATOR);
		await r.pause();
		expect(r.records(), "nothing attached").toEqual([]);
		expect(notices.said, "no notice on the automatic path").toEqual([]);
		r.lift(...QUICK[0]);
		await r.pause();
		expect(r.records().map((a) => a.strokeIds), "ink by text attaches").toEqual([["q1"]]);
		const twin = rig("auto-a3-lasso.md");
		twin.paste(...SEPARATOR);
		await twin.lasso(["t1"]);
		expect(notices.said, "the rig reaches today's empty path: lasso Attach still says so").toEqual([ATTACH_STRINGS.noText]);
	});
});

describe("A4: typing while a piece is open", () => {
	it("the piece attaches before the edit lands, and the ink follows the edit", () => {
		const r = rig("auto-a4.md");
		api?.setAutoAttach(true);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		r.fire("keydown", { key: "X", target: SURFACE });
		const list = r.records();
		expect(list.map((a) => [a.strokeIds, targetText(a)]), "attached at the key, before the edit").toEqual([[["q1", "q2"], "quick"]]);
		r.edit(0, 0, "XX ");
		const o = r.anchors.follow.groupOffset(list[0]!.id);
		expect(o ? [o.dx, o.dy] : null, "the ink follows the three typed characters").toEqual([3 * CW, 0]);
	});
});

describe("A5: undo after an automatic attach", () => {
	it("one undo takes back the last stroke; no undo step that changes nothing", async () => {
		const r = rig("auto-a5.md", { history: true });
		api?.setAutoAttach(true);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		await r.pause();
		expect(r.records().map((a) => a.strokeIds), "attached").toEqual([["q1", "q2"]]);
		expect(r.undoOnce(), "an undo ran").toBe(true);
		expect(inlineInk.strokes("auto-a5.md").map((s) => s.id), "the first undo took back the last stroke").toEqual(["q1"]);
		expect(r.redoOnce(), "a redo ran").toBe(true);
		expect(inlineInk.strokes("auto-a5.md").map((s) => s.id), "the redo put it back").toEqual(["q1", "q2"]);
		expect(r.records().map((a) => a.strokeIds), "still one group of both").toEqual([["q1", "q2"]]);
	});
});

describe("A6: ink from before the setting was on", () => {
	it("is never attached; the new stroke beside it is", async () => {
		const r = rig("auto-a6.md");
		api?.setAutoAttach(false);
		r.lift(...QUICK[0]);
		api?.setAutoAttach(true);
		r.lift(...QUICK[1]);
		await r.pause();
		expect(r.records().map((a) => a.strokeIds), "only the stroke written with the setting on").toEqual([["q2"]]);
	});
});

describe("A7: pasted ink", () => {
	it("stays loose beside an automatic piece", async () => {
		const r = rig("auto-a7.md");
		api?.setAutoAttach(true);
		r.lift(...QUICK[0]);
		r.paste("p1", 92, 20);
		await r.pause();
		expect(r.records().map((a) => a.strokeIds), "the pasted stroke is not in the group").toEqual([["q1"]]);
	});
});

describe("A8: the record's shape", () => {
	it("holds only today's keys, the same as a hand-attached group, and the loader reads it as one", async () => {
		const r = rig("auto-a8.md");
		api?.setAutoAttach(true);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		await r.pause();
		const auto = r.records()[0];
		expect(auto, "a group").toBeDefined();
		const twin = rig("auto-a8-lasso.md");
		for (const [id, x, y] of QUICK) twin.paste(id, x, y);
		await twin.lasso(["q1", "q2"]);
		const hand = twin.records()[0]!;
		expect(Object.keys(auto!).sort(), "the hand-attached keys").toEqual(Object.keys(hand).sort());
		expect(Object.keys(auto!).every((k) => KNOWN_ATTACHMENT.has(k)), "every key known to the loader").toBe(true);
		const read = readAttachment(JSON.parse(JSON.stringify(auto)), (id): id is string => typeof id === "string");
		expect(read && !isOpaqueAttachment(read), "read as a plain group").toBe(true);
		expect(read, "read back whole").toEqual(auto);
	});
});

describe("A10: lasso Attach unchanged", () => {
	it("lasso Attach on the word takes it as today, and the automatic piece takes the same target", async () => {
		const twin = rig("auto-a10-lasso.md");
		for (const [id, x, y] of QUICK) twin.paste(id, x, y);
		await twin.lasso(["q1", "q2"]);
		const hand = twin.records();
		expect(hand.map((a) => [a.strokeIds, targetText(a), a.target.kind]), "today's target").toEqual([[["q1", "q2"], "quick", "range"]]);
		expect(notices.said, "no notice").toEqual([]);
		const r = rig("auto-a10.md");
		api?.setAutoAttach(true);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		await r.pause();
		expect(r.records().map((a) => a.target), "the same pick").toEqual(hand.map((a) => a.target));
	});
});

describe("A11: PDFs", () => {
	it("no PDF file reaches the automatic path or attaches ink; a note still does", async () => {
		const pdf = import.meta.glob("/src/pdf/**/*.ts", { query: "?raw", eager: true, import: "default" }) as Record<string, string>;
		expect(Object.keys(pdf).length, "the PDF files were read").toBeGreaterThan(10);
		const hits = Object.keys(pdf).filter((p) => !p.endsWith(".test.ts") && /AutoAttach|autoAttach|attachGroup|attachAt\(/.test(pdf[p]!));
		expect(hits, "no PDF file names the automatic path").toEqual([]);
		const r = rig("auto-a11.md");
		api?.setAutoAttach(true);
		r.lift(...QUICK[0]);
		await r.pause();
		expect(r.records().map((a) => a.strokeIds), "a note attaches").toEqual([["q1"]]);
	});
});

describe("A12: a held pinch on Infinite Canvas", () => {
	it("the piece stays loose with no notice; after the pinch, a new piece attaches", async () => {
		const r = rig("auto-a12.md");
		Object.assign(r.overlay, { canvasMode: true });
		api?.setAutoAttach(true);
		r.lift(...QUICK[0]);
		Object.assign(r.overlay, { pinchRefScale: 1 });
		await r.pause();
		expect(r.records(), "loose while the pinch is held").toEqual([]);
		expect(notices.said, "no notice").toEqual([]);
		Object.assign(r.overlay, { pinchRefScale: null });
		r.lift(...QUICK[1]);
		await r.pause();
		expect(r.records().map((a) => a.strokeIds), "the next piece attaches").toEqual([["q2"]]);
	});
});

describe("A20: the pause ends while a zoom holds the page", () => {
	const hold = (r: ReturnType<typeof rig>) => Object.assign(r.overlay, { pinchRefScale: 1 });
	const end = async (r: ReturnType<typeof rig>) => {
		Object.assign(r.overlay, { pinchRefScale: null });
		r.overlay.followPinchEnded();
		await r.flush();
	};

	it("the piece attaches once the hold ends, by lasso Attach's pick, and its words light", async () => {
		const r = rig("auto-a20-end.md");
		api?.setAutoAttach(true);
		r.lift(...QUICK[0]);
		r.lift(...QUICK[1]);
		hold(r);
		await r.pause();
		expect(r.records(), "loose while the zoom holds the page").toEqual([]);
		await end(r);
		expect(r.records().map((a) => a.strokeIds), "the piece attaches at the end").toEqual([["q1", "q2"]]);
		expect(r.records().map(targetText), "to the word it was written over").toEqual(["quick"]);
		expect(r.lights(), "the words light").toHaveLength(1);
		expect(notices.said, "no notice").toEqual([]);
	});

	it("a piece an input closed while held stays loose, as today", async () => {
		const r = rig("auto-a20-input.md");
		api?.setAutoAttach(true);
		r.lift(...QUICK[0]);
		hold(r);
		r.fire("pointerdown", { target: null });
		await end(r);
		await r.pause();
		expect(r.records(), "loose").toEqual([]);
	});

	it("a hold not ended 2 s after the piece was kept forgets it: held 3 s, then ended, it stays loose", async () => {
		const r = rig("auto-a20-life.md");
		api?.setAutoAttach(true);
		r.lift(...QUICK[0]);
		hold(r);
		await r.pause();
		await r.pause(3000);
		await end(r);
		expect(r.records(), "loose").toEqual([]);
		expect(r.lights(), "nothing lit").toEqual([]);
	});

	it("the setting turned off during the hold: the piece stays loose", async () => {
		const r = rig("auto-a20-off.md");
		api?.setAutoAttach(true);
		r.lift(...QUICK[0]);
		hold(r);
		await r.pause();
		api?.setAutoAttach(false);
		await end(r);
		expect(r.records(), "loose").toEqual([]);
	});
});

describe("A13: reach and pause", () => {
	it("a stroke starting outside D starts a new piece; T passing closes a piece, not before", async () => {
		const r = rig("auto-a13.md");
		api?.setAutoAttach(true);
		const q1 = r.lift(...QUICK[0]);
		const q2 = r.lift(...QUICK[1]);
		expect(q2.points[0]!.x - (q1.bbox.x + q1.bbox.width), "premise: q2 starts inside D").toBeLessThanOrEqual(D());
		const j1 = penStroke(...JUMPS);
		expect(j1.points[0]!.x - (q2.bbox.x + q2.bbox.width), "premise: j1 starts outside D").toBeGreaterThan(D());
		r.lift(...JUMPS);
		await r.flush();
		expect(r.records().map((a) => [a.strokeIds, targetText(a)]), "the far stroke closed the first piece").toEqual([[["q1", "q2"], "quick"]]);
		await r.pause(T() - 1);
		expect(r.records(), "j1's piece still open just before T").toHaveLength(1);
		await r.pause(1);
		expect(r.records().map((a) => [a.strokeIds, targetText(a)]), "T passed: j1's piece attached").toEqual([[["q1", "q2"], "quick"], [["j1"], "jumps"]]);
	});
});

describe("A14: a tool change or leaving the note", () => {
	it("a press outside the writing surface (the toolbar, the file list) closes and attaches the piece at once", () => {
		const r = rig("auto-a14.md");
		api?.setAutoAttach(true);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		r.fire("pointerdown", { target: SURFACE, pointerType: "pen" });
		expect(r.records(), "a press on the writing surface keeps the piece open").toEqual([]);
		r.fire("pointerdown", { target: { toolbar: true }, pointerType: "pen" });
		expect(r.records().map((a) => a.strokeIds), "attached at the press").toEqual([["q1", "q2"]]);
		r.lift(...JUMPS);
		r.fire("keydown", { key: "o", ctrlKey: true, target: SURFACE });
		expect(r.records().map((a) => a.strokeIds), "a hotkey (open another note) attaches too").toEqual([["q1", "q2"], ["j1"]]);
	});
});

describe("A15: Infinite Canvas with page guides on", () => {
	it("behaves as A2", async () => {
		const r = rig("auto-a15.md");
		// Page guides on: the guide box the column paint keeps on the overlay (InkOverlayPaperPinch.ts :552-560).
		Object.assign(r.overlay, { canvasMode: true, pageGuideBox: { className: "handwriting-page-guides" }, pageGuidesPreviewing: false });
		api?.setAutoAttach(true);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		const before = r.points();
		await r.pause();
		expect(r.records().map((a) => [a.strokeIds, targetText(a), a.target.kind]), "one group on the word").toEqual([[["q1", "q2"], "quick", "range"]]);
		expect(r.points(), "zero snap").toBe(before);
		expect(notices.said, "no notice").toEqual([]);
	});
});

describe("A9 (text light): the attached words light for about a second", () => {
	it("the target is marked at the attach and unmarked after AUTO_ATTACH_LIGHT_MS", async () => {
		const r = rig("auto-a9-light.md");
		api?.setAutoAttach(true);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		await r.pause();
		const t = r.records()[0]?.target;
		expect(t, "attached").toBeDefined();
		expect(r.lights(), "lit at the attach").toEqual([{ from: t!.from, to: t!.to }]);
		vi.advanceTimersByTime(LIGHT() - 1);
		expect(r.lights(), "still lit just before").toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(r.lights(), "unlit after").toEqual([{ from: t!.from, to: t!.to }, null]);
	});
});

// A pane that closes with a piece open leaves the piece loose, with no attach and no throw.
describe("A16: the pane closes while a piece is open", () => {
	// The overlay's own destroy(), with the parts this rig never mounted stubbed.
	const closePane = (r: ReturnType<typeof rig>) => {
		Object.assign(r.overlay, { releasePenHold: () => {}, unmount: () => {} });
		instances.add(r.overlay);
		r.overlay.destroy();
		expect(instances.has(r.overlay), "precondition: destroy() ran").toBe(false);
	};

	it("a key within T, then T: nothing attaches, nothing throws, and the piece is forgotten", async () => {
		const r = rig("auto-a16-key.md");
		api?.setAutoAttach(true);
		const timers = vi.getTimerCount();
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		expect(r.listening(), "precondition: a piece is open").toBeGreaterThan(0);
		closePane(r);
		expect(() => r.fire("keydown", { key: "X", target: SURFACE }), "the key throws nothing").not.toThrow();
		await r.pause();
		expect(r.records(), "nothing attached").toEqual([]);
		expect(r.lights(), "no words lit").toEqual([]);
		expect(r.listening(), "no input listener left").toBe(0);
		expect(vi.getTimerCount(), "no timer left").toBe(timers);
	});

	it("no input, then T: nothing attaches, nothing throws, and the piece is forgotten", async () => {
		const r = rig("auto-a16-pause.md");
		api?.setAutoAttach(true);
		const timers = vi.getTimerCount();
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		closePane(r);
		await r.pause();
		expect(r.records(), "nothing attached").toEqual([]);
		expect(r.lights(), "no words lit").toEqual([]);
		expect(r.listening(), "no input listener left").toBe(0);
		expect(vi.getTimerCount(), "no timer left").toBe(timers);
	});
});

// The pane shows another note when T passes, and nobody touched anything.
describe("A17: a note switch nobody touched", () => {
	it("leaves the piece loose: it is never handed to Attach, and neither note gains a group", async () => {
		const r = rig("auto-a17.md");
		api?.setAutoAttach(true);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		const asked = vi.spyOn(r.overlay, "attachInBox");
		Object.assign(r.overlay, { filePath: () => "auto-a17-other.md" });
		await r.pause();
		expect(asked, "the piece was not handed to Attach").not.toHaveBeenCalled();
		expect(r.records(), "the first note: no group").toEqual([]);
		expect(inlineInk.attachments("auto-a17-other.md"), "the other note: no group").toEqual([]);
		expect(r.lights(), "no words lit").toEqual([]);
		expect(r.listening(), "no input listener left").toBe(0);
	});
});

// Phone and tablet keyboards often send no keydown, only beforeinput.
describe("A18: typing with no keydown", () => {
	it("a beforeinput alone attaches the piece before the edit lands", () => {
		const r = rig("auto-a18.md");
		api?.setAutoAttach(true);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		r.fire("beforeinput", { inputType: "insertText", data: "X", target: SURFACE });
		expect(r.records().map((a) => [a.strokeIds, targetText(a)]), "attached at the beforeinput, before the edit").toEqual([[["q1", "q2"], "quick"]]);
	});
});

// Ctrl+Z inside the pause: the key closes and attaches the piece before the undo lands, then the undo takes the stroke.
describe("A20: undo inside the pause", () => {
	it("one stroke, then Ctrl+Z before T: no word lights at any time, and a redo brings the stroke back in its group", async () => {
		const r = rig("auto-a20.md", { history: true });
		api?.setAutoAttach(true);
		r.lift(...QUICK[0]);
		r.fire("keydown", { key: "z", ctrlKey: true, target: SURFACE });
		expect(r.undoOnce(), "an undo ran").toBe(true);
		await r.pause();
		await r.pause(LIGHT());
		expect(inlineInk.strokes("auto-a20.md").map((s) => s.id), "the undo took the stroke").toEqual([]);
		expect(r.lights().filter((t) => t !== null), "no word lit at any time after the key").toEqual([]);
		expect(r.redoOnce(), "a redo ran").toBe(true);
		expect(inlineInk.strokes("auto-a20.md").map((s) => s.id), "the redo put it back").toEqual(["q1"]);
		expect(r.records().map((a) => a.strokeIds), "in its group").toEqual([["q1"]]);
	});
	it("the toolbar's Undo pressed inside the pause: the press attaches, its click takes the stroke, no word lights", async () => {
		const r = rig("auto-a20-toolbar.md", { history: true });
		api?.setAutoAttach(true);
		r.lift(...QUICK[0]);
		r.fire("pointerdown", { target: { toolbar: true }, pointerType: "pen" });
		expect(r.records().map((a) => a.strokeIds), "attached at the press").toEqual([["q1"]]);
		r.frame();
		r.fire("pointerup", { target: { toolbar: true }, pointerType: "pen" });
		expect(r.undoOnce(), "the click's undo ran").toBe(true);
		await r.pause(LIGHT());
		expect(inlineInk.strokes("auto-a20-toolbar.md").map((s) => s.id), "the undo took the stroke").toEqual([]);
		expect(r.lights().filter((t) => t !== null), "no word lit at any time after the press").toEqual([]);
	});
	it("a letter typed inside the pause still lights the word, by the next frame", () => {
		const r = rig("auto-a20-letter.md");
		api?.setAutoAttach(true);
		r.lift(...QUICK[0]);
		r.fire("keydown", { key: "X", target: SURFACE });
		r.frame();
		const t = r.records()[0]?.target;
		expect(t, "attached at the key").toBeDefined();
		expect(r.lights(), "lit by the next frame").toEqual([{ from: t!.from, to: t!.to }]);
	});
	for (const [name, key, insert] of [["a letter", "X", "X"], ["Enter", "Enter", "\n"]] as const) {
		it(`${name} typed before the word closes the piece: the word lights where the edit left it`, () => {
			const r = rig(`auto-a20-before-${key}.md`);
			api?.setAutoAttach(true);
			for (const [id, x, y] of QUICK) r.lift(id, x, y);
			r.fire("keydown", { key, target: SURFACE });
			const t = r.records()[0]?.target;
			expect(t?.text, "attached to the word at the key").toBe("quick");
			r.edit(0, 0, insert);
			r.frame();
			const lit = r.lights() as { from: number; to: number }[];
			expect(lit, "lit once, by the next frame").toHaveLength(1);
			expect(r.text().slice(lit[0]!.from, lit[0]!.to), "the lit text is the word").toBe("quick");
			expect([lit[0]!.from, lit[0]!.to], "the word's span after the edit").toEqual([t!.from + 1, t!.to + 1]);
		});
	}
});

// Attach by hand inside the pause: the hand-made group is the user's, older ink in it included.
describe("A21: a piece whose ink was attached by hand before it closed", () => {
	it("changes nothing and lights nothing: the group keeps the target Attach gave it", async () => {
		const r = rig("auto-a21.md");
		api?.setAutoAttach(true);
		r.paste(...JUMPS);
		for (const [id, x, y] of QUICK) r.lift(id, x, y);
		await r.lasso(["q2", "j1"]);
		expect(r.records().map((a) => [...a.strokeIds].sort()), "premise: one hand-made group, the piece's second stroke and older ink").toEqual([["j1", "q2"]]);
		const byHand = JSON.stringify(r.records()), lit = r.lights().length;
		await r.pause();
		await r.pause(LIGHT());
		expect(JSON.stringify(r.records()), "the group as Attach left it, and no new one").toBe(byHand);
		expect(r.lights().slice(lit), "nothing lit").toEqual([]);
	});
});

// One contact through the real stroke builder: pen-down now, a sample every 100 ms for `ms`, lifted at the last sample.
// The samples carry the pointer events' own clock, which is not the wall clock.
function drawn(r: ReturnType<typeof rig>, x: number, y: number, ms: number): InkStroke {
	const b = new StrokeBuilder("pen", "#111", 1), clock = () => Date.now() + 123_456;
	b.start(clock());
	Object.assign(r.overlay, { builder: b });
	for (let at = 0; ; at += 100) {
		b.add(x + at / 20, y, 0.5, clock());
		if (at >= ms) break;
		vi.advanceTimersByTime(100);
	}
	Object.assign(r.overlay, { builder: null });
	const made = b.finishReleaseFiltered();
	expect(made.length, "premise: one stroke per contact").toBe(1);
	expect(made[0]!.createdAt, "premise: the builder stamps the lift").toBe(Date.now());
	return r.land(made[0]!);
}

describe("A22: the pause runs from a lift to the next pen-down", () => {
	it("a short stroke, 0.5 s, then a stroke drawn for 1.9 s: one piece", async () => {
		const r = rig("auto-a22.md");
		api?.setAutoAttach(true);
		const a = drawn(r, 58, 20, 100);
		vi.advanceTimersByTime(500);
		const b = drawn(r, 70, 20, 1900);
		await r.pause();
		expect(r.records().map((g) => g.strokeIds), "one group of both").toEqual([[a.id, b.id]]);
	});
	it("a short stroke, 2.1 s, then another: two pieces", async () => {
		const r = rig("auto-a22b.md");
		api?.setAutoAttach(true);
		const a = drawn(r, 58, 20, 100);
		await r.pause(2100);
		const b = drawn(r, 70, 20, 100);
		await r.pause();
		expect(r.records().map((g) => g.strokeIds), "a group each").toEqual([[a.id], [b.id]]);
	});
});

// The cells above read the constants; this row pins the values.
describe("A19 (pin): T and D", () => {
	it("T is 2000 ms and D is one editor line", () => {
		expect([api?.AUTO_ATTACH_PAUSE_MS, api?.AUTO_ATTACH_REACH_LINES], "T ms, D lines").toEqual([2000, 1]);
	});
});
