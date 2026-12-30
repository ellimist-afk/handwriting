import { afterAll, beforeAll, expect, it } from "vitest";
import type { Exported, Page_ } from "./attachedInkExportPage";
import { BESIDE, COLOURS, judged, KEYS, LINES, NOTE, opened, quiet, r2, RIGHT, ROW, shown, start, stop, unread, WORD, write, type Ask, type Ids, type Key } from "./attachedInkExportCells";

beforeAll(start, 60_000);
afterAll(stop);

const LONG = LINES.map((l, i) => (i > 2 && i < 100 && l.startsWith("Line") ? `${l} ${"More of it. ".repeat(7)}`.trim() : l)).join("\n");
let long: { json: string; made: Ids } | null = null;
it.each([["the rows below would be read", {}], ["the reading would give up, for it takes longer than a second", { slow: 400 }]] as const)("a plain heading in the pane, below what the editor has parsed; %s: the file is as without the reading, and no row in the pane moves", async (name, set) => {
	const { json, made } = (long ??= await write(LONG));
	await opened(LONG, json, async (_page, ask) => {
		expect(await ask<[number, boolean][]>("plain"), "premise: the headings without their look, [row, in the pane]").toContainEqual([45, true]);
		await ask("set", set);
		unread(`a plain heading in the pane, ${name}`, await ask<Exported>("export", "svg", KEYS.map((k) => made[k]!)), "line 45, a heading has no look yet, and it shows in the pane");
	}, { parse: true });
}, 120_000);

const NEAR = LINES.map((l, i) => (i > 2 && i < 100 && l.startsWith("Line") ? `${l} And some words more of it, made up.` : l)).join("\n"), BELOW = 63;
const plainBelow = async (ask: Ask) => {
	const plain = await ask<[number, boolean][]>("plain");
	expect([plain.some(([row]) => row === BELOW), plain.some(([, inPane]) => inPane)], `premise: the headings without their look, [row, in the pane]: ${JSON.stringify(plain)}`).toEqual([true, false]);
};
let near: { json: string; made: Ids } | null = null, plainNote: { json: string; made: Ids } | null = null, placed: (number | null)[] | null = null;
it("a note just opened, its text parsed to the end, a heading drawn plain below the pane, and nothing told again: the rows are read, and nothing in the pane moves", async () => {
	const { json, made } = (near ??= await write(NEAR));
	await opened(NEAR, json, async (page, ask) => {
		await ask("parseAll", true);
		expect(await ask<number>("parsedTo"), "premise: the text is parsed to its end").toBeGreaterThanOrEqual(NEAR.length);
		await plainBelow(ask);
		const clip = { x: 0, y: 0, width: 1400, height: 1100 }, before = await page.screenshot({ clip });
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => made[k]!)), after = await page.screenshot({ clip }), is = judged("a plain heading below the pane", "svg", e, KEYS, await shown(ask, KEYS, made));
		expect(e.said, "what the console says").toEqual([expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/)]);
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		expect(before.equals(after), "the pane's picture before the export and after it, to the px").toBe(true);
		quiet(e);
	}, { parse: true });
}, 120_000);

it.each([["the rows are read", {}, /^Handwriting: the rows down to line \d+ were read/], ["the reading gives up, for it takes longer than a second", { slow: 400 }, /: it takes too long$/]] as const)("a note just opened with a heading drawn plain below the pane, an export, %s, a scroll down to that heading and a letter typed in it: the ink further down stays on its rows, and is saved so", async (name, set, said) => {
	const { json, made } = (near ??= await write(NEAR)), list = KEYS.map((k) => made[k]!), right = (placed ??= await opened(NEAR, json, async (_page, ask) => shown(ask, KEYS, made)));
	const kept = await opened(NEAR, json, async (page, ask) => {
		await ask("parseAll", true);
		await plainBelow(ask);
		await ask("set", set);
		const e = await ask<Exported>("export", "svg", list);
		expect(e.said, "what the console says").toEqual([expect.stringMatching(said)]);
		expect([await ask("plain"), await ask("creep", BELOW)], "premise: [the headings without their look, the editor draws the rows it drew before]").toEqual([[], true]);
		const before = await ask<(number | null)[]>("screen", list);
		await ask("letter", BELOW);
		const by = (await ask<(number | null)[]>("screen", list)).map((y, i) => r2(y! - before[i]!));
		console.log(`LOOK a letter in a heading after an export, ${name} | ${KEYS} moved by ${by} px | ${JSON.stringify({ ...e, file: undefined })}`);
		expect(by.every((d) => Math.abs(d) <= RIGHT), `how far each stroke moves with the letter, px: ${by}`).toBe(true);
		await page.waitForTimeout(3000);
		return (await ask<string | null>("close"))!;
	}, { parse: true });
	await opened(NEAR.replace("## Part 4", "## Part 4x"), kept, async (_page, ask) => {
		const off = (await shown(ask, KEYS, made)).map((y, i) => r2(y! - right[i]!));
		console.log(`LOOK the same, closed and opened again, every row read | ${KEYS} off by ${off} px`);
		expect(off.every((d) => Math.abs(d) <= RIGHT), `how far each stroke stands off its row in the note opened again, px: ${off}`).toBe(true);
	});
}, 180_000);

it.each([["at its top, every heading drawn there with its look", 0], ["above the ink, the text parsed to a row under the pane and no further", 358]] as const)("a note just opened, the pane %s, and an editor that gives no row its look while the text is parsed less far than it draws: the rows are read, and nothing in the pane moves", async (name, row) => {
	const { json, made } = (plainNote ??= await write(NOTE));
	await opened(NOTE, json, async (page, ask) => {
		if (row) { await ask("jump", row - 28); await ask("parseTo", row - 28); await ask("jump", row); }
		const drawn = async (): Promise<number> => LINES.slice(0, (await ask<Page_>("stands")).drawnTo).join("\n").length;
		for (let on = 1; row && on <= 3 && (await ask<number>("parsedTo")) >= (await drawn()); on++) await ask("jump", row + on);
		await ask("set", { whole: true });
		expect((await ask<[number, boolean][]>("plain")).filter(([, inPane]) => inPane || !row), "premise: the headings without their look, [row, in the pane]").toEqual([]);
		const parsed = await ask<number>("parsedTo"), { drawnTo } = await ask<Page_>("stands");
		expect(parsed, "premise: the text is parsed no further than to a row above the lowest ink").toBeLessThan(NOTE.indexOf(WORD));
		if (row) expect(parsed, `premise: and less far than the editor draws, to row ${drawnTo}`).toBeLessThan(LINES.slice(0, drawnTo).join("\n").length);
		const clip = { x: 0, y: 0, width: 1400, height: 1100 }, before = await page.screenshot({ clip });
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => made[k]!)), after = await page.screenshot({ clip });
		await ask("parseAll");
		const is = judged(`parsed less far than drawn, ${name}`, "svg", e, KEYS, await shown(ask, KEYS, made));
		expect(before.equals(after), "the pane's picture before the export and after it, to the px").toBe(true);
		quiet(e);
		expect(e.said, "what the console says").toEqual([expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/)]);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
	}, { parse: true });
}, 120_000);

const mixed = (rows: Record<number, string>, base = NEAR) => { const all = base.split("\n").map((l, i) => (i > 58 && i < 100 && l.startsWith("## ") ? `Line ${i + 1} of the note. And some words more of it, made up.` : l)); for (const [n, l] of Object.entries(rows)) all.splice(Number(n) - 1, l.split("\n").length, ...l.split("\n")); return all.join("\n"); };
const TABLE = "\n| Made | up |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n", MARKED = { 72: "\n- [ ] A box to check.\n", 79: "\n> ## In a quote\n", 82: "\n- ## In a list\n" };
async function around(note: string, above = 40): Promise<{ json: string; made: Ids; keys: Key[]; right: (number | null)[] }> {
	const rows = [["up", above], ["tied", ROW], ["down", 255]] as const, keys: Key[] = ["up", "tied", "down"], made: Ids = {};
	const json = await opened(note, "", async (page, ask) => {
		await ask("readPast", ROW);
		for (const [key, row] of rows) { await ask("jump", row); made[key] = (await ask<string[]>("pen", row, 500))[0]!; }
		await page.waitForTimeout(2000);
		const records: object[] = [];
		for (const [key, row, word] of [["up", above, `Line ${above}`], ["tied", ROW, WORD]] as const) { await ask("jump", row); records.push(await ask<object>("record", `group-${key}`, word, made[key])); }
		const kept = JSON.parse(await ask<string>("file")) as { strokes: { id: string; color: string; gen?: unknown }[]; attachments?: unknown[] };
		for (const key of keys) { const s = kept.strokes.find((s) => s.id === made[key])!; s.color = COLOURS[key]; delete s.gen; }
		kept.attachments = records;
		return JSON.stringify(kept);
	});
	const right = await opened(note, json, async (_page, ask) => {
		await ask("readPast", BESIDE); await ask("jump", above);
		const [up] = await ask<(number | null)[]>("screen", [made.up]);
		await ask("jump", ROW);
		return [up!, ...(await ask<(number | null)[]>("screen", [made.tied, made.down]))];
	});
	return { json, made, keys, right };
}
const READ = expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/);

it.each([["all with their look since the opening", false], ["drawn plain under the pane and told of before the text was parsed so far", true]] as const)("a check box, a heading in a quote and one in a list between two pieces of ink, %s: the rows are read, and nothing in the pane moves", async (name, early) => {
	const note = mixed(early ? MARKED : { ...MARKED, 66: TABLE, 85: "A link [made up](a-made-up-path/of-it) and a list:\n- one\n- two\n> A quote." }), { json, made, keys, right } = await around(note);
	await opened(note, json, async (page, ask) => {
		if (early) await ask("parseAll", true);
		const high = await ask<number>("high", 73), clip = { x: 0, y: 0, width: 1400, height: 1100 }, before = await page.screenshot({ clip });
		expect(high < 20, `premise: the check box stands there plain, ${high} px high`).toBe(early);
		const e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), after = await page.screenshot({ clip }), is = judged(`a check box and headings behind marks, ${name}`, "svg", e, keys, right);
		expect(e.said, "what the console says").toEqual([READ]);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		expect(before.equals(after), "the pane's picture before the export and after it, to the px").toBe(true);
		quiet(e, 256, true);
	}, { parse: early });
}, 150_000);

const LINK = `A link [made up](a-made-up-path${"/and-more-of-it".repeat(20)}).`;
it.each(["=", "-"])("a link with a long path and a heading over a row of \"%s\" between two pieces of ink, drawn plain under the pane and told of before the text was parsed so far: they get their look as they are read, and nothing in the pane moves", async (sign) => {
	const note = mixed({ 66: LINK, 75: `\nA title\n${sign.repeat(3)}\n` }), { json, made, keys, right } = await around(note);
	await opened(note, json, async (page, ask) => {
		await ask("parseAll", true);
		expect([await ask<number>("high", 66), await ask<number>("high", 76)], "premise: the link stands there in two rows and the heading as a plain one, px").toEqual([30, 15]);
		const clip = { x: 0, y: 0, width: 1400, height: 1100 }, before = await page.screenshot({ clip }), e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), after = await page.screenshot({ clip }), is = judged(`a link and a heading over a row of ${sign}`, "svg", e, keys, right);
		expect(e.said, "what the console says").toEqual([READ]);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		expect(before.equals(after), "the pane's picture before the export and after it, to the px").toBe(true);
		quiet(e, 256, true);
	}, { parse: true });
}, 150_000);

it("a table between two pieces of ink, told of before the text was parsed so far, that comes a frame after it was told of again: the file is as without the reading", async () => {
	const note = mixed({ 66: TABLE }), { json, made, keys } = await around(note);
	await opened(note, json, async (page, ask) => {
		await ask("parseAll", true);
		const clip = { x: 0, y: 0, width: 1400, height: 1100 }, before = await page.screenshot({ clip }), e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), after = await page.screenshot({ clip });
		console.log(`LOOK a table a frame late | ${JSON.stringify({ ...e, file: undefined })}`);
		expect([e.plain, e.said], "[the file to the letter as without the reading, what the console says]").toEqual([true, ["Handwriting: the rows above the ink were not read for the export: line 67, a table has no look yet"]]);
		expect(before.equals(after), "the pane's picture before the export and after it, to the px").toBe(true);
		quiet(e, 256, true);
	}, { parse: true });
}, 150_000);

const FROM = 71, VIA = 78, TO = 100, FAR = 6100, VAST = Array.from({ length: 6400 }, (_, i) => (i < 3 ? LINES[i]! : i + 1 === VIA ? LINK : i >= 6000 && i % 10 === 5 ? `## Part ${i + 1}` : `Line ${i + 1} of the note.`)).join("\n");
it.each([["", 0], [", on a device on which the parse of the text between takes longer than the reading may", 0.4]] as const)("a long note, all its ink near its top, the pane then taken so far down that the editor passes over the text between%s: the two strokes stand in the file as in the pane, and the pane's rows keep their look and their place", async (name, row) => {
	const keys: Key[] = ["up", "down"], made: Ids = {};
	const json = await opened(VAST, "", async (page, ask) => {
		for (const [key, n] of [["up", FROM], ["down", TO]] as const) { await ask("jump", n); made[key] = (await ask<string[]>("pen", n, 500))[0]!; }
		await page.waitForTimeout(2000);
		const kept = JSON.parse(await ask<string>("file")) as { strokes: { id: string; color: string; gen?: unknown }[] };
		for (const key of keys) { const s = kept.strokes.find((s) => s.id === made[key])!; s.color = COLOURS[key]; delete s.gen; }
		return JSON.stringify(kept);
	});
	await opened(VAST, json, async (page, ask) => {
		await ask("set", { whole: true });
		const list = keys.map((k) => made[k]!), right = await ask<(number | null)[]>("screen", list), high = await ask<number>("high", VIA);
		await ask("parsesOn", row); await page.waitForTimeout(1500);
		const leapt = await ask<number>("leap", FAR), over = await ask<number>("passedOver"), to = await ask<number>("parsedTo");
		const plain = await ask<[number, boolean][]>("plain"), e = await ask<Exported>("export", "svg", list);
		const is = judged(`a long note jumped over${name}`, "svg", e, keys, right), left = await ask<[number, boolean][]>("plain");
		console.log(`LOOK a long note jumped over${name} | ${e.ms} ms | the link's row ${high} px at the opening, ${await ask<number>("high", VIA)} after the export | there after ${leapt} frames, passed over from row ${over}, tree to ${to} | headings plain [row, in the pane], before ${JSON.stringify(plain)}, after ${JSON.stringify(left)}`);
		expect(high, "premise: the path is hidden at the opening, one row of 15 px").toBeLessThan(20);
		expect([leapt >= 0, over > VIA && over <= TO, to > 100_000, plain], `premise: the pane is there, parsed and with its look; the editor passed over the text from between the link and the lower stroke on, row ${over}, and its tree goes on behind that, to ${to}`).toEqual([true, true, true, []]);
		expect(is.apart, "how far the two strokes stand off each other's place, px").toBeLessThanOrEqual(RIGHT);
		expect(left, "the headings that lost their look, [row, in the pane]").toEqual([]);
		expect([e.scrolls.length > 0, e.said], "[whether the page was scrolled, what the console says]").toEqual(row ? [false, ["Handwriting: the rows above the ink were not read for the export: the text is not parsed that far"]] : [true, [READ]]);
		quiet(e, 256, true);
	}, { parse: true });
}, 150_000);

it.each([["between two pieces of ink: the file is as without the reading", 200, false], ["above all of the ink, which moves every stroke alike: the rows are read", 120, true]] as const)("a table that keeps standing there as its rows, %s", async (name, row, read) => {
	const note = mixed({ [row]: TABLE }), { json, made, keys, right } = await around(note, read ? 150 : 40);
	await opened(note, json, async (page, ask) => {
		await ask("set", { tables: false });
		const clip = { x: 0, y: 0, width: 1400, height: 1100 }, before = await page.screenshot({ clip }), e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), after = await page.screenshot({ clip });
		const is = judged(`a table never drawn, ${name}`, "svg", e, keys, right);
		if (read) expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		expect([e.plain, e.said], "[the file to the letter as without the reading, what the console says]").toEqual([!read, [read ? READ : `Handwriting: the rows above the ink were not read for the export: line ${row + 1}, a table has no look yet`]]);
		expect(before.equals(after), "the pane's picture before the export and after it, to the px").toBe(true);
		quiet(e, 256, true);
	});
}, 150_000);

it("the first ink on the last row of such a table, and one piece under it: the file is as without the reading", async () => {
	const note = mixed({ 200: TABLE }), list: string[] = [], json = await opened(note, "", async (page, ask) => {
		await ask("set", { tables: false }); await ask("readPast", ROW);
		for (const row of [204, 255]) { await ask("jump", row); list.push((await ask<string[]>("pen", row, 500))[0]!); }
		await page.waitForTimeout(2000);
		expect(await ask("lines", list), "premise: the lines the two strokes go by").toEqual([204, 255]);
		return ask<string>("file");
	});
	await opened(note, json, async (_page, ask) => {
		await ask("set", { tables: false });
		const e = await ask<Exported>("export", "svg", list);
		console.log(`LOOK the first ink on a table's last row | ${JSON.stringify({ ...e, file: undefined })}`);
		expect([e.plain, e.said], "[the file to the letter as without the reading, what the console says]").toEqual([true, ["Handwriting: the rows above the ink were not read for the export: line 201, a table has no look yet"]]);
		quiet(e, 256, true);
	});
}, 150_000);

it.each([["a check box", { 45: "\n- [ ] A box to check.\n" }, "line 46, a check box has no look yet"], ["a table", { 45: TABLE }, "line 46, a table has no look yet"]] as const)("%s that stands plain in the pane, told of before the text was parsed so far: nothing is read, nothing is told, and nothing in the pane moves", async (name, rows, why) => {
	const note = mixed(rows, LONG), { json, made, keys } = await around(note, 20);
	await opened(note, json, async (_page, ask) => {
		await ask("parseAll", true);
		expect((await ask<[number, boolean][]>("plain")).filter(([, inPane]) => inPane), "premise: the headings without their look, [row, in the pane]").toEqual([]);
		unread(`${name} plain in the pane`, await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), why);
	}, { parse: true });
}, 150_000);

it("a price, a smaller sign, a link never closed and an address in the pane, all of it with its look: the rows are read", async () => {
	const rows = ["It was $5 then, and $6 later.", "So 3 * 4 < 5 is wrong.", "A lone [[ stands here.", "See https://example.com/made_up_page for it.", "made_up_name and 2 ** 3."];
	const note = LINES.map((l, i) => rows[i - 19] ?? l).join("\n"), { json, made } = await write(note);
	await opened(note, json, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => made[k]!)), is = judged("prices and the like in the pane", "svg", e, KEYS, await shown(ask, KEYS, made));
		expect(e.said, "what the console says").toEqual([expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/)]);
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	}, { parse: true });
}, 120_000);
