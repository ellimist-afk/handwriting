import { describe, expect, it } from "vitest";
import { Text, type TransactionSpec } from "@codemirror/state";
import { inlineInk } from "./InkOverlayRegistry";
import { attachPinsOf, PIN_LIFT_PX } from "./AttachDecoration";
import { invertInkOp, type InkOp } from "./InkHistory";
import { doc, line, record, ring, tapRig, type RigOpts } from "./attachTapRig.test.util";
import { targetAt, type AttachmentRecord } from "./InkAttachments";

const G1 = ["c1", "c2"];
const CHAR = 14, LEFT = 10;
const ZOOMS = [1, 2];

type Pt = { x: number; y: number };

interface Geo {
	pitch: number;
	down: number;
	tall: number;
	wrap: boolean;
	text?: Text;
}
const LOOSE: Geo = { pitch: 40, down: 4, tall: 24, wrap: false };
const TIGHT: Geo = { pitch: 24, down: 2.5, tall: 19, wrap: true };
const WRAP_AT = 5;

const textOf = (g: Geo) => g.text ?? doc;
const rowsIn = (g: Geo, n: number) => (g.wrap && textOf(g).line(n).length > 0 ? 2 : 1);
const blockTopOf = (g: Geo, n: number) => {
	let top = 0;
	for (let k = 1; k < n; k++) top += rowsIn(g, k) * g.pitch;
	return top;
};
const lineAtHeight = (g: Geo, h: number) => {
	let n = 1;
	while (n < textOf(g).lines && blockTopOf(g, n + 1) <= h) n++;
	return n;
};
const PITCH = LOOSE.pitch, LETTERS_DOWN = LOOSE.down;
const lineTop = (n: number) => blockTopOf(LOOSE, n);

function placeOf(g: Geo, pos: number) {
	const l = textOf(g).lineAt(pos), col = pos - l.from, second = g.wrap && col >= WRAP_AT;
	const top = blockTopOf(g, l.number) + (second ? g.pitch : 0) + g.down;
	return { left: LEFT + (second ? col - WRAP_AT : col) * CHAR, top, bottom: top + g.tall };
}

const wordOn = (n: number, col: number, text: string, note: Text = doc) => ({ kind: "range", from: note.line(n).from + col, to: note.line(n).from + col + text.length, text });
const WORDS_X = 140;

function hookRig(path: string, zoom: number, opts: RigOpts = {}, geo: Geo = LOOSE) {
	const r = tapRig(path, opts);
	const t = textOf(geo);
	const block = (n: number) => ({ top: blockTopOf(geo, n), bottom: blockTopOf(geo, n + 1) });
	Object.assign((r.overlay as unknown as { view: object }).view, {
		...(geo.text ? { state: { doc: geo.text } } : {}),
		scaleY: 1,
		defaultLineHeight: geo.pitch * zoom,
		viewport: { from: 0, to: t.length },
		lineBlockAt: (pos: number) => block(t.lineAt(pos).number),
		lineBlockAtHeight: (h: number) => {
			const l = t.line(lineAtHeight(geo, h));
			return { from: l.from, to: l.to, ...block(l.number) };
		},
		coordsAtPos: (pos: number) => {
			const p = placeOf(geo, pos);
			return { left: p.left * zoom, right: p.left * zoom, top: p.top * zoom, bottom: p.bottom * zoom };
		},
		requestMeasure: (req: { read: () => unknown; write: (m: unknown) => void }) => req.write(req.read()),
	});
	Object.assign(r.overlay, {
		cssScale: zoom,
		scale: zoom,
		fontZoom: 1,
		container: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
		inkInputPanX: () => 0,
		inkInputPanY: () => 0,
		pinchHeld: () => false,
		frame: { locked: true, begin: () => {}, end: () => {} },
		followRefAt: (pos: number) => ({ x: placeOf(geo, pos).left, y: placeOf(geo, pos).top }),
		endLiveGestureForHistory: () => {},
		repaintPath: () => {},
		lineAnchorsMoved: () => {},
		currentIndexes: () => [],
		frontierCache: { invalidate: () => {} },
	});
	r.anchors.follow.layoutChanged();
	r.anchors.follow.measure({
		inView: () => true,
		refAt: (pos: number) => ({ x: placeOf(geo, pos).left, y: placeOf(geo, pos).top }),
		blockTop: (pos: number) => blockTopOf(geo, t.lineAt(pos).number),
	});
	const o = r.overlay as unknown as { lassoDown(s: object, input: string): void; lassoMove(s: object[]): void; lassoUp(): void };
	const sample = (x: number, y: number) => ({ x, y, pressure: 0.5, timestamp: 0, tiltX: 0, tiltY: 0 });
	const drag = (x0: number, y0: number, x1: number, y1: number, input: "pen" | "mouse") => {
		o.lassoDown(sample(x0, y0), input);
		r.calls.length = 0;
		o.lassoMove([sample((x0 + x1) / 2, y0 + (y1 - y0) / 2)]);
		o.lassoMove([sample(x1, y1)]);
		const drawn = r.calls.filter((c) => c.startsWith("pin ")).pop();
		o.lassoUp();
		return drawn;
	};
	const drawnPin = (): Pt | null => {
		const c = r.calls.filter((s) => s.startsWith("pin ")).pop();
		if (!c) return null;
		const n = c.slice(4).split(",").map(Number);
		return { x: n[0]!, y: n[1]! };
	};
	const dragThrough = (from: Pt, moves: readonly Pt[], input: "pen" | "mouse" | "touch"): (Pt | null)[] => {
		o.lassoDown(sample(from.x, from.y), input);
		const drawn = moves.map((m) => {
			r.calls.length = 0;
			o.lassoMove([sample(m.x, m.y)]);
			return drawnPin();
		});
		o.lassoUp();
		return drawn;
	};
	const group = (id: string) => inlineInk.attachments(path).find((a) => a.id === id) as AttachmentRecord;
	const pins = () => attachPinsOf(r.overlay as never, inlineInk.attachments(path), inlineInk.strokes(path), inlineInk.generation(path));
	return { ...r, drag, dragThrough, group, pins };
}

const settle = async () => { for (let i = 0; i < 3; i++) await Promise.resolve(); };

const lift = (zoom: number) => PIN_LIFT_PX / zoom;

function heldStrokes() {
	return [ring("c1", 40, 131, 160, 36), line("c2", 70, 160, 60), ring("d1", 10, 340, 160, 36), line("d2", 40, 370, 60), line("free", 10, 780, 160)];
}

describe("a following group's pin hooks the words under its tip", () => {
	it.each(ZOOMS)("zoom %d: a flat drag along line 3 keeps line 3 (line 2 is right above it)", async (zoom) => {
		const r = hookRig(`hook-flat-${zoom}.md`, zoom);
		r.selection.selectExactly(G1);
		r.redraw();
		const at = { x: LEFT, y: lineTop(3) + LETTERS_DOWN };
		expect(r.pins(), "premise: the pin's point is the top-left of line 3's first letter").toEqual([{ id: "g1", at, held: false }]);
		const head = { x: at.x, y: at.y - lift(zoom) };
		expect(head.y < lineTop(3), "premise: the head is over line 2").toBe(true);
		const drawn = r.drag(head.x, head.y, WORDS_X, head.y, "pen");
		expect(drawn, "premise: the dragged pin is drawn with its tip on line 3, under the contact").toBe(`pin ${WORDS_X},${at.y}`);
		await settle();
		expect(r.group("g1").target, "the hook: line 3's word under the tip").toMatchObject(wordOn(3, 7, "words"));
	});

	it.each(ZOOMS)("zoom %d: a drag one line up takes line 2", async (zoom) => {
		const r = hookRig(`hook-up-${zoom}.md`, zoom);
		r.selection.selectExactly(G1);
		r.redraw();
		const at = { x: LEFT, y: lineTop(3) + LETTERS_DOWN };
		expect(r.pins(), "premise: the pin's point").toEqual([{ id: "g1", at, held: false }]);
		const head = { x: at.x, y: at.y - lift(zoom) };
		const drawn = r.drag(head.x, head.y, WORDS_X, head.y - PITCH, "pen");
		expect(drawn, "premise: the dragged pin's tip is on line 2").toBe(`pin ${WORDS_X},${at.y - PITCH}`);
		await settle();
		expect(r.group("g1").target, "the hook: line 2's word under the tip").toMatchObject(wordOn(2, 7, "words"));
	});
});

describe("a held group's pin hooks the words under its tip", () => {
	it.each(ZOOMS)("zoom %d: a flat drag along line 4 keeps line 4 (line 3 is right above it)", async (zoom) => {
		const r = hookRig(`hook-held-flat-${zoom}.md`, zoom, { held: ["g1"], strokes: heldStrokes() });
		r.redraw();
		r.paint("all");
		const at = { x: 38 - 14 / zoom, y: 129 - 8 / zoom };
		expect(r.pins(), "premise: the held pin's point is just below line 4's top").toEqual([{ id: "g1", at, held: true }]);
		expect(at.y > lineTop(4), "premise: the point is on line 4").toBe(true);
		const head = { x: at.x, y: at.y - lift(zoom) };
		expect(head.y < lineTop(4), "premise: the head is over line 3").toBe(true);
		const drawn = r.drag(head.x, head.y, WORDS_X, head.y, "mouse");
		expect(drawn, "premise: the dragged pin's tip is on line 4").toBe(`pin ${WORDS_X},${at.y}`);
		await settle();
		expect(r.group("g1").target, "the hook: line 4's word under the tip").toMatchObject(wordOn(4, 7, "words"));
	});

	it.each(ZOOMS)("zoom %d: a drag one line up takes line 3", async (zoom) => {
		const r = hookRig(`hook-held-up-${zoom}.md`, zoom, { held: ["g1"], strokes: heldStrokes() });
		r.redraw();
		r.paint("all");
		const at = { x: 38 - 14 / zoom, y: 129 - 8 / zoom };
		expect(r.pins(), "premise: the held pin's point").toEqual([{ id: "g1", at, held: true }]);
		const head = { x: at.x, y: at.y - lift(zoom) };
		const drawn = r.drag(head.x, head.y, WORDS_X, head.y - PITCH, "mouse");
		expect(drawn, "premise: the dragged pin's tip is on line 3").toBe(`pin ${WORDS_X},${at.y - PITCH}`);
		await settle();
		expect(r.group("g1").target, "the hook: line 3's word under the tip").toMatchObject(wordOn(3, 7, "words"));
	});
});

const TIGHT_ZOOMS = [1, 0.5];
const X_DROP = 60;
const DOC = doc.toString();
type Row = "first" | "middle";
const ROW_AT: Record<Row, Pt> = { first: { x: LEFT, y: 96 + 2.5 }, middle: { x: LEFT, y: 120 + 2.5 } };
const ROW_WORD: Record<Row, ReturnType<typeof wordOn>> = { first: wordOn(3, 0, "line"), middle: wordOn(3, 7, "words") };
const ROW_ABOVE: Record<Row, ReturnType<typeof wordOn>> = { first: wordOn(2, 7, "words"), middle: wordOn(3, 0, "line") };

function middleRowGroups(): AttachmentRecord[] {
	const l = doc.line(3);
	return [{ ...record("g1", G1, "line 3 words"), target: targetAt(DOC, l.from + WRAP_AT, l.to, "range") }, record("g2", ["d1", "d2"], "line 10 words")];
}

function tightRig(path: string, zoom: number, row: Row) {
	const r = hookRig(path, zoom, row === "middle" ? { attachments: middleRowGroups() } : {}, TIGHT);
	r.selection.selectExactly(G1);
	r.redraw();
	const at = ROW_AT[row];
	expect(r.pins(), `premise: the pin's point is the first letter of line 3's ${row} row`).toEqual([{ id: "g1", at, held: false }]);
	return { ...r, at, head: { x: at.x, y: at.y - lift(zoom) } };
}

const near = (got: Pt | null | undefined, want: Pt, what: string) => {
	expect(got, `${what}: a pin is drawn`).toBeTruthy();
	expect(got!.x, `${what}, x`).toBeCloseTo(want.x, 9);
	expect(got!.y, `${what}, y`).toBeCloseTo(want.y, 9);
};

const ops = (spec: TransactionSpec): InkOp[] => [spec.effects ?? []].flat().map((e) => (e as { value: InkOp }).value);
const steps = (sent: TransactionSpec[]) => sent.filter((spec) => ops(spec).some((op) => typeof (op as { type?: unknown } | null)?.type === "string"));

describe("TIGHT: the hook takes the row whose letters' top is nearest the pin's point", () => {
	const drift = TIGHT_ZOOMS.flatMap((zoom) => (["first", "middle"] as const).flatMap((row) => [-3, 3].map((px) => ({ zoom, row, px }))));
	it.each(drift)("zoom $zoom, the pin on line 3's $row row, a drag along it ending $px px down (minus is up): that row's word", async ({ zoom, row, px }) => {
		const r = tightRig(`hook-drift-${row}-${zoom}-${px}.md`, zoom, row);
		const d = px / zoom;
		const drawn = r.dragThrough(r.head, [{ x: (r.head.x + X_DROP) / 2, y: r.head.y + d / 2 }, { x: X_DROP, y: r.head.y + d }], "pen");
		near(drawn[1], { x: X_DROP, y: r.at.y + d }, "premise: the pin is drawn at its point at the press plus the move");
		await settle();
		expect(r.group("g1").target, `the hook: the ${row} row's word at the pin's point`).toMatchObject(ROW_WORD[row]);
	});

	const over = TIGHT_ZOOMS.flatMap((zoom) => (["first", "middle"] as const).map((row) => ({ zoom, row })));
	it.each(over)("zoom $zoom, the pin on line 3's $row row, a drag ending 0.6 of a row up: the row above's word", async ({ zoom, row }) => {
		const r = tightRig(`hook-over-${row}-${zoom}.md`, zoom, row);
		const d = -0.6 * TIGHT.pitch;
		const drawn = r.dragThrough(r.head, [{ x: (r.head.x + X_DROP) / 2, y: r.head.y + d / 2 }, { x: X_DROP, y: r.head.y + d }], "pen");
		near(drawn[1], { x: X_DROP, y: r.at.y + d }, "premise: the pin is drawn at its point at the press plus the move");
		await settle();
		expect(r.group("g1").target, "the hook: the row above's word").toMatchObject(ROW_ABOVE[row]);
	});
});

const BLANK_LINE_2 = Text.of(Array.from({ length: doc.lines }, (_, i) => (i === 1 ? "" : doc.line(i + 1).text)));
const TIGHT_BLANK: Geo = { ...TIGHT, text: BLANK_LINE_2 };

function blankLineGroups(): AttachmentRecord[] {
	const s = BLANK_LINE_2.toString(), all = (n: number) => targetAt(s, BLANK_LINE_2.line(n).from, BLANK_LINE_2.line(n).to, "range");
	return [{ ...record("g1", G1, "line 3 words"), target: all(3) }, { ...record("g2", ["d1", "d2"], "line 10 words"), target: all(10) }];
}

function firstLineGroups(): AttachmentRecord[] {
	return [record("g1", G1, "line 1 words"), record("g2", ["d1", "d2"], "line 10 words")];
}

const EDGE = {
	blank: { geo: TIGHT_BLANK, groups: blankLineGroups, line: 3, at: { x: LEFT, y: 72 + 2.5 } },
	top: { geo: TIGHT, groups: firstLineGroups, line: 1, at: { x: LEFT, y: 2.5 } },
};

function edgeRig(path: string, zoom: number, edge: keyof typeof EDGE) {
	const e = EDGE[edge];
	const r = hookRig(path, zoom, { attachments: e.groups() }, e.geo);
	r.selection.selectExactly(G1);
	r.redraw();
	expect(blockTopOf(e.geo, e.line) + e.geo.down, `premise: line ${e.line}'s first row's letters' top`).toBe(e.at.y);
	expect(r.pins(), `premise: the pin's point is the first letter of line ${e.line}'s first row`).toEqual([{ id: "g1", at: e.at, held: false }]);
	return { ...r, at: e.at, head: { x: e.at.x, y: e.at.y - lift(zoom) } };
}

describe("TIGHT: a paragraph's first row keeps the hook when the drift takes the pin's point off the note's text", () => {
	const zooms = TIGHT_ZOOMS.map((zoom) => ({ zoom }));
	it.each(zooms)("zoom $zoom, the pin on line 3's first row right under an empty line 2, a flat drag ending 3 px up: that row's word", async ({ zoom }) => {
		const r = edgeRig(`hook-blank-above-${zoom}.md`, zoom, "blank");
		const d = -3 / zoom, y = r.at.y + d;
		expect(BLANK_LINE_2.line(2).length === 0 && y >= blockTopOf(TIGHT_BLANK, 2) && y < blockTopOf(TIGHT_BLANK, 3), "premise: the point at the drop is over the empty line 2").toBe(true);
		const drawn = r.dragThrough(r.head, [{ x: (r.head.x + X_DROP) / 2, y: r.head.y + d / 2 }, { x: X_DROP, y: r.head.y + d }], "pen");
		near(drawn[1], { x: X_DROP, y }, "premise: the pin is drawn at its point at the press plus the move");
		await settle();
		expect(r.group("g1").target, "the hook: line 3's first row's word at the pin's point").toMatchObject(wordOn(3, 0, "line", BLANK_LINE_2));
	});

	it.each(zooms)("zoom $zoom, the pin on line 1's first row, a flat drag ending 3 px up, over the note's top: that row's word", async ({ zoom }) => {
		const r = edgeRig(`hook-note-top-${zoom}.md`, zoom, "top");
		const d = -3 / zoom, y = r.at.y + d;
		expect(y < blockTopOf(TIGHT, 1), "premise: the point at the drop is above line 1").toBe(true);
		const drawn = r.dragThrough(r.head, [{ x: (r.head.x + X_DROP) / 2, y: r.head.y + d / 2 }, { x: X_DROP, y: r.head.y + d }], "pen");
		near(drawn[1], { x: X_DROP, y }, "premise: the pin is drawn at its point at the press plus the move");
		await settle();
		expect(r.group("g1").target, "the hook: line 1's first row's word at the pin's point").toMatchObject(wordOn(1, 0, "line"));
	});
});

describe("TIGHT: the grab offset is kept, so the pin does not jump and hooks by its own point", () => {
	const low = TIGHT_ZOOMS.flatMap((zoom) => [{ zoom, input: "touch" as const, px: 19 }, { zoom, input: "pen" as const, px: 8 }]);
	it.each(low)("zoom $zoom, a $input pressed $px px below the head's centre, a flat drag: the word on the pin's own row", async ({ zoom, input, px }) => {
		const r = tightRig(`hook-low-${input}-${zoom}.md`, zoom, "first");
		const from = { x: r.head.x, y: r.head.y + px / zoom };
		r.dragThrough(from, [{ x: from.x + 25, y: from.y }, { x: X_DROP, y: from.y }], input);
		await settle();
		expect(r.group("g1").target, "the hook: the row under the pin's point, not under the contact").toMatchObject(ROW_WORD.first);
	});

	it.each(low)("zoom $zoom, a $input pressed $px px below the head's centre: no jump at the first frame; the hook is the word under the pin drawn at the lift", async ({ zoom, input, px }) => {
		const r = tightRig(`hook-nojump-${input}-${zoom}.md`, zoom, "first");
		const from = { x: r.head.x, y: r.head.y + px / zoom };
		const drawn = r.dragThrough(from, [{ x: from.x + 30, y: from.y }, { x: X_DROP, y: from.y }], input);
		near(drawn[0], { x: r.at.x + 30, y: r.at.y }, "no jump: at the first frame past the pad the pin is its point at the press plus the move");
		near(drawn[1], { x: X_DROP, y: r.at.y }, "the pin drawn at the lift");
		await settle();
		expect(r.group("g1").target, "the hook: the word under the pin drawn at the lift").toMatchObject(ROW_WORD.first);
	});

	it("zoom 1, a flat drag on line 3's first row: one history step, the attach alone, whose undo puts the old hook back", async () => {
		const r = tightRig("hook-undo.md", 1, "first");
		const old = r.group("g1").target;
		r.dragThrough(r.head, [{ x: (r.head.x + X_DROP) / 2, y: r.head.y }, { x: X_DROP, y: r.head.y }], "pen");
		await settle();
		expect(r.group("g1").target, "the hook: the first row's word").toMatchObject(ROW_WORD.first);
		const s = steps(r.sent);
		expect(s, "one history step").toHaveLength(1);
		const step = ops(s[0]!);
		expect(step.map((op) => op.type), "the step is the attach alone").toEqual(["attach"]);
		const undo = invertInkOp(step[0]!) as { after: AttachmentRecord | null };
		expect(undo.after?.target, "its undo puts the old hook back").toEqual(old);
	});
});
