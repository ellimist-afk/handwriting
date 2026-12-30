import { afterAll, beforeAll, expect, it } from "vitest";
import { asItStood, OPENED, ROW, start, stop, TOP, twoStrokes, walked, type Call, type Way } from "./movedLineRig";

beforeAll(start, 180_000);
afterAll(() => stop());

const LINE = "\nA line more", RESTED = 4000;
const typed = (at: number, letters: string) => async (ml: Call): Promise<void> => {
	await ml("rest", 1500);
	if (at < OPENED - 20) await ml("jump", at);
	await ml("type", at, letters);
	await ml("rest", RESTED);
};
const andAStroke = async (ml: Call): Promise<void> => { await ml("rest", 1500); await ml("jump", TOP); await ml("type", TOP, LINE); await ml("jump", ROW); await ml("pen", ROW + 5); await ml("rest", 1500); };
const WAYS: Way[] = [
	{ name: "a line typed far above", more: 1, writes: 1, act: typed(TOP, LINE) },
	{ name: "a line typed far above, long paragraphs between that were never drawn", wrapped: true, more: 1, writes: 1, act: typed(TOP, LINE) },
	{ name: "a line typed far above, every row read before the stroke", first: true, more: 1, writes: 1, act: typed(TOP, LINE) },
	{ name: "a word typed into a line far above, no new line", writes: 1, onWords: true, act: typed(TOP, " and a word more") },
	{ name: "words typed into the stroke's own row", writes: 1, onWords: true, act: typed(ROW, " and a word more") },
	{ name: "thirty lines put in far above", more: 30, writes: 1, act: typed(TOP, LINE.repeat(30)) },
	{ name: "a line typed above in the pane", more: 1, writes: 1, act: typed(ROW - 6, LINE) },
	{ name: "a line typed far above, Infinite Canvas", canvas: true, more: 1, writes: 1, act: typed(TOP, LINE) },
	{ name: "a line typed far above and one more stroke", more: 1, writes: 2, inFile: ROW + 1, act: andAStroke },
	{ name: "a line typed far above and taken back", writes: 1, onWords: true, act: async (ml) => { await ml("rest", 1500); await ml("jump", TOP); await ml("type", TOP, LINE); await ml("rest", RESTED); await ml("undo"); await ml("rest", RESTED); } },
	{ name: "a line typed below", writes: 1, onWords: true, act: typed(ROW + 4, LINE) },
	{ name: "a line typed far above, and another one after the app is started again", more: 2, writes: 0, act: typed(TOP, LINE), then: { more: 1, act: typed(TOP + 4, LINE) } },
	{ name: "a line typed far above with the note in a second pane", more: 1, writes: 1, act: async (ml) => { await ml("rest", 1500); await ml("beside", 100); await typed(TOP, LINE)(ml); } },
];
const walk = walked(WAYS);
it.each(WAYS)("$name: the stroke stands where it stood when the app is started again", async (way) => asItStood(await walk(way), way), 220_000);
const INTO = [["a line typed far above", TOP], ["a line typed into the properties", 2]] as const;
let two: Promise<Awaited<ReturnType<typeof twoStrokes>>>[] | null = null;
it.each(INTO)("two strokes under the note's properties, a block of no height at its top, %s: both stand where they stood at two starts of the app", async (name) => {
	two ??= INTO.map(([name, at]) => { const run = twoStrokes(name, { at }); run.catch(() => undefined); return run; });
	const w = await two[INTO.findIndex((way) => way[0] === name)]!, off = (px: number | null, end: number | null): number | null => (px === null || end === null ? null : Math.abs(px - end) <= 1 ? 0 : px - end);
	expect.soft(w.records, "one record").toBe(1);
	expect.soft(w.looks.map((b) => [off(b.sound, w.end.sound), off(b.odd, w.end.odd)]), "opened, scrolled to, every row above read, and the same at a second start").toEqual(Array.from({ length: 6 }, () => [0, 0]));
	expect.soft(w.writes, "writes of the ink file").toBe(0);
}, 220_000);
