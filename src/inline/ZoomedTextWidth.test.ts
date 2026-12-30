import { afterEach, describe, expect, it, vi } from "vitest";
import { ChangeSet, Text as Doc } from "@codemirror/state";
import { computeBBox, type InkPoint, type InkStroke, type LineAnchor } from "../ink/Stroke";
import { parsePage, serializePage } from "../model/PageData";
import { InkOverlayPlugin, inlineInk } from "./InkOverlay";
import { invertInkOp, type InkOp } from "./InkHistory";
import type { InlineInkHost } from "./InlineInkStore";
import { targetAt } from "./InkAttachments";
import { aboveOf, lineKey, LineAnchors, newAboveRun, type LineLayout } from "./LineAnchor";
import * as rig from "./mountRig.test.util";
import { type TransformParams } from "./LassoTransform";

const WIDE = 700, NARROW = 400, FONT = 16, CHAR = 8, ROW = 40, LINES = 10;
const ZOOMED_BOX = 233;
const line = (n: number): string => `line ${n} words`;
const aboveHash = (n: number): number => aboveOf(newAboveRun(), n, (k) => lineKey(line(k)));

interface Text {
	width: number;
	grown: number;
	row: boolean;
	folded?: boolean;
	typed?: number;
}
const topAt = (line: number, t: Text): number => {
	const n = line - (t.typed ?? 0);
	return (line - 1) * ROW + (t.row && n > 1 ? ROW : 0) + (n > 2 ? t.grown + (t.width === NARROW ? 2 * ROW : 0) - (t.folded ? Math.min(n - 2, 2) * ROW : 0) : 0);
};
const textOf = (blank = false): Doc => Doc.of(Array.from({ length: LINES }, (_, i) => (blank ? "" : line(i + 1))));

interface Measure {
	read(view: unknown): unknown;
	write(value: unknown, view: unknown): void;
}
interface Overlay {
	view: Record<string, unknown>;
	lineAnchorState: LineAnchors;
	lineAnchors: LineAnchors;
	lineAnchorPassTimer: number;
	lineDrawnAt: number;
	pinchScaleNow: number;
	viewportLayout: unknown;
	canvasMode: boolean;
	contentStyle: unknown;
	updateLineAnchors(u: unknown): void;
	requestLineSignature(): void;
	onContentResize(width?: number): void;
	measureNaturalColumn(box: { width: number; height: number } | null): unknown;
	applyColumnHold(): void;
	anchorNewInk(path: string, strokes: InkStroke[]): void;
	lineAnchorDy(s: InkStroke): number;
	moveLive(path: string, ids: string[], dx: number, dy: number): boolean;
	retakeLineAnchors(path: string, ids: string[], dys?: number[], was?: (s: InkStroke) => number): void;
	commitLiveDrag(): void;
	applyInkOp(op: InkOp): boolean;
	[name: string]: unknown;
}

const teardown: Array<() => void> = [];
let made = 0;

afterEach(() => {
	for (const undo of teardown.splice(0)) undo();
	vi.restoreAllMocks();
});

function stroke(id: string, y: number, lineAnchor?: LineAnchor): InkStroke {
	const points: InkPoint[] = [[100, y + 4], [110, y + 8], [120, y + 12]].map(([x, py], i) => ({ x: x!, y: py!, pressure: 0.5, t: i * 8 }));
	const s: InkStroke = { id: `${id}-${++made}`, tool: "pen", color: "#000000", width: 2, points, bbox: computeBBox(points, 4), createdAt: 1 };
	return lineAnchor ? { ...s, lineAnchor } : s;
}

const oldAnchor = (width: number, y: number): LineAnchor => ({
	line: 5, top: topAt(5, { width, grown: 0, row: false }), y, key: lineKey(line(5)), width, fontPx: FONT, above: aboveHash(5),
});

function open(width: number, grown = 0, reflow = false, path = `zoomed-width-${++made}.md`, text = textOf(), typed = 0) {
	const m = rig.mountOverlay(path);
	const g = globalThis as { HTMLElement?: unknown };
	g.HTMLElement ??= class {};
	const o = m.o as unknown as Overlay, view = o.view, content = m.contentDOM as unknown as Record<string, unknown>;
	let closed = false;
	const close = (): void => {
		if (closed) return;
		closed = true;
		o.viewportLayout = null;
		m.destroy();
	};
	teardown.push(close);
	const resizePass = (InkOverlayPlugin.prototype as unknown as { handleResize(): void }).handleResize;
	view.scaleX = 1;
	view.defaultLineHeight = 24;
	Object.assign(m.container, { offsetWidth: 800, offsetHeight: 600 });
	const now: { width: number; doc: Doc; laid: Text } = { width, doc: text, laid: { width, grown, row: false, typed } };
	o.lineAnchorState = new LineAnchors((): LineLayout => ({ lines: now.doc.lines, lineText: (n) => now.doc.line(n).text, lineTop: (n) => topAt(n, now.laid), pxPerWorld: 1 }));
	o.canvasMode = true;
	o.viewportLayout = null;
	o.contentStyle = { fontSize: `${FONT}px` };
	for (const name of ["writeZoomCentre", "syncCamera", "followMeasureNow", "updatePaperSpacing", "repaint"]) o[name] = () => {};
	o.zoomFormAt = () => true;
	o.measureColumnAuto = () => null;
	o.panSizer = () => null;
	Object.assign(view, { posAtCoords: () => 0, coordsAtPos: () => null });
	const holds = (doc: Doc, from = 1, to = doc.lines): void => {
		(view.state as Record<string, unknown>).doc = now.doc = doc;
		view.viewport = { from: doc.line(from).from, to: doc.line(to).to };
	};
	holds(text);
	(m.doc as unknown as Record<string, unknown>).visibilityState = "visible";
	view.inView = true;
	view.viewState = { mustMeasureContent: false };
	const queue: Measure[] = [], timers: Array<() => void> = [];
	view.requestMeasure = (q?: Measure) => void (q && !queue.includes(q) && queue.push(q));
	const win = Object.create(o.winRef as object) as Record<string, unknown>;
	win.setTimeout = (run: () => void) => timers.push(run);
	Object.defineProperty(o, "winRef", { value: win, configurable: true });
	const box = (): void => {
		content.offsetWidth = now.width;
		content.clientWidth = o.pinchScaleNow === 1 ? now.width : ZOOMED_BOX;
		view.defaultCharacterWidth = CHAR * o.pinchScaleNow;
	};
	box();
	const update = (u: Record<string, unknown>): void => {
		const state = { doc: now.doc };
		o.updateLineAnchors({ transactions: [], docChanged: false, selectionSet: false, viewportChanged: false, heightChanged: true, geometryChanged: true, state, startState: state, changes: null, ...u });
	};
	const measure = (): void => {
		o.onContentResize(content.clientWidth as number);
		now.laid = { ...now.laid, width: now.width, row: reflow && o.pinchScaleNow < 0.5 };
		update({});
		const run = queue.splice(0), read = run.map((q) => q.read(view));
		run.forEach((q, i) => q.write(read[i], view));
	};
	const live = (s: InkStroke): InkStroke => {
		const found = inlineInk.strokes(path).find((x) => x.id === s.id);
		if (!found) throw new Error(`premise: the note holds ${s.id}`);
		return found;
	};
	o.requestLineSignature();
	return {
		o, path, measure, live, close,
		hold(ink: InkStroke[]) { inlineInk.commitGesture(path, ink); },
		write(s: InkStroke) {
			o.anchorNewInk(path, [s]);
			inlineInk.commitGesture(path, [s]);
			return s;
		},
		zoom(k: number) {
			o.viewportLayout = { styles: new Map(), width: 800, height: 600 };
			o.measureNaturalColumn(null);
			o.pinchScaleNow = k;
			box();
		},
		pane(w: number) {
			now.width = w;
			box();
			if (o.pinchScaleNow !== 1) o.measureNaturalColumn({ width: 800, height: 600 });
		},
		hundred() {
			o.pinchScaleNow = 1;
			o.viewportLayout = null;
			box();
			resizePass.call(o);
			measure();
		},
		holdColumn(w: number) {
			vi.spyOn(inlineInk, "columnRefPx").mockReturnValue(w);
			view.dom = Object.assign(m.root, { parentElement: new rig.RigEl("div", m.doc, "markdown-source-view") });
			now.width = w;
			box();
			o.applyColumnHold();
		},
		drop(s: InkStroke, y: number) {
			o.moveLive(path, [s.id], 0, y - (live(s).bbox.y + o.lineAnchorDy(live(s))));
			o.retakeLineAnchors(path, [s.id]);
		},
		draws(from: number, to: number) { holds(now.doc, from, to); },
		lift(ink: InkStroke | readonly InkStroke[], by: number | TransformParams) {
			const all = [ink].flat(), ids = all.map((s) => s.id), steps: InkOp[] = [], box = live(all[0]!).bbox, moved = typeof by === "number";
			view.dispatch = (tr: { effects: { value: InkOp } }) => void steps.push(tr.effects.value);
			if (moved) o.moveLive(path, ids, 0, by);
			Object.assign(o, { dragTotal: { dx: 0, dy: moved ? by : 0 }, dragIds: ids, spaceSnapshot: moved ? null : { kind: "lasso", box, painted: 0, transform: { gesture: { accepted: by, box } } } });
			o.commitLiveDrag();
			expect(steps.map((op) => op.type), "premise: one step in the history").toEqual([moved ? "move" : "transform"]);
			const run = (op: InkOp) => () => void expect(o.applyInkOp(op), "premise: the step applies").toBe(true);
			return { undo: run(invertInkOp(steps[0]!)), redo: run(steps[0]!) };
		},
		fold(folded = true) {
			now.laid = { ...now.laid, folded };
			update({ transactions: [{ docChanged: false, effects: [{}] }] });
			measure();
		},
		type() {
			const before = now.doc, changes = ChangeSet.of({ from: 0, insert: "typed\n\n" }, before.length);
			holds(changes.apply(before));
			now.laid = { ...now.laid, typed: (now.laid.typed ?? 0) + 2 };
			update({ transactions: [{ docChanged: true, effects: [] }], docChanged: true, startState: { doc: before }, changes });
			measure();
		},
		letter(n: number, insert = "x") {
			const at = now.doc.line(n), typed = ChangeSet.of({ from: insert === "x" ? at.to : at.from + 4, insert }, now.doc.length), out = typed.invert(now.doc);
			const run = (changes: ChangeSet): void => {
				const before = now.doc;
				holds(changes.apply(before));
				update({ transactions: [{ docChanged: true, effects: [] }], docChanged: true, startState: { doc: before }, changes });
				measure();
			};
			run(typed);
			return () => run(out);
		},
		grow(px: number) {
			now.laid = { ...now.laid, grown: now.laid.grown + px };
			measure();
		},
		text: (): [Doc, number] => [now.doc, now.laid.typed ?? 0],
		top: (n: number): number => topAt(n, now.laid),
		quiet() {
			measure();
			o.lineDrawnAt = -1000;
			const t = o.lineAnchorPassTimer;
			if (t > 0) timers[t - 1]!();
		},
		shown: (s: InkStroke): number => live(s).bbox.y + o.lineAnchorDy(live(s)),
	};
}

function oldInk() {
	const y = 170;
	return {
		counted: stroke("counted", y, oldAnchor(WIDE, y)),
		wrong: stroke("wrong", y, { ...oldAnchor(WIDE, y), width: 333 }),
		kept: stroke("kept", y, { ...oldAnchor(WIDE, y), width: 333, kept: [{ ...oldAnchor(WIDE, y), above: aboveHash(5) }] }),
		none: stroke("none", y),
	};
}

describe.each([0.147, 0.6, 1.6])("a note opened at %f of its size", (k) => {
	it("old ink of every kind stands where 100 percent puts it, and 100 percent puts it where it did before", () => {
		const n = open(WIDE, 60), ink = oldInk(), all = Object.values(ink), untouched = [ink.counted, ink.wrong, ink.none];
		n.hold(all);
		const file = JSON.stringify(untouched.map(n.live));
		n.zoom(k);
		n.measure();
		n.quiet();
		const zoomed = all.map(n.shown);
		expect(JSON.stringify(untouched.map(n.live)), "what the file holds of them, the editor quiet while zoomed").toBe(file);
		n.hundred();
		expect(all.map(n.shown), "counted, stamped with a wrong width, the first anchor kept inside, none: at 100 percent").toEqual([230, 170, 230, 170]);
		expect(zoomed, "the same strokes while zoomed").toEqual([230, 170, 230, 170]);
	});

	it("ink written beside old ink has a line, and stands beside it at 100 percent", () => {
		const n = open(WIDE, 60), { counted } = oldInk();
		n.hold([counted]);
		n.zoom(k);
		n.measure();
		const beside = n.write(stroke("beside", n.shown(counted)));
		expect(n.live(beside).lineAnchor, "the line it is saved with").toMatchObject({ line: 5, width: WIDE, fontPx: FONT });
		n.hundred();
		expect(n.shown(beside) - n.shown(counted), "between the two at 100 percent").toBe(0);
	});

	it("its ink arrives after the first measure and holds the text at another width than the pane's own", () => {
		const n = open(NARROW, 60), { counted } = oldInk();
		n.measure();
		n.zoom(k);
		n.hold([counted]);
		n.holdColumn(WIDE);
		n.measure();
		expect(n.o.lineAnchors.sig?.width, "the width the anchors are read by").toBe(WIDE);
		const zoomed = n.shown(counted);
		n.hundred();
		expect([zoomed, n.shown(counted)], "zoomed, and at 100 percent").toEqual([230, 230]);
	});
});

describe.each([[WIDE, NARROW], [NARROW, WIDE]])("a pane whose text goes from %i to %i px while zoomed", (from, to) => {
	const walk = (k: number | null) => {
		const n = open(from, 60), y = 170;
		const old = stroke("old", y, oldAnchor(from, y)), dragged = stroke("dragged", y, oldAnchor(from, y));
		n.hold([old, dragged]);
		n.measure();
		if (k !== null) n.zoom(k);
		n.pane(to);
		n.measure();
		const steps = [[n.shown(old), n.shown(dragged)]];
		const beside = n.write(stroke("beside", n.shown(old)));
		n.o.moveLive(n.path, [dragged.id], 0, 80);
		n.o.retakeLineAnchors(n.path, [dragged.id]);
		const all = [old, dragged, beside], note = () => steps.push(all.map(n.shown));
		note();
		if (k !== null) n.hundred();
		note();
		n.pane(from);
		n.measure();
		note();
		return { steps, file: all.map((s) => ({ ...n.live(s), id: "" })), apart: steps[2]![2]! - steps[2]![0]! };
	};

	it.each([0.147, 0.6, 1.6])("at %f: every stroke is shown and saved as in the same walk without the zoom", (k) => {
		const zoomed = walk(k), plain = walk(null);
		expect(zoomed.steps, "each step: old ink, old ink moved with the lasso, ink written beside the old").toEqual(plain.steps);
		expect(zoomed.file, "what the file holds").toEqual(plain.file);
		expect(zoomed.apart, "ink written beside old ink, from it at 100 percent").toBe(0);
	});

	const drops = (k: number | null) => {
		const n = open(from, 60), up = stroke("up", 170, oldAnchor(from, 170)), below = stroke("below", 170, oldAnchor(from, 170)), both = [up, below];
		const goal = [10, topAt(7, { width: to, grown: 60, row: false }) + 10];
		n.hold(both);
		n.measure();
		if (k !== null) n.zoom(k);
		n.pane(to);
		n.measure();
		both.forEach((s, i) => n.drop(s, goal[i]!));
		const steps = [both.map(n.shown)];
		if (k !== null) n.hundred();
		steps.push(both.map(n.shown));
		n.quiet();
		n.close();
		const again = open(to, 60, false, n.path);
		again.measure();
		again.quiet();
		steps.push(both.map(again.shown));
		return { goal, steps, lines: both.map((s) => again.live(s).lineAnchor?.line), file: both.map((s) => ({ ...again.live(s), id: "" })) };
	};

	it.each([0.147, 0.6, 1.6])("at %f: old ink the lasso lets go over the line whose rows changed, or under it, stands there, at 100 percent and at the next open", (k) => {
		const zoomed = drops(k), plain = drops(null);
		expect(zoomed.steps, "let go, at 100 percent, at the next open").toEqual([zoomed.goal, zoomed.goal, zoomed.goal]);
		expect(zoomed.lines, "the line each names").toEqual([1, 7]);
		expect([zoomed.steps, zoomed.file], "as in the same walk without the zoom").toEqual([plain.steps, plain.file]);
	});

	it("the pane changed with the pen down: the stroke stays where it was written and names the line under it there", () => {
		const n = open(from, 60), then: Text = { width: to, grown: 60, row: false };
		n.measure();
		n.zoom(1.6);
		n.pane(to);
		const s = n.write(stroke("lift", 230));
		n.measure();
		const zoomed = n.shown(s), a = n.live(s).lineAnchor!;
		expect([a.width, topAt(a.line, then) <= s.bbox.y && s.bbox.y < topAt(a.line + 1, then)], "its width, and the line under it").toEqual([to, true]);
		n.hundred();
		expect([zoomed, n.shown(s)], "zoomed, and at 100 percent").toEqual([s.bbox.y, s.bbox.y]);
	});
});

const writtenOn = (n: number): InkStroke => {
	const top = topAt(n, { width: WIDE, grown: 0, row: false });
	return stroke(`line${n}`, top + 10, { line: n, top, y: top + 10, key: lineKey(line(n)), width: WIDE, fontPx: FONT, above: aboveHash(n) });
};

type Pane = ReturnType<typeof open>;
type By = number | TransformParams;
const folds = (n: Pane, s: InkStroke, on: number): number[] => {
	const from = (): number => n.shown(s) - n.top(on), steps = [from()];
	for (const folded of [true, false]) {
		n.fold(folded);
		steps.push(from());
	}
	return [...steps, n.live(s).lineAnchor!.line];
};

const STANDS = [["the text above it grew", 60, false], ["two lines above it are folded", 0, true]] as const;
const LIFTS = [["moved to line 1", -240], ["made half as large", { pivot: { x: 0, y: 0 }, scale: 0.5, angle: 0 }]] as const;
const LIFTED = STANDS.flatMap((a) => LIFTS.map((b) => [...a, ...b] as const));

describe.each([0.6, 1.6])("old ink moved with the lasso at %f in a pane narrower than it was written in", (k) => {
	const narrowed = (ink: InkStroke | InkStroke[], lower = 0, folded = false, n = open(WIDE, lower)): Pane => {
		n.hold([ink].flat());
		n.measure();
		if (folded) n.fold();
		n.quiet();
		n.zoom(k);
		n.pane(NARROW);
		n.measure();
		return n;
	};
	const wide = (n: Pane, later = false, lower = 0): Pane => {
		if (!later) n.pane(WIDE);
		n.measure();
		n.hundred();
		n.quiet();
		if (!later) return n;
		n.close();
		const again = open(WIDE, lower, false, n.path);
		again.measure();
		again.quiet();
		return again;
	};
	const WAYS = [["up", 7, -240, 10, 1], ["down", 1, 320, 330, 7]] as const;

	it.each(WAYS.flatMap((w) => [[...w, "wide again while zoomed", false], [...w, "opened wide later", true]] as const))("%s from line %i by %i to the page place %i, over line %i, %s", (_, from, by, to, on, __, later) => {
		const s = writtenOn(from), n = narrowed(s);
		n.lift(s, by);
		expect(n.shown(s), "let go").toBe(to);
		expect(folds(wide(n, later), s, on)).toEqual([10, 10, 10, on]);
	});

	it("two lines above it folded, put back by its word there: by its word in the wide pane, folded and unfolded", () => {
		const s = writtenOn(7), n = narrowed(s, 60, true);
		expect(n.shown(s) - n.top(7), "premise: off its word").toBe(-50);
		n.lift(s, 60);
		n.pane(WIDE);
		n.measure();
		n.hundred();
		n.quiet();
		const at = [n.shown(s) - n.top(7)];
		n.fold(false);
		expect([...at, n.shown(s) - n.top(7)]).toEqual([10, 10]);
	});

	it.each(WAYS)("%s from line %i by %i, the text between grows 120 px once the pane is wide, in the open note and opened again", (_, from, by, __, on) => {
		const s = writtenOn(from), n = narrowed(s);
		n.lift(s, by);
		wide(n).grow(120);
		n.quiet();
		const open1 = n.shown(s) - n.top(on);
		n.close();
		const again = open(WIDE, 120, false, n.path);
		again.measure();
		again.quiet();
		expect([open1, again.shown(s) - again.top(on)]).toEqual([10, 10]);
	});

	it.each(WAYS)("%s from line %i by %i to %i: saved with line %i for this pane and for the wide one, before anything else happens", async (_, from, by, to, on) => {
		const saved = noteFile(), s = writtenOn(from), n = open(WIDE);
		await inlineInk.ensureLoaded(n.path);
		narrowed(s, 0, false, n);
		n.lift(s, by);
		const at = { line: on, top: n.top(on), y: to, key: lineKey(line(on)), fontPx: FONT, above: aboveHash(on) };
		expect((await saved()).map((x) => x.lineAnchor)).toEqual([{ ...at, width: NARROW, kept: [{ ...at, width: WIDE }] }]);
	});

	it.each([["before the pass over old ink", false], ["after it", true]] as const)("100 percent in the narrow pane, closed %s: opened there at 100 percent and zoomed it stands where it was let go, opened wide by its word", (_, passed) => {
		for (const [from, by, to, on] of WAYS.map(([, ...w]) => w)) {
			const s = writtenOn(from), n = narrowed(s);
			n.lift(s, by);
			n.hundred();
			if (passed) n.quiet();
			const at = [n.shown(s)];
			n.close();
			for (const zoomed of [false, true]) {
				const again = open(NARROW, 0, false, n.path);
				if (zoomed) again.zoom(k);
				again.measure();
				at.push(again.shown(s));
				again.quiet();
				at.push(again.shown(s));
				again.o.pinchScaleNow = 1;
				again.close();
			}
			expect(at, `line ${on}: 100 percent; opened there, and quiet; opened zoomed, and quiet`).toEqual(at.map(() => to));
			const last = open(WIDE, 0, false, n.path);
			last.measure();
			last.quiet();
			expect(folds(last, s, on)).toEqual([10, 10, 10, on]);
			last.close();
		}
	});

	it.each(WAYS)("%s from line %i by %i to %i, over line %i, a second pane on the note, wide at 100 percent: by its word in both, there and after 100 percent", (_, from, by, to, on) => {
		const s = writtenOn(from), other = open(WIDE);
		other.hold([s]);
		other.measure();
		other.quiet();
		const n = open(WIDE, 0, false, other.path);
		n.measure();
		n.quiet();
		n.zoom(k);
		n.pane(NARROW);
		n.measure();
		n.lift(s, by);
		const both = () => [n.shown(s) - n.top(on), other.shown(s) - other.top(on)], at = [both()];
		other.measure();
		at.push(both());
		n.hundred();
		n.quiet();
		other.quiet();
		at.push(both());
		expect(at, `let go at ${to}`).toEqual([[10, 10], [10, 10], [10, 10]]);
	});

	it.each([["moved", null], ["made twice as large", { pivot: { x: 0, y: -310 }, scale: 2, angle: 0 }]] as const)("%s down over line 7, a second pane on the note, wide at 100 percent: that pane paints whole, as the ink stands elsewhere there", (_, by) => {
		const s = writtenOn(1), other = open(WIDE);
		other.hold([s]);
		other.measure();
		other.quiet();
		const n = open(WIDE, 0, false, other.path);
		n.measure();
		n.quiet();
		n.zoom(k);
		n.pane(NARROW);
		n.measure();
		const asked: string[] = [];
		other.o.scheduleRepaint = (via = "whole") => void asked.push(via as string);
		if (by) n.lift(s, by);
		else {
			n.o.view.dispatch = () => {};
			Object.assign(n.o, { dragTotal: { dx: 0, dy: 320 }, dragIds: [s.id], spaceSnapshot: { kind: "lasso", box: n.live(s).bbox, painted: 0 } });
			n.o.commitLiveDrag();
		}
		expect(n.shown(s) - other.shown(s), "premise: 80 px higher in the wide pane").toBe(80);
		expect(asked).toEqual(["whole"]);
	});

	it.each([["moved 5 px", 5, 15], ["made half as large where it stands", { pivot: { x: 100, y: 250 }, scale: 0.5, angle: 0 }, 10]] as const)("%s, over the line it lay over: it stays by its own word", (_, by: By, px) => {
		const s = writtenOn(7), n = narrowed(s);
		n.lift(s, by);
		expect(folds(wide(n), s, 7)).toEqual([px, px, px, 7]);
	});

	const drawing = (n: Pane, old: InkStroke[]): InkStroke[] => [...old, n.write(stroke("written there", 130))];
	const shape = (n: Pane, ink: InkStroke[]): number[] => ink.map((s) => n.shown(s) - n.shown(ink[0]!));
	it.each([["up over line 2", [3, 5, 7], [-70]], ["down", [1, 3, 5], [100]], ["down, then a little", [1, 3, 5], [100, 5]], ["a little", [1, 3, 5], [5]], ["down, then the top stroke is another", [1, 3, 5], [100, -90, 140]]] as const)
	("a drawing over lines that wrap anew, all of it moved %s in one lasso: its shape to the px, wide and opened again", (_, on, bys) => {
		const old = on.map(writtenOn), n = narrowed(old), ink = drawing(n, old), steps = bys.map((by) => n.lift(ink, by)), let_go = shape(n, ink);
		const w = wide(n);
		const got = [shape(w, ink)];
		w.fold();
		got.push(shape(w, ink));
		w.fold(false);
		if (bys.length > 1 || Math.abs(bys[0]) > 5) expect(got, "wide, and two lines folded").toEqual([let_go, let_go]);
		else expect(got[0], "never brought to another line: as it was before the lasso").toEqual(let_go);
		for (const step of [...steps].reverse()) step.undo();
		expect(old.map((s, i) => w.shown(s) - w.top(on[i]!)), "Undo of every move, wide: each by its own word").toEqual(old.map(() => 10));
	});

	it.each([["on a blank line", true, 40, 5], ["40 px under the last line", false, 270, 10]] as const)("let go %s: as far from that line in the wide pane", (_, blank, by, on) => {
		const s = stroke("lone", 250, { ...writtenOn(7).lineAnchor!, ...(blank && { key: lineKey(""), above: aboveOf(newAboveRun(), 7, () => lineKey("")) }) });
		const n = narrowed(s, 0, false, open(WIDE, 0, false, undefined, textOf(blank)));
		n.lift(s, by);
		const at = n.shown(s) - n.top(on);
		wide(n);
		expect([at, n.shown(s) - n.top(on)]).toEqual(blank ? [50, 50] : [80, 80]);
	});

	const both = (ink: InkStroke): Pane => {
		const n = open(WIDE);
		n.hold([ink]);
		for (const w of [WIDE, NARROW, WIDE]) {
			n.pane(w);
			n.measure();
			n.quiet();
		}
		n.zoom(k);
		n.pane(NARROW);
		n.measure();
		return n;
	};
	it.each(WAYS)("%s from line %i by %i to %i, over line %i, the pane was as narrow before at 100 percent: by its word once wide", (_, from, by, __, on) => {
		const s = writtenOn(from), n = both(s);
		n.lift(s, by);
		expect(folds(wide(n), s, on)).toEqual([10, 10, 10, on]);
	});

	it.each(WAYS)("%s from line %i by %i to %i, over line %i, lines folded above it while the pane is still narrow and zoomed: it goes along", (_, from, by, to, on) => {
		const s = writtenOn(from), n = narrowed(s);
		n.lift(s, by);
		n.fold();
		const at = [n.shown(s) - n.top(on)];
		n.hundred();
		n.quiet();
		at.push(n.shown(s) - n.top(on));
		n.fold(false);
		at.push(n.shown(s) - n.top(on));
		expect(at, `let go at ${to}: folded, at 100 percent, unfolded`).toEqual([10, 10, 10]);
	});

	it("ink with lines for three other widths: by its word at the newest and at the one it was written at", () => {
		const a = writtenOn(7).lineAnchor!, s = stroke("three", 250, { ...a, width: 600, kept: [{ ...a, above: a.above!, width: 500 }, { ...a, above: a.above! }] }), n = narrowed(s, 0, false, open(600));
		expect(n.live(s).lineAnchor!.width, "premise: the newest is the live one").toBe(600);
		n.lift(s, -240);
		expect(n.live(s).lineAnchor!.kept?.map((e) => [e.width, e.line, e.y])).toEqual([[600, 1, 10], [WIDE, 1, 10]]);
		expect(folds(wide(n), s, 1)).toEqual([10, 10, 10, 1]);
	});

	const lines = (n: Pane, s: InkStroke): number[][] => {
		const a = n.live(s).lineAnchor!;
		return [a, ...(a.kept ?? [])].map((e) => [e.width, e.line, e.top]);
	};
	const TYPED = [["a letter above that line", 3, "x"], ["a letter in that line", 7, "x"], ["an Enter in that line", 7, "\n"]] as const;
	it.each([["", narrowed], [", the pane was as narrow before at 100 percent", both]].flatMap(([a, pane]) => TYPED.map((t) => [a, ...t, pane] as const)))
	("moved down to line 7%s, then %s (%i, %j): both its lines are that one, and it is by its word once wide", (_, __, at, what, pane) => {
		const s = writtenOn(1), n = (pane as typeof both)(s);
		n.lift(s, 320);
		n.letter(at, what);
		expect(lines(n, s)).toEqual([[NARROW, 7, 320], [WIDE, 7, 320]]);
		wide(n);
		expect(n.shown(s) - n.top(7)).toBe(10);
	});

	it("a letter in the line it was dropped on, taken out again: by its word once wide", () => {
		const s = writtenOn(1), n = narrowed(s);
		n.lift(s, 320);
		n.letter(7)();
		wide(n);
		expect(n.shown(s) - n.top(7)).toBe(10);
	});

	it("ink written at two widths a few px apart, moved in one lasso, a letter above: by the word, each as far from the other as before", () => {
		const a = writtenOn(1), b = writtenOn(3), n = narrowed([a, { ...b, lineAnchor: { ...b.lineAnchor!, width: WIDE + 5 } }]);
		n.lift([a, b], 320);
		n.letter(3);
		wide(n);
		expect([n.shown(a) - n.top(7), n.shown(b) - n.shown(a)]).toEqual([10, 80]);
	});

	it.each([["the line it was dropped on", 7], ["a line between its strokes", 9]])("a drawing over three lines moved down, a letter in %s (%i): its shape to the px once wide", (_, at) => {
		const old = [1, 3, 5].map(writtenOn), n = narrowed(old), ink = drawing(n, old);
		n.lift(ink, 320);
		const letGo = shape(n, ink);
		n.letter(at);
		expect(shape(n, ink), "typing moves none of it").toEqual(letGo);
		wide(n);
		expect([n.shown(ink[0]!) - n.top(7), shape(n, ink)]).toEqual([10, letGo]);
	});

	it.each([["moved down to line 7, then 5 px more", writtenOn(1), [320, 5], 0], ["moved 5 px over its own line", writtenOn(7), [5], 60]] as const)("%s, a letter above: by its word once wide", (_, ink, bys, lower) => {
		const s = { ...ink, lineAnchor: { ...ink.lineAnchor! } }, n = narrowed(s, lower);
		for (const by of bys) n.lift(s, by);
		n.letter(3);
		wide(n);
		expect(n.shown(s) - n.top(7)).toBe(15);
	});

	it("the box of the line it was dropped on reads 3 px off the editor's own height: both its lines take that", () => {
		const s = writtenOn(1), n = narrowed(s), read = (at: number, top: number) => n.o.lineAnchorState.boxesRead(n.path, inlineInk.strokes(n.path), new Map([[at, top]]), 1);
		read(1, 0);
		n.lift(s, 320);
		read(7, 323);
		expect([n.shown(s), lines(n, s)]).toEqual([330, [[NARROW, 7, 323], [WIDE, 7, 323]]]);
	});

	it.each([["", false], [", a letter in it", true]] as const)("moved down to line 7, Undo, a letter above that line, Redo%s: by its word once wide", (_, more) => {
		const s = writtenOn(1), n = narrowed(s), step = n.lift(s, 320);
		step.undo();
		n.letter(3);
		step.redo();
		if (more) n.letter(7);
		wide(n);
		expect(n.shown(s) - n.top(7)).toBe(10);
	});

	it("moved down to line 7 and back up, a letter above, Undo of the last, another letter above: by the word it was dropped on first", () => {
		const s = writtenOn(1), n = narrowed(s);
		n.lift(s, 320);
		const back = n.lift(s, -320);
		n.letter(3);
		back.undo();
		n.letter(3);
		wide(n);
		expect(n.shown(s) - n.top(7)).toBe(10);
	});

	it("moved from line 7 to line 1, a letter typed that stays, Undo or Redo: px from its word once wide", () => {
		const px = (lower: number, at: number, redo: boolean): number => {
			const s = writtenOn(7), n = narrowed(s, lower), step = n.lift(s, -240);
			if (redo) step.undo();
			n.letter(at);
			(redo ? step.redo : step.undo)();
			wide(n);
			return n.shown(s) - n.top(redo ? 1 : 7);
		};
		const rows = [0, 60].map((lower) => [false, true].map((redo) => [1, 3, 7, 9].map((at) => px(lower, at, redo))));
		expect(JSON.stringify(rows), "text above as when written, 60 px taller; Undo, Redo; the letter in line 1, 3, 7, 9").toBe("[[[10,10,10,10],[10,10,10,10]],[[10,10,-50,10],[70,10,10,10]]]");
	});

	it("a drag that is taken back leaves the ink the line it had", () => {
		const s = writtenOn(7), n = narrowed(s), had = { ...n.live(s).lineAnchor! };
		for (const by of [-240, 240]) n.o.moveLive(n.path, [s.id], 0, by);
		expect(n.live(s).lineAnchor).toEqual(had);
	});

	it("an attach step takes its ink at the correction it names, under this pane's width alone", () => {
		const s = writtenOn(7), n = narrowed(s);
		n.o.retakeLineAnchors(n.path, [s.id], [30]);
		expect([n.live(s).lineAnchor, n.shown(s)]).toEqual([{ line: 6, top: 250, y: 250, key: lineKey(line(6)), width: NARROW, fontPx: FONT, above: aboveHash(6) }, 280]);
	});

	it.each(LIFTED)("%s (%i, %s), it is %s, Undo: the file has the line it had, and opened wide from that file it stands on its word", async (_, lower, folded, __, by) => {
		const saved = noteFile(), s = writtenOn(7), n = open(WIDE, lower);
		await inlineInk.ensureLoaded(n.path);
		narrowed(s, lower, folded, n);
		const had = { ...n.live(s).lineAnchor! };
		n.lift(s, by).undo();
		expect(n.shown(s), "where it was before the lasso").toBe(250);
		const file = await saved();
		expect(file.map((x) => x.lineAnchor), "its line in the file").toEqual([had]);
		n.close();
		const again = open(WIDE, lower);
		again.hold(file);
		again.measure();
		again.quiet();
		expect(folds(again, s, 7)).toEqual([10, 10, 10, 7]);
	});

	it.each(LIFTED.flatMap((c) => [[...c, "wide again while zoomed", false], [...c, "opened wide later", true]] as const))("%s (%i, %s), it is %s (%o), Undo, Redo, Undo, a fold after each, %s", (_, lower, folded, __, by, ___, later) => {
		const walk = (times: number): number[] => {
			const s = writtenOn(7), n = narrowed(s, lower, folded), step = n.lift(s, by);
			for (let i = 0; i < times; i++) (i % 2 === 0 ? step.undo : step.redo)();
			return folds(wide(n, later, lower), s, 7);
		};
		const home = [10, 10, 10, 7];
		expect([walk(1), walk(2), walk(3)], "Undo; Redo, as with no Undo at all; Undo again").toEqual([home, walk(0), home]);
	});

	it.each(LIFTED)("%s (%i, %s), it is %s, Undo, Redo and Undo once the pane is wide", (_, lower, folded, __, by) => {
		const s = writtenOn(7), n = narrowed(s, lower, folded), step = n.lift(s, by), home = [10, 10, 10, 7];
		wide(n);
		folds(n, s, 7);
		const put = folds(n, s, 7), then = [step.undo, step.redo, step.undo].map((act) => {
			act();
			return folds(n, s, 7);
		});
		expect(then).toEqual([home, put, home]);
	});

	it("four moves over the same two places: every Undo and every Redo gives the line of its own step", () => {
		const s = writtenOn(7), n = narrowed(s, 60), now = () => ({ ...n.live(s).lineAnchor! }), lines = [now()];
		const steps = [-240, 240, -240, 80].map((by) => {
			const step = n.lift(s, by);
			lines.push(now());
			return step;
		});
		expect(lines.map((a) => [a.line, a.y]), "premise: its own line first, and at the same height another one later").toEqual([[7, 250], [1, 10], [3, 250], [1, 10], [2, 90]]);
		for (const round of [1, 2]) {
			for (const i of [3, 2, 1, 0]) {
				steps[i]!.undo();
				expect(now(), `round ${round}, step ${i + 1} taken back`).toEqual(lines[i]);
			}
			if (round === 2) break;
			for (const i of [0, 1, 2, 3]) {
				steps[i]!.redo();
				expect(now(), `step ${i + 1} made again`).toEqual(lines[i + 1]);
			}
		}
		expect(folds(wide(n, false, 60), s, 7)).toEqual([10, 10, 10, 7]);
	});

	it.each(LIFTED)("%s (%i, %s), it is %s in the wide pane, Undo in the narrow one, Redo there, the panes in turn", (_, lower, folded, __, by) => {
		type Act = readonly ["wide" | "narrow", "undo" | "redo"];
		const walk = (...acts: Act[]): number[] => {
			const s = writtenOn(7), n = open(WIDE, lower);
			n.hold([s]);
			n.measure();
			if (folded) n.fold();
			n.quiet();
			const step = n.lift(s, by);
			for (const [pane, act] of acts) {
				if (pane === "narrow") {
					n.zoom(k);
					n.pane(NARROW);
					n.measure();
				}
				step[act]();
				if (pane === "wide") continue;
				n.pane(WIDE);
				n.measure();
				n.hundred();
				n.quiet();
			}
			return folds(n, s, 7);
		};
		const put = walk(), home = [10, 10, 10, 7], U = "undo", R = "redo";
		expect([walk(["narrow", U]), walk(["wide", U], ["narrow", R]), walk(["narrow", U], ["wide", R]), walk(["narrow", U], ["narrow", R], ["narrow", U])]).toEqual([home, put, put, home]);
	});
});

describe("old ink takes no new line while a line of the text can hold a row more than at 100 percent", () => {
	it.each([["the whole note", 1], ["only lines below that one", 6]])("opened at 25 percent, then 100 percent draws %s: ink with no line stands where it did", (_, first) => {
		const n = open(WIDE, 0, true), { none } = oldInk();
		n.hold([none]);
		n.zoom(0.25);
		n.measure();
		n.quiet();
		expect([n.live(none).lineAnchor, n.shown(none)], "its line and its place at 25 percent").toEqual([undefined, 170]);
		n.draws(first, LINES);
		n.hundred();
		n.quiet();
		expect(n.shown(none), "its place at 100 percent").toBe(170);
		expect(n.live(none).lineAnchor?.top, "the top of its line in the file").toBe(first === 1 ? 160 : undefined);
	});
});

function noteFile() {
	let id: string | null = null, page = "";
	const host: InlineInkHost = {
		readPageId: () => id,
		claimId: async (_path, asked) => ({ pageId: (id = asked) }),
		loadSidecar: async () => null,
		scheduleSidecar: (_id, p) => void (page = serializePage(p)),
		scheduleSidecarNow: async (_id, p) => void (page = serializePage(p)),
		notify: () => {},
	};
	inlineInk.attachHost(host);
	teardown.push(() => void ((inlineInk as unknown as { host: unknown }).host = null));
	return async (): Promise<InkStroke[]> => {
		for (let i = 0; i < 200; i++) await Promise.resolve();
		return id === null || page === "" ? [] : parsePage(page, id).data.strokes;
	};
}

describe("ink written before the first measure goes with the text from then on", () => {
	it.each([["words", "a fold", 5], ["words", "two lines typed, then a fold", 7], ["blank lines", "a fold", 5], ["blank lines", "two lines typed, then a fold", 7]] as const)
	("a note of %s, the only ink: %s over it takes it along, the file names line %i, and the next open shows the same", async (lines, _, names) => {
		const saved = noteFile(), n = open(WIDE, 0, false, undefined, textOf(lines === "blank lines"));
		await inlineInk.ensureLoaded(n.path);
		const s = n.write(stroke("late", 170));
		n.measure();
		n.quiet();
		if (names === 7) n.type();
		const before = n.shown(s);
		n.fold();
		expect([before, n.shown(s)], "before the fold (typing moves no ink), and after it").toEqual([170, 90]);
		inlineInk.save(n.path);
		const file = await saved();
		n.close();
		const again = open(WIDE, 0, false, undefined, ...n.text());
		again.hold(file);
		again.measure();
		const opened = again.shown(s);
		again.fold();
		again.quiet();
		expect([file.map((x) => x.lineAnchor?.line), opened, again.shown(s)], "the line in the file; opened again, and folded there").toEqual([[names], 170, 90]);
	});

	it.each([["a fold", false], ["two lines typed, then a fold", true]] as const)("a second pane on the note, open before: %s takes it along in both", (_, typed) => {
		const other = open(WIDE), n = open(WIDE, 0, false, other.path), panes = [other, n];
		other.measure();
		const s = n.write(stroke("late", 170));
		other.measure();
		n.measure();
		for (const p of panes) p.quiet();
		if (typed) for (const p of panes) p.type();
		for (const p of panes) p.fold();
		expect(panes.map((p) => p.shown(s)), "the pane that was open, the pane it was written in").toEqual([90, 90]);
	});

	it.each([["one pane", false], ["two panes", true]] as const)("a note whose other ink is all attached to text, %s: a fold over the stroke takes along what is painted of it", (_, two) => {
		const boxes = (p: Pane): Pane => {
			p.o.view.lineBlockAt = (pos: number) => {
				const l = p.text()[0].lineAt(pos), top = p.top(l.number);
				return { from: l.from, to: l.to, top, bottom: top + ROW };
			};
			return p;
		};
		const first = boxes(open(WIDE)), member = stroke("member", 10), text = first.text()[0].toString(), path = first.path;
		first.hold([member]);
		inlineInk.setAttachments(path, [{ v: 1, id: "group", strokeIds: [member.id], target: targetAt(text, 0, line(1).length, "range"), ref: { x: 0, y: 0 }, layout: { width: WIDE, font: FONT }, probe: { id: member.id, x: 100, y: 14 } }], false);
		if (two) first.measure();
		const n = two ? boxes(open(WIDE, 0, false, path)) : first, panes = two ? [first, n] : [n];
		for (const p of panes) p.o.lineAnchors.follow.setList(inlineInk.attachments(path));
		const s = n.write(stroke("late", 170));
		const painted = (): (number | undefined)[] => panes.map((p) => p.o.lineAnchors.freeFor(path, inlineInk.strokes(path)).free.find((x) => x.id === s.id)?.bbox.y);
		const written = painted();
		for (const p of [...panes].reverse()) p.measure();
		for (const p of panes) p.quiet();
		const measured = painted();
		for (const p of panes) p.fold();
		expect([written, measured, painted(), panes.map((p) => p.shown(s))], "written, measured, folded; where its line has it").toEqual([170, 170, 90, 90].map((y) => panes.map(() => y)));
	});

	it("an ordinary pen stroke has the list of anchored ink built once, by the editor's next update", () => {
		const n = open(WIDE, 60), anchors = n.o.lineAnchors as unknown as { anchored: unknown };
		n.hold([oldInk().counted]);
		n.measure();
		n.quiet();
		let list = anchors.anchored, built = 0;
		Object.defineProperty(anchors, "anchored", { configurable: true, get: () => list, set: (to: unknown) => { list = to; built++; } });
		const counts = [170, 210, 250].map((y) => {
			n.write(stroke("pen", y));
			n.measure();
			n.measure();
			return built;
		});
		expect(counts, "after each of three strokes").toEqual([1, 2, 3]);
	});
});

describe("the width that is not known", () => {
	it("ink written before the editor's first measure takes its line in that measure and does not move", () => {
		const n = open(WIDE);
		const s = n.write(stroke("first", 170));
		n.measure();
		expect(n.live(s).lineAnchor, "the line it is saved with").toMatchObject({ line: 5, width: WIDE, fontPx: FONT });
		expect(n.shown(s)).toBe(s.bbox.y);
	});

	it("a save between the stroke and that measure held no line: the file has it after the measure", async () => {
		const saved = noteFile(), n = open(WIDE);
		await inlineInk.ensureLoaded(n.path);
		n.zoom(0.6);
		n.write(stroke("saved", 170));
		expect((await saved()).map((s) => s.lineAnchor), "premise: saved, with no line yet").toEqual([undefined]);
		n.measure();
		expect((await saved()).map((s) => s.lineAnchor?.line), "its line in the file").toEqual([5]);
	});

	it("control: a zoomed box is never taken for it, and the width read at 100 percent stands", () => {
		const n = open(WIDE);
		n.measure();
		n.zoom(1.6);
		n.o.requestLineSignature();
		n.measure();
		expect(n.o.lineAnchors.sig).toEqual({ width: WIDE, fontPx: FONT, charWidth: CHAR });
	});

	it("a width taken while zoomed is read again at 100 percent", () => {
		const n = open(WIDE);
		n.measure();
		n.zoom(1.6);
		n.pane(NARROW);
		n.measure();
		expect([n.o.signatureUnread, n.o.lineAnchors.sig?.width], "taken, and owed").toEqual([true, NARROW]);
		n.o.contentWidthSeen = NARROW;
		n.hundred();
		expect([n.o.signatureUnread, n.o.lineAnchors.sig]).toEqual([false, { width: NARROW, fontPx: FONT, charWidth: CHAR }]);
	});
});

it("premise: the overlay under test is the one the plugin ships", () => {
	expect(open(WIDE).o).toBeInstanceOf(InkOverlayPlugin);
});
