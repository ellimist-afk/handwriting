import { afterAll, beforeAll, expect, it } from "vitest";
import { byHand, INKED, OPENED, pool, RIGHT, start, stop, unlike, walk, type Hand, type Off, type Way } from "./rowsAboveRig";

const NO = "no line", ELSEWHERE = "a line, and rows put in above it elsewhere", WIDTH = "a line for another width", SIZE = "a line for another text size";
const RESTED: Way[] = [
	{ name: "opened where it was left", kind: NO, opens: { how: "left" } },
	{ name: "opened by a link to a heading", kind: NO, opens: { how: "link", line: 695 } },
	{ name: "opened at its top, and a link followed in it", kind: NO, opens: { how: "jump", line: 695 } },
	{ name: "opened at its top, and scrolled down in one go", kind: NO, opens: { how: "bar" } },
	{ name: "opened in a tab behind another, which comes to the front", kind: NO, opens: { how: "left", behind: true } },
	{ name: "opened where it was left", kind: NO, opens: { how: "left", canvas: true } },
	{ name: "opened at its top, and a link followed in it", kind: NO, opens: { how: "jump", line: 695, canvas: true } },
];
const LEFT_ALONE: Way[] = [
	{ name: "opened where it was left", kind: ELSEWHERE, opens: { how: "left" } },
	{ name: "opened by a link to a heading", kind: ELSEWHERE, opens: { how: "link", line: 691 } },
	{ name: "opened where it was left", kind: ELSEWHERE, opens: { how: "left", canvas: true } },
	{ name: "opened where it was left", kind: WIDTH, opens: { how: "left" } },
	{ name: "opened at its top, and a link followed in it", kind: WIDTH, opens: { how: "jump", line: 695 } },
	{ name: "opened where it was left", kind: SIZE, opens: { how: "left" } },
	{ name: "opened by a link to a heading", kind: SIZE, opens: { how: "link", line: 695 } },
	{ name: "opened in a second pane where it was left", kind: NO, opens: { how: "left", second: true } },
];
const AT_ONCE: Way[] = [
	{ name: "opened where it was left", kind: NO, opens: { how: "left", pen: 0 } },
	{ name: "opened where it was left", kind: NO, opens: { how: "left", pen: 100 } },
	{ name: "opened where it was left", kind: NO, opens: { how: "left", pen: 499 } },
	{ name: "opened where it was left", kind: NO, opens: { how: "left", canvas: true, pen: 0 } },
	{ name: "opened at its top, and a link followed in it", kind: NO, opens: { how: "jump", line: 695, pen: 0 } },
];
type Walked = Awaited<ReturnType<typeof walk>> & { hand: Hand };
let walked: Map<Way, Promise<Walked>>;
beforeAll(async () => { await start(); walked = pool([...RESTED, ...AT_ONCE, ...LEFT_ALONE], async (way) => ({ ...await walk(way), hand: await byHand(way) })); }, 120_000);
afterAll(stop);

const right = (off: number[]) => off.map((v) => (Math.abs(v) <= RIGHT ? 0 : v)), ROWS_ABOVE = INKED.filter((n) => n < OPENED);
const names = (ways: Way[]) => ways.map((w) => [w.name, w.kind, w.opens.canvas ? "on" : "off", w.opens.pen ?? 0, w] as const);
const times = (w: Walked): [string, Off][] => [["two seconds later", w.rested], ["the note gone through", w.through], ["opened anew", w.anew]];
const untouched = (w: Walked) => expect.soft(Object.keys(w.was).filter((id) => w.was[id]!.points.length < 60 || w.kept[id]?.points !== w.was[id]!.points), "old strokes whose points are not as they were, to the byte").toEqual([]);
const asByHand = (w: Walked) => expect.soft(w.olds.map(({ row, down }, i) => (row === w.hand.olds[i]!.row ? right([down - w.hand.olds[i]!.down])[0] : [row, w.hand.olds[i]!.row])), "how far four old strokes stand, the note gone through, from where they stand after a slow way down by hand, px").toEqual([0, 0, 0, 0]);

it.each(names(RESTED))("a note %s, far down; its old ink with %s; Infinite canvas %s: strokes written after a rest, over old ink, beside it and on a row of their own, stay on their row and beside it", async (_name, _kind, _canvas, _pen, way) => {
	const w = await walked.get(way)!;
	for (const [when, off] of times(w)) {
		expect.soft(right(off.row), `${when}: off the row it was written over, px, [over old ink, beside it, alone]`).toEqual([0, 0, 0]);
		expect.soft(right(off.beside), `${when}: off its place beside the old ink, px, [over it, beside it]`).toEqual([0, 0]);
	}
	expect.soft(right(w.other), "the same in the pane the note was open in before").toEqual(w.other.map(() => 0));
	expect.soft(w.is.moved, "the furthest the pane's first row went in a painted picture, px").toBeLessThanOrEqual(0.5);
	expect.soft(w.is.writes, "saved while nobody touched anything").toBe(0);
	untouched(w); asByHand(w);
	expect.soft(unlike(w.kept, w.hand, ROWS_ABOVE), `old ink above that is not in the file as after a slow way down by hand, of ${ROWS_ABOVE.length}`).toEqual([]);
}, 600_000);

it.each(names(LEFT_ALONE))("a note %s, far down; its old ink with %s; Infinite canvas %s: nothing is read, and the ink keeps its place and its line", async (_name, _kind, _canvas, _pen, way) => {
	const w = await walked.get(way)!, line = (kept: typeof w.kept) => Object.keys(w.was).map((id) => kept[id]?.line);
	expect.soft(w.is.moved, "the furthest the pane's first row went in a painted picture, px").toBeLessThanOrEqual(0.5);
	expect.soft(w.is.writes, "saved while nobody touched anything").toBe(0);
	expect.soft(line(w.kept), "the lines of the old ink in the file, after a stroke was saved").toEqual(line(w.was));
	untouched(w); asByHand(w);
}, 600_000);

it.each(names(AT_ONCE))("a note %s, far down; its old ink with %s; Infinite canvas %s: strokes written %i ms after that ink has come stay on their row", async (_name, _kind, _canvas, pen, way) => {
	const w = await walked.get(way)!, [first] = w.is.once;
	if (pen === 0) expect(first!.held, "premise: the rows above were not read yet as the first stroke was made, or this measures nothing").toBe(0);
	for (const [when, off] of times(w)) {
		expect.soft(right(off.row), `${when}: off the row it was written over, px, [beside old ink, alone]`).toEqual([0, 0]);
		if (first!.held) expect.soft(right(off.beside), `${when}: the rows above were read before the pen was lifted: off its place beside the old ink, px`).toEqual([0]);
	}
	untouched(w); asByHand(w);
}, 600_000);
