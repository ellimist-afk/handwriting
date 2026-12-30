import { afterAll, beforeAll, expect, it } from "vitest";
import type { Exported } from "./attachedInkExportPage";
import { BESIDE, judged, KEYS, LINES, NOTE, opened, quiet, RIGHT, ROW, shown, start, stop, unread, write, type Ask, type Ids, type Key } from "./attachedInkExportCells";

type Kept = { strokes: { id: string; lineAnchor?: { line: number } }[]; attachments: { strokeIds?: string[] }[] };
let file = "", between = "", ids: Ids = {};
const KEYS_BETWEEN: Key[] = ["tied", "tiedOld", "up", "down"];
beforeAll(async () => {
	await start(); ({ json: file, made: ids } = await write(NOTE));
	const kept = JSON.parse(file) as Kept;
	between = JSON.stringify({ ...kept, strokes: kept.strokes.filter((s) => s.id !== ids.free) });
}, 240_000);
afterAll(stop);

const withRows = (row: number, ...rows: string[]) => LINES.map((l, i) => rows[i + 1 - row] ?? l).join("\n");
const written: Record<string, Awaited<ReturnType<typeof write>>> = {};
it.each([["svg", "a callout", "> [!note] Made up"], ["pdf", "a callout", "> [!note] Made up"], ["svg", "an embed that comes 200 ms after it was drawn", "![[Other note]]"]] as const)("%s: %s above all the ink, which moves every stroke alike: the rows are read", async (what, name, row) => {
	const note = withRows(200, row), { json, made } = (written[row] ??= await write(note));
	await opened(note, json, async (_page, ask) => {
		const e = await ask<Exported>("export", what, KEYS.map((k) => made[k]!)), is = judged(`${name} above all the ink`, what, e, KEYS, await shown(ask, KEYS, made));
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 120_000);
it("that embed close above the pane, where it has come, and would come anew: nothing is read", async () => {
	const row = "![[Other note]]", note = withRows(200, row), { json, made } = (written[row] ??= await write(note));
	await opened(note, json, async (_page, ask) => {
		await ask("jump", 250);
		unread("an embed close above the pane", await ask<Exported>("export", "svg", KEYS.map((k) => made[k]!)), "line 200, ![");
	});
}, 90_000);

const withCode = withRows(300, "```js", "let a = b<c;", "", "let d = 1;", "```");
it.each([["", false], ["; the editor has read the text no further than the first rows, so neither the code nor the headings there have their look", true]] as const)("a block of plain code between two pieces of ink%s: the rows are read", async (name, parse) => {
	await opened(withCode, between, async (_page, ask) => {
		if (parse) expect(await ask<number>("parsedTo"), "premise: how far the text is read, characters").toBeLessThan(withCode.indexOf("```js"));
		const e = await ask<Exported>("export", "svg", KEYS_BETWEEN.map((k) => ids[k]!));
		if (parse) await ask("parseAll");
		const is = judged(`plain code between the ink${name}`, "svg", e, KEYS_BETWEEN, await shown(ask, KEYS_BETWEEN, ids));
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	}, { parse });
}, 90_000);

it("a block of plain code between two pieces of ink that does not get its look: the file is as without the reading", async () => {
	await opened(withCode, between, async (_page, ask) => {
		await ask("set", { code: false });
		const e = await ask<Exported>("export", "svg", KEYS_BETWEEN.map((k) => ids[k]!));
		console.log(`LOOK code without its look | ${JSON.stringify({ ...e, file: undefined })}`);
		expect([e.plain, e.said], "[the file to the letter as without the reading, what the console says]").toEqual([true, ["Handwriting: the rows above the ink were not read for the export: line 300, a block of code has no look yet"]]);
		quiet(e);
	});
}, 60_000);

it("a block of plain code between two pieces of ink that gets its look with the next transaction after it was drawn: the rows are read", async () => {
	await opened(withCode, between, async (_page, ask) => {
		await ask("set", { code: "late" });
		const e = await ask<Exported>("export", "svg", KEYS_BETWEEN.map((k) => ids[k]!)), is = judged("code with its look a transaction later", "svg", e, KEYS_BETWEEN, await shown(ask, KEYS_BETWEEN, ids));
		expect(e.said, "what the console says").toEqual([expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/)]);
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 60_000);

it.each([["an open callout with words alone", ["> [!note] Drawn.", "> Some words."], false], ["HTML with words alone, plain text until the text is read so far down,", ["", "<div>", "Drawn.", "</div>", ""], true]] as const)("%s between two pieces of ink, as high at once as it stays: the rows are read", async (name, rows, parse) => {
	await opened(withRows(300, ...rows), between, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", KEYS_BETWEEN.map((k) => ids[k]!));
		if (parse) await ask("parseAll");
		const is = judged(`${name} between the ink`, "svg", e, KEYS_BETWEEN, await shown(ask, KEYS_BETWEEN, ids));
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	}, { parse });
}, 60_000);

it("a divider between two pieces of ink, lower than a row of words and guessed higher than that: the rows are read, and attached and free ink above and below it stand to each other as on the page with every row drawn", async () => {
	await opened(withRows(300, "", "---", ""), between, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", KEYS_BETWEEN.map((k) => ids[k]!)), is = judged("a divider between the ink", "svg", e, KEYS_BETWEEN, await shown(ask, KEYS_BETWEEN, ids));
		expect(e.said, "what the console says").toEqual([expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/)]);
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(0.5);
		quiet(e);
	});
}, 60_000);

it("such a callout that stands as the rows it was written in, as with the cursor in it: the file is as without the reading", async () => {
	await opened(withRows(300, "> [!note] Made up", "> Some words."), between, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", KEYS_BETWEEN.map((k) => ids[k]!));
		console.log(`LOOK a callout that stands as its rows | ${JSON.stringify({ ...e, file: undefined })}`);
		expect([e.plain, e.said], "[the file to the letter as without the reading, what the console says]").toEqual([true, ["Handwriting: the rows above the ink were not read for the export: line 300, a callout has no look yet"]]);
		quiet(e);
	});
}, 60_000);

const SPACED = withRows(424, "> [!note] Spaced.", "> Some words."), FILED = ROW + 2, writeSpaced = () => write(SPACED, [FILED, FILED, FILED, 255, 285]);
const asWithout = async (json: string, keys: Key[], made: Ids, after: (number | null)[], places = shown) => {
	const without = await opened(SPACED, json, async (_page, ask) => places(ask, keys, made));
	console.log(`LOOK every row read, with an export before it and without one, px | ${keys} | ${after} | ${without}`);
	expect([...after, ...without].every((y) => Number.isFinite(y)), "premise: a place for every stroke, with an export and without one").toBe(true);
	expect(after.every((y, i) => Math.abs(y! - without[i]!) <= RIGHT), `each stroke after an export and once every row is read: ${after}, for ${without} without the export`).toBe(true);
};
it.each([["between the ink", KEYS], ["above all the ink", ["tied", "tiedOld", "free"] as Key[]]] as const)("a callout with room around it, %s: what stands under it is painted lower than the editor's list has it, and the file is as without the reading", async (name, keys) => {
	const { json: all, made } = (written.spaced ??= await writeSpaced()), kept = JSON.parse(all) as Kept, own = keys.map((k) => made[k]!), json = JSON.stringify({ ...kept, strokes: kept.strokes.filter((s) => own.includes(s.id)) });
	await opened(SPACED, json, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", own), right = await shown(ask, [...keys], made);
		expect(await ask<number>("offList", ROW), "premise: how far the word's row is painted under its place in the list, px").toBeGreaterThanOrEqual(16);
		judged(`a callout with room around it, ${name}`, "svg", e, [...keys], right);
		expect([e.plain, e.said], "[the file to the letter as without the reading, what the console says]").toEqual([true, [`Handwriting: the rows above the ink were not read for the export: line ${FILED}, painted off its place in the editor's list`]]);
		quiet(e);
		await asWithout(json, [...keys], made, right);
	});
}, 120_000);

const eachDrawn = async (ask: Ask, keys: Key[], made: Ids) => {
	const at: (number | null)[] = [];
	await ask("readPast", 640);
	for (const k of keys) { await ask("jump", k === "beside" ? 600 : ROW); at.push((await ask<(number | null)[]>("screen", [made[k]!]))[0]!); }
	return at;
};
it.each([["free ink", false], ["a second piece of attached ink and no free ink", true]] as const)("that callout, attached ink five rows under it and %s 170 rows further down, where the callout is not drawn any more: the file is as without the reading", async (name, both) => {
	const { json: all, made } = (written.spaced ??= await writeSpaced()), keys: Key[] = ["tied", "tiedOld", "beside"];
	const json = await opened(SPACED, all, async (page, ask) => {
		await ask("readPast", 640); await ask("jump", 600);
		made.beside = (await ask<string[]>("pen", 600, 500))[0]!;
		await page.waitForTimeout(3000);
		const kept = JSON.parse(await ask<string>("file")) as Kept;
		expect(kept.strokes.find((s) => s.id === made.beside)!.lineAnchor?.line, "premise: the row it stands on").toBe(600);
		if (both) kept.attachments.push(await ask<Kept["attachments"][0]>("record", "group-3", "Line 600", made.beside));
		return JSON.stringify({ ...kept, strokes: kept.strokes.filter((s) => keys.some((k) => made[k] === s.id)) });
	});
	await opened(SPACED, json, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!));
		console.log(`LOOK attached ink under a callout with room around it, ${name} further down | ${JSON.stringify({ ...e, file: undefined })}`);
		expect([e.plain, e.said], "[the file to the letter as without the reading, what the console says]").toEqual([true, [`Handwriting: the rows above the ink were not read for the export: line ${ROW}, painted off its place in the editor's list`]]);
		quiet(e);
		await asWithout(json, keys, made, await eachDrawn(ask, keys, made), eachDrawn);
	});
}, 120_000);

it("a callout that fills 200 ms after it was drawn, every time, seen once and then far out of the pane: the rows are read, and nothing is held a second later", async () => {
	const note = withRows(300, "> [!note] Filled.", "> Some words."), { json, made } = await write(note);
	await opened(note, json, async (_page, ask) => {
		await ask("readPast", BESIDE); await ask("jump", 5);
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => made[k]!)), is = judged("a callout that fills late, seen before", "svg", e, KEYS, await shown(ask, KEYS, made));
		expect(e.said, "what the console says").toEqual([expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/)]);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
		await ask("jump", 300);
		expect((await ask<{ held: string[] }>("heights")).held, "the least height the callout is held at").toEqual([""]);
	});
}, 120_000);

it("a free stroke on the callout itself: each stroke where the screen shows it", async () => {
	const note = withRows(300, "> [!note] Drawn.", "> Some words."), { json: all, made } = await write(note), keys: Key[] = [...KEYS, "beside"];
	const json = await opened(note, all, async (page, ask) => {
		await ask("readPast", BESIDE); await ask("jump", 300);
		const [box, middle] = await page.evaluate(() => [document.querySelector(".word-box")!, document.querySelector(".cm-scroller")!].map((el, i) => { const r = el.getBoundingClientRect(); return i ? (r.top + r.bottom) / 2 : r.top; })) as [number, number];
		console.log(`LOOK the callout's upper edge is painted ${(box - middle).toFixed(2)} px under the pane's middle`);
		made.beside = (await ask<string[]>("pen", 0, 700, middle - box - 30))[0]!;
		await page.waitForTimeout(3000);
		return ask<string>("file");
	});
	expect([300, 301], "premise: the row the stroke goes by").toContain((JSON.parse(json) as Kept).strokes.find((s) => s.id === made.beside)!.lineAnchor?.line);
	await opened(note, json, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), is = judged("a free stroke on a callout", "svg", e, keys, await shown(ask, keys, made));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 120_000);

it("a closed fold with no ink in it between two pieces of ink: the rows are read", async () => {
	await opened(NOTE, file, async (_page, ask) => {
		await ask("fold", 297, 314);
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)), is = judged("a closed fold between the ink", "svg", e, KEYS, await shown(ask, KEYS, ids));
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 60_000);

it.each([
	["a block of code under a name a plugin may draw, still the rows it was written in", ["```later", "let a = 1;", "```"], "line 300, ```"], ["such a block as the plugin draws it", ["```chart", "Made up.", "```"], "line 300, ```"],
	["plain code by its name, with a plugin's block in its place", ["```js", "Made up.", "```"], "line 300, a block (Foreign)"],
] as const)("%s, between two pieces of ink: nothing is read, and the console names it", async (name, rows, why) => {
	await opened(withRows(300, ...rows), between, async (_page, ask) => unread(name, await ask<Exported>("export", "svg", KEYS_BETWEEN.map((k) => ids[k]!)), why));
}, 60_000);

it("a block between two pieces of ink that the editor has only once the text is parsed so far down: the file is as without the reading", async () => {
	await opened(withRows(300, "```js", "Parsed later.", "```"), between, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", KEYS_BETWEEN.map((k) => ids[k]!));
		console.log(`LOOK a block there once the text is parsed | ${JSON.stringify({ ...e, file: undefined })}`);
		expect([e.plain, e.said], "[the file to the letter as without the reading, what the console says]").toEqual([true, ["Handwriting: the rows above the ink were not read for the export: line 300, a block (Foreign)"]]);
		quiet(e);
	}, { parse: true });
}, 60_000);

it("the first ink on a shut callout's own row: nothing is read", async () => {
	const note = withRows(255, "> [!note]- Made up"), { json, made } = await write(note);
	await opened(note, json, async (_page, ask) => unread("ink on a callout's row", await ask<Exported>("export", "svg", KEYS.map((k) => made[k]!)), "line 255, > ["));
}, 90_000);

it.each([["a plain row", "Line 429 of the note.", ""], ["a shut callout", "> [!note]- Made up", "line 429, > ["]] as const)("attached ink on a word, and free ink that goes by the row above it, %s", async (name, row, why) => {
	const note = withRows(ROW - 1, row), { json: all, made } = why ? await write(note) : { json: file, made: { ...ids } }, keys: Key[] = ["tied", "beside"];
	const json = await opened(note, all, async (page, ask) => {
		await ask("readPast", ROW); await ask("jump", ROW);
		made.beside = (await ask<string[]>("pen", ROW, 1000, 10))[0]!;
		await page.waitForTimeout(3000);
		const kept = JSON.parse(await ask<string>("file")) as Kept;
		kept.strokes = kept.strokes.filter((s) => s.id === made.beside || s.id === made.tied);
		kept.attachments = kept.attachments.filter((a) => a.strokeIds?.includes(made.tied!));
		expect(kept.strokes.find((s) => s.id === made.beside)!.lineAnchor?.line, "premise: it goes by the row above").toBe(ROW - 1);
		return JSON.stringify(kept);
	});
	await opened(note, json, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!));
		if (why) return unread(`free ink by the row above, ${name}`, e, why);
		const is = judged(`free ink by the row above, ${name}`, "svg", e, keys, await shown(ask, keys, made));
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 120_000);

it.each([["a shut callout", "> [!note]- Made up", "line 300, > ["], ["a callout with a picture in it", "> [!note] Drawn.\n> ![[photo.png]]", "line 300, > ["], ["HTML with a picture in it", "\n<div>\n<img src=\"photo.png\">\n</div>\n", "line 301, <d"], ["another plugin's block", "A foreign block.", "line 300, a block (Foreign)"]])("%s between two pieces of ink, which can still grow after it was drawn: nothing is read, and the console names it", async (name, row, why) => {
	await opened(withRows(300, ...row.split("\n")), between, async (_page, ask) => {
		await ask("jump", 60);
		unread(name, await ask<Exported>("export", "svg", KEYS_BETWEEN.map((k) => ids[k]!)), why);
	});
}, 60_000);
