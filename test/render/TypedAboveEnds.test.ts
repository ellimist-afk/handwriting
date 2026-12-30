import { afterAll, beforeAll, expect, it } from "vitest";
import { asItStood, OTHER, ROW, start, stop, TOP, walked, type Call, type Way } from "./movedLineRig";

beforeAll(start, 180_000);
afterAll(() => stop());

const RESTED = 2000 + 500;
const LINE = "\nA line more";
const typed = async (ml: Call): Promise<void> => { await ml("rest", 1500); await ml("jump", TOP); await ml("type", TOP, LINE); };
const then = (ms: number) => async (ml: Call): Promise<void> => { await typed(ml); await ml("rest", ms); };
type Ends = Way & { before: number; byTheEnd: boolean };
const WAYS: Ends[] = [
	{ name: "the app closed at once", more: 1, writes: 1, act: typed, before: 500, byTheEnd: true },
	{ name: "the window hidden", end: "hide", more: 1, writes: 1, act: then(300), before: 800, byTheEnd: true },
	{ name: "the window gone with no word before it", end: "gone", more: 1, writes: 1, act: then(300), before: 800, byTheEnd: true },
	{ name: "the window left for another", end: "blur", more: 1, writes: 1, act: then(300), before: 800, byTheEnd: true },
	{ name: "ended by the system 3 s later", end: "force", more: 1, writes: 1, act: then(3000), before: RESTED, byTheEnd: false },
	{ name: "ended by the system 10 s later", end: "force", more: 1, writes: 1, act: then(10_000), before: RESTED, byTheEnd: false },
	{ name: "another note in the pane at once", away: "another note", more: 1, writes: 1, act: async (ml) => { await typed(ml); await ml("another", OTHER, 30, false); }, before: 500, byTheEnd: false },
	{ name: "the pane closed", away: "closed", more: 1, writes: 1, act: typed, before: RESTED, byTheEnd: false },
];
const BREATH = async (ml: Call): Promise<void> => { await ml("rest", 200); await ml("type", TOP, LINE); };
const BREATHS: Way[] = [
	{ name: "a line typed 0.2 s after the pen lifts, the app closed at once", more: 1, act: BREATH },
	{ name: "a line typed 0.2 s after the pen lifts, another note in the pane at once", away: "another note", more: 1, act: async (ml) => { await BREATH(ml); await ml("another", OTHER, 30, false); } },
	{ name: "a line typed 0.2 s after the pen lifts, ended by the system 4 s later", end: "force", more: 1, act: async (ml) => { await BREATH(ml); await ml("rest", 4000); } },
];
const EARLY: Way = { name: "ended by the system 1 s later", end: "force", more: 1, act: then(1000) };
const walk = walked([...WAYS, ...BREATHS, EARLY]);

it.each(WAYS)("$name: the stroke stands where it stood when the app is started again", async (way) => {
	const w = await walk(way);
	asItStood(w, way);
	expect.soft([w.given.length > 0, w.given.every(([ms]) => ms <= way.before), w.given.some(([, ending]) => ending)], `this device's storage has the lines in time: ${JSON.stringify(w.given)}`).toEqual([true, true, way.byTheEnd]);
}, 220_000);

it.each(BREATHS)("$name: the stroke stands where it stood when the app is started again", async (way) => {
	const w = await walk(way);
	asItStood(w, { ...way, inFile: w.file?.line ?? undefined });
	expect.soft([ROW, w.row], "the line the file names").toContain(w.file?.line);
}, 220_000);

it("ended by the system 1 s after the typing: nothing is kept, the stroke is there, and its file has the line it had", async () => {
	const w = await walk(EARLY);
	expect([w.writes, w.file?.line, w.given, w.again.untouched]).toEqual([1, ROW, [], true]);
	expect(w.again.file).not.toBeNull();
}, 220_000);
