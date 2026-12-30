import { afterAll, beforeAll, expect, it } from "vitest";
import type { Exported, Page_ } from "./attachedInkExportPage";
import { BESIDE, heightsIn, inkStays, judged, KEYS, LINES, NOTE, opened, pan, quiet, r2, RIGHT, ROW, shown as shownWith, start, stop, unread, write, WRITTEN, zoomOut, type Ask, type Ids, type Key } from "./attachedInkExportCells";

let file = "", ids: Ids = {};
const shown = (ask: Ask, keys: Key[], made = ids) => shownWith(ask, keys, made);
beforeAll(async () => { await start(); ({ json: file, made: ids } = await write(NOTE)); }, 240_000);
afterAll(stop);

it.each([["svg", true], ["pdf", true], ["svg", false]] as const)("%s: the note opened at its top, a block of no height there, the box over the text shown: %s; exported at once", async (what, box) => {
	await opened(NOTE, file, async (page, ask) => {
		const list = KEYS.map((k) => ids[k]!), clip = { x: 0, y: 0, width: 1400, height: 1100 }, before = await page.screenshot({ clip });
		const e = await ask<Exported>("export", what, list), after = await page.screenshot({ clip }), right = await shown(ask, KEYS), is = judged("opened at once", what, e, KEYS, right);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		expect(Object.values(is.now).every((d) => Math.abs(d) <= RIGHT), "each on its own place too").toBe(true);
		quiet(e);
		expect(before.equals(after), "the pane's picture before the export and after it, to the px").toBe(true);
	}, { box });
}, 120_000);

it("straight to the word, a free stroke there, half the rows above read then; closed, opened again and exported at once", async () => {
	const keys: Key[] = [...KEYS, "beside"], made: Ids = { ...ids };
	const json = await opened(NOTE, file, async (page, ask) => {
		await ask("jump", ROW);
		made.beside = (await ask<string[]>("pen", BESIDE, 1000))[0]!;
		await page.waitForTimeout(3000); await ask("readPast", 100);
		const kept = await ask<string>("file"), e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), is = judged("after a jump, half the rows above read", "svg", e, keys, await shown(ask, keys, made));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
		return kept;
	});
	await opened(NOTE, json, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), is = judged("one place written after a jump, opened at once", "svg", e, keys, await shown(ask, keys, made));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
	await opened(NOTE, json, async (_page, ask) => {
		await ask("jump", ROW);
		const list = keys.map((k) => made[k]!), e = await ask<Exported>("export", "svg", list), more: Exported[] = [];
		for (let i = 0; i < 4; i++) more.push(await ask<Exported>("export", "svg", list));
		const right = await shown(ask, keys, made), is = judged("one place written after a jump, the word on the screen", "svg", e, keys, right), onWord = e.ink[2]!.slice(0, 3).map((y, i) => y! - right[i]!);
		console.log(`LOOK five exports in a row, the first row's top, px | ${[e, ...more].map(({ after }) => after.y)}`);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		expect(Math.max(...onWord) - Math.min(...onWord), "on the screen too the ink of the word's row stands together").toBeLessThanOrEqual(RIGHT);
		quiet(e);
		for (const again of more) { quiet(again, 0); expect(Math.abs(again.after.y - e.before.y), "five exports in a row: the first row still where it stood before the first").toBeLessThanOrEqual(0.5); }
	});
}, 180_000);

it("the word read at 25 percent and a free stroke written there: as it was while zoomed; closed, opened again and exported at once", async () => {
	const keys: Key[] = [...KEYS, "beside"], made: Ids = { ...ids };
	const json = await opened(NOTE, file, async (page, ask) => {
		await ask("readPast", ROW); await ask("jump", ROW); await zoomOut(page);
		made.beside = (await ask<string[]>("pen", BESIDE, 1000))[0]!;
		await page.waitForTimeout(3000);
		const e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), y = heightsIn("svg", e.file);
		console.log(`LOOK at 25 | ${JSON.stringify({ ...e, file: undefined, out: y })}`);
		expect(e.before.k, "premise: zoomed out").toBeLessThan(0.3);
		expect(e.plain, "the file to the letter as without the reading").toBe(true);
		quiet(e, 0);
		return ask<string>("close");
	});
	await opened(NOTE, json, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), is = judged("one place written at 25 percent, opened at once", "svg", e, keys, await shown(ask, keys, made));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 180_000);

it("the word read at 25 percent, a free stroke written there, and back at 100 percent in the same opening: exported a second after that, as without the reading, and 3.5 s later", async () => {
	const keys: Key[] = [...KEYS, "beside"], made: Ids = { ...ids };
	await opened(NOTE, file, async (page, ask) => {
		await ask("readPast", ROW); await ask("jump", ROW); await zoomOut(page);
		made.beside = (await ask<string[]>("pen", BESIDE, 1000))[0]!;
		await page.waitForTimeout(3000);
		expect([await ask<boolean>("hundred", 45), (await ask<Page_>("stands")).k], "premise: back at 100 percent").toEqual([true, 1]);
		unread("a second after the zoom", await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), "the pane is not at rest");
		await page.waitForTimeout(3500);
		const e = await ask<Exported>("export", "svg", keys.map((k) => made[k]!)), is = judged("back at 100 percent after 25", "svg", e, keys, await shown(ask, keys, made));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 120_000);

it("back at 100 percent after 25, and one finger moves the page in the seconds after: exported when they are over, the rows are read, the page stays and nothing is saved", async () => {
	await opened(NOTE, file, async (page, ask) => {
		await ask("readPast", ROW); await ask("jump", ROW); await zoomOut(page);
		expect([await ask<boolean>("hundred", 45), (await ask<Page_>("stands")).k], "premise: back at 100 percent").toEqual([true, 1]);
		const was = await ask<Page_>("stands");
		await pan(page, 300);
		expect((await ask<Page_>("stands")).row, `premise: the finger moved the page on from row ${was.row}`).toBeGreaterThan(was.row);
		await page.waitForTimeout(3500);
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)), is = judged("back at 100 percent after 25, a finger after that", "svg", e, KEYS, await shown(ask, KEYS));
		expect(e.said, "what the console says").toEqual([expect.stringContaining("were read for the export")]);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
		inkStays(e);
	});
}, 120_000);

it("a line typed at the note's top while the word is not drawn; closed, opened again and exported at once", async () => {
	const json = await opened(NOTE, file, async (page, ask) => {
		await ask("enter"); await page.waitForTimeout(3000);
		const kept = await ask<string>("file"), e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)), is = judged("typed above", "svg", e, KEYS, await shown(ask, KEYS));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		expect(e.before.focus, "premise: the text has the focus").toBe(true);
		quiet(e);
		return kept;
	});
	await opened([...LINES.slice(0, 3), "", ...LINES.slice(3)].join("\n"), json, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)), is = judged("typed above, opened again", "svg", e, KEYS, await shown(ask, KEYS));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 180_000);

it.each([
	["the headings have no look yet", { parsed: false }, "line 99, a heading has no look yet"], ["the editor stands behind Reading view", { hidden: true }, "the pane is not at rest"], ["the editor's measure fails on the way", { breaks: 3 }, "an error"],
	["the rows take longer than a second", { slow: 400 }, "it takes too long"], ["what the pane does after the reading fails", { foul: true }, "an error"],
] as const)("%s: the file is as without the reading", async (name, set, why) => {
	await opened(NOTE, file, async (_page, ask) => {
		await ask("set", set);
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!));
		console.log(`LOOK ${name} | ${JSON.stringify({ ...e, file: undefined })}`);
		expect(e.plain, "the file to the letter as without the reading").toBe(true);
		expect(e.said.map((s) => s.split(": ")[2]), "what the console says stopped it").toEqual([why]);
		if (!("hidden" in set)) quiet(e);
		else expect([e.writes, e.same], "[pages saved, the ink file as it was]").toEqual([0, true]);
	});
}, 90_000);

it("each way the reading stops, with the word on the screen and its place written after a jump: the file is as without the reading", async () => {
	const json = await opened(NOTE, file, async (page, ask) => { await ask("jump", ROW); await ask("pen", BESIDE, 1000); await page.waitForTimeout(3000); return ask<string>("file"); });
	for (const [name, set] of [["no look", { parsed: false }], ["a failing measure", { breaks: 3 }], ["too slow", { slow: 400 }]] as const) await opened(NOTE, json, async (_page, ask) => {
		await ask("jump", ROW); await ask("set", set);
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!));
		console.log(`LOOK the word on the screen, ${name} | ${JSON.stringify({ ...e, file: undefined })}`);
		expect([name, e.plain], "the file to the letter as without the reading").toEqual([name, true]);
		quiet(e);
	});
}, 90_000);

let settled: (number | null)[] | null = null;
it.each([["under the pane", 0], ["above the pane", 300]] as const)("another plugin puts a row into the text %s while the rows are read: the file is as without the reading, the pane stays on its row, attached ink goes with its word, and loose ink keeps its place while its line's number goes on", async (name, row) => {
	const was = (settled ??= await opened(NOTE, file, async (_page, ask) => shown(ask, KEYS))), off = (at: (number | null)[]) => at.map((y, i) => r2(y! - was[i]!));
	const inFile = async (ask: Ask) => (JSON.parse(await ask<string>("file")) as { attachments: { shown?: { dy: number } }[] }).attachments.map((g) => g.shown?.dy ?? 0);
	const [without, alone] = await opened(NOTE, file, async (page, ask) => { if (row) await ask("jump", row); await ask("putIn"); await page.waitForTimeout(3000); const saved = await inFile(ask); return [off(await shown(ask, KEYS)), saved] as const; });
	await opened(NOTE, file, async (page, ask) => {
		if (row) await ask("jump", row);
		await ask("set", { types: 3 });
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!));
		await page.waitForTimeout(3000);
		const saved = await inFile(ask), lines = await ask<(number | null)[]>("lines", KEYS.map((k) => ids[k]!)), by = off(await shown(ask, KEYS));
		console.log(`LOOK a row put in ${name} | ink moved by ${by}, and by ${without} without an export | the groups in the ink file ${saved}, and ${alone} without an export | lines ${lines} | ${JSON.stringify({ ...e, file: undefined })}`);
		expect([e.plain, e.said], "[the file to the letter as without the reading, what the console says]").toEqual([true, ["Handwriting: the rows above the ink were not read for the export: the text was changed meanwhile"]]);
		for (const at of [e.after, e.later]) expect([at.row, Math.abs(at.y - e.before.y) <= 0.5], `the first row in the pane, by its number, stays: ${at.y} for ${e.before.y}`).toEqual([e.before.row + (row ? 1 : 0), true]);
		expect(by.every((d, i) => Math.abs(d - (i < 2 ? 15 : 0)) <= RIGHT), `attached ink one row of 15 px further down with its word, loose ink where it was: ${by}`).toBe(true);
		expect(by.every((d, i) => Math.abs(d - without[i]!) <= RIGHT), `as with the same row put in without an export: ${by} for ${without}`).toBe(true);
		expect([saved.length, saved.every((d, i) => Math.abs(d - alone[i]!) <= 0.5)], `the ink file has the attached ink where it has it without an export: ${saved} for ${alone}`).toEqual([2, true]);
		expect(lines.slice(2), "the lines loose ink goes by: one further than they were").toEqual([ROW + 1, 256, 286]);
	});
}, 120_000);

it("rows above the ink changed from elsewhere, while the pane stands at the note's top and nobody has seen them since: nothing is read", async () => {
	await opened(NOTE, file, async (_page, ask) => {
		expect(await ask<boolean>("replace", 100, 101, "A row of many words. ".repeat(60)), "premise: the changed row waits for its first measure").toBe(true);
		unread("rows changed unseen", await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)), "the pane is not at rest");
	});
}, 90_000);

it("headings the editor's parse has not reached yet", async () => {
	await opened(NOTE, file, async (_page, ask) => {
		expect(await ask<number>("parsedTo"), "premise: parsed down to a row far above the word").toBeLessThan(4000);
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!));
		await ask("parseAll");
		const is = judged("headings not parsed", "svg", e, KEYS, await shown(ask, KEYS));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	}, { parse: true });
}, 90_000);

it("a theme that scrolls smoothly", async () => {
	await opened(NOTE, file, async (_page, ask) => {
		await ask("jump", 60); await ask("set", { smooth: true });
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!));
		await ask("set", { smooth: false });
		const is = judged("smooth scrolling", "svg", e, KEYS, await shown(ask, KEYS));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 90_000);

it("a second pane on the note further down", async () => {
	await opened(NOTE, file, async (_page, ask) => {
		await ask("jump", 60);
		const alone = (await ask<Page_>("stands")).paper;
		await ask("second", 200); await ask("jump", 70); await ask("jump", 60);
		console.log(`LOOK the paper with one pane and with a second one, no export yet | ${alone}, ${(await ask<Page_>("stands")).paper}`);
		const list = KEYS.map((k) => ids[k]!), before = await ask<object>("secondStands", list), e = await ask<Exported>("export", "svg", list), after = await ask<object>("secondStands", list);
		const is = judged("two panes", "svg", e, KEYS, await shown(ask, KEYS));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
		expect(after, "the second pane's scroll, first row and ink").toEqual(before);
	}, { width: 3000 });
}, 120_000);

it.each([["at the paper's lower end", 0], ["far to the side", "aside"]] as const)("the pane %s, Infinite canvas on, with no text in it but a stroke", async (name, where) => {
	await opened(NOTE, file, async (page, ask) => {
		expect(await ask<boolean>("paper", where), "premise: no row in the pane").toBe(true);
		const here = (await ask<string[]>("pen", 0, 500))[0]!;
		await page.waitForTimeout(2000);
		const list = [...KEYS.map((k) => ids[k]!), here], e = await ask<Exported>("export", "svg", list), seen = e.ink.map((at) => at.at(-1)!);
		console.log(`LOOK the stroke in the pane ${name}, px down the screen before, right after and a second later | ${seen} | its line ${JSON.stringify(JSON.parse(await ask<string>("file")).strokes.find((s: { id: string }) => s.id === here)?.lineAnchor)} | scrolls ${JSON.stringify(e.scrolls)}`);
		await page.evaluate(() => { document.querySelector(".cm-scroller")!.scrollLeft = 0; });
		const is = judged(`the pane ${name}`, "svg", e, KEYS, await shown(ask, KEYS));
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		expect(e.said, "a drawing under the text or beside it does not stop the reading").toEqual([expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/)]);
		expect(seen.every((y) => Math.abs(y - seen[0]!) <= 0.5), `the stroke in the pane stays: ${seen}`).toBe(true);
		quiet(e);
	});
}, 90_000);

const SPOILT = { dx: 0, dy: -40 };
type Kept = { attachments: ({ id: string; ref: object; strokeIds?: string[]; [more: string]: unknown })[] };
const onPicture = (a: Kept["attachments"][0], image: string, more = {}) => ({ v: 3, id: `ink-on-${image}`, ref: a.ref, strokeIds: a.strokeIds!, target: { kind: "image", image }, ...more });
it("ink on a picture that hangs on the word: taken by those words", async () => {
	const kept = JSON.parse(file) as Kept, [tied, old] = kept.attachments as [Kept["attachments"][0], Kept["attachments"][0]], { strokeIds: _ids, ...words } = tied;
	kept.attachments = [{ ...words, v: 3, id: "picture-1", image: "one", shown: SPOILT }, onPicture(tied, "one", { shown: SPOILT }), old];
	await opened(NOTE, JSON.stringify(kept), async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)), is = judged("ink on a picture", "svg", e, KEYS, await shown(ask, KEYS));
		expect([is.today.tied, is.today.tiedOld].map((y) => Math.round(y!) + 0), "premise: without the reading the one is off by its number, the other is not").toEqual([-40, 0]);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 90_000);

it("attached ink whose words stand beside others than when it was attached: one space more in the row after them", async () => {
	const kept = JSON.parse(file) as Kept;
	for (const a of kept.attachments) a.shown = SPOILT;
	await opened(LINES.map((l, i) => (i === ROW ? l.replace(" ", "  ") : l)).join("\n"), JSON.stringify(kept), async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)), is = judged("one space more beside the words", "svg", e, KEYS, await shown(ask, KEYS));
		expect([is.today.tied, is.today.tiedOld].map((y) => Math.round(y!) + 0), "premise: off by their numbers without the reading").toEqual([-40, -40]);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	});
}, 90_000);

it.each([["ink without a line of its own", 1], ["ink on a picture that hangs on no words", 1], ["attached ink whose words are gone", 2], ["attached ink in a closed fold", 2]] as const)("%s, beside the others: nothing is read, the pane is as before to the px; and the file once the rows were scrolled through by hand", async (what, n) => {
	const kept = JSON.parse(file) as Kept & { strokes: { id: string; lineAnchor?: object }[] }, gone = what.includes("gone"), keys = KEYS.filter((k) => !gone || k !== "free"), list = keys.map((k) => ids[k]!), clip = { x: 0, y: 0, width: 1400, height: 1100 };
	if (gone) kept.strokes = kept.strokes.filter((s) => s.id !== ids.free);
	if (what.includes("line")) delete kept.strokes.find((s) => s.id === ids.free)!.lineAnchor;
	if (what.includes("picture")) kept.attachments = [kept.attachments[0]!, onPicture(kept.attachments[1]!, "two")];
	await opened(gone ? LINES.map((l, i) => (i + 1 === ROW ? "Quite other words." : l)).join("\n") : NOTE, JSON.stringify(kept), async (page, ask) => {
		if (what.includes("fold")) await ask("fold", 423, 439);
		const before = await page.screenshot({ clip }), e = await ask<Exported>("export", "svg", list), after = await page.screenshot({ clip });
		unread(what, e, `${what} (${n})`);
		expect(before.equals(after), "the pane's picture before the export and after it, to the px").toBe(true);
		expect([e.ink[1], e.ink[2]], "the ink on the screen, right after and a second later").toEqual([e.ink[0], e.ink[0]]);
		const right = await shown(ask, keys);
		await page.waitForTimeout(1000); await ask("jump", 5);
		const is = judged(`${what}, all rows scrolled through`, "svg", await ask<Exported>("export", "svg", list), keys, right);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
	});
}, 90_000);

it.each([["at its top", 0], ["on the word", ROW], ["at its foot", 900]] as const)("Infinite canvas off, the note %s", async (name, row) => {
	await opened(NOTE, file, async (_page, ask) => {
		if (row) await ask("jump", row);
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)), is = judged(`Infinite canvas off, ${name}`, "svg", e, KEYS, await shown(ask, KEYS));
		expect(e.scrolls.length, "premise: rows were read").toBeGreaterThan(2);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
	}, { canvas: false });
}, 90_000);

it("another plugin's block in the pane, below the lowest ink, which would begin anew: nothing is read", async () => {
	await opened(LINES.map((l, i) => (i + 1 === 470 ? "A foreign block." : l)).join("\n"), file, async (_page, ask) => {
		await ask("jump", 480);
		unread("a block in the pane below the ink", await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)), "line 470, a block (Foreign)");
	});
}, 60_000);

const longer = (more: string) => LINES.map((l, i) => (!WRITTEN.some(([, row]) => row === i + 1) && l.startsWith("Line") ? `${l} ${more}`.trim() : l)).join("\n");
it("long paragraphs the editor has not drawn, whose height it guesses too high; and the same note in a pane half as wide, Infinite canvas off", async () => {
	const long = longer("ill lil ".repeat(120)), { json, made } = await write(long), list = KEYS.map((k) => made[k]!);
	await opened(long, json, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", list), word = await ask<number>("rowTop", ROW), is = judged("long paragraphs", "svg", e, KEYS, await shown(ask, KEYS, made));
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(e.later.text, "premise: the guess was too high, px").toBeLessThan(e.before.text);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e, 2048, true);
		expect(Math.abs(word - await ask<number>("rowTop", ROW)), "how far the word's row, by the editor's own list, stands after the export from where it stands once the rows are read by hand, px").toBeLessThanOrEqual(1);
	});
	await opened(long, json, async (_page, ask) => unread("a pane half as wide as the ink's, Infinite canvas off", await ask<Exported>("export", "svg", list), "ink of another width or text size"), { pane: 700, canvas: false });
}, 180_000);

it("paragraphs the editor has not drawn, whose height it guesses too low", async () => {
	const long = longer(`${"m".repeat(156)} `.repeat(4)), { json, made } = await write(long);
	await opened(long, json, async (_page, ask) => {
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => made[k]!)), word = await ask<number>("rowTop", ROW), is = judged("paragraphs guessed too low", "svg", e, KEYS, await shown(ask, KEYS, made));
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(e.later.text - e.before.text, "premise: the guess was too low, px").toBeGreaterThan(2000);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e, Math.ceil(e.later.text - e.before.text) + 256);
		expect(Math.abs(word - await ask<number>("rowTop", ROW)), "how far the word's row, by the editor's own list, stands after the export from where it stands once the rows are read by hand, px").toBeLessThanOrEqual(1);
	});
}, 120_000);

const CALLOUT = 262, ROWS = ["> [!note] Drawn.", ...Array.from({ length: 8 }, (_, i) => `> Some words, row ${i + 1}.`)];
let callout: Awaited<ReturnType<typeof write>> | null = null;
it.each([["right after the opening", false], ["after one scroll through the note and back", true]] as const)("an open callout with words alone, far higher than the editor guesses it, loose ink above it and below it, exported %s: each stroke where the screen shows it", async (name, scrolled) => {
	const note = LINES.map((l, i) => ROWS[i + 1 - CALLOUT] ?? l).join("\n"), { json, made } = (callout ??= await write(note)), list = KEYS.map((k) => made[k]!);
	await opened(note, json, async (_page, ask) => {
		const high = async () => r2(await ask<number>("rowTop", CALLOUT + ROWS.length) - await ask<number>("rowTop", CALLOUT));
		if (scrolled) { await ask("readPast", BESIDE); await ask("jump", 5); }
		const guess = await high(), e = await ask<Exported>("export", "svg", list), is = judged(`a callout far higher than its guess, ${name}`, "svg", e, KEYS, await shown(ask, KEYS, made)), real = await high();
		console.log(`LOOK the callout, ${name}, px by the editor's list before the export and once all is read | ${guess}, ${real}`);
		expect([Math.round(guess), Math.round(real)], "premise: the callout's height for the editor, before and in the end").toEqual([scrolled ? 241 : 15, 241]);
		if (scrolled) expect(is.unread, "premise: with every row seen today's file is right too").toBeLessThanOrEqual(RIGHT);
		else expect(is.unread, "premise: apart without the reading, by the callout and the headings").toBeGreaterThan(200);
		expect(e.said, "what the console says").toEqual([expect.stringMatching(/^Handwriting: the rows down to line \d+ were read/)]);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		expect(Object.values(is.now).every((d) => Math.abs(d) <= RIGHT), "each on its own place too").toBe(true);
		quiet(e);
	});
}, 120_000);

it("the automatic copy reads no row", async () => {
	await opened(NOTE, file, async (_page, ask) => {
		const is = await ask<{ today: number[]; copy: number[]; forCopy: number; forSvg: number }>("copied", KEYS.map((k) => ids[k]!));
		console.log(`LOOK the automatic copy | ${JSON.stringify(is)}`);
		expect(is.copy, "its strokes: as without the reading").toEqual(is.today);
		expect([is.forCopy, is.forSvg > 0], "[scrolls for the copy, the page is scrolled for the SVG]").toEqual([0, true]);
	});
}, 60_000);

it("the next stroke after an export: the ink file and the paper as after a scroll through the same rows by hand", async () => {
	type Kept = { strokes: { id: string; pts: number[]; lineAnchor?: { line: number; top: number } }[]; attachments?: unknown[] };
	const after = (how: "export" | "by hand" | "nothing") => opened(NOTE, file, async (page, ask) => {
		if (how === "export") quiet(await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)));
		if (how === "by hand") { await ask("readPast", BESIDE); await ask("jump", 5); }
		const read = (await ask<Page_>("stands")).paper;
		await ask("jump", ROW);
		const id = (await ask<string[]>("pen", BESIDE, 1000))[0]!;
		await page.waitForTimeout(3000);
		const kept = JSON.parse(await ask<string>("file")) as Kept, { pts, lineAnchor } = kept.strokes.find((s) => s.id === id)!;
		return { paper: [read, (await ask<Page_>("stands")).paper], stroke: [r2(pts[1]!), lineAnchor!.line, r2(lineAnchor!.top)], old: kept.strokes.filter((s) => s.id !== id).map((s) => JSON.stringify({ ...s, gen: 0 })).sort(), groups: kept.attachments!.map((a) => JSON.stringify(a)) };
	});
	const [exported, byHand, nothing] = [await after("export"), await after("by hand"), await after("nothing")];
	const told = (a: typeof exported) => ({ paper: a.paper, stroke: a.stroke, anchors: a.old.map((s) => JSON.parse(s).lineAnchor ?? null) });
	console.log(`LOOK the next stroke | ${JSON.stringify({ exported: told(exported), byHand: told(byHand), nothing: told(nothing) })}`);
	expect(exported.stroke, "[the new stroke's place, its line, its line's top]").toEqual(byHand.stroke);
	expect([...exported.old, ...exported.groups].filter((s) => ![...byHand.old, ...byHand.groups, ...nothing.old, ...nothing.groups].includes(s)), "what stands of older ink in the file and stands there neither by hand nor without an export").toEqual([]);
	expect(exported.paper[1], "the paper's height").toBe(byHand.paper[1]);
}, 120_000);

it("another note in the same editor and this one again after an export: the page comes back as without one", async () => {
	const back = (exports: boolean) => opened(NOTE, file, async (_page, ask) => {
		await ask("readPast", BESIDE); await ask("jump", 200);
		if (exports) quiet(await ask<Exported>("export", "svg", KEYS.map((k) => ids[k]!)));
		await ask("awayAndBack");
		return ask<Page_>("stands");
	});
	const [without, withOne] = [await back(false), await back(true)];
	console.log(`LOOK another note and back | ${JSON.stringify({ without, withOne })}`);
	expect(withOne).toEqual(without);
}, 120_000);
