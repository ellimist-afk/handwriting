import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLOCKS, closeBrowser, counted, LAST, makeNote, OLD, open, savedUnder, startBrowser, under, widened, writeLast, type Call, type Files, type Made } from "./blockHeightsFarRig";
import type { Mount } from "./blockHeightsFarPage";

let five: Made, one: Made, none: Made, wide: Files;

beforeAll(async () => {
	await startBrowser();
	[five, one, none] = await Promise.all([makeNote(BLOCKS), makeNote(BLOCKS.slice(0, 1)), makeNote([])]);
	wide = widened(five.files);
}, 300_000);
afterAll(closeBrowser);

interface Road {
	name: string;
	o: () => Partial<Mount>;
	split?: { jump: number; width?: number };
	then?: (call: Call) => Promise<unknown>;
	left?: Partial<Mount>;
}
const ROADS: Road[] = [
	{ name: "a start with the scroll that was kept", o: () => ({ camera: five.kept }) },
	{ name: "a heading link to the last line", o: () => ({ jump: LAST }) },
	{ name: "a split of a note that is open", o: () => ({}), split: { jump: LAST } },
	{ name: "a narrower split, blocks wider than their text", o: () => ({ files: wide }), split: { jump: LAST, width: 660 }, left: { width: 660 } },
	{ name: "blocks wider than their text", o: () => ({ files: wide, jump: LAST }) },
	{ name: "a tab opened off the screen and shown later", o: () => ({ jump: LAST, hidden: true }), then: (call) => call("show") },
	{ name: "the text made larger at the end", o: () => ({ jump: LAST }), then: (call) => call("font", 20), left: { font: 20 } },
	{ name: "the pane made narrower at the end, blocks wider than their text", o: () => ({ files: wide, jump: LAST }), then: (call) => call("width", 660), left: { width: 660 } },
	{ name: "Infinite canvas switched on at the end, blocks wider than their text", o: () => ({ files: wide, jump: LAST, width: 620 }), then: (call) => call("infinite", true), left: { width: 620, infinite: true } },
];

describe.concurrent("far under the handwriting blocks of a note, before any is drawn", () => {
	it.each(ROADS)("$name: ink stands where it stays, and a new word is saved on its line", async ({ o, split, then, left }) => {
		const at = split ? 1 : 0;
		const saved = await open({ files: five.files, late: 40, ...o() }, async (call) => {
			if (split) {
				await call("roll", LAST);
				await call("split", split);
			}
			await then?.(call);
			const { id, ref, look } = await writeLast(call, [five.old], at);
			expect(look.blocks.map((b) => b.drawn), "premise: five blocks, none drawn here").toEqual([false, false, false, false, false]);
			const shown = await call("goTo", 68, at);
			expect(shown.blocks.map((b) => b.drawn), "premise: every block is drawn").toEqual([true, true, true, true, true]);
			expect(counted(shown), "drawn against counted from afar, px").toEqual(counted(look));
			const back = await call("roll", LAST, at);
			expect(under(back, id, LAST) - ref, "the new word off its line after a look at the top, px").toBeCloseTo(0, 0);
			expect(under(look, five.old, OLD) - under(back, five.old, OLD), "yesterday's ink before that look against after it, px").toBeCloseTo(0, 0);
			return { id, ref, files: await call("files") };
		});
		await open({ files: saved.files, ...left }, async (call) => {
			expect(under(await call("roll", LAST), saved.id, LAST) - saved.ref, "the new word off its line in the note opened again, px").toBeCloseTo(0, 0);
		});
	}, 120_000);

	it.each([5, 1].flatMap((n) => [1, 2, 0.5].map((zoom) => ({ n, zoom, percent: zoom * 100 }))))("$n blocks at $percent percent: yesterday's ink on its words, a new word saved on its line", async ({ n, zoom }) => {
		const note = n === 1 ? one : five;
		const saved = await open({ files: note.files, jump: LAST, late: 40 }, async (call) => {
			if (zoom !== 1) {
				await call("roll", LAST);
				await call("zoom", zoom);
			}
			const { id, ref, look } = await writeLast(call, [note.old]);
			expect(look.blocks.map((b) => b.drawn), "premise: none drawn here").toEqual(Array.from({ length: n }, () => false));
			expect(under(look, note.old, OLD) - note.ref, "yesterday's ink off its words, px").toBeCloseTo(0, 0);
			expect(under(await call("roll", LAST), id, LAST) - ref, "the new word off its line after a look at the top, px").toBeCloseTo(0, 0);
			return { id, ref, files: await call("files") };
		});
		await open({ files: saved.files }, async (call) => {
			expect(under(await call("roll", LAST), saved.id, LAST) - saved.ref, "the new word off its line in the note opened again, px").toBeCloseTo(0, 0);
		});
	}, 120_000);

	it("a block put in above, seen from below, and its undo: the ink stays, the words go down by the block's height and come back", async () => {
		await open({ files: five.files, jump: LAST, late: 40 }, async (call) => {
			await call("goTo", LAST);
			const put = await call("insert", 20), high = put.blocks[0]!;
			expect([put.blocks.length, high.drawn], "premise: a sixth block, not drawn").toEqual([6, false]);
			const by = five.ref - under(await call("goTo", LAST), five.old, OLD);
			expect(by, "the words against the ink, px").toBeCloseTo(high.counted, 0);
			expect(five.ref - under(await call("roll", LAST), five.old, OLD), "the same after a look at the block").toBeCloseTo(by, 0);
			await call("undo");
			const back = await call("goTo", LAST);
			expect(back.blocks, "premise: the block is out").toHaveLength(5);
			expect(under(back, five.old, OLD) - five.ref, "the ink off its words after the undo, px").toBeCloseTo(0, 0);
		});
	}, 120_000);

	it("a word written with every block of its note drawn is saved at the same place as ever: five blocks above it, one, none", () => {
		const down = [five, one, none].map(({ files }) => {
			const note = Object.entries(files).find(([path]) => /[0-9a-f]\.json$/.test(path) && !path.includes(".block"))![1];
			const { strokes } = JSON.parse(note) as { strokes: { pts: number[]; lineAnchor: { line: number; top: number; y: number } }[] };
			return strokes.map((s) => ({ line: s.lineAnchor.line, row: s.lineAnchor.top, words: s.lineAnchor.y, pen: s.pts[1] }));
		});
		expect(down).toEqual([
			[{ line: OLD, row: 5496, words: 6218.6, pen: 6223 }],
			[{ line: OLD, row: 5496, words: 5642.6, pen: 5647 }],
			[{ line: OLD, row: 5496, words: 5498.6, pen: 5503 }],
		]);
	});

	it("a note only opened, looked through and left keeps every byte of its files: five blocks, one, none", async () => {
		for (const { files } of [five, one, none]) {
			await open({ files, jump: LAST, late: 40 }, async (call) => {
				await call("roll", LAST);
				expect(await call("files")).toEqual(files);
			});
		}
	}, 120_000);

	it("a pen under the blocks writes at once while they are read for the first time, and right after: both words are on their lines", async () => {
		await open({ files: five.files, jump: LAST, late: 40, latePages: 2600 }, async (call, first) => {
			expect(first.blocks, "premise: no block is read").toEqual([]);
			const early = newWord((await call("writeOn", LAST)).strokes, [five.old]);
			for (let i = 0; i < 300 && (await call("look")).blocks.length < 5; i++) await call("wait", 1);
			const id = newWord((await call("writeOn", LAST - 2)).strokes, [five.old, early]), look = await call("roll", LAST);
			expect([under(look, early, LAST), under(look, id, LAST - 2)].map(Math.round), "the words against their lines after a look at the top, px").toEqual([five.ref, five.ref].map(Math.round));
		});
		await open({ files: five.files, jump: LAST, late: 40, latePages: 60_000 }, async (call) => {
			expect((await call("writeOn", LAST)).strokes, "under blocks that do not come").toHaveLength(2);
		});
	}, 120_000);

	it("words over the blocks, on the line of one and between two, written while they are read: each stands on its line", async () => {
		const lines = [54, 63, 64, 67], over = (line: number): number => BLOCKS.filter((b) => b <= line).length;
		const { words, files } = await open({ files: five.files, jump: 60, late: 40, latePages: 6000 }, async (call) => {
			const words: { id: string; line: number; blocks: number }[] = [];
			for (const line of lines) {
				const wrote = await call("writeOn", line);
				expect(wrote.blocks, "premise: no block is read").toEqual([]);
				words.push({ id: newWord(wrote.strokes, [five.old, ...words.map((w) => w.id)]), line, blocks: over(line) });
			}
			for (const w of words) expect(under(await blocksIn(call, 5, w.line), w.id, w.line) - five.ref, `the word of line ${w.line} off its line, px`).toBeCloseTo(0, 0);
			return { words, files: await call("files") };
		});
		await saved(files, words);
	}, 120_000);

	it("a block whose file is missing, or broken, holds no pen up", async () => {
		const [, page] = Object.keys(five.files).filter((path) => /\.block\d+\.json$/.test(path)), text = five.files[page!]!;
		const missing = { ...five.files }, broken = { ...five.files, [page!]: text.slice(0, text.length / 2) };
		delete missing[page!];
		for (const files of [missing, broken]) {
			await open({ files, jump: LAST, late: 40, latePages: 200 }, async (call, first) => {
				expect(first.blocks, "premise: the other blocks are in").toHaveLength(4);
				expect((await call("writeOn", LAST)).strokes, "the word is on the note").toHaveLength(2);
			}, /could not|unreadable|damaged/i);
		}
	}, 120_000);

	it("two panes with two notes, the blocks of one not read yet: the pen writes in both", async () => {
		const id = "0c5f6a7e-1111-4c1e-9d7e-3a0a5b6c7d8e", text = five.files["Note.md"]!.replace(/^handwriting-page-id: .*$/m, `handwriting-page-id: ${id}`);
		await open({ files: { ...five.files, "Other.md": text }, path: "Other.md", jump: LAST, late: 40, latePages: 60_000 }, async (call) => {
			expect((await call("split", { jump: LAST })).blocks, "premise: no block is read").toEqual([]);
			expect((await call("writeOn", LAST, 1)).strokes, "yesterday's word and the new one").toHaveLength(2);
			expect((await call("writeOn", LAST, 0)).strokes, "the word in the note with no block").toHaveLength(1);
		});
	}, 120_000);

	it("nothing moves under a pen that is down: the pane gets narrower, or the blocks are read", async () => {
		await open({ files: wide, jump: LAST, late: 40 }, async (call) => {
			await call("goTo", LAST);
			const { after, asked, moved, wet } = await call("writeAcross", LAST, { width: 620, ms: 500 });
			expect([asked, moved, wet], "asked, px the line went, the pen still inks").toEqual([0, 0, true]);
			expect(after.strokes, "premise: the stroke is on the note").toHaveLength(2);
			expect(counted(await call("goTo", 68)), "drawn against counted after the lift, px").toEqual(counted(after));
		});
		await open({ files: five.files, jump: LAST, late: 3500 }, async (call, first) => {
			expect(first.strokes, "premise: the note's ink is not read").toEqual([]);
			const { after, moved, wet } = await call("writeAcross", LAST, { ms: 6500 });
			expect([moved, wet], "px the line went, the pen still inks").toEqual([0, true]);
			expect(after.blocks, "premise: the blocks came").toHaveLength(5);
		});
	}, 120_000);

	it("a block that grows under the pen is counted at its new height, in its own pane and far under it in a split of the note", async () => {
		await open({ files: five.files, late: 40 }, async (call) => {
			await call("roll", LAST);
			await call("split", { jump: LAST });
			const before = counted(await call("goTo", 72))[4]!, after = counted(await call("writeLow"))[4]!;
			expect(after, "premise: it grew").toBeGreaterThan(before + 20);
			expect(counted(await call("goTo", LAST))[4], "in its pane, scrolled away").toBe(after);
			const there = await call("wait", 3000, 1);
			expect(there.blocks[4]!.drawn, "premise: not drawn in the split").toBe(false);
			expect(counted(there)[4], "in the split").toBe(after);
		});
	}, 120_000);

	it("asks once and is quiet: a pane that goes back and forth between two widths, and a block drawn taller than its height says", async () => {
		await open({ files: wide, jump: LAST, width: 620, late: 40 }, async (call) => {
			await call("flip", 608, 620, 41);
			await call("wait", 300);
			expect(await call("asks", 800), "transactions in a pane left alone").toBe(0);
		});
		await open({ files: wide, jump: LAST, width: 620, late: 40 }, async (call, _first, page) => {
			await page.addStyleTag({ content: ".handwriting-block { min-height: 333px !important; }" });
			expect(counted(await call("goTo", 68))[2], "premise: taller than it says").toBe(333);
			await call("wait", 300);
			expect(await call("asks", 800), "transactions with the blocks on the screen").toBe(0);
			await call("goTo", LAST);
			await call("width", 640);
			await call("wait", 300);
			expect(await call("asks", 800), "transactions far under them").toBe(0);
		});
	}, 120_000);
});

const WINDOWS = [
	{ name: "the note's ink is read", o: { late: 3500 } },
	{ name: "the blocks are read", o: { late: 40, latePages: 3500 } },
];
const newWord = (strokes: readonly { id: string }[], known: readonly string[]): string => {
	const id = strokes.find((s) => !known.includes(s.id))?.id;
	expect(id, "the word is on the note").toBeDefined();
	return id!;
};
async function blocksIn(call: Call, n = 5, line = LAST, at = 0) {
	for (let i = 0; i < 240 && (await call("look", at)).blocks.length < n; i++) await call("wait", 50);
	const look = await call("goTo", line, at);
	expect(look.blocks, "premise: the blocks came").toHaveLength(n);
	return look;
}
async function saved(files: Files, words: { id: string; line: number; blocks: number }[], o: Partial<Mount> = {}, said?: RegExp): Promise<void> {
	for (const w of words) expect(savedUnder(files, w.id, w.line, w.blocks), `the word of line ${w.line} in the file, px under its line's top`).toBeCloseTo(7, 0);
	await open({ files, late: 40, ...o }, async (call) => {
		for (const w of words) expect(under(await call("goTo", w.line), w.id, w.line), `the word of line ${w.line} in the note opened again, px under its line`).toBeCloseTo(five.ref, 0);
	}, said);
}

async function pastedEarly(line: number, o: Partial<Mount>, then: (call: Call, id: string) => Promise<void>): Promise<{ id: string; files: Files }> {
	const own = /^handwriting-page-id: (.*)$/m.exec(none.files["Note.md"]!)![1]!, id = "0c5f6a7e-1111-4c1e-9d7e-3a0a5b6c7d8e";
	const other = Object.fromEntries(Object.entries(none.files).map(([path, text]) => [path.replace("Note.md", "Other.md").replaceAll(own, id), text.replaceAll(own, id)]));
	return open({ files: { ...five.files, ...other }, path: "Other.md", jump: line }, async (call) => {
		await call("copy", [newWord((await call("writeOn", line)).strokes, [none.old])]);
		await call("next", "Note.md", line, o);
		const look = await call("paste"), pasted = newWord(look.strokes, [five.old]);
		expect(look.blocks, "premise: no block is in").toEqual([]);
		expect(under(look, pasted, line) - five.ref, "premise: the ink is beside the line, px").toBeCloseTo(0, 0);
		await then(call, pasted);
		return { id: pasted, files: Object.fromEntries(Object.entries(await call("files")).filter(([path]) => !path.includes(id) && path !== "Other.md")) };
	});
}

describe.concurrent("ink written before the blocks over it are in", () => {
	it.each(WINDOWS)("a word written before $name stands on its line once they are in", async ({ o }) => {
		const { id, files } = await open({ files: five.files, jump: LAST, ...o }, async (call, first) => {
			expect(first.blocks, "premise: no block is in").toEqual([]);
			const wrote = await call("writeOn", LAST), id = newWord(wrote.strokes, [five.old]);
			expect(wrote.blocks, "premise: no block is in at the lift").toEqual([]);
			const after = await blocksIn(call);
			expect(under(after, id, LAST) - five.ref, "the word off its line, px").toBeCloseTo(0, 0);
			expect(under(after, five.old, OLD) - five.ref, "yesterday's ink off its words, px").toBeCloseTo(0, 0);
			expect(await call("inked"), "the lines with ink on the screen").toEqual([OLD, LAST]);
			return { id, files: await call("files", false) };
		});
		await saved(files, [{ id, line: LAST, blocks: 5 }, { id: five.old, line: OLD, blocks: 5 }]);
	}, 120_000);

	it.each(WINDOWS)("a pen on the glass while $name: its word stands on its line after the lift", async ({ o }) => {
		const { id, files } = await open({ files: five.files, jump: LAST, ...o }, async (call, first) => {
			expect(first.blocks, "premise: no block is in").toEqual([]);
			const { after, moved, wet } = await call("writeAcross", LAST, { ms: 5000 });
			expect([moved, wet], "px the line went under the pen, the pen still inks").toEqual([0, true]);
			const id = newWord(after.strokes, [five.old]);
			expect(under(await blocksIn(call), id, LAST) - five.ref, "the word off its line, px").toBeCloseTo(0, 0);
			return { id, files: await call("files") };
		});
		await saved(files, [{ id, line: LAST, blocks: 5 }]);
	}, 120_000);

	it("a pen held on the glass while the blocks come in one by one: none moves the line under it, all stand at the lift, and the word is as tall as it was written", async () => {
		const { id, files } = await open({ files: five.files, jump: LAST, late: 40, latePages: 2000, perBlock: 200 }, async (call, first) => {
			expect(first.blocks, "premise: no block is in").toEqual([]);
			const { after, moved, wet, inked, stand } = await call("writeAcross", LAST, { ms: 13_000 });
			expect([moved, wet, inked], "px the line went under the pen, the pen still inks, the lines with ink on the screen").toEqual([0, true, [LAST]]);
			expect(stand, "blocks in the note in the task of the lift").toBe(5);
			const id = newWord(after.strokes, [five.old]);
			const right = async (when: string): Promise<void> => {
				const look = await call("goTo", LAST), tall = (one: string): number => look.strokes.find((s) => s.id === one)!.tall;
				expect([under(look, id, LAST), under(look, five.old, OLD)].map(Math.round), `the words against their lines ${when}, px`).toEqual([five.ref, five.ref].map(Math.round));
				expect(tall(id), `the word's height against yesterday's, written alike, ${when}, px`).toBeCloseTo(tall(five.old), 0);
				expect(await call("inked"), `the lines with ink on the screen ${when}`).toEqual([OLD, LAST]);
			};
			await right("after the lift");
			expect((await call("undo")).strokes.map((s) => s.id), "one undo takes the word").toEqual([five.old]);
			await call("redo");
			await right("after the redo");
			return { id, files: await call("files") };
		});
		await saved(files, [{ id, line: LAST, blocks: 5 }]);
	}, 120_000);

	it("a pen held on the glass in the second of two panes while the list of all blocks brings in pages newer than their pictures: they stand at the lift", async () => {
		await open({ files: wide, jump: LAST, late: 40, latePages: 3000 }, async (call) => {
			expect((await call("split", { jump: LAST })).blocks, "premise: no block is in").toEqual([]);
			const { after, moved, wet, stand } = await call("writeAcross", LAST, { ms: 15_500 }, 1);
			expect([moved, wet], "px the line went under the pen, the pen still inks").toEqual([0, true]);
			expect(stand, "blocks in the pane in the task of the lift").toBe(5);
			expect(under(await call("goTo", LAST, 1), newWord(after.strokes, [five.old]), LAST) - five.ref, "the word off its line, px").toBeCloseTo(0, 0);
		});
	}, 120_000);

	it("the text changed in the second of two panes while a pen is held there, pages newer than their pictures read before: no block comes in, all stand at the lift", async () => {
		await open({ files: wide, jump: LAST, late: 40, latePages: 3000 }, async (call) => {
			expect((await call("split", { jump: LAST })).blocks, "premise: no block is in").toEqual([]);
			const { after, moved, wet, stand } = await call("writeAcross", LAST, { ms: 6000, typed: 4500 }, 1);
			expect([moved, wet], "px the line went under the pen, the pen still inks").toEqual([0, true]);
			expect(stand, "blocks in the pane in the task of the lift").toBe(5);
			expect(under(await call("goTo", LAST, 1), newWord(after.strokes, [five.old]), LAST) - five.ref, "the word off its line, px").toBeCloseTo(0, 0);
		});
	}, 120_000);

	it("a block written in for as long as the four over it come in, the text changed meanwhile: its ink shows all the time, it stands still, and they stand at the lift", async () => {
		const line = BLOCKS.at(-1)!, page = Object.keys(five.files).filter((path) => /\.block\d+\.json$/.test(path)).at(-1)!;
		const files = await open({ files: five.files, jump: line, late: 40, latePages: 13_000, perBlock: -3000 }, async (call) => {
			await blocksIn(call, 1, line);
			const { ink, still, stand } = await call("writeInBlock", 13_000);
			expect(still, "the block stood still in every frame").toBe(true);
			for (const [i, px] of ink.entries()) expect(px, `ink over the block, quarter ${i + 1} of ${ink.join(", ")} px`).toBeGreaterThan((ink[i - 1] ?? 0) + 50);
			expect(stand, "blocks in the note in the task of the lift").toBe(5);
			await call("wait", 1000);
			return call("files");
		});
		expect((JSON.parse(files[page]!) as { strokes: unknown[] }).strokes, "the stroke is saved in its block").toHaveLength(2);
	}, 120_000);

	it.each([{ name: "the note's ink is read", o: { late: 9000 } }, { name: "the blocks are read", o: { late: 40, latePages: 9000 } }])("two panes on the note, a word in each before $name: each word goes down once", async ({ o }) => {
		const { words, files } = await open({ files: five.files, jump: LAST, ...o }, async (call) => {
			expect((await call("split", { jump: LAST })).blocks, "premise: no block is in").toEqual([]);
			const a = newWord((await call("writeOn", LAST, 0)).strokes, [five.old]);
			const wrote = await call("writeOn", LAST - 3, 1), b = newWord(wrote.strokes, [five.old, a]);
			expect(wrote.blocks, "premise: no block is in at the lift").toEqual([]);
			for (const at of [0, 1]) {
				const look = await blocksIn(call, 5, LAST, at);
				expect([under(look, a, LAST) - five.ref, under(look, b, LAST - 3) - five.ref].map(Math.round), `the words off their lines in pane ${at + 1}, px`).toEqual([0, 0]);
			}
			return { words: [{ id: a, line: LAST, blocks: 5 }, { id: b, line: LAST - 3, blocks: 5 }], files: await call("files") };
		});
		await saved(files, words);
	}, 120_000);

	it.each(WINDOWS.flatMap((w) => [true, false].map((before) => ({ ...w, before, when: before ? "before" : "after" }))))("a word written before $name, undone $when the blocks come, and its redo", async ({ o, before }) => {
		const { id, files } = await open({ files: five.files, jump: LAST, ...o }, async (call) => {
			const wrote = await call("writeOn", LAST), id = newWord(wrote.strokes, [five.old]);
			expect(wrote.blocks, "premise: no block is in at the lift").toEqual([]);
			if (!before) await blocksIn(call);
			expect((await call("undo")).strokes.some((s) => s.id === id), "one undo takes the word").toBe(false);
			if (before) await blocksIn(call);
			await call("redo");
			expect(under(await call("goTo", LAST), id, LAST) - five.ref, "the word off its line after the redo, px").toBeCloseTo(0, 0);
			return { id, files: await call("files") };
		});
		await saved(files, [{ id, line: LAST, blocks: 5 }]);
	}, 120_000);

	it("a block whose page is not there: the word stands under the others, and goes down with its line when that page comes", async () => {
		const [, page] = Object.keys(five.files).filter((path) => /\.block\d+\.json$/.test(path)), files = { ...five.files }, said = /could not|unreadable|damaged/i;
		delete files[page!];
		const { id, four, all } = await open({ files, jump: LAST, late: 3500 }, async (call) => {
			const id = newWord((await call("writeOn", LAST)).strokes, [five.old]);
			expect(under(await blocksIn(call, 4), id, LAST) - five.ref, "the word off its line, four blocks in, px").toBeCloseTo(0, 0);
			const four = await call("files");
			await call("arrive", page!, five.files[page!]!);
			expect(under(await blocksIn(call), id, LAST) - five.ref, "the word off its line, the fifth in, px").toBeCloseTo(0, 0);
			return { id, four, all: await call("files") };
		}, said);
		await saved(four, [{ id, line: LAST, blocks: 4 }], {}, said);
		await saved(all, [{ id, line: LAST, blocks: 5 }]);
	}, 120_000);

	it.each(WINDOWS.flatMap((w) => [{ ...w, line: LAST - 1, over: 5 }, { ...w, line: 67, over: 2 }]))("ink copied in another note and pasted beside line $line before $name stands on that line once they are in", async ({ o, line, over }) => {
		const { id, files } = await pastedEarly(line, o, async (call, id) => {
			expect(under(await blocksIn(call, 5, line), id, line) - five.ref, "the ink off its line, px").toBeCloseTo(0, 0);
		});
		await saved(files, [{ id, line, blocks: over }]);
	}, 120_000);

	it.each(WINDOWS)("ink pasted before $name, undone before the blocks come and put back after them, and both once more", async ({ o }) => {
		const line = LAST - 1;
		const { id, files } = await pastedEarly(line, o, async (call, id) => {
			for (const when of ["before", "after"]) {
				expect((await call("undo")).strokes.some((s) => s.id === id), `one undo takes it, ${when} the blocks`).toBe(false);
				await blocksIn(call, 5, line);
				await call("redo");
				expect(under(await call("goTo", line), id, line) - five.ref, `the ink off its line, undone ${when} the blocks, px`).toBeCloseTo(0, 0);
			}
		});
		await saved(files, [{ id, line, blocks: 5 }]);
	}, 120_000);

	it.each([0, 2])("a word written while the note's ink file cannot be read for a while, %i of its blocks not in: it stands on its line when the file is read again and they come", async (out) => {
		const late = Object.keys(five.files).filter((path) => /\.block\d+\.json$/.test(path)).slice(5 - out), files = { ...five.files }, said = /could not|unreadable|damaged/i;
		for (const path of late) delete files[path];
		const { id, after } = await open({ files, jump: LAST, late: 40 }, async (call) => {
			await blocksIn(call, 5 - out);
			expect((await call("hold")).blocks, "premise: the blocks stand there").toHaveLength(5 - out);
			const id = newWord((await call("writeOn", LAST)).strokes, [five.old]);
			await call("readable");
			for (const path of late) await call("arrive", path, five.files[path]!);
			await call("undo");
			await call("redo");
			const there = await blocksIn(call);
			expect([under(there, id, LAST), under(there, five.old, OLD)].map(Math.round), "the new word and yesterday's against their lines, px").toEqual([five.ref, five.ref].map(Math.round));
			return { id, after: await call("files") };
		}, said);
		await saved(after, [{ id, line: LAST, blocks: 5 }]);
	}, 120_000);

	it("a note with no block: a word written before its ink is read is saved where it was written", async () => {
		const { id, files } = await open({ files: none.files, jump: LAST, late: 3500 }, async (call, first) => {
			expect(first.strokes, "premise: the note's ink is not read").toEqual([]);
			const id = newWord((await call("writeOn", LAST)).strokes, [none.old]);
			await call("wait", 5000);
			expect(under(await call("goTo", LAST), id, LAST) - none.ref, "the word off its line, px").toBeCloseTo(0, 0);
			return { id, files: await call("files") };
		});
		await saved(files, [{ id, line: LAST, blocks: 0 }]);
	}, 120_000);

	it("a note with no block: a word written before its ink is read stays with yesterday's ink when a block goes in over both", async () => {
		await open({ files: none.files, jump: LAST, late: 3500 }, async (call) => {
			const id = newWord((await call("writeOn", LAST)).strokes, [none.old]), was = await call("wait", 5000), now = await call("insert", 20);
			const went = (one: string): number => now.strokes.find((s) => s.id === one)!.top - was.strokes.find((s) => s.id === one)!.top;
			expect(now.blocks, "premise: the block is in").toHaveLength(1);
			expect(went(id), "px the word went, as yesterday's ink did").toBeCloseTo(went(none.old), 0);
		});
	}, 120_000);

	it("a word written in the narrower of two panes before the blocks are read goes down by the blocks as that pane draws them", async () => {
		const { id, files } = await open({ files: five.files, jump: LAST, late: 40, latePages: 3500 }, async (call) => {
			await call("split", { jump: LAST, width: 620 });
			const wrote = await call("writeOn", LAST, 1), id = newWord(wrote.strokes, [five.old]), ref = under(wrote, id, LAST);
			expect(wrote.blocks, "premise: no block is in at the lift").toEqual([]);
			const first = await blocksIn(call), after = await blocksIn(call, 5, LAST, 1);
			expect(counted(after)[0], "premise: a block is lower in this pane, px").toBeLessThan(counted(first)[0]!);
			expect(under(after, id, LAST) - ref, "the word off its line in the pane it was written in, px").toBeCloseTo(0, 0);
			return { id, files: await call("files") };
		});
		await open({ files, jump: LAST, late: 40, width: 620 }, async (call) => {
			expect(under(await call("goTo", LAST), id, LAST) - five.ref, "the word off its line in that pane opened again, px").toBeCloseTo(0, 0);
		});
	}, 120_000);

	it("the note left before its blocks are read: the word is in the file", async () => {
		const { id, files } = await open({ files: five.files, jump: LAST, late: 40, latePages: 60_000 }, async (call) => {
			const id = newWord((await call("writeOn", LAST)).strokes, [five.old]);
			return { id, files: await call("files") };
		});
		await open({ files, late: 40 }, async (call) => {
			const again = await call("goTo", LAST);
			console.log(`a quit before the blocks are read: the word stands ${five.ref - under(again, id, LAST)} px over its line`);
			expect(again.strokes.map((s) => s.id).sort(), "the ink of the note opened again").toEqual([five.old, id].sort());
		});
	}, 120_000);

	it("a word written before the blocks are read, another tab in front when they come: on its line when this one is back", async () => {
		const { id, files } = await open({ files: five.files, jump: LAST, late: 40, latePages: 3500 }, async (call) => {
			const id = newWord((await call("writeOn", LAST)).strokes, [five.old]);
			await call("hide");
			await call("wait", 5000);
			await call("show");
			expect(under(await blocksIn(call), id, LAST) - five.ref, "the word off its line, px").toBeCloseTo(0, 0);
			return { id, files: await call("files") };
		});
		await saved(files, [{ id, line: LAST, blocks: 5 }]);
	}, 120_000);

	it.each([{ name: "at 200 percent", zoom: 2 }, { name: "at 50 percent", zoom: 0.5 }, { name: "with Infinite canvas on", infinite: true }])("a word written $name before the blocks are read stands on its line once they are in", async ({ zoom, infinite = false }) => {
		const { id, files } = await open({ files: five.files, jump: LAST, late: 40, latePages: 9000, infinite }, async (call) => {
			if (zoom) await call("zoom", zoom);
			await call("goTo", LAST);
			const wrote = await call("writeOn", LAST), id = newWord(wrote.strokes, [five.old]), ref = under(wrote, id, LAST);
			expect(wrote.blocks, "premise: no block is in at the lift").toEqual([]);
			expect(under(await blocksIn(call), id, LAST) - ref, "the word off its line, px").toBeCloseTo(0, 0);
			if (zoom) await call("zoom", 1);
			expect(under(await call("goTo", LAST), id, LAST) - ref, "the same at 100 percent").toBeCloseTo(0, 0);
			return { id, files: await call("files") };
		});
		await open({ files, late: 40 }, async (call) => {
			const again = await call("goTo", LAST);
			expect(Math.abs(under(again, id, LAST) - under(again, five.old, OLD)), "the word against yesterday's, each on its line, in the note opened again").toBeLessThan(6);
		});
	}, 120_000);

	it("ink attached to its words before the blocks are read goes down with them once", async () => {
		const { id, files } = await open({ files: five.files, jump: LAST, late: 40, latePages: 5000, attach: true }, async (call) => {
			const id = newWord((await call("writeOn", LAST)).strokes, [five.old]);
			await call("wait", 2500);
			expect(await call("attached"), "premise: the word is attached").toBe(1);
			expect(under(await blocksIn(call), id, LAST) - five.ref, "the word off its line, px").toBeCloseTo(0, 0);
			return { id, files: await call("files") };
		});
		await open({ files, late: 40 }, async (call) => {
			expect(under(await call("goTo", LAST), id, LAST) - five.ref, "the word off its line in the note opened again, px").toBeCloseTo(0, 0);
		});
	}, 120_000);
});
