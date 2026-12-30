import { afterAll, beforeAll, expect, it } from "vitest";
import type { Disk } from "./rowsAbovePage";
import { byHand, INKED, inked, OPENED, pool, RIGHT, start, stop, unlike, walk, type Hand, type Off, type Way } from "./rowsAboveRig";

const kind = "no line", WAYS: Way[] = [
	...[1000, 2000, 3000, 4000].flatMap((pen): Way[] => [{ name: "opened where it was left", kind, opens: { how: "left", pen } }]),
	{ name: "opened by a link to a heading", kind, opens: { how: "link", line: 695, pen: 3000 } },
	{ name: "opened where it was left", kind, opens: { how: "left" } },
	{ name: "opened where it was left", kind, opens: { how: "left", canvas: true } },
	{ name: "opened at its top, and a link followed in it", kind, opens: { how: "jump", line: 695 } },
];
type Walked = Awaited<ReturnType<typeof walk>> & { hand: Hand; first: number[]; saved: number[] };
const widths = (disk: Disk): number[] => Object.values(disk).flatMap((page) => { const { columnRefPx } = JSON.parse(page) as { columnRefPx?: number }; return columnRefPx === undefined ? [] : [columnRefPx]; });
let walked: Map<Way, Promise<Walked>>;
beforeAll(async () => { await start(); walked = pool(WAYS, async (way) => { const first = widths(await inked(way)), is = await walk(way); return { ...is, first, saved: widths(is.left), hand: await byHand(way) }; }); }, 120_000);
afterAll(stop);

const right = (off: number[]) => off.map((v) => (Math.abs(v) <= RIGHT ? 0 : v)), ABOVE = INKED.filter((n) => n < OPENED);
it.each(WAYS.map((w) => [w.name, w.opens.canvas ? "on" : "off", w.opens.pen === undefined ? "after a rest" : `${w.opens.pen} ms after the ink had come`, w] as const))("a note %s, Infinite canvas %s, its file without a width, a stroke written beside old ink %s: both stay together and on their rows", async (name, _canvas, when, way) => {
	const w = await walked.get(way)!, read = way.opens.pen === undefined || way.opens.pen >= 3000;
	console.log(`WIDTH ${name}, ${when}: at first ${JSON.stringify(w.first)}, with the stroke ${JSON.stringify(w.saved)}; old strokes with a line in the file ${Object.entries(w.kept).filter(([id, k]) => id.startsWith("old-") && k.line).length} of ${INKED.length}`);
	expect(w.first, "premise: the file has no width").toEqual([]);
	for (const [at, off] of [["two seconds later", w.rested], ["the note gone through", w.through], ["opened anew", w.anew]] as [string, Off][]) {
		expect.soft(right(off.row), `${at}: off the row it was written over, px`).toEqual(off.row.map(() => 0));
		if (read) expect.soft(right(off.beside), `${at}: off its place beside the old ink, px`).toEqual(off.beside.map(() => 0));
	}
	expect.soft(w.is.moved, "the furthest the pane's first row went in a painted picture, px").toBeLessThanOrEqual(0.5);
	if (way.opens.pen === undefined) expect.soft(w.is.writes, "saved while nobody touched anything").toBe(0);
	expect.soft(w.olds.map(({ row, down }, i) => (row === w.hand.olds[i]!.row ? right([down - w.hand.olds[i]!.down])[0] : [row, w.hand.olds[i]!.row])), "how far four old strokes stand, the note gone through, from where they stand after a slow way down by hand, px").toEqual([0, 0, 0, 0]);
	if (read) expect.soft(ABOVE.filter((n) => w.held[`old-${n}`] === n).length, "of the 30 old strokes above the pane, how many have their own row's line two seconds later").toBe(30);
	expect.soft(unlike(w.kept, w.hand, ABOVE).filter((id) => w.kept[id]?.line || w.kept[id]?.rest !== w.hand.kept[id]?.rest), "old ink above that is in the file with another line than after a slow way down by hand, or changed").toEqual([]);
}, 600_000);
