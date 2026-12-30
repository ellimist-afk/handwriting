import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import css from "../../styles.css?raw";
import type { Contact, NewBlockTakesPenApi, Tool } from "./newBlockTakesPenPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const APP_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #222; --text-normal: #222; --text-faint: #ababab; --scrollbar-width: 12px; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:32px}
body.styled-scrollbars ::-webkit-scrollbar { width: 12px; height: 12px; background-color: transparent; }`;
const ID = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9";
const NOTE = ["---", `handwriting-page-id: ${ID}`, "---", "The first words of the note.", "", "A paragraph over the block.", "", "", "", "", "", "The words under the block.", "", "The last words."].join("\n");

let script = "", browser: Browser;
beforeAll(async () => {
	const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
	const out = await build({ entryPoints: [here("./newBlockTakesPenPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", alias: { obsidian: here("./blockUnderInkObsidian.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => {
	await browser?.close();
});

type Call = <K extends keyof NewBlockTakesPenApi>(fn: K, ...args: Parameters<NewBlockTakesPenApi[K]>) => Promise<Awaited<ReturnType<NewBlockTakesPenApi[K]>>>;

async function page(run: (call: Call, layouts: () => Promise<number>) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 1500 }, deviceScaleFactor: 2 });
	try {
		const p = await context.newPage();
		await p.setContent(`<!doctype html><body class="theme-light styled-scrollbars"></body>`);
		await p.addStyleTag({ content: APP_CSS + REAL_OBSIDIAN_CSS + css });
		await p.addScriptTag({ content: script });
		const call: Call = (fn, ...args) => p.evaluate(([f, a]) => (window as unknown as { takesPen: Record<string, (...x: unknown[]) => unknown> }).takesPen[f as string]!(...(a as unknown[])), [fn, args] as const) as never;
		const cdp = await context.newCDPSession(p);
		await cdp.send("Performance.enable");
		await run(call, async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "LayoutCount")!.value);
		expect(await call("errors"), "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}
const withBlock = (run: (call: Call) => Promise<void>): Promise<void> => page(async (call) => {
	await call("open", { files: { "Note.md": NOTE } });
	expect((await call("insert", 6)).blocks, "premise: one empty block").toEqual([0]);
	await run(call);
});

const zigzag = (x: number, y: number, n = 12): number[][] => Array.from({ length: n }, (_, i) => [x + (i % 24) * 8, y + (i % 2) * 10]);
const FIRST = zigzag(40, 8), SECOND = zigzag(300, 24);
function expectBare(c: Contact): void {
	expect(c.bare, "premise: the block's element is there and has no layout at the down").toBe(true);
	expectStill(c);
}
function expectStill(c: Contact): void {
	for (const at of c.stood) for (const [i, v] of at.entries()) expect(Math.abs(v - c.stood[0]![i]!), `place ${i} of ${JSON.stringify(at)}, first ${JSON.stringify(c.stood[0])}`).toBeLessThanOrEqual(0.1);
}

describe("a contact right after a block's element was made anew by its first picture", () => {
	it.each(["pen", "mouse", "finger"] as const)("%s: the stroke is the block's, once, through undo, redo and a new start", async (tool: Tool) => {
		let files: Record<string, string> = {};
		await withBlock(async (call) => {
			const c = await call("act", { first: FIRST, at: "swap", tool, points: SECOND });
			expectBare(c);
			expect(c.now, "both strokes in the block, none in the note").toMatchObject({ note: 0, blocks: [2] });
			expect(c.wet, "the line showed while it was written").toBe(true);
			expect(c.off, "it begins where the contact came down").toBeLessThanOrEqual(1);
			expect(c.laidOut, "the block was laid out for it once").toBe(1);
			expect(await call("undo"), "undo takes that stroke").toMatchObject({ note: 0, blocks: [1] });
			expect(await call("redo")).toMatchObject({ note: 0, blocks: [2] });
			files = await call("files");
		});
		await page(async (call) => expect(await call("open", { files }), "a new start").toMatchObject({ note: 0, blocks: [2] }));
	}, 120_000);

	it.each(["at the left edge", "with Infinite canvas", "on a tablet"] as const)("%s: the stroke is the block's, where the pen wrote it", async (where) => {
		await page(async (call) => {
			await call("open", { files: { "Note.md": NOTE }, infinite: where === "with Infinite canvas" }, where === "on a tablet");
			await call("insert", 6);
			const c = await call("act", { first: FIRST, at: "swap", points: where === "at the left edge" ? zigzag(2, 40) : SECOND });
			expectBare(c);
			expect(c.now).toMatchObject({ note: 0, blocks: [2] });
			expect(c.wet).toBe(true);
			expect(c.off, "it begins where the pen came down").toBeLessThanOrEqual(1);
			expect(await call("wait", 2500)).toMatchObject({ note: 0, blocks: [2] });
		});
	}, 60_000);

	it("the eraser takes the block's stroke, the lasso picks it, and neither touches the note", async () => {
		await withBlock(async (call) => {
			const c = await call("act", { first: FIRST, at: "swap", tool: "eraser", points: Array.from({ length: 14 }, (_, i) => [30 + i * 8, 13]) });
			expectBare(c);
			expect(c.now).toMatchObject({ note: 0, blocks: [0] });
		});
		await withBlock(async (call) => {
			const across = Array.from({ length: 12 }, (_, i) => 30 + i * 10), loop = [...across.map((x) => [x, 3]), ...across.map((x) => [170 - x, 26]), [30, 3]];
			const c = await call("act", { first: FIRST, at: "swap", tool: "lasso", points: loop });
			expectBare(c);
			expect(c.now).toMatchObject({ note: 0, blocks: [1], selected: "block" });
		});
	}, 120_000);

	it("an eraser that comes in from beside the block takes the ink it meets there", async () => {
		await withBlock(async (call) => {
			const c = await call("act", { first: FIRST, at: "swap", tool: "eraser", points: [...Array.from({ length: 6 }, (_, i) => [60, -14 + i * 5]), ...Array.from({ length: 12 }, (_, i) => [60 + i * 6, 13])] });
			expectBare(c);
			expect(c.now).toMatchObject({ note: 0, blocks: [0] });
		});
	}, 60_000);

	it.each(["lock", "bin"] as const)("a tap on the %s presses it and makes no dot", async (button) => {
		await withBlock(async (call) => {
			const c = await call("act", { first: FIRST, at: "swap", button });
			expectBare(c);
			expect(c.now).toMatchObject({ note: 0, blocks: [1], locked: button === "lock", asks: button === "bin" });
		});
	}, 60_000);

	it("a frame later, and a stroke that runs on while the picture comes: the block's, never cut", async () => {
		await withBlock(async (call) => {
			const c = await call("act", { first: FIRST, at: "frame after", points: SECOND });
			expect(c.now).toMatchObject({ note: 0, blocks: [2] });
			expect(c.laidOut, "it had its layout").toBe(0);
			expectStill(c);
		});
		await withBlock(async (call) => {
			const c = await call("act", { first: FIRST, at: 600, points: zigzag(300, 24, 60) });
			expect(c.now).toMatchObject({ note: 0, blocks: [2] });
			expect(c.wet, "its line still shows at its end").toBe(true);
			expectStill(c);
			expect(await call("wait", 2500), "its own save and the new picture change nothing").toMatchObject({ note: 0, blocks: [2] });
		});
	}, 120_000);

	it("two blocks one under the other: each takes what comes down in it", async () => {
		for (const into of [0, 1]) await withBlock(async (call) => {
			expect((await call("insert", 9)).blocks).toEqual([0, 0]);
			const c = await call("act", { first: FIRST, at: "swap", into, points: SECOND });
			expectStill(c);
			expect(c.now).toMatchObject({ note: 0, blocks: into === 0 ? [2, 0] : [1, 1] });
		});
	}, 120_000);

	it("a block with its size locked, its picture higher than its frame", async () => {
		await withBlock(async (call) => {
			expect((await call("act", { at: 0, button: "lock" })).now, "premise: locked").toMatchObject({ blocks: [0], locked: true });
			const c = await call("act", { first: Array.from({ length: 12 }, (_, i) => [40 + (i % 2) * 8, 8 + i * 8]), at: "swap", points: SECOND });
			expectBare(c);
			expect(c.now).toMatchObject({ note: 0, blocks: [2] });
		});
	}, 60_000);

	it("a long stroke asks for the layout once at its down, and never when the block has one", async () => {
		await withBlock(async (call) => {
			const c = await call("act", { first: FIRST, at: "swap", points: zigzag(300, 24, 200) });
			expectBare(c);
			expect(c.laidOut).toBe(1);
			expect((await call("wait", 2000)).blocks).toEqual([2]);
			expect((await call("act", { at: 0, points: zigzag(40, 40, 200) })).laidOut).toBe(0);
		});
	}, 60_000);

	it("in a pane that is hidden just then nothing is taken and nothing breaks; shown again it takes the pen", async () => {
		await withBlock(async (call) => {
			const c = await call("act", { first: FIRST, at: "swap", hidden: true, points: SECOND });
			expect(c.now.blocks, "a block with no size takes nothing").toEqual([1]);
			await call("wait", 300);
			expect((await call("act", { at: 0, points: SECOND })).now.blocks).toEqual([2]);
		});
	}, 60_000);

	it("the note's extent asked in the middle of the editor's updates gets its answer and nothing throws", async () => {
		await withBlock(async (call) => {
			const c = await call("act", { first: FIRST, at: "swap", askInUpdates: true, points: SECOND });
			expectBare(c);
			expect(c.now).toMatchObject({ note: 0, blocks: [2] });
			const asked = await call("asked"), bare = asked.filter((a) => a.bare);
			expect(bare.length, "premise: asked while the block had no layout").toBeGreaterThan(0);
			expect(bare.every((a) => a.x === 0), "such a block adds nothing to the extent").toBe(true);
			expect(asked.some((a) => !a.bare && a.x > 0), "one with a layout does").toBe(true);
		});
	}, 60_000);
});

describe("a contact right after a block's element was made for another reason", () => {
	it.each(["renamed", "from another device", "shown again in its editor"] as const)("the note %s: the stroke is the block's", async (cause) => {
		await withBlock(async (call) => {
			await call("act", { first: FIRST, at: 2500, points: SECOND });
			await call("wait", 2500);
			const c = await call("act", { cause, at: "swap", points: zigzag(520, 24) });
			expect(c.bare, "premise: no layout at the down").toBe(true);
			expect(c.now).toMatchObject({ note: 0, blocks: [3] });
		});
	}, 60_000);

	it.each([[1.5, "picture"], [0.7, "picture"], [1.5, "renamed"], [0.7, "renamed"], [1.5, "from another device"]] as const)("in a note zoomed to %s, the element made by: %s. The stroke is the block's, where the pen wrote it", async (zoom, cause) => {
		await page(async (call) => {
			await call("open", { files: { "Note.md": NOTE }, infinite: true });
			await call("insert", 6);
			if (cause !== "picture") {
				await call("act", { at: 0, points: FIRST });
				await call("wait", 2500);
			}
			expect(await call("zoom", zoom), "premise: zoomed").toBeCloseTo(zoom, 3);
			const c = await call("act", { ...(cause === "picture" ? { first: FIRST } : {}), cause, at: "swap", points: SECOND });
			if (cause === "from another device") expect(c.bare, "premise: no layout at the down").toBe(true);
			else expectStill(c);
			expect(c.now).toMatchObject({ note: 0, blocks: [2] });
			expect(c.off, "it begins where the pen came down").toBeLessThanOrEqual(1);
		});
	}, 60_000);

	it("a note with 20 blocks, opened and then renamed: the stroke is the block's, and only that block and the one above it are laid out for it", async () => {
		const many = 20, text = [...NOTE.split("\n").slice(0, 6), ...Array.from({ length: many }, (_, i) => `Line ${i}.`), "The words under the blocks."].join("\n");
		let files: Record<string, string> = {};
		await page(async (call) => {
			await call("open", { files: { "Note.md": text } });
			for (let i = many; i > 0; i--) await call("insert", 6 + i);
			for (let i = 0; i < many; i++) await call("act", { at: 0, into: i, points: FIRST });
			await call("wait", 2500);
			files = await call("files");
		});
		await page(async (call, layouts) => {
			const c = await call("openAndWrite", files, 1, SECOND);
			const strokes = (n: number): number[] => Array.from({ length: many }, (_, i) => (i === 1 ? n : 1));
			console.log("OPENED", JSON.stringify({ drawn: c.drawn, without: c.without, laidOut: c.laidOut, took: c.took }));
			expect(c.now).toMatchObject({ note: 0, blocks: strokes(2) });
			expect(c.laidOut).toBeLessThanOrEqual(1);
			const r = await call("act", { cause: "renamed", at: "swap", into: 1, points: zigzag(520, 24) });
			console.log("RENAMED", JSON.stringify({ without: r.without, laidOut: r.laidOut, took: r.took }));
			expect(r.without, "premise: no block has a layout at the down").toBe(many);
			expect(r.now).toMatchObject({ note: 0, blocks: strokes(3) });
			expect(r.laidOut).toBe(2);
			await call("wait", 2500);
			const sweeps: number[] = [];
			for (const samples of [50, 200]) {
				const was = await layouts();
				await call("sweep", true, samples);
				sweeps.push((await layouts()) - was);
			}
			console.log("SWEEPS", JSON.stringify(sweeps));
			expect(sweeps[1], "an eraser over them, one without a layout for all of it: 200 samples lay the page out as often as 50").toBe(sweeps[0]);
			expect(sweeps[1]).toBeLessThanOrEqual(2);
		});
	}, 180_000);
});
