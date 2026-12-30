import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";

(globalThis as { window?: unknown }).window = globalThis;

import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { RigWin } from "./mountRig.test.util";
import { WheelZoomRun } from "./WheelZoom";
import { invertInkOp } from "./InkHistory";
import { transformEdits } from "./LassoTransform";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const REF = 16, ROW = 24, LINES = 260, SHOWN = 40, WIDE = 1385, NARROW = 900;
interface Note { doc: Text; rows: number[]; marked?: number[] }
const NOTE: Note = {
	doc: Text.of(Array.from({ length: LINES }, (_, i) => `line ${i + 1} of the note`)),
	rows: Array.from({ length: LINES }, (_, i) => (i % 6 === 2 ? 3 : 1)),
};
const endOf = (note: Note): number => note.rows.reduce((a, b) => a + b, 0) * ROW;
const END = endOf(NOTE);
const withMarks = (lines: number, tall: Record<number, number>): Note => ({
	doc: Text.of(Array.from({ length: lines }, (_, i) => `line ${i + 1} of the note`)),
	rows: Array.from({ length: lines }, (_, i) => tall[i + 1] ?? 1), marked: Object.keys(tall).map(Number),
});

let serial = 0, now = 0;
const savesOf = new Map<string, PageData[]>(), idOf = (path: string): string => path.replace(".md", "-id");
const paths: string[] = [];
beforeEach(() => { now = 1000; vi.spyOn(performance, "now").mockImplementation(() => now); vi.spyOn(console, "error").mockImplementation((...said) => { throw said.find((e) => e instanceof Error) ?? new Error(said.join(" ")); }); });
afterEach(() => { vi.restoreAllMocks(); for (const p of paths.splice(0)) inlineInk.handleDelete(p); (inlineInk as Any).host = null; });

function stroke(id: string, x: number, y: number): InkStroke {
	const points = [0, 1, 2, 3].map((i) => ({ x: x + i * 5, y: y + 4 + (i % 2) * 6, pressure: 0.5, t: i * 8 }));
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 4) } as InkStroke;
}

function fileOf(strokes: InkStroke[]): string {
	const page = emptyPage("old");
	page.surface = "inline";
	page.fontRefPx = REF;
	page.strokes = strokes;
	return serializePage(page);
}

const el = (extra: object = {}): Any => ({
	setCssStyles() {}, remove() {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: { removeProperty() {}, setProperty() {} }, ...extra,
});

async function open(file: string, note: Note = NOTE, width = WIDE, font = REF) {
	const path = `under-text-end-${++serial}.md`, pageId = idOf(path);
	paths.push(path);
	const saves: PageData[] = [];
	savesOf.set(pageId, saves);
	inlineInk.attachHost({
		readPageId: idOf,
		claimId: async (p: string) => ({ pageId: idOf(p) }),
		loadSidecar: async () => parsePage(file, pageId),
		scheduleSidecar: (id: string, page: PageData) => { savesOf.get(id)!.push(parsePage(serializePage(page), id).data); },
		scheduleSidecarNow: async () => {},
		notify() {},
	} as never);

	let doc = note.doc, tops: number[] | null = null;
	const rows = note.rows.slice(), read = rows.map(() => false);
	const zoomed = { k: 1, row: 1 }, timers: Array<{ at: number; run: () => void }> = [], asked: Any[] = [];
	const win = Object.assign(new RigWin(), {
		getComputedStyle: () => ({ position: "relative", fontSize: `${font}px`, lineHeight: `${ROW}px` }),
		setTimeout: (run: () => void, ms: number) => timers.push({ at: now + ms, run }),
		innerWidth: 1400, innerHeight: 900,
	});
	const rowNow = (): number => ROW * view.scaleY * zoomed.row;
	const box = () => ({ left: 0, top: 0, width: 800 * zoomed.k, height: 600 * zoomed.k, right: 800 * zoomed.k, bottom: 600 * zoomed.k, x: 0, y: 0 });
	const topOf = (n: number): number => {
		if (!tops) { tops = [0, 0]; for (let i = 0; i < rows.length; i++) tops.push(tops[i + 1]! + (read[i] ? rows[i]! : 1) * ROW); }
		return tops[n]!;
	};
	const view: Any = {
		viewport: { from: 0, to: doc.line(Math.min(SHOWN, doc.lines)).to }, inView: true, hasFocus: true, scaleX: 1, scaleY: 1, documentTop: 0,
		get defaultLineHeight() { return rowNow(); }, defaultCharacterWidth: REF / 2,
		state: { doc, field: () => undefined, facet: () => [] },
		dom: el({ ownerDocument: { defaultView: win, visibilityState: "visible" }, parentElement: null, closest: () => null }),
		contentDOM: el({ clientWidth: width, children: [], getBoundingClientRect: () => ({ ...box(), width: 0, height: 0 }) }),
		scrollDOM: el({ scrollLeft: 0, scrollTop: 0, clientWidth: 800, clientHeight: 600, scrollWidth: 800, scrollHeight: 600, addEventListener() {}, removeEventListener() {}, getBoundingClientRect: box }),
		lineBlockAt: (pos: number) => { const n = doc.lineAt(pos).number, top = topOf(n) * view.scaleY * zoomed.row, bottom = topOf(n + 1) * view.scaleY * zoomed.row; return { from: doc.line(n).from, to: doc.line(n).to, top, bottom, height: bottom - top, type: 0 }; },
		requestMeasure: (r: Any) => { if (r && !asked.includes(r)) asked.push(r); },
	};
	const o: Any = Object.create(InkOverlayPlugin.prototype);
	const canvas = () => el({ width: 0, height: 0, getContext: () => null });
	const layer = { applyDpr() {}, clear() {}, clearAll() {}, configureInlineBacking() {}, placeInline() {}, restoreFullSurface() {}, prepareLive() {} };
	Object.assign(o, {
		view, container: el({ getBoundingClientRect: box, offsetWidth: 800, offsetHeight: 600 }),
		committedCanvas: canvas(), wetCanvas: canvas(), tailCanvas: canvas(), highlightCanvas: canvas(), highlightWetCanvas: canvas(),
		committedCtx: { setTransform() {} }, highlightCtx: { setTransform() {} }, wet: layer, highlightWet: layer, tail: layer,
		contentStyle: null, refFontPx: 0, lastFontStr: "", lastSyncFontStr: "", cssScale: 1, fontZoom: 1, scale: 1, dpr: 1, cssWidth: 0, cssHeight: 0,
		frame: { locked: false, cancel() {} }, wheelZoomRun: new WheelZoomRun(), paperKindWatch: [], paperKindFrame: null, band: null, router: null, builder: null,
		axisChecked: false, lastReach: null, indexDirty: true, lastPaintCam: null, damage: { addAll() {} }, spacer: null, spacerLeft: NaN, spacerTop: NaN,
		pinchScaleNow: 1, pinchRasterScale: 1, pinchRefScale: null, mobileTools: null, noteZoomControls: null, noteCameraRestore: null, lineAnchorState: null,
		lineAnchorPassTimer: 0, lineDrawnAt: 0, lastPath: path, filePath: () => path, currentFile: () => null,
		repaint() {}, scheduleRepaint() {}, updateHandwritingPageClass() {}, updatePaperSpacing() {}, applyColumnHold() {}, columnLeft: () => 0, syncCamera() {},
		requestLineBoxes() {}, requestFollowMeasure() {}, resolveAttachedText() {}, lineAnchorsMoved() {},
		endLiveGestureForHistory() {}, opPath: (op: Any) => op.path, selection: { size: 0, prune() {} },
	});
	o.lineSignatureMeasure = { key: {}, read: () => ({ sig: o.readLineSignature(view), zoom: o.pinchScaleNow }), write: (r: Any) => o.lineSignatureMeasured(r.sig, r.zoom) };
	o.lineWindowMeasure = { key: {}, read: () => null, write: () => o.lineWindowMeasured() };

	const measure = (): void => {
		const run = asked.splice(0), got = run.map((r) => r.read?.(view));
		run.forEach((r, i) => r.write?.(got[i], view));
	};
	const update = (flags: object): void => o.updateLineAnchors({ docChanged: false, viewportChanged: false, heightChanged: false, geometryChanged: false, transactions: [], state: view.state, startState: view.state, ...flags });
	const readDrawn = (): void => {
		for (let n = doc.lineAt(view.viewport.from).number, to = doc.lineAt(view.viewport.to).number; n <= to; n++) read[n - 1] = true;
		tops = null;
		measure();
		update({ heightChanged: true, geometryChanged: true });
		measure();
	};
	const show = (a: number): void => {
		now += 16;
		const from = Math.max(1, Math.min(a, doc.lines - SHOWN + 1));
		view.viewport = { from: doc.line(from).from, to: doc.line(Math.min(from + SHOWN - 1, doc.lines)).to };
		update({ viewportChanged: true });
		readDrawn();
	};
	const wait = (ms: number): void => {
		for (const end = now + ms; ;) {
			const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
			if (!due) { now = end; return; }
			timers.splice(timers.indexOf(due), 1);
			now = Math.max(now, due.at);
			due.run();
			measure();
		}
	};
	const shown = (id: string): number => (o.noteStrokes(path) as InkStroke[]).find((s) => s.id === id)!.bbox.y;
	o.handleResize();
	o.loadInk(path);
	o.requestLineSignature();
	readDrawn();
	await inlineInk.ensureLoaded(path);
	for (let i = 0; i < 10; i++) await Promise.resolve();
	measure();
	return {
		path, o, saves, shown, wait, show,
		words: (n = doc.lines): number => topOf(n),
		toEnd: (): void => { show(doc.lines); wait(1000); },
		walk: (): void => { for (let a = 1; a <= doc.lines; a += 30) { show(a); wait(130); } wait(1000); },
		zoom: (k: number): void => {
			zoomed.k = view.scaleX = view.scaleY = o.pinchScaleNow = k;
			read.fill(false);
			readDrawn();
			wait(1000);
		},
		land: (k: number, a = 1, b = doc.lines, wraps: Record<number, number> = {}, row = 1): void => {
			now += 16;
			const was = [view.viewport.from, view.viewport.to].map((p) => doc.lineAt(p).number), other = a !== was[0] || b !== was[1];
			if (Math.abs(k - zoomed.k) * ROW > 0.3) for (let n = 1; n <= doc.lines; n++) read[n - 1] = n >= was[0]! && n <= was[1]! && !note.marked?.includes(n);
			for (const [n, r] of Object.entries(wraps)) rows[Number(n) - 1] = r;
			zoomed.k = view.scaleX = view.scaleY = o.pinchScaleNow = k; zoomed.row = row;
			view.viewport = { from: doc.line(a).from, to: doc.line(b).to };
			tops = null;
			measure();
			update({ viewportChanged: other, heightChanged: true, geometryChanged: true });
			measure();
			if (other) readDrawn();
		},
		drawsMore: (a: number, b: number, late = 0): void => {
			view.viewport = { from: doc.line(a).from, to: doc.line(b).to };
			update({ viewportChanged: true });
			for (let n = a; n <= b; n++) read[n - 1] = n !== late;
			tops = null;
			measure();
		},
		back: (): void => readDrawn(),
		type: (n: number): void => {
			const startState = view.state, changes = ChangeSet.of({ from: doc.line(n).to, insert: "\n\n\n" }, doc.length), top = doc.lineAt(view.viewport.from).number;
			doc = changes.apply(doc);
			rows.splice(n, 0, 1, 1, 1);
			read.splice(n, 0, false, false, false);
			tops = null;
			view.state = { ...startState, doc };
			view.viewport = { from: doc.line(top).from, to: doc.length };
			update({ docChanged: true, geometryChanged: true, transactions: [{}], changes, startState });
			readDrawn();
			wait(1000);
		},
		replace: (n: number, text: string, high: number): void => {
			const startState = view.state, line = doc.line(n), changes = ChangeSet.of({ from: line.from, to: line.to, insert: text }, doc.length), [a, b] = [view.viewport.from, view.viewport.to].map((p) => doc.lineAt(p).number);
			expect(n < a! || n > b!, "premise: the line is not drawn").toBe(true);
			doc = changes.apply(doc);
			rows[n - 1] = high;
			read[n - 1] = false;
			tops = null;
			view.state = { ...startState, doc };
			view.viewport = { from: doc.line(a!).from, to: doc.line(b!).to };
			update({ docChanged: true, geometryChanged: true, transactions: [{}], changes, startState });
			readDrawn();
			wait(1000);
		},
		column: (w: number, n: number, high: number): void => {
			view.contentDOM.clientWidth = w;
			rows[n - 1] = high;
			read.fill(false);
			if (zoomed.k !== 1) o.zoomedText = { width: w, fontPx: font };
			o.requestLineSignature();
			readDrawn();
			wait(1000);
		},
		write: (...strokes: InkStroke[]): Any => { o.anchorNewInk(path, strokes); inlineInk.applyAdd(path, strokes); return { type: "add", path, strokes }; },
		undo: (op: Any): void => { o.applyInkOp(invertInkOp(op)); expect(inlineInk.strokes(path).some((s) => s.id === op.strokes[0].id), "premise: Undo takes it out").toBe(false); },
		redo: (op: Any): void => { o.applyInkOp(op); expect(inlineInk.strokes(path).some((s) => s.id === op.strokes[0].id), "premise: Redo puts it back").toBe(true); },
		lasso: (strokeIds: string[], dx: number, dy: number): Any => {
			inlineInk.moveStrokes(path, strokeIds, dx, dy);
			o.retakeLineAnchors(path, strokeIds, undefined, (s: InkStroke) => s.bbox.y - dy);
			inlineInk.save(path);
			return { type: "move", path, strokeIds, dx, dy };
		},
		resize: (id: string, below: number): Any => {
			const at = inlineInk.strokes(path).find((s) => s.id === id)!.bbox, dy = (s: InkStroke): number => o.lineAnchorDy(s);
			const edits = transformEdits(inlineInk.strokes(path), [id], { pivot: { x: at.x, y: shown(id) + below }, scale: 2, angle: 0 }, dy);
			inlineInk.rewriteStrokes(path, edits.strokeIds.map((q, i) => ({ id: q, shape: edits.after[i]! })));
			o.retakeLineAnchors(path, edits.strokeIds, undefined, (_: InkStroke, i: number) => edits.before[i]!.bbox.y);
			inlineInk.save(path);
			return { type: "transform", path, ...edits };
		},
		history: (op: Any, way: 1 | -1): void => { expect(o.applyInkOp(way < 0 ? invertInkOp(op) : op), "premise: the step is applied").not.toBe(false); },
		save: (): PageData => { inlineInk.save(path); return saves.at(-1)!; },
		note: (): Note => ({ doc, rows: rows.slice() }),
		tieOf: (id: string) => inlineInk.strokes(path).find((s) => s.id === id)!.lineAnchor,
		lineOf: (id: string): number => inlineInk.strokes(path).find((s) => s.id === id)!.lineAnchor?.line ?? 0,
	};
}
type Opened = Awaited<ReturnType<typeof open>>;

const WAYS = {
	"opened at its end": (r: Opened) => r.toEnd(),
	"read from the top, then zoomed at its end": (r: Opened) => { r.walk(); r.zoom(1.5); },
	"read from the top": (r: Opened) => r.walk(),
};
type Way = keyof typeof WAYS;
const GUESSED: Way[] = ["opened at its end", "read from the top, then zoomed at its end"];
const SHORT: Record<Way, number> = { "opened at its end": 30 * 2 * ROW, "read from the top, then zoomed at its end": 37 * 2 * ROW, "read from the top": 0 };

const untied = (...at: number[]): string => fileOf(at.map((y, i) => stroke(`old${i + 1}`, 400, END + y)));
async function tied(at: number[], width = WIDE, with_: string = fileOf([])): Promise<string> {
	const r = await open(with_, NOTE, width);
	r.walk();
	for (const [i, y] of at.entries()) r.write(stroke(`tied${i + 1}`, 400, END + y));
	expect(at.map((_, i) => r.lineOf(`tied${i + 1}`)), "premise: the old ink has the last line").toEqual(at.map(() => LINES));
	return serializePage(r.saves.at(-1)!);
}

const px = (d: number): number => Math.round(d * 10) / 10 + 0;
async function openedAnew(r: Opened, news: string[], by: string[]): Promise<Record<string, number[]>> {
	const was = Object.fromEntries(by.map((q) => [q, news.map((n) => r.shown(n) - (q === "the last line" ? r.words() : r.shown(q)))]));
	const again = await open(serializePage(r.saves.at(-1)!), r.note());
	again.walk();
	return Object.fromEntries(by.map((q) => [q, news.map((n, i) => px(again.shown(n) - (q === "the last line" ? again.words() : again.shown(q)) - was[q]![i]!))]));
}
async function at(file: string, way: Way): Promise<Opened> {
	const r = await open(file);
	WAYS[way](r);
	const short = END - ROW - r.words();
	expect(short, "premise: the text above is guessed").toBe(SHORT[way]);
	return r;
}

describe("a stroke written under the text's end, the note opened anew", () => {
	describe.each(GUESSED)("the note %s: the lines above are guessed", (way) => {
		it("beside old ink without a line: it stays beside that ink", async () => {
			const r = await at(untied(60, 120, 180), way);
			r.write(stroke("new", 460, r.shown("old2")));
			expect(await openedAnew(r, ["new"], ["old2", "the last line"])).toMatchObject({ old2: [0] });
		});

		it("beside old ink that has its line in a column of another width: it stays beside that ink", async () => {
			const r = await at(await tied([60, 120, 180], NARROW), way);
			r.write(stroke("new", 460, r.shown("tied2")));
			expect(await openedAnew(r, ["new"], ["tied2", "the last line"])).toMatchObject({ tied2: [0] });
		});

		it("beside old ink that has the last line: it stays by that ink and by the words", async () => {
			const r = await at(await tied([60, 120, 180]), way);
			r.write(stroke("new", 460, r.shown("tied2")));
			expect(await openedAnew(r, ["new"], ["tied2", "the last line"])).toEqual({ tied2: [0], "the last line": [0] });
		});

		it("with no other ink: it stays by the words", async () => {
			const r = await at(fileOf([]), way);
			r.write(stroke("new", 460, r.words() + ROW + 60));
			expect(r.tieOf("new"), "it has the last line with the top the editor has").toMatchObject({ line: LINES, top: r.words(), width: WIDE, fontPx: REF });
			expect(await openedAnew(r, ["new"], ["the last line"])).toEqual({ "the last line": [0] });
		});

		it("close under the words, old ink without a line far below: it stays by the words", async () => {
			const r = await at(untied(600), way);
			r.write(stroke("new", 460, r.words() + ROW + 20));
			expect(await openedAnew(r, ["new"], ["the last line", "old1"])).toMatchObject({ "the last line": [0] });
		});

		it("five strokes one after the other beside old ink without a line: all stay beside it", async () => {
			const r = await at(untied(60, 120, 180), way), news = [1, 2, 3, 4, 5].map((i) => `new${i}`);
			for (const [i, n] of news.entries()) r.write(stroke(n, 460 + i * 30, r.shown("old2") + i * 12));
			expect(await openedAnew(r, news, ["old2"])).toEqual({ old2: [0, 0, 0, 0, 0] });
		});

		it("a second stroke beside it once the whole text was read: both stay beside the old ink", async () => {
			const r = await at(untied(60, 120, 180), way);
			r.write(stroke("new", 460, r.shown("old2")));
			r.walk();
			expect(r.words(), "premise: the text is read").toBe(END - ROW);
			expect.soft(px(r.shown("new") - r.shown("old2")), "how far the first went from the old ink while the text was read").toBe(0);
			r.write(stroke("second", 520, r.shown("new")));
			expect(await openedAnew(r, ["new", "second"], ["old2", "new"])).toEqual({ old2: [0, 0], new: [0, 0] });
		});

		it("Undo and Redo of it, at once and with the text read between: it stays beside the old ink", async () => {
			const r = await at(untied(60, 120, 180), way), y = r.shown("old2"), step = r.write(stroke("new", 460, y));
			r.undo(step);
			r.redo(step);
			expect.soft(px(r.shown("new") - y), "Undo and Redo at once").toBe(0);
			r.undo(step);
			r.walk();
			r.redo(step);
			expect.soft(px(r.shown("new") - y), "Undo, the text read, Redo").toBe(0);
			expect(r.saves.at(-1)!.strokes.map((s) => s.id), "in the saved page once").toEqual(["old1", "old2", "old3", "new"]);
			expect(px((await openedAnew(r, ["new"], ["old2"])).old2![0]! + r.shown("new") - y), "opened anew").toBe(0);
		});

		it("a drawing pasted beside old ink without a line: whole, and it stays beside that ink", async () => {
			const r = await at(untied(60, 120, 180), way), y = r.shown("old2");
			r.write(stroke("p1", 460, y - 40), stroke("p2", 470, y), stroke("p3", 480, y + 40));
			expect(await openedAnew(r, ["p1", "p2", "p3"], ["old2"])).toEqual({ old2: [0, 0, 0] });
		});

		it("both kinds of old ink there: it stays by the one it is written beside", async () => {
			const file = await tied([SHORT[way] + 40], WIDE, untied(100));
			for (const beside of ["tied1", "old1"]) {
				const r = await at(file, way);
				r.write(stroke("new", 460, r.shown(beside)));
				expect.soft((await openedAnew(r, ["new"], ["tied1", "old1", "the last line"]))[beside], `beside ${beside}`).toEqual([0]);
			}
		});

		it("text typed above after it: it stays beside old ink without a line, there and opened anew", async () => {
			const r = await at(untied(60, 120, 180), way);
			r.write(stroke("new", 460, r.shown("old2")));
			const was = [r.shown("new"), r.shown("old2"), r.words()];
			r.type(LINES - 10);
			const went = [r.shown("new"), r.shown("old2"), r.words()].map((y, i) => px(y - was[i]!));
			r.write(stroke("last", 700, r.shown("old2") + 30));
			expect.soft(went.slice(0, 2), "how far typing moved the new stroke and the old ink").toEqual([0, 0]);
			expect(await openedAnew(r, ["new"], ["old2", "the last line"])).toMatchObject({ old2: [0] });
		});
	});

	it("a drawing pasted half on the words, half under the text's end, by old ink without a line: whole, and it stays by the words", async () => {
		const r = await at(untied(-SHORT["opened at its end"] + 30), "opened at its end"), y = r.words() + ROW, news = ["p1", "p2", "p3", "p4"];
		expect([r.lineOf("old1"), px(r.shown("old1") - y)], "premise: the old ink has no line and is seen 30 px under the end").toEqual([0, 30]);
		r.write(stroke("p1", 460, y - 44), stroke("p2", 450, y - 20), stroke("p3", 440, y + 4), stroke("p4", 424, y + 28));
		expect(news.map((n) => r.lineOf(n) > 0), "each has a line").toEqual([true, true, true, true]);
		expect(await openedAnew(r, news, ["the last line"])).toEqual({ "the last line": [0, 0, 0, 0] });
	});

	describe.each(GUESSED)("the note %s, ink without a line let go by the lasso", (way) => {
		const WORD = LINES - 6;
		async function stays(r: Opened, ids: string[], by: (o: Opened) => number, name: string, wants?: number[]): Promise<void> {
			const was = wants ?? ids.map((n) => r.shown(n) - by(r)), off = (o: Opened): number[] => ids.map((n, i) => px(o.shown(n) - by(o) - was[i]!)), out = [off(r)];
			r.wait(600);
			out.push(off(r));
			const lifted = serializePage(r.saves.at(-1)!);
			r.walk();
			out.push(off(r));
			for (const file of [lifted, serializePage(r.save())]) {
				const again = await open(file, r.note());
				again.walk();
				out.push(off(again));
			}
			expect.soft(out, name).toEqual(out.map(() => ids.map(() => 0)));
		}
		const word = (o: Opened): number => o.words(WORD), page = (): number => 0;
		const beside = async (): Promise<Opened> => {
			const r = await at(untied(60, 120, 180), way);
			r.write(stroke("new", 460, r.shown("old2")));
			return r;
		};

		it.each(["new", "old2"])("%s, onto a word: it stays on it; Undo puts it back to the px with no line, Redo on the word", async (id) => {
			const r = await beside(), y = r.shown(id), step = r.lasso([id], 0, word(r) + 4 - y);
			await stays(r, [id], word, `${id} onto a word`, [4]);
			r.history(step, -1);
			expect.soft([px(r.shown(id) - y), r.lineOf(id)], "Undo, the text read between").toEqual([0, 0]);
			r.history(step, 1);
			expect.soft(px(r.shown(id) - word(r)), "Redo, the text read between").toBe(4);

			const q = await beside(), again = q.lasso([id], 0, word(q) + 4 - y);
			q.history(again, -1);
			expect.soft([px(q.shown(id) - y), q.lineOf(id)], "Undo at once").toEqual([0, 0]);
			q.history(again, 1);
			await stays(q, [id], word, `${id} onto a word, Undo and Redo at once`, [4]);
			q.history(again, -1);
			await stays(q, [id], page, `${id} onto a word, the text read, Undo`, [y]);
		});

		it.each([
			["the new stroke, a little", ["new"], 30, 20], ["the new stroke, sideways", ["new"], 200, 0],
			["one of the old strokes, a little", ["old1"], 30, 20], ["one of the old strokes, up to 150 px under the words", ["old2"], 0, 30 - SHORT[way]], ["the whole old drawing, a little", ["old1", "old2", "old3"], 30, 20],
			["the whole old drawing, sideways", ["old1", "old2", "old3"], 200, 0], ["old and new together, a little", ["old1", "old2", "old3", "new"], 30, 20],
		] as const)("%s, let go under the text's end: it stays at its page place, and by Undo and Redo", async (name, taken, dx, dy) => {
			const ids: string[] = [...taken], r = await beside(), was = ids.map((n) => r.shown(n)), step = r.lasso(ids, dx, dy);
			expect(Math.min(...ids.map((n) => r.shown(n))), "premise: under the end").toBeGreaterThanOrEqual(r.words() + ROW);
			expect.soft(ids.map((n) => r.lineOf(n)), "their lines at the lift").toEqual(ids.map(() => 0));
			await stays(r, ids, page, name, was.map((y) => y + dy));
			r.history(step, -1);
			await stays(r, ids, page, `${name}, Undo`, was);
			r.history(step, 1);
			await stays(r, ids, page, `${name}, Redo`, was.map((y) => y + dy));
		});

		it.each([["new", 8], ["new", 60], ["new", 150], ["old2", 8], ["new", -4]] as const)("%s, let go %i px under the last words' lower edge, no other ink near: it stays by the words", async (id, under) => {
			const r = await beside(), y = r.shown(id), step = r.lasso([id], 0, r.words() + ROW + under - y), last = (o: Opened): number => o.words();
			await stays(r, [id], last, `${id}, ${under} px under the last words`, [ROW + under]);
			r.history(step, -1);
			expect.soft([px(r.shown(id) - y), r.lineOf(id)], "Undo, the text read between").toEqual([0, 0]);
			r.history(step, 1);
			expect.soft(px(r.shown(id) - r.words()), "Redo").toBe(ROW + under);
		});

		it("resized: under the text's end it stays at its page place, up onto a word it stays on that; Undo and Redo of both", async () => {
			const r = await beside(), y = r.shown("new"), flat = r.resize("new", 0);
			await stays(r, ["new"], page, "resized under the end");
			r.history(flat, -1);
			expect.soft([px(r.shown("new") - y), r.lineOf("new")], "Undo of the resize under the end").toEqual([0, 0]);

			const q = await beside(), up = q.resize("new", y - word(q) - 4), top = px(q.shown("new") - word(q));
			expect(Math.abs(top - 4), "premise: on the word").toBeLessThan(6);
			await stays(q, ["new"], word, "resized onto a word");
			q.history(up, -1);
			expect.soft([px(q.shown("new") - y), q.lineOf("new")], "Undo of the resize onto a word, the text read between").toEqual([0, 0]);
			q.history(up, 1);
			expect.soft(px(q.shown("new") - word(q)), "Redo of it").toBe(top);
		});

		it("ink with a line and ink without one together, onto a word: none parts from the other; Undo puts both back to the px", async () => {
			const file = await tied([SHORT[way] + 40], WIDE, untied(100, 160)), ids = ["tied1", "old1"], r = await at(file, way), was = ids.map((n) => r.shown(n)), dy = word(r) + 4 - was[0]!;
			const step = r.lasso(ids, 30, dy);
			await stays(r, ids, word, "both, onto a word");
			r.history(step, -1);
			const q = await at(file, way), never = await at(file, way);
			q.history(q.lasso(ids, 30, dy), -1);
			expect.soft(ids.map((n, i) => px(q.shown(n) - was[i]!)), "Undo at once").toEqual([0, 0]);
			q.walk();
			never.walk();
			expect.soft(ids.map((n) => px(q.shown(n) - never.shown(n))), "Undo at once, the text read: against ink the lasso never took").toEqual([0, 0]);
			expect.soft(ids.map((n) => px(r.shown(n) - never.shown(n))), "the text read, Undo: against ink the lasso never took").toEqual([0, 0]);
		});

		it("ink with a line and ink without one together, under the text's end: the one goes with the words, the other stays at its page place", async () => {
			const r = await at(await tied([SHORT[way] + 40], WIDE, untied(100, 160)), way), ids = ["tied1", "old1"], step = r.lasso(ids, 30, 40);
			await stays(r, [ids[0]!], (o) => o.words(), "both, under the end, the one with a line");
			expect.soft(px(r.shown("old1") - END - 140), "the one without a line").toBe(0);
			r.history(step, -1);
			expect.soft([px(r.shown("tied1") - r.words() - ROW - SHORT[way] - 40), px(r.shown("old1") - END - 100)], "the text read, Undo").toEqual([0, 0]);
		});

		it("the note's column takes the width a line would have given it, from the stroke's own save on", async () => {
			const asked = (r: Opened): number | null => inlineInk.columnRefPx(r.path);
			for (const [name, file, want] of [["no width yet", untied(60, 120, 180), WIDE], ["old ink with a line of another width", await tied([60, 120, 180], NARROW), NARROW]] as const) {
				const r = await at(file, way);
				r.write(stroke("new", 460, r.shown(name === "no width yet" ? "old2" : "tied2")));
				expect.soft([asked(r), r.save().columnRefPx, asked(await open(serializePage(r.saves.at(-1)!), NOTE, NARROW))], name).toEqual([want, want, want]);
			}
		});
	});

	it.each(["opened at its end", "read from the top"] as const)("the note %s, old ink let go 8 px under the last words, other ink without a line nearer to it than they are: it stays at its page place", async (way) => {
		const r = await at(untied(-SHORT[way] + 8, 120), way), y = r.shown("old1"), was = r.shown("old2"), step = r.lasso(["old2"], 24, y - was);
		expect(px(y - r.words() - ROW), "premise: 8 px under the words").toBe(8);
		expect.soft([r.lineOf("old1"), r.lineOf("old2")], "their lines at the lift").toEqual([0, 0]);
		r.walk();
		const again = await open(serializePage(r.save()));
		again.walk();
		expect.soft([r.shown("old2"), r.shown("old1"), again.shown("old2"), again.shown("old1")].map((v) => px(v - y)), "the text read, and opened anew").toEqual([0, 0, 0, 0]);
		r.history(step, -1);
		expect(px(r.shown("old2") - was), "Undo").toBe(0);
	});

	it("ink without a line and ink with a line of another width together, onto a word: none parts from the other", async () => {
		const r = await at(await tied([60], NARROW, untied(120)), "opened at its end"), ids = ["tied1", "old1"], was = ids.map((n) => r.shown(n)), step = r.lasso(ids, 30, r.words(LINES - 6) + 4 - was[0]!);
		const lay = ids.map((n) => r.shown(n)), went = (o: Opened): number[] => ids.map((n, i) => px(o.shown(n) - lay[i]!));
		r.walk();
		const again = await open(serializePage(r.save()));
		again.walk();
		expect.soft([went(r), went(again)], "the text read, and opened anew: both at their page place").toEqual([[0, 0], [0, 0]]);
		r.history(step, -1);
		expect(ids.map((n, i) => px(r.shown(n) - was[i]!)), "Undo").toEqual([0, 0]);
	});

	it("old ink without a line that is seen on a word, moved a little: it stays on that word; Undo puts it back, and it is at its page place", async () => {
		const at0 = -SHORT["opened at its end"] - 9 * ROW + 4, word = (o: Opened): number => o.words(LINES - 6);
		for (const [dx, dy] of [[30, 6], [30, 0]] as const) for (const read of [false, true]) {
			const r = await at(untied(at0), "opened at its end"), y = r.shown("old1");
			expect(px(y - word(r)), "premise: seen on the word").toBe(4);
			const step = r.lasso(["old1"], dx, dy);
			if (read) r.walk();
			expect.soft(px(r.shown("old1") - word(r)), "on the word").toBe(4 + dy);
			r.history(step, -1);
			expect.soft([px(r.shown("old1") - y), r.lineOf("old1")], `${dx} ${dy}, Undo, the text ${read ? "read between" : "not read"}`).toEqual([0, 0]);
			r.walk();
			expect.soft(px(r.shown("old1") - y), "the text read").toBe(0);
		}
	});

	it("the text at another size than the note's: the column's width is the one a line would have given it", async () => {
		const page = parsePage(untied(), "x").data;
		page.fontRefPx = 20;
		page.strokes = [stroke("old1", 400, END / (REF / 20) + 120)];
		const r = await open(serializePage(page));
		r.toEnd();
		r.write(stroke("new", 460, r.shown("old1")));
		expect([inlineInk.columnRefPx(r.path), r.save().columnRefPx]).toEqual([Math.round((WIDE * 20) / REF), Math.round((WIDE * 20) / REF)]);
	});

	it("the text's width changed under a zoom: the column takes the width the text has at 100 percent", async () => {
		const r = await at(untied(60, 120, 180), "opened at its end");
		r.o.zoomedText = { width: 1201, fontPx: REF };
		r.write(stroke("new", 460, r.shown("old2")));
		expect([inlineInk.columnRefPx(r.path), r.save().columnRefPx]).toEqual([1201, 1201]);
	});

	it("old ink the lasso does not take keeps every byte in the file", async () => {
		const file = untied(60, 120, 180), was = parsePage(file, "x").data.strokes.map((s) => JSON.stringify(s)), r = await at(file, "opened at its end");
		const olds = (): string[] => r.save().strokes.filter((s) => s.id.startsWith("old")).map((s) => JSON.stringify(s));
		r.write(stroke("new", 460, r.shown("old2")));
		expect.soft(olds(), "a stroke beside it").toEqual(was);
		const step = r.lasso(["new"], 0, r.words() - r.shown("new"));
		r.walk();
		expect.soft(olds(), "that stroke on a word, the text read").toEqual(was);
		r.history(step, -1);
		expect(olds(), "Undo").toEqual(was);
	});

	describe.each([
		["headings", withMarks(60, { 1: 2.1, 8: 1.7, 15: 1.7, 22: 1.7, 29: 1.7, 36: 1.7, 43: 1.7 }), 45],
		["a short note, all of it drawn at every zoom", withMarks(12, { 1: 2.1, 6: 1.7 }), 1],
		["a picture in a line", withMarks(60, { 20: 13.5 }), 45],
	] as const)("Obsidian's guess over a line it had drawn, %s", (_, note, from) => {
		const last = note.doc.lines, end = endOf(note), loose = fileOf([stroke("old1", 400, end + 60)]);
		const guessed = (r: Opened): number => px(end - note.rows.at(-1)! * ROW - r.words());
		const beside = async (r: Opened): Promise<void> => {
			r.write(stroke("new", 460, r.shown("old1") + 20));
			expect.soft(r.lineOf("new"), "its line").toBe(0);
			expect(await openedAnew(r, ["new"], ["old1"])).toEqual({ old1: [0] });
		};

		it.each([["at once", 0], ["after a pause", 2000]] as const)("zoomed to 55, then to 245 percent with the text above the pane, written %s: it stays beside the ink without a line", async (_, ms) => {
			const r = await open(loose, note);
			r.wait(ms);
			r.land(0.55);
			r.wait(ms);
			r.land(2.45, from);
			r.wait(ms);
			expect(guessed(r), "premise: the text is guessed too low").toBeGreaterThan(30);
			await beside(r);
		});

		it("then back at 100 percent, the text still above the pane: it stays beside the ink without a line", async () => {
			const r = await open(loose, note);
			r.land(0.55);
			r.land(2.45, from);
			r.wait(2000);
			r.land(1, from);
			r.wait(2000);
			expect(guessed(r), "premise: the text is guessed too low").toBeGreaterThan(30);
			await beside(r);
		});

		it("never zoomed, or by less than the text's rows show: it has the last line, as before", async () => {
			for (const k of [1, 1.004]) {
				const r = await open(loose, note);
				r.walk();
				r.land(k, from);
				r.wait(2000);
				expect(guessed(r), "premise: the text is read").toBe(0);
				r.write(stroke("new", 460, r.shown("old1") + 20));
				expect.soft(r.tieOf("new"), `at ${k}`).toMatchObject({ line: last });
				expect(await openedAnew(r, ["new"], ["old1", "the last line"])).toEqual({ old1: [0], "the last line": [0] });
			}
		});

		it("zoomed to 55, then to 245 percent, and scrolled up once: it has the last line, as before", async () => {
			const r = await open(loose, note);
			r.land(0.55);
			r.land(2.45, from, last, { 3: 2 });
			r.wait(2000);
			if (from > 1) r.walk(); else r.back();
			r.wait(2000);
			expect(guessed(r), "premise: the text is read, a row longer").toBe(-ROW);
			r.write(stroke("new", 460, r.shown("old1") + 20));
			if (from > 1) expect(r.lineOf("new")).toBe(last);
			else expect.soft(px(r.shown("new") - r.shown("old1")), "a line drawn all the time that wraps anew stays a guess: beside the ink all the same").toBe(20);
		});
	});

	it("a short note with no marks, all of it drawn, zoomed to 55, then to 245 percent: it has the last line, as before", async () => {
		const note = { ...withMarks(12, { 4: 3 }), marked: [] }, r = await open(fileOf([stroke("old1", 400, endOf(note) + 60)]), note);
		for (const k of [0.55, 2.45]) {
			r.land(k);
			r.wait(2000);
		}
		r.write(stroke("new", 460, r.shown("old1") + 20));
		expect(r.lineOf("new")).toBe(12);
		expect(await openedAnew(r, ["new"], ["old1", "the last line"])).toEqual({ old1: [0], "the last line": [0] });
	});

	it("lines one row high, zoomed with the text above the pane, beside old ink without a line: the last line once the whole text was read, none where it never was", async () => {
		const note = withMarks(120, {}), loose = fileOf([stroke("old1", 400, endOf(note) + 60)]);
		for (const read of [true, false]) {
			const r = await open(loose, note);
			if (read) r.walk(); else r.toEnd();
			for (const k of [2.45, 1]) {
				r.land(k, 105);
				r.wait(2000);
				expect(r.words(), "premise: the last line stands where it is").toBe(endOf(note) - ROW);
				const id = `new at ${k}`;
				r.write(stroke(id, 460, r.shown("old1") + 20));
				expect.soft(r.lineOf(id), `the whole text read: ${read}, at ${k}`).toBe(read ? 120 : 0);
			}
		}
		const r = await open(loose, note);
		r.walk();
		r.land(0.6, 1, 120, {}, 1.0005);
		r.wait(2000);
		r.land(1.4, 105);
		r.wait(2000);
		r.write(stroke("new", 460, r.shown("old1") + 20));
		expect(r.lineOf("new"), "read at 60 percent, written at 140").toBe(120);
		const s = await open(loose, note);
		s.walk();
		s.land(1.4, 105, 120, { 50: 1.009 });
		s.wait(2000);
		s.write(stroke("new", 460, s.shown("old1") + 20));
		expect(s.lineOf("new"), "a line nearly as high as before").toBe(120);
		expect(await openedAnew(s, ["new"], ["the last line", "old1"])).toEqual({ "the last line": [0], old1: [0.2] });
	});

	describe("a row of text a rounding higher than it was read", () => {
		const note = withMarks(150, {}), loose = fileOf([stroke("old1", 400, endOf(note) + 60)]);

		it("the whole text read at 50 percent, the last lines drawn once more as the zoom to 140 ends, and the pen writes at once: it has the last line", async () => {
			const r = await open(loose, note);
			r.land(0.5, 1, 150);
			r.wait(2000);
			r.land(1.4, 63, 114, {}, 1.0005);
			r.drawsMore(139, 150);
			r.write(stroke("new", 460, r.shown("old1") + 20));
			expect(r.lineOf("new")).toBe(150);
		});

		it.each([["a heading the editor guesses", 1.7], ["a picture that is not there yet", 13.5]] as const)("the same, %s among those last lines: no line, it stays beside the ink without a line", async (_, rows) => {
			const with_ = withMarks(150, { 145: rows }), r = await open(fileOf([stroke("old1", 400, endOf(with_) + 60)]), with_);
			r.land(0.5, 1, 150);
			r.wait(2000);
			r.land(1.4, 63, 114, {}, 1.0005);
			r.drawsMore(139, 150, 145);
			r.write(stroke("new", 460, r.shown("old1") + 20));
			expect(r.lineOf("new")).toBe(0);
			expect(await openedAnew(r, ["new"], ["old1"])).toEqual({ old1: [0] });
		});

		it("a line a little higher at each of ten zooms, 0.9 percent in all: it has the last line; 1.8 percent off what was read after one more: none", async () => {
			for (const [zooms, line] of [[10, 150], [11, 0]] as const) {
				const r = await open(loose, note);
				r.land(0.5, 1, 150);
				r.wait(2000);
				for (let i = 1; i <= zooms; i++) {
					r.land(i % 2 ? 1.4 : 0.5, 63, 114, { 145: i > 10 ? 1.018 : 1 + 0.0009 * i });
					r.drawsMore(139, 150);
				}
				r.write(stroke("new", 460, r.shown("old1") + 20));
				expect.soft(r.lineOf("new"), `after ${zooms} zooms`).toBe(line);
			}
		});

		it("zoomed to 60, to 140 and to 60 percent again: it has the last line", async () => {
			const r = await open(loose, note);
			r.land(0.6, 1, 150, {}, 1.0005);
			r.wait(2000);
			r.land(1.4, 135);
			r.wait(2000);
			r.land(0.6, 135, 150, {}, 1.0009);
			r.wait(2000);
			r.write(stroke("new", 460, r.shown("old1") + 20));
			expect(r.lineOf("new")).toBe(150);
		});
	});

	describe("the note read from the top, at 100 percent", () => {
		it.each([["old ink without a line", untied(60, 120, 180), "old2"], ["no other ink", fileOf([]), ""]] as const)("beside %s: it has the last line and stands where it was written", async (_, file, beside) => {
			const r = await at(file, "read from the top");
			r.write(stroke("new", 460, END + 120));
			expect(r.lineOf("new")).toBe(LINES);
			expect(await openedAnew(r, ["new"], ["the last line", ...(beside ? [beside] : [])])).toEqual({ "the last line": [0], ...(beside ? { [beside]: [0] } : {}) });
		});

		it("beside old ink that has the last line: it has it too and stands where it was written", async () => {
			const r = await at(await tied([60, 120, 180]), "read from the top");
			r.write(stroke("new", 460, r.shown("tied2")));
			expect(r.lineOf("new")).toBe(LINES);
			expect(await openedAnew(r, ["new"], ["tied2", "the last line"])).toEqual({ tied2: [0], "the last line": [0] });
		});
	});
});

describe("50 old strokes without a line under the text's end, zoomed to 60 percent and back, a new stroke 2.4 seconds after the lift", () => {
	const TALL = 18, UNSEEN = [60, 75, 90, 105], OLD = Array.from({ length: 50 }, (_, i) => `old${i + 1}`);
	const rowsFor = (rows: number): Record<number, number> => Object.fromEntries(UNSEEN.map((n) => [n, rows]));
	const pictures = withMarks(150, { 10: TALL, 20: TALL, 30: TALL, ...rowsFor(TALL) }), WRITTEN = endOf(pictures) - UNSEEN.length * (TALL - 1) * ROW;
	const said = (r: Opened, was: number[]): object => ({
		lines: OLD.filter((id) => r.lineOf(id) > 0).length,
		inFile: r.saves.at(-1)?.strokes.filter((s) => s.id.startsWith("old") && s.lineAnchor).length ?? 0,
		px: [...new Set(OLD.map((id, i) => px(r.shown(id) - was[i]!)))],
	});
	const NONE = { lines: 0, inFile: 0, px: [0] };
	async function zoomedOver(under: number, after: number, pen: boolean, through = false, rest = 0): Promise<object> {
		const r = await open(fileOf(OLD.map((id, i) => stroke(id, 300 + (i % 10) * 20, WRITTEN + 60 + i * 10))), pictures);
		r.toEnd();
		const was = OLD.map((id) => r.shown(id));
		expect(said(r, was), "premise: none has a line before the zoom").toEqual(NONE);
		r.o.pinchRefScale = 1;
		r.land(0.6, under ? 41 : 111, 150, under ? rowsFor(under) : {});
		r.wait(1150);
		r.o.pinchRefScale = null;
		r.land(1, 111, 150);
		if (pen) r.o.router = { isStroking: true };
		r.wait(130);
		if (after) {
			r.land(1, 41, 150, rowsFor(after));
			r.land(1, 111, 150);
		}
		if (pen) {
			r.wait(400);
			r.o.router = null;
			r.write(stroke("first", 460, r.shown("old1") + 5));
		}
		r.wait(2270);
		r.write(stroke("new", 460, r.shown("old1") + 20));
		r.wait(1000);
		r.wait(rest);
		if (through) {
			r.walk();
			r.wait(2000);
			r.save();
		}
		return said(r, was);
	}

	it.each([["the pictures never drawn", 0, 0], ["the pictures read under the fingers", TALL, 0]] as const)("%s: none gets a line, none moves", async (_, under, after) => {
		expect(await zoomedOver(under, after, false)).toEqual(NONE);
	});

	it("the pictures read under the fingers, then the note gone through at 100 percent: each gets the line it lies on, none moves", async () => {
		expect(await zoomedOver(TALL, 0, false, true)).toEqual({ lines: 50, inFile: 50, px: [0] });
	});

	it.each([
		["the pictures read a row high under the fingers, whole 0.13 s after the lift", 1, false], ["the pictures drawn first 0.13 s after the lift", 0, false], ["the first of these with a pen down from the lift on for half a second", 1, true],
	] as const)("%s: none moves, with a line or without; the note gone through at 100 percent, each has the line it lies on, in the file too", async (_, under, pen) => {
		const RIGHT = { lines: 50, inFile: 50, px: [0] };
		for (const rest of [0, 6000]) {
			expect([NONE, RIGHT], `more than 3 seconds after the landing, and ${rest} ms more`).toContainEqual(await zoomedOver(under, TALL, pen, false, rest));
			expect(await zoomedOver(under, TALL, pen, true, rest), `gone through after these ${rest} ms`).toEqual(RIGHT);
		}
	});
});

describe("18 old strokes without a line, a picture near the top read again after a zoom there, then a zoom lower down, 2 seconds between", () => {
	const PICTURE = 11, AT = Array.from({ length: 18 }, (_, i) => 3 + i * 5);
	async function zoomedLower(rows: number, zooms = true) {
		const note = withMarks(90, { [PICTURE]: rows }), ink = AT.map((n, i) => stroke(`s${n}`, 200 + i * 10, endOf({ ...note, rows: note.rows.slice(0, n - 1) }) + 6)), r = await open(fileOf(ink), note);
		for (const step of [() => undefined, ...(zooms ? [() => r.land(1.4, 1, 40), () => r.back(), () => r.land(2.45, 21, 40)] : [])]) {
			step();
			r.wait(2000);
		}
		const off = (o: Opened): number[] => [...new Set(ink.map((s) => px(o.shown(s.id) - s.bbox.y)))], ties = (o: Opened): number[] => AT.map((n) => o.lineOf(`s${n}`));
		return { r, off, ties };
	}
	const down = (r: Opened, from?: number): void => {
		if (from) r.show(from); else r.walk();
		r.wait(2000);
	};

	it.each([6, 13.5, 21.3].flatMap((rows) => [[rows, "scrolled there", false], [rows, "back at 100 percent, then scrolled", true]] as const))("the picture %s rows high, %s: each on its own line, 0 px off on the page, in the file and opened anew", async (rows, _, back) => {
		const { r, off, ties } = await zoomedLower(rows);
		if (back) {
			r.land(1, 21, 60);
			r.wait(2000);
		}
		down(r, back ? 41 : 35);
		const tied = ties(r), q = await open(serializePage(r.save()), r.note()), inFile = ties(q), some = tied.map((line, i) => (line ? AT[i]! : 0));
		expect(some.filter((n) => n > 40).length, "premise: ink the first screen did not show has a line by now").toBeGreaterThan(0);
		for (const o of [r, q]) down(o);
		expect({ page: off(r), anew: off(q), tied, inFile, last: [ties(r), ties(q)] }).toEqual({ page: [0], anew: [0], tied: some, inFile: some, last: [AT, AT] });
	});

	it.each([["words of one row", 1], ["a picture of 3 rows", 3], ["a picture of 9 rows", 9]] as const)("the picture's line has %s before it is drawn again: no height of the old one stays, the ink keeps its place on the page, and once the note was gone through at 100 percent it has the line it lies on, opened anew too", async (_, high) => {
		const { r, off, ties } = await zoomedLower(6);
		r.replace(PICTURE, "something else", high);
		down(r, 35);
		down(r);
		const lies = AT.map((n) => (n <= 40 ? n : n + 6 - high)).map((n) => (n > 90 ? 0 : n));
		expect.soft(ties(r), "zoomed in: a line under one short row of words, none under a row not read at 100 percent").toEqual(high === 1 ? lies : AT.map((n) => (n <= 40 ? n : 0)));
		r.land(1, 21, 60);
		r.wait(4000);
		down(r);
		const q = await open(serializePage(r.save()), r.note());
		down(q);
		expect({ page: off(r), anew: off(q), lines: ties(r), same: ties(q) }).toEqual({ page: [0], anew: [0], lines: lies, same: lies });
	});

	it.each([["narrower", NARROW, 3], ["wider", 1700, 9]] as const)("the app takes a %s column while zoomed, the picture not drawn and another height in it, then back at 100 percent: no height of the old column stays, the ink is where it is without the zooms, and in the first column again on its own lines", async (_, wide, high) => {
		const said: unknown[][] = [];
		for (const zooms of [false, true]) {
			const { r, off, ties } = await zoomedLower(6, zooms), one: unknown[] = [];
			expect(r.o.lineAnchors.measuredThrough, "premise: the first screen is on record").toBe(40);
			r.column(wide, PICTURE, high);
			if (zooms) {
				expect.soft(r.o.lineAnchors.measuredThrough, "the record starts anew").toBe(0);
				r.land(1, 21, 60);
				r.wait(2000);
				r.column(wide, PICTURE, high);
			}
			for (const back of [false, true]) {
				if (back) r.column(WIDE, PICTURE, 6);
				down(r, 35);
				down(r);
				one.push(off(r), ties(r));
			}
			const q = await open(serializePage(r.save()), r.note());
			down(q);
			said.push([...one, off(q), ties(q)]);
		}
		expect(said[1]).toEqual(said[0]);
		expect(said[0]!.slice(2), "in the first column again, and opened anew").toEqual([[0], AT, [0], AT]);
	});
});
