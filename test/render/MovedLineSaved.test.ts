import { afterAll, beforeAll, expect, it } from "vitest";
import { asItStood, NOTE, OTHER, ROW, start, stop, TOP, walked, type Way } from "./movedLineRig";

beforeAll(start, 180_000);
afterAll(() => stop());

const after = (ms: number, read: number, fresh: boolean): Way["act"] => async (ml) => { await ml("rest", ms); await ml("another", OTHER, read, fresh); await ml("rest", 3000); };
const WAYS: Way[] = [
	{ name: "the note left open", onWords: true, writes: 1, act: (ml) => ml("rest", 7000) },
	{ name: "another note 100 ms after the pen lifts", away: "another note", onWords: true, writes: 1, act: after(100, 30, false) },
	{ name: "another note 100 ms after the pen lifts, read at once", away: "another note", onWords: true, writes: 1, act: after(100, 0, false) },
	{ name: "another note 100 ms after the pen lifts, the editor given a new state", away: "another note", onWords: true, writes: 1, act: after(100, 30, true) },
	{ name: "another note 2 s after the pen lifts", away: "another note", onWords: true, writes: 1, act: after(2000, 30, false) },
	{ name: "another note 100 ms after the pen lifts, then back and a line typed far above", more: 1, writes: 1, act: async (ml) => { await after(100, 30, false)(ml); await ml("another", NOTE, 30, false); await ml("rest", 1500); await ml("type", TOP, "\nA line more"); await ml("rest", 4000); } },
	{ name: "the first stroke in a new note, the properties shown", noId: "shown", onWords: true, inFile: ROW + 3, act: (ml) => ml("rest", 4000) },
	{ name: "the first stroke in a new note, the properties hidden", noId: "hidden", onWords: true, writes: 1, act: (ml) => ml("rest", 4000) },
	{ name: "a property put in, the properties shown as text", tagged: true, more: 1, writes: 1, act: async (ml) => { await ml("rest", 1500); await ml("type", 2, "\nstatus: read"); await ml("rest", 4000); } },
];
const LONGER = `\nA line${" more".repeat(18)}`, OTHERS = `\n- a row of a list\n${"\u6587\u5b57".repeat(50)}`, HEADING = "\n## Another part", LINK = `\n[the pages](https://example.org/${"a-long-address/".repeat(20)})`;
const typed = (letters: string): Way["act"] => async (ml) => { await ml("rest", 1500); await ml("type", TOP, letters); await ml("rest", 4000); };
const PUT: Way[] = [
	{ name: "a longer row between long paragraphs, never read", wrapped: true, more: 1, writes: 1, act: typed(LONGER) },
	{ name: "a longer row between rows that were read", first: true, more: 1, writes: 1, act: typed(LONGER) },
	{ name: "three longer rows between long paragraphs, never read", wrapped: true, more: 3, writes: 1, act: typed(LONGER.repeat(3)) },
	{ name: "a row of a list and one in other letters, between rows that were read", first: true, more: 2, writes: 1, act: typed(OTHERS) },
	{ name: "a heading between rows that were read", first: true, more: 1, writes: 1, act: typed(HEADING) },
	{ name: "a heading between rows that were read, another note 300 ms after it", first: true, away: "another note", more: 1, writes: 1, act: async (ml) => { await ml("rest", 1500); await ml("type", TOP, HEADING); await after(300, 30, false)(ml); } },
	{ name: "a heading between long paragraphs, never read", wrapped: true, more: 1, writes: 1, act: typed(HEADING) },
	{ name: "a link between rows that were read", first: true, more: 1, writes: 1, act: typed(LINK) },
	{ name: "words with bold ones and a tag between rows that were read", first: true, more: 1, writes: 1, act: typed("\nSome **bold** words, a_name.png and #one") },
	{ name: "bold words and a tag over two rows, the caret at their end, between rows that were read", first: true, more: 1, writes: 1, act: typed(`\nSome **bold** words and #one${" more".repeat(36)}`) },
	{ name: "a line between two empty rows, put in out of view, between rows that were read (a known limit: the stroke takes the line above its place)", first: true, more: 3, writes: 1, act: typed("\n\n---\n") },
	{ name: "a line between two empty rows, drawn in the pane as it is typed, between rows that were read", first: true, more: 3, writes: 1, act: async (ml) => { await ml("rest", 1500); await ml("jump", TOP); await ml("type", TOP, "\n\n---\n"); await ml("rest", 4000); } },
	{ name: "a block of code between rows that were read", first: true, more: 3, writes: 1, act: typed("\n```js\nconst one = 1;\n```") },
	{ name: "a comment between rows that were read", first: true, more: 3, writes: 1, act: typed("\n%%\nnot shown in the book\n%%") },
];
const LEFT: Way[] = [
	{ name: "a quote between rows that were read", first: true, more: 1, writes: 1, act: typed("\n> A quote") },
];
const walk = walked([...WAYS, ...PUT, ...LEFT]);
it.each(WAYS)("$name: the stroke stands where it stood when the app is started again", async (way) => asItStood(await walk(way), way), 220_000);
it.each(PUT)("$name: kept, and the stroke stands where it stood when the app is started again", async (way) => {
	const w = await walk(way), off = (px: number | null): number => (Math.abs(px! - w.end!) <= 1 ? 0 : Math.round((px! - w.end!) * 10) / 10);
	expect.soft([w.records, w.writes, w.again.writes], "records on this device, writes of the ink file by the app's end and at the next start").toEqual([1, 1, 0]);
	expect.soft([off(w.again.opened), off(w.again.scrolled)], "px from where it stood, as the app is started again and scrolled to its row").toEqual([0, 0]);
	expect.soft(Math.abs(w.again.read! - w.read!), "px from where it stood with every row above read").toBeLessThanOrEqual(15 * (way.name.startsWith("a link") ? 2 : way.more!) + 1);
	const lines = way.name === "a line between two empty rows, put in out of view, between rows that were read (a known limit: the stroke takes the line above its place)" ? [w.row, ROW - 1] : [w.row];
	expect.soft(lines, "its line in the file after one more stroke").toContain(w.again.file?.line);
}, 220_000);
it.each(LEFT)("$name: nothing is kept, and the ink file stays as it is", async (way) => {
	const w = await walk(way);
	expect.soft([w.records, w.writes, w.again.writes, w.again.untouched], "records on this device, writes of the ink file by the app's end and at the next start, the file untouched").toEqual([0, 1, 0, true]);
}, 220_000);
