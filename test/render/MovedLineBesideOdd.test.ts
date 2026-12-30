import { afterAll, beforeAll, expect, it } from "vitest";
import { targetAt } from "../../src/inline/InkAttachments";
import { parsePage, serializePage } from "../../src/model/PageData";
import { NOTE, ODD, ROW, start, stop, TOP, twoStrokes, type Both, type Two } from "./movedLineRig";
import type { Disk } from "./movedLinePage";

beforeAll(start, 180_000);
afterAll(() => stop());

const word = (d: Disk, row: number): Disk => ({ ...d, texts: { ...d.texts, [NOTE]: d.texts[NOTE]!.replace(`Row ${row} of`, `Row ${row} out of`) } });
const tied = (d: Disk, odd: string): Disk => {
	const id = d.ids[NOTE]!, at = Object.keys(d.ink).find((k) => k.endsWith(`/${id}.json`))!, page = parsePage(d.ink[at]!, id).data, s = page.strokes.find((s) => s.id === odd)!, a = s.lineAnchor!;
	const text = d.texts[NOTE]!, from = text.indexOf("Row 427 ");
	page.strokes.push({ ...s, id: "tied" });
	page.attachments = [{ v: 1, id: "word", strokeIds: ["tied"], target: targetAt(text, from, from + 7, "range"), ref: { x: 0, y: a.top - 330 }, layout: { width: a.width, font: a.fontPx }, probe: { id: "tied", x: s.points[0]!.x, y: s.points[0]!.y } }];
	return { ...d, ink: { ...d.ink, [at]: serializePage(page) } };
};
const other = (d: Disk, odd: string, change: (s: { lineAnchor?: { width: number } }) => void): Disk => {
	const at = Object.keys(d.ink).find((k) => k.endsWith(`/${d.ids[NOTE]!}.json`))!, page = JSON.parse(d.ink[at]!);
	change(page.strokes.find((s: { id: string }) => s.id === odd));
	return { ...d, ink: { ...d.ink, [at]: JSON.stringify(page) } };
};
const KINDS: ({ name: string } & Two)[] = [
	{ name: "its own words were changed", spoil: (d) => word(d, ODD) },
	{ name: "it was tied in a column of another width", spoil: (d, odd) => other(d, odd, (s) => { s.lineAnchor!.width = 620; }) },
	{ name: "a word was changed between the two, every row above read before the strokes and before the typing", spoil: (d) => word(d, ROW + 1), first: true },
	{ name: "it has no line in the ink file, every row above read before the strokes and before the typing", spoil: (d, odd) => other(d, odd, (s) => { delete s.lineAnchor; }), first: true },
];
const TIED: { where: string; fold?: [number, number]; at: number; records: number; wrote: number }[] = [
	{ where: "a word typed between the two", at: 438, records: 1, wrote: 0 },
	{ where: "a word typed between the two, a closed fold over other rows", fold: [413, 419], at: 438, records: 1, wrote: 0 },
	{ where: "a word typed between the two, a closed fold over that word", fold: [423, 429], at: 438, records: 0, wrote: 0 },
	{ where: "a word typed far above", at: TOP, records: 0, wrote: 1 },
];
let runs: Map<string, ReturnType<typeof twoStrokes>[]>;
beforeAll(() => {
	const go = (name: string, ...ways: Two[]) => [name, ways.map((t) => { const run = twoStrokes(name, t); run.catch(() => undefined); return run; })] as const;
	runs = new Map([...KINDS.map(({ name, ...two }) => go(name, two, { ...two, keepsNothing: true })), ...TIED.map(({ where, fold, at }) => go(where, { spoil: tied, letters: " and a word more", at, ...(fold && { fold }) }))]);
});
const apart = (b: Both): number => Math.round(Math.abs(b.sound! - b.odd!) * 10) / 10;

it.each(KINDS)("$name: the two stand no further apart than with nothing kept", async ({ name, first }) => {
	const [kept, bare] = await Promise.all(runs.get(name)!), more = kept!.looks.map((b, i) => apart(b) - apart(bare!.looks[i]!));
	expect([...kept!.looks, ...bare!.looks].every((b) => b.sound !== null && b.odd !== null), "premise: both seen at every look").toBe(true);
	if (first) expect.soft([apart(kept!.end), apart(bare!.end)].every((px) => px <= 1), "premise: whole as the typing ended").toBe(true);
	expect.soft(more.map((px) => (px <= 1 ? 0 : px)), "further apart than with nothing kept, px: opened, scrolled to, every row above read, and the same at a second start").toEqual([0, 0, 0, 0, 0, 0]);
	expect.soft([kept!.records, kept!.looks], "nothing is kept, and each stands as with nothing kept").toEqual([0, bare!.looks]);
	expect.soft(kept!.writes, "opening and reading wrote nothing").toBe(0);
}, 220_000);

it.each(TIED)("two strokes beside ink tied to a word, $where: $records records, $wrote writes", async ({ where, fold, records, wrote }) => {
	const w = await runs.get(where)![0]!, off = (px: number | null, end: number | null): number | null => (px === null || end === null ? null : Math.abs(px - end) <= 1 ? 0 : px - end);
	expect.soft([w.records, w.wrote, w.writes]).toEqual([records, wrote, 0]);
	if (records + wrote > 0) expect.soft(w.looks.map((b) => [off(b.sound, w.end.sound), off(b.odd, w.end.odd)]), `where they stood as the typing ended, at six looks${fold ? ", a fold closed" : ""}`).toEqual(Array.from({ length: 6 }, () => [0, 0]));
}, 220_000);
