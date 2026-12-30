import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, EditorState, Text, Transaction, type TransactionSpec } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { history, redo, undo, undoDepth } from "@codemirror/commands";
import { InkOverlayPlugin } from "./InkOverlay";
import { inlineInk } from "./InkOverlayRegistry";
import { LineAnchors, type LineLayout } from "./LineAnchor";
import { emptyPage } from "../model/PageData";
import { computeBBox, type BBox, type InkStroke } from "../ink/Stroke";
import { inkRevision } from "../ink/StrokeRev";
import type { PenSample } from "../input/PointerRouter";
import { SelectionModel } from "../objects/SelectionModel";
import { isOpaqueAttachment, type AttachmentRecord, type AttachmentTarget } from "./InkAttachments";
import { inkApplied, inkEffect, inkHistorySupport } from "./InkHistory";
import { AUTO_ATTACH_PAUSE_MS as T, autoAttachLifted, setAutoAttach } from "./AutoAttach";

interface Laid { width: number; box: number; left: number; cw: number; font: number; stars?: boolean }
const LH = 40, FH = 26;
const WIDE: Laid = { width: 420, box: 420, left: 0, cw: 14, font: 26 };
const SHORT_LINES: Laid = { ...WIDE, width: 280 };
const SHORT_IN_THE_MIDDLE: Laid = { ...SHORT_LINES, left: 70 };
const SIDEWAYS: Laid = { ...WIDE, left: 60 };
const NARROW: Laid = { ...SHORT_LINES, box: 280 };
const FIVE_LESS: Laid = { ...WIDE, width: 415, box: 415 };
const SMALL: Laid = { ...WIDE, cw: 12, font: 22 }, TINY: Laid = { ...WIDE, cw: 8, font: 15 };
const LARGE: Laid = { ...WIDE, cw: 16, font: 30 };
const BETWEEN: Laid = { ...WIDE, left: 32 };
const LINES = ["the quick brown fox jumps over one lazy dog today", "a second plain line", "last words here"];

const THREE_ROWS = [`${LINES[0]!} and then some more words come in here`, LINES[1]!];

const LAZY = ["w1", 77, 60] as const, LAZY_TOO = ["w2", 69, 60] as const;
const UNDER_LAZY = ["u1", 77, 88] as const;
const LOW_RING = ["r1", 24, 88, 38] as const, HIGH_RING = ["r2", 24, 88, 48] as const;
const WORD_RING = ["r3", 46, 60, 44, 76] as const, SMALL_MARK = ["r5", 62, 60, 44, 44] as const;
const PARAGRAPH_RING = ["r4", 2, 80, 100, 430] as const, UNDER_THREE = ["u3", 8, 88, 4, 154] as const;
const UNDER_TWO = ["u4", 4, 48, 4, 126] as const;
const MARGIN = ["m1", 500, 20] as const;
const THE = ["t1", 4, 20] as const, QUICK = ["q1", 69, 20] as const;
const SECOND = ["s1", 69, 100] as const, WORDS = ["v1", 69, 140] as const;
const PAGE = { page: true };

const seen = (text: string, laid: Laid) => (laid.stars ? text : text.replace(/\*/g, "")).length;

function rowsOf(text: string, laid: Laid): { start: number; end: number }[] {
	const cols = Math.floor(laid.width / laid.cw), rows: { start: number; end: number }[] = [];
	let start = 0;
	for (const m of text.matchAll(/\S+\s*/g)) {
		const at = m.index!, len = seen(m[0].trimEnd(), laid);
		if (at > start && seen(text.slice(start, at), laid) + len > cols) {
			rows.push({ start, end: at });
			start = at;
		}
	}
	rows.push({ start, end: text.length });
	return rows;
}

type Ask = { read: () => unknown; write: (m: unknown) => void };
const FAILED = {};
type Ink = readonly [id: string, x: number, y: number, high?: number, wide?: number];
type Asked = { attachTargetNow?: (ids: readonly string[], box: BBox) => AttachmentTarget | null };
const NO_ROOM = "%%";

function rig(path: string, opts: { history?: boolean; lines?: readonly string[] } = {}) {
	const rec = inlineInk.record(path);
	rec.pageId = `page-${path}`;
	rec.basePage = { ...emptyPage(rec.pageId), attachments: [] };
	rec.attachments = undefined as unknown as typeof rec.attachments;
	rec.strokes = [];
	Object.defineProperty(inlineInk, "persist", { value: () => {}, configurable: true });
	let es = EditorState.create({ doc: Text.of([...(opts.lines ?? LINES)]), extensions: opts.history ? [history(), inkHistorySupport()] : [] });
	const doc = () => es.doc;
	let page = WIDE, list = WIDE, shown = true, measuring = false, reads = 0, failing = 0;
	const heightOf = (n: number, laid: Laid) => (doc().line(n).text.startsWith(NO_ROOM) ? 0 : rowsOf(doc().line(n).text, laid).length * LH);
	const topOf = (n: number, laid: Laid) => {
		let top = 0;
		for (let i = 1; i < n; i++) top += heightOf(i, laid);
		return top;
	};
	const blockOf = (n: number) => {
		const line = doc().line(n), top = topOf(n, list), height = heightOf(n, list);
		return { from: line.from, to: line.to, top, bottom: top + height, height, type: 0 };
	};
	const layout = (): LineLayout => ({ lines: doc().lines, lineText: (n) => doc().line(n).text, lineTop: (n) => topOf(n, list), pxPerWorld: 1 });
	const anchors = new LineAnchors(layout);
	const drawn = () => {
		anchors.drawn(1, doc().lines);
		anchors.drawn(1, doc().lines, true, true);
	};
	anchors.setSignature({ width: page.box, fontPx: page.font, charWidth: page.cw });
	drawn();
	const asked: Ask[] = [], frames: FrameRequestCallback[] = [];
	const heard: (() => void)[] = [];
	const listeners = new Map<string, Set<(ev: Event) => void>>();
	const measure = () => {
		measuring = true;
		if (shown && list !== page) {
			list = page;
			heard.push(() => anchors.layoutChanged(path, inlineInk.strokes(path), "measure"));
		}
		const run = asked.splice(0), got = run.map((q) => {
			try {
				return q.read();
			} catch {
				return FAILED;
			}
		});
		run.forEach((q, i) => { if (got[i] !== FAILED) q.write(got[i]); });
		measuring = false;
	};
	const measured = () => {
		if (asked.length > 0 && !measuring) measure();
	};
	const noop = () => {};
	const overlay = Object.create(InkOverlayPlugin.prototype) as InkOverlayPlugin;
	const view = {
		scaleY: 1,
		defaultLineHeight: LH,
		get defaultCharacterWidth() { return page.cw; },
		get state() { return es; },
		get viewport() { return { from: 0, to: doc().length }; },
		contentDOM: { get clientWidth() { return page.box; } },
		lineBlockAt: (pos: number) => blockOf(doc().lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			measured();
			for (let n = 1; n <= doc().lines; n++) if (h < blockOf(n).bottom || n === doc().lines) return blockOf(n);
			return blockOf(1);
		},
		coordsAtPos: (pos: number, side: -1 | 1 = 1) => {
			reads++;
			measured();
			if (failing > 0 && failing--) throw new Error("no place can be read");
			if (!shown) return null;
			const line = doc().lineAt(pos), o = pos - line.from, rows = rowsOf(line.text, page);
			let r = 0;
			if (side < 0) while (r < rows.length - 1 && o > rows[r]!.end) r++;
			else while (r < rows.length - 1 && o >= rows[r + 1]!.start) r++;
			const left = page.left + seen(line.text.slice(rows[r]!.start, o), page) * page.cw, top = topOf(line.number, page) + r * LH + (LH - FH) / 2;
			return { left, right: left, top, bottom: top + FH };
		},
		requestMeasure: (q: Ask) => { asked.push(q); },
		dispatch: (spec: TransactionSpec | Transaction) => {
			const tr = spec instanceof Transaction ? spec : es.update(spec);
			es = tr.state;
			if (opts.history) for (const e of tr.effects) if (e.is(inkEffect) && !tr.annotation(inkApplied)) overlay.applyInkOp(e.value);
		},
		hasFocus: true,
		focus: noop,
		scrollDOM: { contains: (t: unknown) => t === PAGE },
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
		lineAnchorState: anchors, view,
		container: { getBoundingClientRect: () => { reads++; return { left: 0, top: 0, right: 900, bottom: 900, width: 900, height: 900 }; } },
		contentStyle: { get fontSize() { return `${page.font}px`; } },
		inkInputPanX: () => 0, inkInputPanY: () => 0, pinchScaleNow: 1, pinchRefScale: null, pinchPreview: false, viewportLayout: null,
		builder: null, canvasMode: false, cssScale: 1, scale: 1, fontZoom: 1,
		camera: { snapshot: { x: 0, y: 0, zoom: 1 }, screenToWorld: (x: number, y: number) => ({ x, y }) },
		filePath: () => path, strokesHere: () => anchors.strokesFor(path, inlineInk.strokes(path)),
		endLiveGestureForHistory: noop, scheduleRepaint: noop, repaintPath: noop, redrawSelectionUI: noop, lineAnchorsMoved: noop, followMoved: noop,
		currentIndexes: () => [], frontierCache: { invalidate: noop }, spaceSnapshot: null, selection: new SelectionModel(),
		lineAnchorPassTimer: 0, lineDrawnAt: 0, frame: { end: noop, begin: noop, locked: false }, damage: { addRect: noop }, refreshStrip: noop,
		showLassoCursor: noop, lassoActive: false, lassoPts: [], dragFrom: null, dragTotal: null, dragIds: [], committedBacking: 1,
	});
	const own = (overlay as unknown as Asked).attachTargetNow;
	let asks = 0, instead: (() => AttachmentTarget | null) | null = null;
	const counted: Required<Asked>["attachTargetNow"] = (ids, box) => {
		asks++;
		return instead ? instead() : own!.call(overlay, ids, box);
	};
	Object.assign(overlay, { attachTargetNow: counted });
	const flush = async () => {
		for (let i = 0; i < 4; i++) await Promise.resolve();
	};
	const frame = async () => {
		measured();
		await flush();
		for (const hears of heard.splice(0)) hears();
		for (const cb of frames.splice(0)) cb(Date.now());
		await flush();
	};
	const after = async (ms: number) => {
		vi.advanceTimersByTime(ms);
		await flush();
		await frame();
	};
	const pageGets = (laid: Laid) => { page = laid; };
	const overlayTold = () => {
		if (anchors.setSignature(overlay.readLineSignature(overlay.view))) anchors.layoutChanged(path, inlineInk.strokes(path), "signature");
		drawn();
	};
	const becomes = (laid: Laid) => {
		pageGets(laid);
		overlayTold();
		measure();
		for (const hears of heard.splice(0)) hears();
	};
	const liftOnly = ([id, x, y, high, wide = 90]: Ink) => {
		const at = high ? [0, 1, 2, 3, 4].map((i) => [x + (wide / 2) * (1 + Math.sin((i * Math.PI) / 2)), y - (high / 2) * Math.cos((i * Math.PI) / 2)] as const)
			: [0, 1, 2, 3].map((i) => [x + i * 12, y + [0, -6, 4, 0][i]!] as const);
		const points = at.map(([px, py], i) => ({ x: px, y: py, pressure: 0.5, t: i * 10 }));
		const s: InkStroke = { id, tool: "pen", color: "#111", width: 1, points, bbox: computeBBox(points, 2), createdAt: Date.now() };
		anchors.anchorNew(path, s);
		rec.strokes = [...inlineInk.strokes(path), s];
		if (opts.history) overlay.dispatchInk({ type: "add", path, strokes: [s] });
		const was = reads;
		autoAttachLifted(overlay, path, [s]);
		return reads - was;
	};
	const lift = async (ink: Ink) => {
		liftOnly(ink);
		await frame();
	};
	const fire = (type: string, ev: Record<string, unknown>) => {
		for (const fn of [...(listeners.get(type) ?? [])]) fn({ type, ...ev } as unknown as Event);
	};
	const lasso = (...through: (readonly [x: number, y: number])[]) => {
		const [down, ...along] = through.map(([x, y]): PenSample => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 }));
		fire("pointerdown", { target: PAGE });
		overlay.lassoDown(down!);
		for (const sample of along) overlay.lassoMove([sample]);
		overlay.lassoUp();
	};
	const comesIn = (at: number, insert: string) => {
		const changes = ChangeSet.of([{ from: at, insert }], doc().length), startState = es;
		es = es.update({ changes }).state;
		overlay.followDocChanged(path, { changes, startState, state: es, docChanged: true } as unknown as ViewUpdate);
	};
	const comesInUnseen = async (text: string) => {
		comesIn(doc().line(2).from, `${NO_ROOM}${text}\n`);
		await frame();
	};
	const tied = () => inlineInk.attachments(path).filter((a): a is AttachmentRecord => !isOpaqueAttachment(a)).map((a) => [a.strokeIds.join(" "), a.target.text]);
	return {
		after, frame, flush, pageGets, overlayTold, becomes, liftOnly, lift, lasso, fire, comesIn, comesInUnseen, tied,
		overlay, own,
		asks: () => asks,
		answers(other: () => AttachmentTarget | null) { instead = other; },
		all: () => JSON.stringify([inlineInk.strokes(path), inlineInk.attachments(path), undoDepth(es), doc().toString(), inkRevision(), inlineInk.generation(path), anchors.generation, anchors.follow.generation, asked.length, frames.length]),
		selected: () => [...overlay.selection.strokeIds],
		starts: () => inlineInk.strokes(path).map((s) => [s.id, s.points[0]!.x, s.points[0]!.y]),
		kept: () => inlineInk.strokes(path).map((s) => [s.id, JSON.stringify(s.points)]),
		ids: () => inlineInk.strokes(path).map((s) => s.id),
		undoOnce: () => undo({ state: es, dispatch: (tr: Transaction) => view.dispatch(tr) }),
		redoOnce: () => redo({ state: es, dispatch: (tr: Transaction) => view.dispatch(tr) }),
		hide(on: boolean) { shown = !on; },
		failOnce() { failing = 1; },
		measureDue() { view.requestMeasure({ read: () => null, write: noop }); },
		zoom(k: number) { Object.assign(overlay, { pinchScaleNow: k, viewportLayout: k === 1 ? null : {} }); },
		hold() { Object.assign(overlay, { pinchRefScale: 1 }); },
		async letGo() {
			Object.assign(overlay, { pinchRefScale: null });
			overlay.followPinchEnded();
			await flush();
			await frame();
		},
		readsSoFar: () => reads,
		listening: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
	};
}

const otherThan = (word: string) => ([, tiedTo]: string[]) => tiedTo !== word;

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
	setAutoAttach(true);
});
afterEach(() => {
	setAutoAttach(false);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe.each([
	["in shorter lines, its box as wide as before", SHORT_LINES],
	["in shorter lines in the middle of the same box", SHORT_IN_THE_MIDDLE],
	["further to the right, its rows as before", SIDEWAYS],
	["in a narrower box", NARROW],
	["in a box 5 px narrower", FIVE_LESS],
	["in smaller letters", SMALL],
] as const)("ink over a word, then the text stands %s", (name, other) => {
	const path = (cell: string) => `same-words-${name}-${cell}.md`;

	it.each([[300], [1500], [1800]])("from %i ms on: tied to no other word, and loose for good; no stroke gone, none twice", async (ms) => {
		const r = rig(path(`stays-${ms}`));
		await r.lift(LAZY);
		const kept = r.kept();
		await r.after(ms);
		r.becomes(other);
		await r.after(T - ms);
		expect(r.tied(), "at the pause's end").toEqual([]);
		for (let i = 0; i < 10; i++) await r.after(T);
		expect(r.tied(), "20 s on").toEqual([]);
		expect(r.listening(), "nothing waits any more").toBe(0);
		r.becomes(WIDE);
		for (let i = 0; i < 3; i++) await r.after(T);
		expect(r.tied(), "the old layout back after that").toEqual([]);
		expect(r.kept(), "the ink, as written").toEqual(kept);
	});

	it("and as before again before the pause ends: its own word, at the pause's end", async () => {
		const r = rig(path("back-early"));
		await r.lift(LAZY);
		await r.after(500);
		r.becomes(other);
		await r.after(900);
		r.becomes(WIDE);
		await r.after(T - 1401);
		expect(r.tied(), "a moment before the end").toEqual([]);
		await r.after(1);
		expect(r.tied()).toEqual([["w1", "lazy"]]);
	});

	it("at the pause's end, and as before 0.45 s later: its own word, one pause later", async () => {
		const r = rig(path("back-late"));
		await r.lift(LAZY);
		await r.after(1550);
		r.becomes(other);
		await r.after(450);
		expect(r.tied(), "at the pause's end").toEqual([]);
		await r.after(450);
		r.becomes(WIDE);
		await r.after(T - 450);
		expect(r.tied(), "one pause later").toEqual([["w1", "lazy"]]);
	});

	it("in the page alone, nobody told yet, as the pause ends: no other word, and its own one once the old layout is back", async () => {
		const r = rig(path("page-alone"));
		await r.lift(LAZY);
		await r.after(T - 1);
		r.pageGets(other);
		await r.after(1);
		expect(r.tied(), "at the pause's end").toEqual([]);
		r.becomes(other);
		await r.after(500);
		r.becomes(WIDE);
		await r.after(T - 500);
		expect(r.tied(), "one pause later").toEqual([["w1", "lazy"]]);
	});

	it("between the pause's end and the next frame: no other word, then and later", async () => {
		const r = rig(path("next-frame"));
		await r.lift(LAZY);
		vi.advanceTimersByTime(T);
		await r.flush();
		r.pageGets(other);
		await r.frame();
		expect(r.tied().filter(otherThan("lazy"))).toEqual([]);
		r.becomes(other);
		for (let i = 0; i < 4; i++) await r.after(T);
		expect(r.tied().filter(otherThan("lazy"))).toEqual([]);
	});

	it("and a key is pressed: no word at all, then and later", async () => {
		const r = rig(path("key"));
		await r.lift(LAZY);
		await r.after(500);
		r.becomes(other);
		r.fire("keydown", { key: "X", target: PAGE });
		await r.frame();
		expect(r.tied(), "at the key").toEqual([]);
		r.becomes(WIDE);
		await r.after(T);
		await r.after(T);
		expect(r.tied(), "the old layout back").toEqual([]);
	});

	it("at the pause's end, as before again, and a key while it waits: its own word at the key", async () => {
		const r = rig(path("key-later"));
		await r.lift(LAZY);
		await r.after(1550);
		r.becomes(other);
		await r.after(450);
		r.becomes(WIDE);
		r.fire("keydown", { key: "X", target: PAGE });
		expect(r.tied()).toEqual([["w1", "lazy"]]);
	});

	it.each([["flat ink a little under the word", UNDER_LAZY], ["a ring round the word, its middle just under the row", LOW_RING]] as const)("with %s: no other word", async (_, ink) => {
		const r = rig(path(`low-${ink[0]}`));
		await r.lift(ink);
		await r.after(500);
		r.becomes(other);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied()).toEqual([]);
	});

	it("known limit: in the frame of the lift itself, before a letter was noted: tied as the text stands at the pause's end, as before", async () => {
		const r = rig(path("same-frame"));
		r.liftOnly(LAZY);
		r.becomes(other);
		await r.after(T);
		expect(r.tied().map(([ink]) => ink)).toEqual(["w1"]);
	});
});

it("the lines are shorter for 5 s, and then as before: its own word, by the third pause more", async () => {
	const r = rig("same-words-five-seconds.md");
	await r.lift(LAZY);
	await r.after(500);
	r.becomes(SHORT_LINES);
	await r.after(5000);
	r.becomes(WIDE);
	expect(r.tied(), "until then").toEqual([]);
	await r.after(4 * T - 5500);
	expect(r.tied()).toEqual([["w1", "lazy"]]);
});

it("the lines are shorter until 7 s behind the lift, and then as before: its own word at 8 s, the last time it is looked at", async () => {
	const r = rig("same-words-seven-seconds.md");
	await r.lift(LAZY);
	await r.after(500);
	r.becomes(SHORT_LINES);
	await r.after(6500);
	r.becomes(WIDE);
	expect(r.tied(), "until then").toEqual([]);
	await r.after(1000);
	expect(r.tied()).toEqual([["w1", "lazy"]]);
});

describe("the ink's own place follows the editor's heights a frame later", () => {
	const late = async (path: string) => {
		const r = rig(path);
		await r.lift(SECOND);
		await r.after(1000);
		r.becomes(NARROW);
		await r.after(999);
		r.pageGets(WIDE);
		r.overlayTold();
		r.measureDue();
		return r;
	};

	it("the pause ends just then: no word of another line, and its own word a pause later", async () => {
		const r = await late("same-words-late.md");
		await r.after(1);
		expect(r.tied().filter(otherThan("second")), "at the pause's end").toEqual([]);
		await r.after(T);
		expect(r.tied(), "a pause later").toEqual([["s1", "second"]]);
	});

	it("a key just then: no word of another line, then and later", async () => {
		const r = await late("same-words-late-key.md");
		r.fire("keydown", { key: "X", target: PAGE });
		for (let i = 0; i < 3; i++) await r.after(T);
		expect(r.tied().filter(otherThan("second"))).toEqual([]);
	});
});

describe("between the pause's end and the next frame", () => {
	it("a word comes in before the ink's own word: tied to no other", async () => {
		const r = rig("same-words-typed.md");
		await r.lift(LAZY);
		vi.advanceTimersByTime(T);
		await r.flush();
		r.comesIn(LINES[0]!.indexOf("one"), "once ");
		await r.frame();
		for (let i = 0; i < 4; i++) await r.after(T);
		expect(r.tied().filter(otherThan("lazy"))).toEqual([]);
	});

	it("no frame comes for 20 s, as in a hidden window: loose until then, its own word in the first one", async () => {
		const r = rig("same-words-no-frame.md");
		await r.lift(LAZY);
		for (let i = 0; i < 10; i++) {
			vi.advanceTimersByTime(T);
			await r.flush();
		}
		expect(r.tied(), "no frame yet").toEqual([]);
		await r.frame();
		expect(r.tied(), "the first frame").toEqual([["w1", "lazy"]]);
	});
});

it("the first look at the page behind the pause fails: no other word, and nothing waits for good", async () => {
	const r = rig("same-words-fails.md");
	await r.lift(LAZY);
	r.failOnce();
	for (let i = 0; i < 5; i++) await r.after(T).catch(() => {});
	expect(r.listening(), "nothing waits any more").toBe(0);
	expect(r.tied().filter(otherThan("lazy"))).toEqual([]);
});

describe("the ink is taken with the lasso and moved before the pause ends, with no press off the page", () => {
	it.each([["another word of its row", 52, 0, "dog"], ["a word of the line below", -8, 40, "second"]] as const)("over %s, 0.8 s behind the lift: tied to the word it was put on, as before, and it lies there once", async (where, dx, dy, word) => {
		const r = rig(`same-words-lasso-${where}.md`);
		await r.lift(LAZY);
		await r.after(300);
		r.lasso([60, 40], [130, 40], [130, 80], [60, 80]);
		expect(r.selected(), "the loop round it").toEqual(["w1"]);
		await r.after(500);
		r.lasso([95, 59], [95 + dx / 2, 59 + dy / 2], [95 + dx, 59 + dy]);
		expect(r.starts(), "the drag").toEqual([["w1", 77 + dx, 60 + dy]]);
		await r.after(T - 800);
		expect(r.tied(), "at the pause's end").toEqual([["w1", word]]);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect([r.tied(), r.starts()], "10 s on").toEqual([[["w1", word]], [["w1", 77 + dx, 60 + dy]]]);
	});

	it.each([
		["shorter lines", LAZY, "one", -60, SHORT_LINES], ["smaller letters", THE, "jumps", 304, SMALL],
	] as const)("and then the text gets %s: not tied to a word it was not put on", async (name, ink, word, dx, other) => {
		const r = rig(`same-words-lasso-then-${name}.md`), [id, x, y] = ink;
		await r.lift(ink);
		await r.after(300);
		r.lasso([x - 4, y - 18], [x + 44, y - 18], [x + 44, y + 16], [x - 4, y + 16]);
		expect(r.selected(), "the loop round it").toEqual([id]);
		await r.after(500);
		r.lasso([x + 18, y - 1], [x + 18 + dx, y - 1]);
		expect(r.starts(), `on ${word}`).toEqual([[id, x + dx, y]]);
		await r.after(200);
		r.becomes(other);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied()).toEqual([]);
	});

	it("CONTROL: taken with the lasso and left where it is: tied to its word at the pause's end, as before", async () => {
		const r = rig("same-words-lasso-left.md");
		await r.lift(LAZY);
		await r.after(500);
		r.lasso([60, 40], [130, 40], [130, 80], [60, 80]);
		expect(r.selected(), "the loop round it").toEqual(["w1"]);
		await r.after(T - 500);
		expect(r.tied()).toEqual([["w1", "lazy"]]);
	});
});

describe("several strokes, one piece", () => {
	it("the text stands: one group on their word", async () => {
		const r = rig("same-words-two.md");
		await r.lift(LAZY);
		await r.after(500);
		await r.lift(LAZY_TOO);
		await r.after(T);
		expect(r.tied()).toEqual([["w1 w2", "lazy"]]);
	});

	it("its lines get shorter between them: they stood on two words, and are tied to none", async () => {
		const r = rig("same-words-two-between.md");
		await r.lift(LAZY);
		await r.after(500);
		r.becomes(SHORT_LINES);
		await r.lift(LAZY_TOO);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied()).toEqual([]);
	});

	it("shorter lines and back between them: one group on their word", async () => {
		const r = rig("same-words-two-back.md");
		await r.lift(LAZY);
		await r.after(500);
		r.becomes(SHORT_LINES);
		await r.after(500);
		r.becomes(WIDE);
		await r.lift(LAZY_TOO);
		await r.after(T);
		expect(r.tied()).toEqual([["w1 w2", "lazy"]]);
	});

	it.each([["first", [LAZY, SECOND]], ["last", [SECOND, LAZY]]] as const)("only the words under the %s stroke move: the whole piece stays loose", async (which, strokes) => {
		const r = rig(`same-words-two-lines-${which}.md`);
		await r.lift(strokes[0]);
		await r.after(300);
		await r.lift(strokes[1]);
		await r.after(300);
		r.becomes(FIVE_LESS);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied()).toEqual([]);
	});
});

describe("a stroke too far away to join closes the piece before its pause ends", () => {
	it("the text stands: each on its own word, the first one in the next frame", async () => {
		const r = rig("same-words-far.md");
		await r.lift(LAZY);
		await r.after(300);
		await r.lift(WORDS);
		expect(r.tied(), "in the next frame").toEqual([["w1", "lazy"]]);
		await r.after(T);
		expect(r.tied()).toEqual([["w1", "lazy"], ["v1", "words"]]);
	});

	it("the page is asked nothing in its lift", async () => {
		const r = rig("same-words-far-lift.md");
		await r.lift(LAZY);
		await r.after(300);
		expect(r.liftOnly(WORDS)).toBe(0);
	});

	it("its lines get shorter before it: tied to no other word", async () => {
		const r = rig("same-words-far-other.md");
		await r.lift(LAZY);
		await r.after(300);
		r.becomes(SHORT_LINES);
		await r.lift(WORDS);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied().filter(([ink]) => ink === "w1")).toEqual([]);
	});

	it("its lines get shorter between that lift and the next frame: tied to no other word", async () => {
		const r = rig("same-words-far-frame.md");
		await r.lift(LAZY);
		await r.after(300);
		r.liftOnly(WORDS);
		r.pageGets(SHORT_LINES);
		await r.frame();
		expect(r.tied().filter(otherThan("lazy"))).toEqual([]);
	});
});

describe("the text changes, and the words by the ink stand", () => {
	it.each([
		["smaller letters, ink on the first word", SMALL, THE, "the"], ["smaller letters, ink on a word in the row", SMALL, QUICK, "quick"],
		["larger letters, ink on a word in the row", LARGE, QUICK, "quick"],
	] as const)("%s: tied to it at the pause's end, as before", async (name, other, ink, word) => {
		const r = rig(`same-words-${name}.md`);
		await r.lift(ink);
		await r.after(800);
		r.becomes(other);
		await r.after(T - 800);
		expect(r.tied()).toEqual([[ink[0], word]]);
	});

	it("much smaller letters, and the next word of the row lies under the ink: no other word", async () => {
		const r = rig("same-words-tiny.md");
		await r.lift(QUICK);
		await r.after(800);
		r.becomes(TINY);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied().filter(otherThan("quick"))).toEqual([]);
	});

	it.each([
		["a scroll bar makes the lines further up break elsewhere", FIVE_LESS, WORDS, "words"],
		["a scroll bar makes the line above break elsewhere, a ring higher than a line, drawn a little high", FIVE_LESS, HIGH_RING, "second"],
		["a line above takes one more row, and the ink goes along with its own line", SHORT_LINES, WORDS, "words"],
	] as const)("%s: tied at the pause's end, as before", async (name, other, ink, word) => {
		const r = rig(`same-words-stand-${name}.md`);
		await r.lift(ink);
		await r.after(800);
		r.becomes(other);
		await r.after(T - 800);
		expect(r.tied()).toEqual([[ink[0], word]]);
	});

	it("a line above takes one more row in a narrower box, and the ink stays where it is on the paper: no word of another line", async () => {
		const r = rig("same-words-left-behind.md");
		await r.lift(WORDS);
		await r.after(800);
		r.becomes(NARROW);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied().filter(otherThan("words"))).toEqual([]);
	});

	it("ink in the margin, on no word, and the line by it breaks elsewhere: tied to its line at the pause's end, as before", async () => {
		const r = rig("same-words-margin.md");
		await r.lift(MARGIN);
		await r.after(800);
		r.becomes(SHORT_LINES);
		await r.after(T - 800);
		expect(r.tied()).toEqual([["m1", LINES[0]]]);
	});

	it.each([["two letters", ""], ["a few words", " takes no room"]] as const)("text that takes no room comes in further up, %s: tied at the pause's end, as before, by the text as it is now", async (name, text) => {
		const r = rig(`same-words-unseen-${name}.md`);
		await r.lift(SECOND);
		await r.after(500);
		await r.comesInUnseen(text);
		await r.after(T - 500);
		expect(r.tied()).toEqual([["s1", "second"]]);
		expect(r.asks(), "a place in the text from before it is compared with nothing").toBe(0);
	});
});

describe("the words by the ink move, and the ink still lies on its own", () => {
	it.each([
		["bold", "**lazy**", "no key comes", false], ["bold", "**lazy**", "a key 0.3 s behind the tap", true],
		["italic", "*lazy*", "no key comes", false], ["italic", "*lazy*", "a key 0.3 s behind the tap", true],
	] as const)("a ring round a word in %s, %s, a tap into its line shows the stars, %s: tied to the word, as before", async (name, word, how, key) => {
		const r = rig(`same-words-${name}-${how}.md`, { lines: [LINES[0]!.replace("lazy", word), LINES[1]!] });
		await r.lift(WORD_RING);
		await r.after(700);
		r.fire("pointerdown", { target: PAGE });
		r.becomes({ ...WIDE, stars: true });
		if (key) {
			await r.after(300);
			r.fire("keydown", { key: "X", target: PAGE });
		} else await r.after(T - 700);
		expect(r.tied()).toEqual([["r3", word]]);
	});

	it.each([["in the middle", 7.5], ["at the right", 15]] as const)("a scroll bar takes 15 px and no row breaks elsewhere, the text %s of its box: tied to its word, as before", async (where, left) => {
		const r = rig(`same-words-bar-${where}.md`);
		r.becomes({ ...WIDE, width: 435, box: 435, left });
		await r.lift(LAZY);
		await r.after(800);
		r.becomes(WIDE);
		await r.after(T - 800);
		expect(r.tied()).toEqual([["w1", "lazy"]]);
	});

	it.each([["in shorter lines, its box as wide as before", SHORT_LINES], ["in a narrower box", NARROW]] as const)("a big ring round a whole paragraph, its text then stands %s: tied to the paragraph, as before", async (where, other) => {
		const r = rig(`same-words-paragraph-${where}.md`, { lines: [LINES[1]!, LINES[0]!, LINES[2]!] });
		await r.lift(PARAGRAPH_RING);
		await r.after(800);
		r.becomes(other);
		await r.after(T - 800);
		expect(r.tied()).toEqual([["r4", LINES[0]]]);
	});
});

it("a flat line under two words, and the letters get smaller: tied to both at the pause's end, as before", async () => {
	const r = rig("same-words-two-smaller.md");
	await r.lift(UNDER_TWO);
	await r.after(800);
	r.becomes(SMALL);
	await r.after(T - 800);
	expect(r.tied()).toEqual([["u4", "the quick"]]);
});

describe("a flat line under three words", () => {
	it("the text stands: tied to the three at the pause's end, as before", async () => {
		const r = rig("same-words-three.md");
		await r.lift(UNDER_THREE);
		await r.after(T);
		expect(r.tied()).toEqual([["u3", "one lazy dog"]]);
	});

	it("its row slides along by one word: not tied to three others, though its middle one is still among them", async () => {
		const r = rig("same-words-three-slid.md");
		await r.lift(UNDER_THREE);
		await r.after(500);
		r.becomes(FIVE_LESS);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied()).toEqual([]);
	});
});

describe("a mark over one word, less wide than the word", () => {
	it("the text stands: tied to the word at the pause's end, as before", async () => {
		const r = rig("same-words-mark.md");
		await r.lift(SMALL_MARK);
		await r.after(T);
		expect(r.tied()).toEqual([["r5", "lazy"]]);
	});

	it("the row moves, and the mark lies between two words: not tied to the whole paragraph", async () => {
		const r = rig("same-words-mark-between.md");
		await r.lift(SMALL_MARK);
		await r.after(500);
		r.becomes(BETWEEN);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied()).toEqual([]);
	});
});

describe("the question what Attach would take now", () => {
	it("is not asked in a lift, nor in the frame behind it, nor at the pause's end where the words stand", async () => {
		const r = rig("same-words-asks-none.md");
		r.liftOnly(LAZY);
		expect(r.asks(), "in the lift").toBe(0);
		await r.after(T);
		expect([r.tied(), r.asks()], "tied").toEqual([[["w1", "lazy"]], 0]);
	});

	it("is asked once each time the pause ends with the words elsewhere, four times at most, and never after", async () => {
		const r = rig("same-words-asks.md"), asks: number[] = [];
		await r.lift(LAZY);
		await r.after(500);
		r.becomes(SHORT_LINES);
		asks.push(r.asks());
		await r.after(T - 500);
		for (let i = 0; i < 6; i++) {
			asks.push(r.asks());
			await r.after(T);
		}
		expect(asks).toEqual([0, 1, 2, 3, 4, 4, 4]);
	});

	it("writes nothing: strokes, attached list, undo steps, text and every count of changes are the same behind it", async () => {
		const r = rig("same-words-asks-writes.md", { history: true });
		expect(r.own, "the question is there").toBeTypeOf("function");
		await r.lift(SECOND);
		await r.after(T);
		expect(r.tied(), "one group stands").toEqual([["s1", "second"]]);
		setAutoAttach(false);
		await r.lift(LAZY);
		await r.lift(UNDER_THREE);
		await r.lift(MARGIN);
		r.becomes(SHORT_LINES);
		for (let i = 0; i < 3; i++) await r.frame();
		const list = inlineInk.attachments("same-words-asks-writes.md"), was = r.all();
		const told = (on: unknown, names: string[]) => names.map((f) => vi.spyOn(on as Record<string, () => void>, f));
		const calls = [
			...told(inlineInk, ["save", "setAttachments", "moveStrokes", "applyAdd"]),
			...told(r.overlay, ["attachAt", "dispatchInk", "scheduleRepaint", "repaintPath", "redrawSelectionUI", "keepTillHoldEnds", "requestFollowMeasure"]),
		];
		const takes = (id: string, x: number, y: number, width: number, height: number) => r.own!.call(r.overlay, [id], { x, y, width, height })?.text ?? null;
		const got = [takes("w1", 77, 54, 36, 10), takes("u3", 8, 86, 154, 4), takes("m1", 500, 14, 36, 10), takes("w1", 77, 2000, 36, 10)];
		expect(got, "a word, several, a paragraph, nothing").toEqual(["over", "dog today", LINES[0], null]);
		expect(calls.map((c) => c.mock.calls.length)).toEqual(calls.map(() => 0));
		expect(r.all()).toBe(was);
		expect(inlineInk.attachments("same-words-asks-writes.md")).toBe(list);
		for (const c of calls) c.mockRestore();
	});

	it.each([["fails", (): null => { throw new Error("no answer"); }], ["has no answer", (): null => null]] as const)("%s: the ink is tied as the text stands at the pause's end, as before", async (how, answer) => {
		const r = rig(`same-words-asks-${how}.md`);
		r.answers(answer);
		await r.lift(LAZY);
		await r.after(500);
		r.becomes(SHORT_LINES);
		await r.after(T - 500);
		expect(r.tied()).toEqual([["w1", "over"]]);
		expect(r.listening(), "nothing waits any more").toBe(0);
	});
});

describe.each([["first", ["u2", 145, 47], "brown"], ["middle", UNDER_LAZY, "lazy"]] as const)("a line drawn just under a word in the %s row of three", (name, ink, word) => {
	it("the text stands: tied to the word at the pause's end, as before", async () => {
		const r = rig(`same-words-${name}-row.md`, { lines: THREE_ROWS });
		await r.lift(ink);
		await r.after(T);
		expect(r.tied()).toEqual([[ink[0], word]]);
	});

	it.each([["in shorter lines in the middle of the same box", SHORT_IN_THE_MIDDLE], ["further to the right", SIDEWAYS]] as const)("the text stands %s: no other word", async (where, other) => {
		const r = rig(`same-words-${name}-row-${where}.md`, { lines: THREE_ROWS });
		await r.lift(ink);
		await r.after(500);
		r.becomes(other);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied()).toEqual([]);
	});
});

describe.each([
	["below the note's last line", LINES, ["e1", 72, 186], "words"],
	["on the blank line under its row", [LINES[0]!, "", LINES[2]!], ["b1", 77, 98], "lazy"],
] as const)("a line drawn low under a word, %s", (name, lines, ink, word) => {
	it("the text stands: tied to the word at the pause's end, as before", async () => {
		const r = rig(`same-words-low-${name}.md`, { lines });
		await r.lift(ink);
		await r.after(T);
		expect(r.tied()).toEqual([[ink[0], word]]);
	});

	it("the text stands further to the right: no other word", async () => {
		const r = rig(`same-words-low-right-${name}.md`, { lines });
		await r.lift(ink);
		await r.after(500);
		r.becomes(SIDEWAYS);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied()).toEqual([]);
	});
});

describe("undo and redo after an attach that waited a pause", () => {
	it("undo takes the stroke, redo brings it back on its word", async () => {
		const r = rig("same-words-undo.md", { history: true });
		await r.lift(LAZY);
		await r.after(1550);
		r.becomes(SHORT_LINES);
		await r.after(450);
		r.becomes(WIDE);
		await r.after(T);
		expect(r.tied(), "attached").toEqual([["w1", "lazy"]]);
		expect(r.undoOnce(), "an undo ran").toBe(true);
		expect(r.ids(), "undone").toEqual([]);
		expect(r.redoOnce(), "a redo ran").toBe(true);
		expect([r.ids(), r.tied()], "redone").toEqual([["w1"], [["w1", "lazy"]]]);
	});

	it("ink that stayed loose: undo takes the stroke, redo brings it back once, tied to nothing", async () => {
		const r = rig("same-words-undo-loose.md", { history: true });
		await r.lift(LAZY);
		await r.after(500);
		r.becomes(SHORT_LINES);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.undoOnce(), "an undo ran").toBe(true);
		expect(r.ids(), "undone").toEqual([]);
		expect(r.redoOnce(), "a redo ran").toBe(true);
		expect([r.ids(), r.tied()], "redone").toEqual([["w1"], []]);
	});
});

describe("CONTROL: the text stands as it stood", () => {
	it("nothing is read of the page in a lift itself", () => {
		const r = rig("same-words-lift.md");
		expect([r.liftOnly(LAZY), r.liftOnly(LAZY_TOO)]).toEqual([0, 0]);
	});

	it("behind a lift, in the frame after it, the page is asked a few times, and not at all without new ink", async () => {
		const r = rig("same-words-reads.md");
		await r.lift(LAZY);
		expect(r.readsSoFar()).toBeLessThanOrEqual(11);
		const was = r.readsSoFar();
		await r.after(T / 2);
		expect(r.readsSoFar()).toBe(was);
	});

	it.each([["over", LAZY], ["a little under", UNDER_LAZY]] as const)("ink %s a word: tied at the pause's end, not a moment before", async (_, ink) => {
		const r = rig(`same-words-plain-${ink[0]}.md`);
		await r.lift(ink);
		await r.after(T - 1);
		expect(r.tied(), "a moment before").toEqual([]);
		await r.after(1);
		expect(r.tied()).toEqual([[ink[0], "lazy"]]);
		expect(r.listening(), "nothing waits any more").toBe(0);
	});

	it.each([["a key", "keydown", { key: "X", target: PAGE }], ["a press off the page", "pointerdown", { target: { toolbar: true } }]] as const)("%s, before or after the frame of the lift: tied at once", async (_, type, ev) => {
		const r = rig(`same-words-${type}.md`);
		r.liftOnly(LAZY);
		r.fire(type, ev);
		expect(r.tied(), "before it").toEqual([["w1", "lazy"]]);
		const later = rig(`same-words-${type}-later.md`);
		await later.lift(LAZY);
		later.fire(type, ev);
		expect(later.tied(), "after it").toEqual([["w1", "lazy"]]);
	});

	it("no letter could be read behind the lift: tied as before", async () => {
		const r = rig("same-words-unread.md");
		r.hide(true);
		await r.lift(LAZY);
		r.hide(false);
		await r.after(T);
		expect(r.tied()).toEqual([["w1", "lazy"]]);
	});

	it("a zoom inside the pause, over before its end: tied at its end", async () => {
		const r = rig("same-words-zoom.md");
		await r.lift(LAZY);
		await r.after(500);
		r.zoom(2);
		await r.after(T - 500);
		expect(r.tied()).toEqual([["w1", "lazy"]]);
	});

	it.each([[2], [1]])("a zoom held over the pause's end and let go at %i times the size: tied as it is let go", async (k) => {
		const r = rig(`same-words-held-${k}.md`);
		await r.lift(LAZY);
		await r.after(500);
		r.hold();
		r.zoom(2);
		await r.after(T - 500);
		expect(r.tied(), "held").toEqual([]);
		r.zoom(k);
		await r.letGo();
		expect(r.tied(), "let go").toEqual([["w1", "lazy"]]);
	});

	it("written while zoomed, at 100 percent as the pause ends: tied at its end", async () => {
		const r = rig("same-words-written-zoomed.md");
		r.zoom(2);
		await r.lift(LAZY);
		await r.after(500);
		r.zoom(1);
		await r.after(T - 500);
		expect(r.tied()).toEqual([["w1", "lazy"]]);
	});
});

describe("zoomed, the lines get shorter inside the pause", () => {
	it("held over the pause's end: no other word as it is let go, nor later", async () => {
		const r = rig("same-words-held-other.md");
		await r.lift(LAZY);
		await r.after(500);
		r.becomes(SHORT_LINES);
		r.hold();
		r.zoom(2);
		await r.after(T - 500);
		r.zoom(1);
		await r.letGo();
		expect(r.tied(), "let go").toEqual([]);
		for (let i = 0; i < 4; i++) await r.after(T);
		expect(r.tied(), "later").toEqual([]);
	});

	it("the ink takes no other word", async () => {
		const r = rig("same-words-zoomed-other.md");
		await r.lift(LAZY);
		await r.after(500);
		r.becomes(SHORT_LINES);
		r.zoom(2);
		await r.after(T - 500);
		for (let i = 0; i < 5; i++) await r.after(T);
		expect(r.tied()).toEqual([]);
	});
});
