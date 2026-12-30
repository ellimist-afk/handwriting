import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { BlockColumnApi } from "./blockColumnWidthPage";
import type { At, BlockEraseApi } from "./blockEraseEdgePage";
import type { Both, Ink, TakesAllApi } from "./eraserTakesAllPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { countInk, decodePng } from "./pngInk";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; --text-normal: #222; --background-primary: #fff; --size-4-8: 32px; --file-margins: 32px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}`;
const TEXT = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a note to write on`).join("\n");

let script = "", browser: Browser;
beforeAll(async () => {
	const out = await build({ entryPoints: [here("./eraserTakesAllPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockColumnWidthObsidian.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Column = <K extends keyof BlockColumnApi>(fn: K, ...args: unknown[]) => Promise<any>;
type Erase = <K extends keyof BlockEraseApi>(fn: K, ...args: Parameters<BlockEraseApi[K]>) => Promise<Awaited<ReturnType<BlockEraseApi[K]>>>;
type All = <K extends keyof TakesAllApi>(fn: K, ...args: Parameters<TakesAllApi[K]>) => Promise<Awaited<ReturnType<TakesAllApi[K]>>>;
interface Open {
	page: Page; column: Column; erase: Erase; all: All;
	undo: () => Promise<Both>; redo: () => Promise<Both>;
	overNote: At[]; overBlock: At[];
	onNote: At; inBlock: At;
}
const MODES = ["whole strokes", "pixels"] as const, FROM = ["the note", "the block"] as const;
type Mode = (typeof MODES)[number];
type From = (typeof FROM)[number];

async function note(mode: Mode, run: (o: Open) => Promise<void>, at = { text: TEXT, line: 7, scrolled: 0 }, look: { body: string; css: string; infinite?: boolean } = { body: "theme-light", css: "" }): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 912 }, deviceScaleFactor: 1 });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="${look.body}"></body>`);
		await page.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css + look.css });
		await page.addScriptTag({ content: script });
		const ask = (api: string) => (fn: string, ...args: unknown[]) => page.evaluate(([w, f, a]) => (window as any)[w][f](...(a as unknown[])), [api, fn, args] as [string, string, unknown[]]);
		const column = ask("blockColumn") as Column, erase = ask("blockErase") as Erase, all = ask("takesAll") as All;
		await column("mount", { text: at.text, readable: true, paneW: 1400, infinite: look.infinite !== false });
		await all("keepsHistory");
		if (at.scrolled) await all("scroll", at.scrolled);
		await column("insert", at.line);
		await erase("eraser", { radius: 10, pixel: mode === "pixels" });
		const f = (await erase("buttons")).frame, y = f.t - 90;
		for (const dy of [0, 50]) await erase("contact", [[f.l + 200, y + dy], [f.l + 300, y + dy + 4]], "pen");
		for (const v of [40, 80]) await erase("letter", 200, 320, v, v + 14);
		const s = await all("settled");
		expect([s.live.note.length, s.live.block.length], "premise: two words on the note, two in the block").toEqual([2, 2]);
		const key = (name: string) => async (): Promise<Both> => { await all("focus"); await page.keyboard.press(name); return all("settled"); };
		const [x, v] = await erase("at", 260, 47);
		await all("since");
		await run({ page, column, erase, all, undo: key("Control+z"), redo: key("Control+y"), overNote: [[x, y - 8], [x, y + 8]], overBlock: [[x, v - 14], [x, v + 14]], onNote: [x, y + 26], inBlock: [x, v + 16] });
		if (await all("open")) expect((await column("look")).errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}
const way = (o: Open, from: From): At[] => (from === "the note" ? [o.onNote, o.inBlock] : [o.inBlock, o.onNote]);
const id = (line: string): string => line.split(" ")[0]!;
const lost = (was: string[], now: string[]): string[] => was.filter((s) => !now.includes(s));
function once(at: string, ...inks: Ink[]): void {
	for (const ink of inks) for (const list of [ink.note, ink.block]) expect.soft(new Set(list.map(id)).size, `${at}: a stroke is there twice`).toBe(list.length);
}
function same(at: string, now: Both, as: Both): void {
	expect.soft(now.live, `${at}: the ink as it is shown`).toEqual(as.live);
	expect.soft(now.files, `${at}: the ink as it is saved`).toEqual(as.files);
	once(at, now.live, now.files);
}
function took(mode: Mode, was: Both, now: Both, ...halves: ("note" | "block")[]): void {
	for (const half of ["note", "block"] as const) {
		const went = halves.includes(half) ? 1 : 0;
		expect.soft(lost(was.live[half], now.live[half]), `words the eraser took of the ${half}`).toHaveLength(went);
		expect.soft(now.live[half], `strokes of the ${half} after it`).toHaveLength(2 + (went ? (mode === "pixels" ? 1 : -1) : 0));
	}
}
const step = (mode: Mode, half: string): string => `${half} replace -1 +${mode === "pixels" ? 2 : 0}`;

describe.each(MODES)("one step over the note and a block, %s", (mode) => {
	async function stepped(o: Open): Promise<{ was: Both; gone: Both }> {
		const was = await o.all("settled"), { steps, ink: gone } = await o.all("oneStep", o.overNote, o.overBlock);
		expect(steps, "premise: a step of two").toBe(2);
		took(mode, was, gone, "note", "block");
		return { was, gone };
	}

	it("one Undo brings both back, one Redo takes both again, in both files too and after opening anew", async () => {
		await note(mode, async (o) => {
			const { was, gone } = await stepped(o);
			same("after Undo", await o.undo(), was);
			same("after Redo", await o.redo(), gone);
			same("after Undo again", await o.undo(), was);
			const anew = await o.all("openedAnew");
			expect.soft(anew.live, "opened anew").toEqual(was.files);
		});
	}, 60_000);

	it("with the block removed since, Undo brings back the note's half, and the next one the step before it", async () => {
		await note(mode, async (o) => {
			const { was, gone } = await stepped(o);
			await o.all("binned");
			const back = await o.undo();
			expect.soft(back.live, "the note's half is back, the removed block is left alone").toEqual({ note: was.live.note, block: gone.live.block });
			expect.soft(back.files, "and in the files").toEqual({ note: was.files.note, block: gone.files.block });
			expect.soft((await o.redo()).live, "Redo").toEqual(gone.live);
			expect.soft((await o.undo()).live, "Undo again").toEqual(back.live);
			await o.undo();
			await o.undo();
			expect.soft((await o.undo()).live.note, "the step before: the note's second word").toEqual(was.live.note.slice(0, 1));
		});
	}, 60_000);
});

describe.each(["another pane", "another device"] as const)("one step over the note and a block, one half changed by %s since", (by) => {
	it.each(["note", "block"] as const)("the %s's half cannot go back: the other half does, and nothing is there twice", async (half) => {
		await note("pixels", async (o) => {
			const was = await o.all("settled"), { ink: gone } = await o.all("oneStep", o.overNote, o.overBlock), other = half === "note" ? "block" : "note";
			const piece = lost(gone.live[half], was.live[half])[0]!;
			const now = await o.all("takenElsewhere", by, half, id(piece));
			expect(now.live[half], "premise: a piece the eraser left is gone").toHaveLength(2);
			const back = await o.undo();
			expect.soft(back.live[other], `the ${other}'s half is back`).toEqual(was.live[other]);
			expect.soft(back.files[other], `and in the ${other}'s file`).toEqual(was.files[other]);
			expect.soft(back.live[half], `the ${half} is as the other pane left it`).toEqual(now.live[half]);
			once("after Undo", back.live, back.files);
			const again = await o.redo();
			expect.soft(again.live, "Redo takes the half that came back").toEqual({ ...gone.live, [half]: now.live[half] });
			once("after Redo", again.live, again.files);
		});
	}, 60_000);

	it.each(["note", "block"] as const)("after Undo the word of the %s is gone: Redo takes the other half again, Undo brings that one back, and the word stays gone", async (half) => {
		await note("pixels", async (o) => {
			const was = await o.all("settled"), { ink: gone } = await o.all("oneStep", o.overNote, o.overBlock), other = half === "note" ? "block" : "note";
			same("after Undo", await o.undo(), was);
			const now = await o.all("takenElsewhere", by, half, id(lost(was.live[half], gone.live[half])[0]!));
			expect(now.live[half], "premise: the word is gone").toHaveLength(1);
			const again = await o.redo();
			expect.soft(again.live, "Redo").toEqual({ ...gone.live, [half]: now.live[half] });
			expect.soft(again.files[other], `the ${other}'s file after Redo`).toEqual(gone.files[other]);
			const back = await o.undo();
			expect.soft(back.live, "Undo again").toEqual({ ...was.live, [half]: now.live[half] });
			expect.soft(back.files[other], `the ${other}'s file after Undo`).toEqual(was.files[other]);
		});
	}, 60_000);
});

it.each(["note", "block"] as const)("the word the eraser took of the %s comes back with another device's file: Undo brings the other half back, and nothing is there twice", async (half) => {
	await note("whole strokes", async (o) => {
		const was = await o.all("settled"), before = await o.column("files"), other = half === "note" ? "block" : "note";
		await o.all("oneStep", o.overNote, o.overBlock);
		const now = await o.all("synced", half, half === "note" ? before.note : Object.values(before.blocks as Record<string, string>)[0]!);
		expect(now.live[half].map(id), "premise: the word is there again").toEqual(was.live[half].map(id));
		const back = await o.undo();
		expect.soft(back.live[other], `the ${other}'s half is back`).toEqual(was.live[other]);
		expect.soft(back.live[half].map(id), `the ${half} holds its two words`).toEqual(was.live[half].map(id));
		once("after Undo", back.live, back.files);
	});
}, 60_000);

describe.each(MODES)("the eraser over the note and a block, %s", (mode) => {
	describe.each(FROM)("put down on %s", (from) => {
		it.each(["open", "closed"] as const)("the size lock %s: it takes the ink of both, one Undo brings both back, one Redo takes both again", async (lock) => {
			await note(mode, async (o) => {
				if (lock === "closed") {
					const { l, r, t, b } = (await o.erase("buttons")).lock;
					await o.erase("contact", [[(l + r) / 2, (t + b) / 2]], "pen");
				}
				const size = await o.erase("state"), was = await o.all("settled");
				expect(size.locked, "premise: the size lock").toBe(lock === "closed");
				await o.all("since");
				await o.erase("down", way(o, from), "eraser");
				took(mode, was, await o.all("drawn"), "note", "block");
				await o.erase("up");
				const gone = await o.all("settled"), done = await o.all("since");
				took(mode, was, gone, "note", "block");
				expect.soft(done.steps, "steps of the history").toEqual([[step(mode, "note"), step(mode, "block")]]);
				expect.soft(done.saves.sort(), "saves").toEqual(["block", "note"]);
				same("after Undo", await o.undo(), was);
				same("after Redo", await o.redo(), gone);
				same("after Undo again", await o.undo(), was);
				const now = await o.erase("state");
				expect.soft([now.locked, now.width], "the block's size and its lock").toEqual([size.locked, size.width]);
				const anew = await o.all("openedAnew");
				expect.soft(anew.live, "opened anew").toEqual(was.files);
			});
		}, 60_000);
	});

	it.each(["note", "block"] as const)("control: an eraser over the ink of the %s alone is one step and one save of that file", async (half) => {
		await note(mode, async (o) => {
			const was = await o.all("settled");
			await o.erase("contact", half === "note" ? o.overNote : o.overBlock, "eraser");
			const gone = await o.all("settled"), done = await o.all("since");
			took(mode, was, gone, half);
			expect.soft(done.steps).toEqual([[step(mode, half)]]);
			expect.soft(done.saves).toEqual([half]);
			same("after Undo", await o.undo(), was);
		});
	}, 60_000);
});

describe("a block that takes no eraser gives none of its ink, wherever the eraser came down", () => {
	it.each([
		["not read yet", "the note", ["note"]], ["not read yet", "the block", []],
		["no measure yet", "the note", ["note"]], ["no measure yet", "the block", ["note"]],
		["locked copy", "the note", []], ["locked copy", "the block", []],
	] as const)("%s, put down on %s", async (how, from, halves) => {
		await note("whole strokes", async (o) => {
			await o.all("shut", how);
			const was = await o.all("settled");
			await o.erase("contact", way(o, from), "eraser");
			const now = await o.all("settled"), done = await o.all("since");
			took("whole strokes", was, now, ...halves);
			expect.soft(done.steps).toEqual(halves.map((half) => [step("whole strokes", half)]));
			expect.soft(done.saves).toEqual(halves);
		});
	}, 60_000);
});

describe("ink of a block that is not shown is not taken by an eraser from outside", () => {
	it("past the right edge of a block with its size locked", async () => {
		await note("whole strokes", async (o) => {
			const { lock, frame } = await o.erase("buttons"), y = o.inBlock[1] + 40;
			await o.erase("contact", [[(lock.l + lock.r) / 2, (lock.t + lock.b) / 2]], "pen");
			await o.erase("contact", [[frame.r - 60, y], [frame.r + 60, y]], "pen");
			const was = await o.all("settled");
			expect([(await o.erase("buttons")).frame.r, was.live.block.length], "premise: a word that runs out of the frame").toEqual([frame.r, 3]);
			await o.erase("contact", [[frame.r + 40, y - 30], [frame.r + 8, y - 4], [frame.r + 40, y]], "eraser");
			const near = await o.all("settled");
			expect.soft(lost(was.live.block, near.live.block), "the ring over the part that shows").toHaveLength(1);
			await o.undo();
			await o.erase("contact", [[frame.r + 40, y - 30], [frame.r + 14, y], [frame.r + 40, y]], "eraser");
			expect.soft((await o.all("settled")).live.block, "the ring over the part that does not").toEqual(was.live.block);
		});
	}, 60_000);

	it("under a picture that lies over the block", async () => {
		await note("whole strokes", async (o) => {
			const was = await o.all("settled"), [x, y] = o.overBlock[0]!;
			await o.all("picture", { l: x - 40, t: y - 6, r: x + 40, b: y + 40 });
			await o.erase("contact", [o.onNote, o.inBlock], "eraser");
			took("whole strokes", was, await o.all("settled"), "note");
		});
	}, 60_000);
});

describe.each(MODES)("an eraser put down in a block and drawn over its edge takes only ink the block shows, %s", (mode) => {
	async function locked(o: Open): Promise<void> {
		const { l, r, t, b } = (await o.erase("buttons")).lock;
		await o.erase("contact", [[(l + r) / 2, (t + b) / 2]], "pen");
	}
	const drawn = (ink: string[]): string[] => ink.map((s) => s.slice(id(s).length).replace(/\d+\.\d{7,}/g, (n) => Number(n).toFixed(6)));

	it.each(["right", "bottom"] as const)("a word that runs out of a block with its size locked, past its %s edge: the part that is not shown stays, the part that is goes as for an eraser from outside", async (side) => {
		await note(mode, async (o) => {
			await locked(o);
			const { frame: f } = await o.erase("buttons"), along = side === "right" ? o.inBlock[1] + 40 : o.inBlock[0] + 150;
			const p = (past: number, beside: number): At => (side === "right" ? [f.r + past, along + beside] : [along + beside, f.b + past]);
			await o.erase("contact", [p(-50, 0), p(60, 0)], "pen");
			const was = await o.all("settled");
			expect([(await o.erase("buttons")).frame, was.live.block.length], "premise: a word that runs out of the frame").toEqual([f, 3]);
			await o.erase("contact", [p(-40, -30), p(40, -30), p(14, 0), p(50, 0)], "eraser");
			same("the ring over the part that is not shown", await o.all("settled"), was);
			const over: At[] = [p(40, -30), p(8, -4), p(40, -30)], gone: string[][] = [];
			for (const way of [[p(-40, -30), ...over], over]) {
				await o.erase("contact", way, "eraser");
				const now = await o.all("settled");
				expect.soft(lost(was.live.block, now.live.block), "the ring over the last 2 px that are shown").toHaveLength(1);
				expect.soft(now.live.note, "the note's ink").toEqual(was.live.note);
				gone.push(drawn(now.live.block));
				same("after Undo", await o.undo(), was);
			}
			expect.soft(gone[0], "put down inside, and outside").toEqual(gone[1]);
		});
	}, 60_000);

	it("a word that runs out of the pane, Infinite canvas off: the part past the block's edge there stays", async () => {
		await note(mode, async (o) => {
			const pane = await o.page.evaluate(() => document.querySelector(".cm-scroller")!.getBoundingClientRect().right), y = o.inBlock[1] + 40, { frame: made } = await o.erase("buttons");
			await o.erase("contact", [[made.r - 40, y], [pane + 60, y]], "pen");
			const was = await o.all("settled"), { frame: f } = await o.erase("buttons"), word = (await o.erase("state")).block[2];
			expect(word, "premise: the word is in the block").toBeDefined();
			expect(f.r - made.r, "premise: px the word widened the block").toBeGreaterThan(40);
			expect(Math.abs(f.r - pane), "premise: px from the block's edge to the pane's").toBeLessThan(40);
			expect(word!.to[0] - f.r, "premise: px of the word past the block's edge").toBeGreaterThan(30);
			await o.erase("contact", [[f.r - 40, y - 30], [f.r + 40, y - 30], [f.r + 14, y], [f.r + 40, y]], "eraser");
			same("the ring over the part that is not shown", await o.all("settled"), was);
			await o.erase("contact", [[f.r - 40, y - 30], [f.r - 20, y]], "eraser");
			expect.soft(lost(was.live.block, (await o.all("settled")).live.block), "the ring over the part that is").toHaveLength(1);
		}, undefined, { body: "theme-light", css: "", infinite: false });
	}, 60_000);

	it.each([["as it was made", 1], ["the note zoomed out", 0.625], ["the note zoomed in", 1.5]] as const)("a block that hides nothing, %s: what is shown along every edge is taken, the ring's middle on it or just past the edge", async (_, zoom) => {
		await note(mode, async (o) => {
			if (zoom !== 1) await o.column("zoom", zoom);
			await locked(o);
			const { frame: f } = await o.erase("buttons"), v = (f.t + f.b) / 2 + 12, u = f.l + (f.r - f.l) * 0.6, clear: At = [f.l + (f.r - f.l) * 0.8, v];
			const edges: [string, At, At, (past: number) => At][] = [
				["left", [f.l + 4, v - 14], [f.l + 4, v + 14], (past) => [f.l - past, v]], ["right", [f.r - 4, v - 14], [f.r - 4, v + 14], (past) => [f.r + past, v]],
				["top", [u - 14, f.t + 4], [u + 14, f.t + 4], (past) => [u, f.t - past]], ["bottom", [u - 14, f.b - 4], [u + 14, f.b - 4], (past) => [u, f.b + past]],
			];
			for (const [side, from, to, at] of edges) for (const past of [-4, 3]) {
				const before = await o.all("settled");
				await o.erase("contact", [from, to], "pen");
				const was = await o.all("settled"), [mine] = lost(was.live.block, before.live.block);
				expect([mine === undefined, (await o.erase("buttons")).frame], `premise: a line along the ${side} edge, and the frame as it was`).toEqual([false, f]);
				await o.erase("contact", [clear, at(past)], "eraser");
				const now = await o.all("settled");
				expect.soft(now.live.block, `the line along the ${side} edge, the ring's middle ${past} px past it`).not.toContain(mine);
				await o.undo();
				await o.undo();
			}
		});
	}, 90_000);
});

describe("the note's own ink where it lies over a block is on the screen, and an eraser put down in the block takes it", () => {
	const DARK = "body { background: #1e1e1e; --text-normal: #ddd; --background-primary: #1e1e1e; }", GROUND = ".handwriting-block { background: #888 !important; }";
	it.each([
		["light theme", "theme-light", ""],
		["dark theme, lined paper", "theme-dark handwriting-paper-lines", DARK],
		["light theme, a snippet gives the block a ground nothing shows through", "theme-light", GROUND],
		["dark theme, grid paper, the same ground", "theme-dark handwriting-paper-grid", DARK + GROUND],
	])("%s", async (_, body, more) => {
		await note("whole strokes", async (o) => {
			const [x, y] = await o.erase("at", 420, 60), under = y + Math.ceil((await o.erase("buttons")).frame.b - y) + 40;
			const zigzag = (at: number): At[] => [[x - 40, at], [x - 20, at + 6], [x, at - 6], [x + 20, at + 6], [x + 40, at]];
			const shot = async (at = y): Promise<{ red: number; green: number[] }> => {
				const { px, channels } = decodePng(await o.page.screenshot({ clip: { x: x - 45, y: at - 15, width: 90, height: 30 } })), green: number[] = [];
				let red = 0;
				for (let i = 0; i < px.length; i += channels) {
					green.push(px[i + 1]!);
					if (px[i]! > 230 && px[i + 1]! < 30 && px[i + 2]! < 30) red++;
				}
				return { red, green };
			};
			const cover = (before: number[], now: number[]): number[] => now.map((g, i) => 1 - g / before[i]!);
			const before = await shot(), bare = await shot(under);
			await o.all("noteInk", "under the block", zigzag(under));
			await o.all("noteInk", "over the block", zigzag(y));
			const was = await o.all("settled"), shown = await shot(), alone = cover(bare.green, (await shot(under)).green);
			expect([before.red, was.live.note.length], "premise: a line of the note where the block shows no ink, the same line under the block").toEqual([0, 4]);
			expect(shown.red, "px of the line over the block").toBeGreaterThan(60);
			expect(Math.max(...cover(before.green, shown.green).map((c, i) => Math.abs(c - alone[i]!))), "the most a px of it differs from the same line on the bare note: it is drawn once").toBeLessThan(0.05);
			await o.erase("contact", [[x, y - 30], [x, y]], "eraser");
			const gone = await o.all("settled");
			expect.soft(gone.live, "it is taken, and nothing else").toEqual({ note: was.live.note.slice(0, 3), block: was.live.block });
			expect.soft((await shot()).red, "px of it left on the screen").toBe(0);
			same("after Undo", await o.undo(), was);
			expect.soft((await shot()).red, "px of it after Undo").toBe(shown.red);
		}, undefined, { body, css: more });
	}, 60_000);
});

it("the note open in two panes, two blocks in both: one step in the pane of the eraser, one Undo there, and both panes show the same ink", async () => {
	await note("pixels", async (o) => {
		await o.all("otherBlock", 5, [[200, 40], [320, 54]]);
		const top = (await o.erase("buttons")).frame.t, first = await o.all("other"), [x] = o.inBlock;
		await o.erase("contact", [[x - 40, top - 24], [x + 40, top - 20]], "pen");
		await o.page.setViewportSize({ width: 1440, height: 1700 });
		await o.column("mount", { text: TEXT, readable: true, paneW: 1400, infinite: true });
		const [a, b] = await o.page.evaluate(() => Array.from(document.querySelectorAll(".markdown-source-view"), (el) => el.getBoundingClientRect().top));
		await o.all("blocksInBoth", 7, 5);
		const was = await o.all("settled"), clip = { x: x - 80, y: first.top + 20, width: 160, height: top + 110 - first.top - 20 };
		const red = async (): Promise<number[]> => {
			const out: number[] = [];
			for (const down of [0, b! - a!]) out.push(countInk(decodePng(await o.page.screenshot({ clip: { ...clip, y: clip.y + down } })), "red").n);
			return out;
		};
		const shown = await red();
		expect(shown[0], "premise: ink in the pane of the eraser").toBeGreaterThan(200);
		expect(shown[1], "premise: as much in the other").toBe(shown[0]);
		await o.all("since");
		await o.erase("contact", [[x, top + 62], [x, first.top + 30]], "eraser");
		const done = await o.all("since"), gone = await o.all("settled"), left = await red();
		expect.soft([lost(was.live.note, gone.live.note).length, lost(was.live.block, gone.live.block).length], "words it cut of the note and of the block").toEqual([1, 1]);
		expect.soft(done.steps.map((s) => s.length), "one step of three").toEqual([3]);
		expect.soft((await o.all("other")).live, "pieces in the other block").toHaveLength(2);
		expect.soft(left[0], "ink left in the pane of the eraser").toBeLessThan(shown[0]!);
		expect.soft(left[1], "and in the other").toBe(left[0]);
		same("after Undo", await o.undo(), was);
		expect.soft((await o.all("other")).live, "the other block after Undo").toEqual(first.live);
		expect.soft(await red(), "both panes after Undo").toEqual(shown);
		same("after Redo", await o.redo(), gone);
		expect.soft(await red(), "both panes after Redo").toEqual(left);
	});
}, 90_000);

describe("an eraser over both that ends without its lift", () => {
	it.each(FROM)("put down on %s, the pane closes: both files keep all their ink", async (from) => {
		await note("pixels", async (o) => {
			const was = await o.all("settled");
			await o.erase("down", way(o, from), "eraser");
			took("pixels", was, await o.all("drawn"), "note", "block");
			await o.all("close");
			same("after the close", await o.all("settled"), was);
		});
	}, 60_000);

	it("in the block alone, the pane closes: what it took is saved, as before", async () => {
		await note("pixels", async (o) => {
			const was = await o.all("settled");
			await o.erase("down", o.overBlock, "eraser");
			await o.all("close");
			const now = await o.all("settled");
			took("pixels", was, now, "block");
			expect.soft(now.files.block, "in the file").toHaveLength(3);
		});
	}, 60_000);

	it.each(FROM)("put down on %s, the window goes away: one step for both", async (from) => {
		await note("whole strokes", async (o) => {
			const was = await o.all("settled");
			await o.erase("down", way(o, from), "eraser");
			await o.all("blur");
			took("whole strokes", was, await o.all("settled"), "note", "block");
			expect.soft((await o.all("since")).steps).toEqual([[step("whole strokes", "note"), step("whole strokes", "block")]]);
			same("after Undo", await o.undo(), was);
		});
	}, 60_000);

	it.each(FROM)("put down on %s, Undo with the pen still down: both go back, and the step before is undone", async (from) => {
		await note("pixels", async (o) => {
			const was = await o.all("settled");
			await o.erase("down", way(o, from), "eraser");
			const back = await o.undo();
			expect.soft(back.live, "the block's last word is undone, all else is whole").toEqual({ note: was.live.note, block: was.live.block.slice(0, 1) });
			await o.erase("up");
			const after = await o.all("settled");
			expect.soft(after.live, "the lift takes nothing").toEqual(back.live);
			expect.soft((await o.all("since")).steps, "and is no step").toEqual([]);
			same("after Redo", await o.redo(), was);
		});
	}, 60_000);
});

describe("the app ends between the save of the note's file and that of the block's, on a disk that does one step at a time", () => {
	it.each(FROM)("put down on %s: after the eraser and after Undo, each file is as before that step or as after it", async (from) => {
		await note("pixels", async (o) => {
			await o.all("onDisk");
			const was = await o.all("settled");
			await o.erase("contact", way(o, from), "eraser");
			const gone = await o.all("settled"), erased = await o.all("ends");
			took("pixels", was, gone, "note", "block");
			same("after Undo", await o.undo(), was);
			const undone = await o.all("ends");
			for (const [at, ends, old, now] of [["the eraser", erased, was.files, gone.files], ["Undo", undone, gone.files, was.files]] as const) {
				const is = (ink: Ink, half: "note" | "block"): string => (String(ink[half]) === String(old[half]) ? "before" : String(ink[half]) === String(now[half]) ? "after" : "neither");
				const kinds = ends.map(({ ink }) => [is(ink, "note"), is(ink, "block")]);
				expect.soft(kinds.flat(), `${at}: a file that is neither`).not.toContain("neither");
				once(at, ...ends.map((e) => e.ink));
				const between = ends.filter((_, i) => new Set(kinds[i]).size === 2);
				expect(between.length, `premise: ends of the app with one file saved after ${at}`).toBeGreaterThan(0);
				for (const { ink, bytes } of between) expect.soft((await o.all("openedAnew", bytes)).live, `${at}: opened anew`).toEqual(ink);
			}
		});
	}, 60_000);
});

describe.each(FROM)("the page moves under an eraser put down on %s: it takes what is under it now", (from) => {
	async function moved(act: (o: Open) => Promise<number>): Promise<void> {
		await note("whole strokes", async (o) => {
			const was = await o.all("settled"), [a, b] = way(o, from) as [At, At], beside: At = [a[0] + 200, a[1]];
			await o.erase("down", [beside, [beside[0] + 1, beside[1]]], "eraser");
			const up = await act(o);
			await o.all("on", [beside, [beside[0], a[1] - up], [a[0], a[1] - up], [b[0], b[1] - up]]);
			await o.erase("up");
			took("whole strokes", was, await o.all("settled"), "note", "block");
		}, { text: [TEXT[0], "[picture]", TEXT].join("\n"), line: 20, scrolled: 300 });
	}

	it("scrolled by hand", async () => {
		await moved(async (o) => { await o.all("scroll", 100); return 100; });
	}, 60_000);

	it("scrolled by the editor, for a picture above that got higher", async () => {
		await moved(async (o) => { expect(await o.all("higher", 240), "premise: the editor scrolled by as much").toBeCloseTo(240, 0); return 0; });
	}, 60_000);
});

it("from one block over the note into another: one step of three, and one Undo", async () => {
	await note("pixels", async (o) => {
		await o.all("otherBlock", 5, [[200, 40], [320, 54]]);
		const other = await o.all("other"), [x] = o.inBlock, top = (await o.erase("buttons")).frame.t;
		await o.erase("contact", [[x - 40, top - 24], [x + 40, top - 20]], "pen");
		const was = await o.all("settled");
		expect(was.live.note, "premise: a word of the note between the two blocks").toHaveLength(3);
		expect(other.live, "premise: a word in the other block").toHaveLength(1);
		await o.all("since");
		await o.erase("contact", [[x, top + 62], [x, other.top + 30]], "eraser");
		const done = await o.all("since");
		expect.soft(done.steps[0]?.map((s) => s.split(" replace")[0]).sort()).toEqual(["block", "note", "other block"]);
		expect.soft(done.steps).toHaveLength(1);
		expect.soft((await o.all("other")).live, "pieces in the other block").toHaveLength(2);
		same("after Undo", await o.undo(), was);
		const back = await o.all("other");
		expect.soft([back.live, back.file], "the other block after Undo").toEqual([other.live, other.file]);
	});
}, 60_000);
