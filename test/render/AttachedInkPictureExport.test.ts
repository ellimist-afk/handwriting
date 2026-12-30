import { afterAll, beforeAll, expect, it } from "vitest";
import type { Exported } from "./attachedInkExportPage";
import { BESIDE, inkStays, judged, KEYS, LINES, middlesByColour, opened, quiet, r2, RIGHT, ROW, shown, start, stop, unread, write, type Ids } from "./attachedInkExportCells";

const PICTURE = 300, ROWS_OF = Array.from({ length: 10 }, (_, i) => 120 + i * 20), PICTURED = LINES.map((l, i) => (ROWS_OF.includes(i + 1) ? "![[tall.png]]" : l)).join("\n");
let pictured = "", made: Ids = {}, list: string[] = [];
beforeAll(async () => { await start(); ({ json: pictured, made } = await write(PICTURED)); list = KEYS.map((k) => made[k]!); }, 240_000);
afterAll(stop);

it.each([["at once", "at its top", 0], ["late", "at its top", 0], ["late", "far below them", 600]] as const)("pictures above all the ink that were not seen since the note was opened, coming %s, the pane %s: the file is right", async (coming, where, row) => {
	const note = LINES.map((l, i) => ([160, 175, 190, 205].includes(i + 1) ? "![[tall.png]]" : l)).join("\n"), { json, made: ink } = await write(note);
	await opened(note, json, async (_page, ask) => {
		await ask("set", { coming });
		if (row) await ask("jump", row);
		const e = await ask<Exported>("export", "svg", KEYS.map((k) => ink[k]!)), is = judged(`pictures above all the ink, never drawn, coming ${coming}, the pane ${where}`, "svg", e, KEYS, await shown(ask, KEYS, ink));
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e, 256 + Math.max(0, e.later.text - e.before.text), coming === "late");
		expect(e.before.text - Math.min(e.after.text, e.later.text), "px the text is lower than before").toBeLessThanOrEqual(coming === "late" ? 4 * 85 : 1);
	});
}, 90_000);

it.each(["at once", "loaded", "late"] as const)("pictures above the word that were not seen since the note was opened, coming %s: nothing is read", async (coming) => {
	await opened(PICTURED, pictured, async (_page, ask) => {
		await ask("set", { coming });
		unread(`pictures never drawn, coming ${coming}`, await ask<Exported>("export", "svg", list), "line 260, a picture not drawn yet");
	});
}, 60_000);

it.each([["in the place of its row", 280], ["in its row", 290]] as const)("attached ink above a picture nobody has seen since the note was opened, and attached ink below it, the picture %s: the file is as without the reading, to the letter", async (where, row) => {
	const note = LINES.map((l, i) => (i + 1 === row ? "![[tall.png]]" : l)).join("\n"), { json, made: ink } = await write(note), all = KEYS.map((k) => ink[k]!);
	const both = await opened(note, json, async (_page, ask) => {
		await ask("readPast", ROW); await ask("jump", 255);
		const kept = JSON.parse(json) as { attachments: object[] };
		return JSON.stringify({ ...kept, attachments: [...kept.attachments, await ask<object>("record", "group-3", "Line 255", ink.up)] });
	});
	for (const coming of ["loaded", "late"] as const) await opened(note, both, async (_page, ask) => {
		await ask("set", { coming });
		unread(`attached ink on both sides of a picture never drawn, ${where}, coming ${coming}`, await ask<Exported>("export", "svg", all), `line ${row}, a picture not drawn yet`);
	});
}, 120_000);

it.each(["loaded", "late"] as const)("two pictures side by side in one row between two pieces of ink, seen before and drawn anew for the export, coming %s: the file is right", async (coming) => {
	const note = LINES.map((l, i) => (i + 1 === 290 ? "![[tall.png]] ![[tall.png]]" : l)).join("\n"), { json, made: ink } = await write(note), all = KEYS.map((k) => ink[k]!);
	await opened(note, json, async (_page, ask) => {
		await ask("set", { coming: "loaded" }); await ask("readPast", ROW);
		const right = await ask<(number | null)[]>("screen", all);
		await ask("jump", 5); await ask("set", { coming });
		const e = await ask<Exported>("export", "svg", all);
		expect(judged(`two pictures in one row, seen before, coming ${coming}`, "svg", e, KEYS, right).apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		expect(e.scrolls.length, "premise: the rows were read").toBeGreaterThan(2);
		quiet(e, 0);
	});
}, 90_000);

it.each(["loaded", "late"] as const)("ten pictures above the word, seen before and drawn anew for the export, coming %s: the file is right, and pane, copy and ink file go on as without an export", async (coming) => {
	type Kept = { strokes: { id: string; pts: number[]; lineAnchor?: { line: number; top: number } }[]; attachments?: unknown[] };
	const walked = (exports: boolean) => opened(PICTURED, pictured, async (page, ask) => {
		await ask("set", { coming: "loaded" }); await ask("readPast", ROW); await ask("jump", 5); await ask("set", { coming });
		const right = exports ? [] : await ask<(number | null)[]>("screen", list), e = exports ? await ask<Exported>("export", "svg", list) : null;
		const screen = await ask<number[]>("screen", list), { copy } = await ask<{ copy: number[] }>("copied", list, false);
		await ask("jump", ROW);
		const id = (await ask<string[]>("pen", BESIDE, 1000))[0]!;
		await page.waitForTimeout(3000);
		const kept = JSON.parse(await ask<string>("file")) as Kept, { pts, lineAnchor } = kept.strokes.find((s) => s.id === id)!;
		return { e, right, after: { screen, copy, next: [r2(pts[1]!), lineAnchor!.line, r2(lineAnchor!.top)], old: kept.strokes.filter((s) => s.id !== id).map((s) => JSON.stringify({ ...s, gen: 0 })).sort(), groups: kept.attachments!.map((a) => JSON.stringify(a)) } };
	});
	const plain = await walked(false), { e, after } = await walked(true), is = judged(`a picture seen before, coming ${coming}`, "svg", e!, KEYS, plain.right);
	console.log(`LOOK a picture seen before, coming ${coming}: with an export, without one | ${JSON.stringify([after, plain.after].map(({ screen, copy, next }) => ({ screen, copy, next })))}`);
	expect(e!.scrolls.length, "premise: the rows were read").toBeGreaterThan(2);
	expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
	quiet(e!, 0);
	expect(after, "the strokes on the screen, in the automatic copy, the next one, and what the ink file holds then").toEqual(plain.after);
}, 120_000);

it("pictures in the pane and close above it, seen before, each coming 200 ms late when it is drawn anew: nothing is read, and the page stays in every frame", async () => {
	await opened(PICTURED, pictured, async (page, ask) => {
		await ask("set", { coming: "loaded" }); await ask("readPast", ROW); await ask("jump", PICTURE + 10);
		expect((await ask<{ picture: number }>("heights")).picture, "premise: the picture is in the pane").toBeGreaterThan(300);
		await ask("set", { coming: "late" });
		const e = await ask<Exported>("export", "svg", list);
		await page.waitForTimeout(500);
		unread("pictures in the pane and close above it", e, "line 260, a picture in the pane or close above it");
		inkStays(e);
		const then = await ask<{ picture: number; held: string[] }>("heights");
		expect([then.picture, then.held.filter(Boolean)], "[the picture's height, the heights still held]").toEqual([380, []]);
	});
}, 60_000);

it("one picture seen before, 200 ms late when it is drawn anew: with it in the pane or close above it nothing is read; further above the rows are, the file is right, and nothing is left of it", async () => {
	const note = LINES.map((l, i) => (i + 1 === 280 ? "![[tall.png]]" : l)).join("\n"), { json, made: ink } = await write(note), all = KEYS.map((k) => ink[k]!);
	await opened(note, json, async (_page, ask) => {
		await ask("set", { coming: "loaded" }); await ask("readPast", ROW);
		const right = await ask<(number | null)[]>("screen", all);
		for (const row of [285, 325, 395]) {
			await ask("set", { coming: "loaded" }); await ask("jump", row); await ask("set", { coming: "late" });
			const e = await ask<Exported>("export", "svg", all);
			if (row < 395) unread(`a picture in row 280, the pane at row ${row}`, e, "line 280, a picture in the pane or close above it");
			else {
				expect(judged(`a picture in row 280, the pane at row ${row}`, "svg", e, KEYS, right).apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
				expect(e.scrolls.length, "premise: the rows were read").toBeGreaterThan(2);
				quiet(e, 0);
			}
			inkStays(e);
		}
	});
}, 90_000);

it("pictures seen before, coming 200 ms late, and the reading fails while one is held at its height: the file is as without the reading, and nothing is left of it", async () => {
	await opened(PICTURED, pictured, async (page, ask) => {
		await ask("set", { coming: "loaded" }); await ask("readPast", ROW); await ask("jump", 5);
		await ask("set", { coming: "late", breaks: "held" });
		const e = await ask<Exported>("export", "svg", list);
		await page.waitForTimeout(500);
		console.log(`LOOK the reading fails while a picture is held | ${JSON.stringify({ ...e, file: undefined })}`);
		expect(e.scrolls.length, "premise: rows were read").toBeGreaterThan(2);
		expect([e.plain, e.said], "[the file to the letter as without the reading, what the console says]").toEqual([true, ["Handwriting: the rows above the ink were not read for the export: an error"]]);
		quiet(e, 0);
		inkStays(e);
		expect((await ask<{ held: string[] }>("heights")).held.filter(Boolean), "the heights still held").toEqual([]);
	});
}, 60_000);

it("a picture close below the pane at the note's top, seen before, the rows between it and the word not: the file is right", async () => {
	const note = LINES.map((l, i) => (i + 1 === 70 ? "![[tall.png]]" : l)).join("\n"), { json, made: ink } = await write(note), all = KEYS.map((k) => ink[k]!);
	for (const coming of ["loaded", "late"] as const) await opened(note, json, async (_page, ask) => {
		await ask("set", { coming: "loaded" }); await ask("jump", 75); await ask("jump", 5); await ask("set", { coming });
		const e = await ask<Exported>("export", "svg", all);
		await ask("set", { coming: "loaded" });
		expect(e.before.y + await ask<number>("rowTop", 70) - await ask<number>("rowTop", 4), "premise: where the picture begins on the screen; the pane ends at 1040 px").toBeGreaterThan(1040);
		const is = judged(`a picture in row 70, seen before, coming ${coming}`, "svg", e, KEYS, await shown(ask, KEYS, ink));
		expect(is.unread, "premise: apart without the reading").toBeGreaterThan(20);
		expect(is.apart, "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
		quiet(e);
		if (coming !== "late") return;
		await ask("jump", 5); await ask("set", { coming });
		const left = await ask<{ before: string[]; after: string[]; now: string[] }>("leave");
		expect([left.before.some(Boolean), ...left.after, ...left.now].filter(Boolean), "the note left right after an export: the picture below the pane held then, and none afterwards").toEqual([true]);
	});
}, 120_000);

it("a note of 2,000 rows with 40 attached groups and a free stroke beside each: the time it takes, also on a processor four times slower", async () => {
	const ROWS = Array.from({ length: 40 }, (_, i) => 30 + i * 49), LONG = Array.from({ length: 2000 }, (_, i) => (i < 3 ? LINES[i]! : ROWS.includes(i + 1) ? `Here word${i + 1}x is named.` : i % 18 === 8 ? `## Part ${(i + 10) / 18}` : `Line ${i + 1} of the note.`)).join("\n");
	const pairs: [string, string][] = [], colour = (i: number) => `#10${(16 + i).toString(16).padStart(2, "0")}50`;
	const json = await opened(LONG, "", async (page, ask) => {
		const records: object[] = [];
		await ask("readPast", 1950);
		for (const row of ROWS) {
			await ask("jump", row);
			const tied = (await ask<string[]>("pen", row, 500))[0]!, free = (await ask<string[]>("pen", row, 620))[0]!;
			await page.waitForTimeout(700);
			records.push(await ask<object>("record", `group-${row}`, `word${row}x`, tied)); pairs.push([tied, free]);
		}
		await page.waitForTimeout(2000);
		const kept = JSON.parse(await ask<string>("file")) as { strokes: { id: string; color: string; gen?: unknown }[]; attachments?: unknown[] };
		for (const s of kept.strokes) { s.color = colour(pairs.flat().indexOf(s.id)); delete s.gen; }
		kept.attachments = records;
		return JSON.stringify(kept);
	});
	for (const rate of [1, 4]) await opened(LONG, json, async (page, ask) => {
		const ids = pairs.flat(), cdp = await page.context().newCDPSession(page);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate });
		const e = await ask<Exported>("export", "svg", ids);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
		await ask("parseAll"); await ask("readPast", 1950);
		const right = await ask<(number | null)[]>("screen", ids), again = await ask<Exported>("export", "svg", ids), y = middlesByColour("svg", e.file);
		const off = ids.map((_, i) => r2((y.get(colour(i)) ?? NaN) - right[i]!)), unread = ids.map((_, i) => r2((e.today[i] ?? NaN) - right[i]!)), span = (v: number[]) => r2(Math.max(...v) - Math.min(...v));
		console.log(`LOOK 2,000 rows, 40 groups, ${rate} times slower | ${JSON.stringify({ ms: e.ms, said: e.said, moved: e.moved, writes: e.writes, same: e.same, apart: span(off), apartUnread: span(unread), msAllRead: again.ms })}`);
		quiet(e, 1000); quiet(again, 0);
		if (rate === 1) expect(span(off), "how far two strokes stand off each other's place at most, px").toBeLessThanOrEqual(RIGHT);
	}, { parse: true });
}, 280_000);
