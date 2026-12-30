import { describe, expect, it } from "vitest";
import { ChangeSet, Text, type ChangeSpec } from "@codemirror/state";
import { LineAnchors, type LineLayout, type StepLine } from "./LineAnchor";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage, serializePage } from "../model/PageData";
import { InlineInkStore } from "./InlineInkStore";
import { transformEdits, type StrokeShape } from "./LassoTransform";

const PATH = "lasso-undo.md", ROW = 24, SIG = { width: 700, fontPx: 16, charWidth: 8 };
const over = (text: string): number => Number(/^\^(\d+) /.exec(text)?.[1] ?? 0), picture = (text: string): number => Number(/^!(\d+) /.exec(text)?.[1] ?? 0);
const tall = (text: string, loading = false): number => over(text) + ((!loading && picture(text)) || (text.startsWith("# ") ? 64 : Math.max(1, Math.ceil(text.length / 60)) * ROW));
const guess = (text: string): number => over(text) + (text.length === 0 ? ROW : Math.max(1, text.length / 55) * ROW);

function strokeAt(id: string, y: number, tool: "pen" | "highlighter" = "pen"): InkStroke {
	const width = tool === "pen" ? 1 : 12, points = [0, 1, 2, 3].map((i) => ({ x: 740 + i * 4, y: y + (i % 2) * 2, pressure: 0.5, t: i }));
	return { id, tool, color: "#111", width, points, bbox: computeBBox(points, width * 2), createdAt: 1 };
}

type Moved = { ids: string[]; undo: () => void; redo: () => void };
const sums = (heights: readonly number[]): number[] => heights.reduce((t, h) => [...t, t.at(-1)! + h], [0]);

function open(lines: readonly string[], drawn: [number, number], marks: [id: string, line: number, down: number, tool?: "pen" | "highlighter"][], panes = 1) {
	const at = { doc: Text.of([...lines]), focus: 0, loading: false }, store = new InlineInkStore(), src = store.record(PATH).strokes;
	const start = sums(lines.map((t) => tall(t)));
	src.push(...marks.map(([id, line, down, tool]) => strokeAt(id, start[line - 1]! + down, tool)));
	const pane = (i: number) => {
		const p = { map: at.doc.toJSON().map((t) => tall(t)), drawn: [1, at.doc.lines] as [number, number], anchors: null as unknown as LineAnchors };
		p.anchors = new LineAnchors((): LineLayout => ({
			lines: at.doc.lines, lineText: (n) => at.doc.line(n).text, lineTop: (n) => sums(p.map)[n - 1]!, pxPerWorld: 1, row: ROW,
			text: (n: number) => over(at.doc.line(n).text) + picture(at.doc.line(n).text) === 0,
		} as LineLayout), () => at.focus === i);
		p.anchors.setSignature(SIG);
		p.anchors.layoutChanged(PATH, src, "signature");
		return p;
	};
	const all = Array.from({ length: panes }, (_, i) => pane(i)), [first] = all;
	const read = (): void => {
		for (const { map, drawn: [from, to], anchors } of all) {
			let other = false;
			for (let n = from; n <= to; n++) {
				const h = tall(at.doc.line(n).text, at.loading);
				other ||= map[n - 1] !== h;
				map[n - 1] = h;
			}
			anchors.drawn(from, to, true, true);
			if (other) anchors.layoutChanged(PATH, src, "measure");
			else if (anchors.windowOpen) anchors.windowViewed(PATH, src);
			anchors.closeWindow(PATH, src);
			const tops = sums(map), boxes = new Map<number, number>();
			for (const n of anchors.boxLines(PATH, src, from, to)) boxes.set(n, tops[n - 1]! + over(at.doc.line(n).text));
			anchors.boxesRead(PATH, src, boxes, 1);
		}
	};
	const live = (id: string): InkStroke => src.find((s) => s.id === id)!;
	const take = (ids: string[], step: Map<string, StepLine>, was?: (s: InkStroke, i: number) => number): void =>
		all[at.focus]!.anchors.retake(PATH, src.filter((s) => ids.includes(s.id)), undefined, src, step, was);
	const note = {
		at, src, all, read, live,
		view: (from: number, to: number, i = -1): void => {
			all.forEach((p, k) => void ((i < 0 || i === k) && (p.drawn = [from, to])));
			read();
			read();
		},
		also: (): void => {
			all.push(pane(all.length));
			read();
			read();
		},
		change: (spec: ChangeSpec): void => {
			const before = at.doc, changes = ChangeSet.of(spec, before.length), touched = new Set<number>(), back = changes.invertedDesc;
			at.doc = changes.apply(before);
			changes.iterChangedRanges((_a, _b, from, to) => {
				for (let n = at.doc.lineAt(from).number; n <= at.doc.lineAt(to).number; n++) touched.add(n);
			});
			for (const p of all) {
				const was = p.map, more = at.doc.lines - before.lines;
				p.map = Array.from({ length: at.doc.lines }, (_, i) => touched.has(i + 1) ? guess(at.doc.line(i + 1).text) : was[before.lineAt(back.mapPos(at.doc.line(i + 1).from, 1)).number - 1]!);
				p.drawn = [p.drawn[0] === 1 ? 1 : p.drawn[0] + more, p.drawn[1] + more];
			}
			for (const p of all) {
				p.anchors.docChanged(PATH, src, before, changes, at.doc);
				const from = Math.max(p.drawn[0], p.anchors.changedLines.from), to = Math.min(p.drawn[1], p.anchors.changedLines.to);
				if (from <= to) p.anchors.drawn(from, to, false);
			}
		},
		put: (ids: string[], dx: number, dy: number): void => void store.moveStrokes(PATH, ids, dx, dy),
		move: (ids: string[], dx: number, dy: number): Moved => {
			const step = new Map<string, StepLine>();
			store.moveStrokes(PATH, ids, dx, dy);
			take(ids, step, (s) => s.bbox.y - dy);
			const go = (k: 1 | -1) => (): void => {
				store.moveStrokes(PATH, ids, k * dx, k * dy);
				take(ids, step);
			};
			return { ids, undo: go(-1), redo: go(1) };
		},
		turn: (ids: string[], scale: number, angle: number, [across, down]: readonly [number, number] = [0, 1], under = 0): Moved => {
			const step = new Map<string, StepLine>(), anchors = all[at.focus]!.anchors, b = ids.map((id) => live(id).bbox);
			const x = Math.min(...b.map((o) => o.x)), y = Math.min(...b.map((o) => o.y)), right = Math.max(...b.map((o) => o.x + o.width)), low = Math.max(...b.map((o) => o.y + o.height));
			const pivot = { x: x + across * (right - x), y: y + down * (low - y) + under + anchors.dyOf(live(ids[0]!)) };
			const edits = transformEdits(src, ids, { pivot, scale, angle }, (s) => anchors.dyOf(s), () => 0);
			const put = (shapes: readonly StrokeShape[]): void => store.rewriteStrokes(PATH, edits.strokeIds.map((id, i) => ({ id, shape: shapes[i]! })));
			put(edits.after);
			take(ids, step, (_, i) => edits.before[i]!.bbox.y);
			return { ids, undo: () => { put(edits.before); take(ids, step); }, redo: () => { put(edits.after); take(ids, step); } };
		},
		shown: (id: string): number[] => all.map(({ anchors }) => Math.round((live(id).bbox.y + anchors.dyOf(live(id))) * 100) / 100),
		tie: (id: string): unknown => (JSON.parse(serializePage(Object.assign(emptyPage("lasso-undo"), { strokes: src }))).strokes as InkStroke[]).find((s) => s.id === id)!.lineAnchor,
		alike: (id: string, twin: string, what: string): void => {
			expect.soft(note.shown(id), `${what}, shown`).toEqual(note.shown(twin));
			expect.soft(note.tie(id), `${what}, its tie`).toEqual(note.tie(twin));
		},
		whole: (id: string, twin: string, what: string): void => {
			note.alike(id, twin, what);
			read();
			note.alike(id, twin, `${what}, a frame later`);
			note.view(1, at.doc.lines);
			note.alike(id, twin, `${what}, all read`);
		},
	};
	read();
	for (const s of src) first!.anchors.anchorNew(PATH, s);
	first!.anchors.relist(src);
	read();
	read();
	note.view(...drawn);
	return note;
}
type Note = ReturnType<typeof open>;

const HIGH = [["a heading", "# a heading"], ["a picture", "!300 a picture"]] as const;
const lines = (high: string): string[] => [...[1, 2, 3].map((n) => `words ${n}`), high, ...[5, 6, 7, 8, 9, 10, 11, 12, 13].map((n) => `words ${n}`)];
const comesIn = (note: Note): void => {
	note.change({ from: note.at.doc.line(4).from, insert: "one more\nand one more\n" });
	note.read();
};
const STEPS: [string, (note: Note, ids: string[]) => Moved][] = [
	["moved up", (note, ids) => note.move(ids, 20, -48)],
	["moved down", (note, ids) => note.move(ids, 0, 60)],
	["moved to the side", (note, ids) => note.move(ids, 90, 0)],
	["pulled, and it goes up", (note, ids) => note.turn(ids, 1.8, 0, [0, 1], 30)],
	["turned", (note, ids) => note.turn(ids, 1, 0.9, [0, 1], 30)],
	["pulled at the lower right corner", (note, ids) => note.turn(ids, 1.8, 0, [0, 0])],
	["pulled at the lower left corner", (note, ids) => note.turn(ids, 1.8, 0, [1, 0])],
	["pulled at the upper right corner", (note, ids) => note.turn(ids, 1.8, 0, [0, 1])],
	["pulled at the upper left corner", (note, ids) => note.turn(ids, 1.8, 0, [1, 1])],
	["turned half round", (note, ids) => note.turn(ids, 1, Math.PI, [0.5, 0.5])],
];
const BETWEEN: [string, (note: Note) => void][] = [
	["nothing", () => undefined],
	["the lines over the pane are read", (note) => { note.view(1, 9); note.view(9, 14); }],
	["one more line comes in over the pane", (note) => { note.change({ from: note.at.doc.line(2).from, insert: "a third\n" }); note.read(); }],
	["the picture's or heading's line comes in anew", (note) => { note.change({ from: note.at.doc.line(6).from, insert: "x\n" }); note.read(); }],
	["letters typed in the words it stood at", (note) => { note.change({ from: note.at.doc.line(12).to, insert: " and more" }); note.read(); }],
	["Enter over it, in the pane", (note) => { note.change({ from: note.at.doc.line(11).from, insert: "\n" }); note.read(); }],
	["Enter over it, in the pane, and the note is saved", (note) => { note.change({ from: note.at.doc.line(11).from, insert: "\n" }); note.read(); note.tie("s"); }],
	["the line it stood at goes", (note) => { note.change({ from: note.at.doc.line(12).from, to: note.at.doc.line(13).from }); note.read(); }],
	["a change, before anything is read", (note) => note.change({ from: note.at.doc.line(1).to, insert: " and more" })],
];

describe.each(HIGH)("%s over the pane, guessed anew", (_, high) => {
	const MARKS: Parameters<typeof open>[2] = [["s", 10, 5], ["twin", 10, 5], ["other", 9, 5], ["t", 10, 5]];

	describe.each(STEPS)("ink %s", (_what, step) => {
		it.each(BETWEEN)("Undo, and between them: %s: it stands as its twin that never left", (_between, between) => {
			const note = open(lines(high), [8, 13], MARKS);
			comesIn(note);
			const m = step(note, ["s"]);
			between(note);
			m.undo();
			note.whole("s", "twin", "undone");
		});

		it.each(BETWEEN)("Undo, then %s, and Redo: it stands as its twin that was let go once", (_between, between) => {
			const note = open(lines(high), [8, 13], MARKS);
			comesIn(note);
			const m = step(note, ["s"]);
			step(note, ["t"]);
			m.undo();
			between(note);
			m.redo();
			note.whole("s", "t", "redone");
		});
	});

	it.each(STEPS)("two strokes in one lasso %s, undone, redone, undone: each with its twin every time", (_what, step) => {
		const note = open(lines(high), [8, 13], [["s", 10, 5], ["twin", 10, 5], ["t", 10, 5], ["s low", 12, 5], ["twin low", 12, 5], ["t low", 12, 5]]);
		comesIn(note);
		const m = step(note, ["s", "s low"]);
		step(note, ["t", "t low"]);
		for (const [go, twin, what] of [[m.undo, "twin", "undone"], [m.redo, "t", "redone"], [m.undo, "twin", "undone again"]] as const) {
			go();
			for (const low of ["", " low"]) note.alike(`s${low}`, `${twin}${low}`, `${what}${low}`);
		}
		for (const low of ["", " low"]) note.whole(`s${low}`, `twin${low}`, `at last${low}`);
	});

	it("put back by a step the anchors were not told of, and redone: tied to the line it is let go on, not to the one it left", () => {
		const note = open(lines(high), [8, 13], MARKS);
		comesIn(note);
		const m = note.move(["s"], 0, 60), { line } = note.tie("s") as { line: number };
		note.put(["s"], 0, -60);
		m.redo();
		expect((note.tie("s") as { line: number }).line).toBe(line);
	});

	it("two strokes moved, the first of them undone, redone and undone: with its twin, and the other where it was let go", () => {
		const note = open(lines(high), [8, 13], MARKS);
		comesIn(note);
		const m = note.move(["s"], 0, -30);
		note.move(["other"], 0, 40);
		const [other] = note.shown("other");
		m.undo();
		m.redo();
		m.undo();
		note.alike("s", "twin", "undone");
		expect.soft(note.shown("other"), "the other one").toEqual([other]);
		note.whole("s", "twin", "undone");
	});

	it("two panes, the lift in one, a line typed in the other over the pane: both show the undone ink with its twin", () => {
		const note = open(lines(high), [8, 13], MARKS, 2);
		comesIn(note);
		const m = note.move(["s"], 0, -48);
		note.at.focus = 1;
		note.change({ from: note.at.doc.line(2).from, insert: "typed there\n" });
		note.read();
		note.at.focus = 0;
		m.undo();
		note.whole("s", "twin", "undone");
	});

	it("a second pane opened after the lift, a line typed there over the first one's: the undone ink with its twin in both", () => {
		const note = open(lines(high), [8, 13], MARKS);
		comesIn(note);
		const m = note.move(["s"], 0, -48);
		note.also();
		note.at.focus = 1;
		note.change({ from: note.at.doc.line(2).from, insert: "typed there\n" });
		note.read();
		note.tie("s");
		note.at.focus = 0;
		m.undo();
		note.whole("s", "twin", "undone");
	});

	it("let go on the text of a line under a block, which is read; undone, the lines over the pane read, redone: with its twin that was let go once", () => {
		const note = open(lines(high).map((s) => (s === "words 8" ? "^60 words 8" : s)), [8, 13], MARKS);
		comesIn(note);
		const dy = sums(note.all[0]!.map)[9]! + 60 + 8 - note.live("s").bbox.y, m = note.move(["s"], 0, dy);
		note.move(["t"], 0, dy);
		expect((note.tie("s") as { line: number }).line, "premise: on the block's line").toBe(10);
		note.read();
		note.read();
		m.undo();
		note.view(1, 9);
		note.view(10, 15);
		m.redo();
		note.whole("s", "t", "redone");
	});

	it("a highlight moved and undone", () => {
		const note = open(lines(high), [8, 13], [["s", 10, 12, "highlighter"], ["twin", 10, 12, "highlighter"], ["other", 9, 5]]);
		comesIn(note);
		const m = note.move(["s"], 0, -48);
		m.undo();
		note.whole("s", "twin", "undone");
	});

	it("rubbed out after the move, and all of it undone", () => {
		const note = open(lines(high), [8, 13], MARKS);
		comesIn(note);
		const m = note.move(["s"], 0, -48), s = note.live("s"), i = note.src.indexOf(s);
		note.src.splice(i, 1);
		note.read();
		note.change({ from: note.at.doc.line(2).from, insert: "a third\n" });
		note.read();
		note.src.splice(i, 0, s);
		note.read();
		m.undo();
		note.whole("s", "twin", "undone");
	});
});

describe("every line read", () => {
	it.each(STEPS)("ink %s, undone, redone: with its twins", (_, step) => {
		const note = open(lines("# a heading"), [1, 13], [["s", 10, 5], ["twin", 10, 5], ["t", 10, 5]]), m = step(note, ["s"]);
		step(note, ["t"]);
		m.undo();
		note.whole("s", "twin", "undone");
		m.redo();
		note.whole("s", "t", "redone");
	});

	it.each([["undone", 1], ["undone and redone", 2]] as const)("a picture comes in over the ink and loads after the step is %s: with its twin that never left, or that was let go once", (what, times) => {
		const note = open(lines("words 4"), [1, 13], [["s", 10, 5], ["twin", 10, 5], ["t", 10, 5]]);
		note.at.loading = true;
		note.change({ from: note.at.doc.line(8).from, insert: "!100 a photo\n" });
		note.read();
		note.read();
		const m = note.move(["s"], 0, -12), [y] = note.shown("twin");
		note.move(["t"], 0, -12);
		m.undo();
		if (times === 2) m.redo();
		note.at.loading = false;
		note.whole("s", times === 1 ? "twin" : "t", what);
		expect.soft(note.shown("twin"), "premise: ink that was there before the picture stands").toEqual([y]);
		expect.soft(note.shown("t"), "premise: ink let go after it came goes with its words").not.toEqual([y! - 12]);
	});

	it("let go on a line with a block over its text whose place on the screen nobody read, undone, redone, and it is read: the ink stands", () => {
		const note = open([...[1, 2, 3, 4, 5].map((n) => `words ${n}`), "^60 under a block", ...[7, 8, 9].map((n) => `words ${n}`)], [1, 9], [["s", 9, 5], ["twin", 9, 5]]);
		const m = note.move(["s"], 0, -48 - 5 - ROW + 10), [y] = note.shown("s");
		m.undo();
		m.redo();
		expect.soft((note.tie("s") as { line: number }).line, "premise: on the block's line").toBe(6);
		expect.soft(note.shown("s"), "redone").toEqual([y]);
		note.read();
		note.read();
		expect.soft(note.shown("s"), "read").toEqual([y]);
	});
});

it("more ink than is carried, in many steps: the newest step's ink stands with its twin, one of the oldest is tied where it is shown, as before", () => {
	const note = open(lines("# a heading"), [8, 13], [["s", 10, 5], ["twin", 10, 5], ...Array.from({ length: 600 }, (_, i) => [`many ${i}`, 9, 5] as [string, number, number])]);
	comesIn(note);
	const many = note.src.filter((s) => s.id.startsWith("many")).map((s) => s.id), old = note.move(["twin"], 0, -20);
	note.move(many, 0, 5);
	note.move(many, 0, 5);
	const { steps } = note.all[0]!.anchors as unknown as { steps: Map<unknown, Map<string, unknown>> };
	expect([...steps.values()].map((e) => e.size), "the steps carried").toEqual([600]);
	const [y] = note.shown("twin");
	old.undo();
	expect(note.shown("twin")).toEqual([y! + 20]);
});
