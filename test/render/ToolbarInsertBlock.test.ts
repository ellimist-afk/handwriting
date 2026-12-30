import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "playwright";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";
import type { InsertBlockBuild, InsertBlockProbe } from "./toolbarInsertBlockPage";

const INSERT = "handwriting:insert-block";
const BOARD = ["handwriting:inline-tool-pen", "handwriting:inline-tool-highlighter", "handwriting:inline-tool-eraser", "editor:undo", "editor:redo"];
const SLIDES = [...BOARD, "handwriting:slides-clear-current", "handwriting:slides-clear-all"];

let browser: Browser;
let script: string;
const open: BrowserContext[] = [];

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./toolbarInsertBlockPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	script = out.outputFiles[0]!.text;
	browser = await launch();
}, 180_000);

afterEach(async () => {
	for (const context of open.splice(0)) await context.close();
});

afterAll(async () => {
	await browser?.close();
});

async function page(viewport: { width: number; height: number }, touch: boolean): Promise<{ page: Page; errors: string[] }> {
	const context = await browser.newContext({ viewport, hasTouch: touch });
	open.push(context);
	const p = await context.newPage();
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic })
		.map(([k, v]) => `${k}: ${v};`)
		.join("\n\t");
	await p.setContent("<!doctype html><meta charset=utf-8><title>insert handwriting block</title>");
	await p.addStyleTag({
		content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, "body { margin: 0; font-size: 16px; font-family: Arial, sans-serif; }"].join("\n"),
	});
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	return { page: p, errors };
}

const reading = async (p: Page, opts: InsertBlockBuild): Promise<InsertBlockProbe> => {
	await p.evaluate((o) => window.__insert.build(o), opts);
	return p.evaluate(() => window.__insert.measure());
};

const read = (p: Page): Promise<InsertBlockProbe> => p.evaluate(() => window.__insert.measure());

describe("the Insert handwriting block button on a toolbar", () => {
	it("a note pane with it dragged on: built after Redo, whole, in the pane, and a click runs the pane's insert once", async () => {
		const { page: p, errors } = await page({ width: 1500, height: 900 }, false);
		const before = await reading(p, { width: 1400, height: 800, arrangement: "placed", can: "yes" });
		expect(before.built).toContain(INSERT);
		expect(before.built.indexOf(INSERT)).toBe(before.built.indexOf("editor:redo") + 1);
		const b = before.button!;
		expect(b.label).toBe("Insert handwriting block");
		expect([b.shown, b.inPane, b.takesTap, b.dimmed, b.onFirstRow]).toEqual([true, true, true, false, true]);
		expect([Math.round(b.width), Math.round(b.height)]).toEqual([32, 32]);
		await p.mouse.click(b.centre.x, b.centre.y);
		const after = await read(p);
		expect(after.ran).toEqual([INSERT]);
		expect(after.focusAsks).toEqual([]);
		expect(errors).toEqual([]);
	}, 120_000);

	for (const [name, viewport] of [
		["phone, 390 px", { width: 390, height: 844 }],
		["tablet, 820 px", { width: 820, height: 1180 }],
	] as const) {
		it(`${name}: a finger's tap runs the insert once and leaves focus where it was, in the note or nowhere`, async () => {
			const { page: p, errors } = await page(viewport, true);
			const opts: InsertBlockBuild = { ...viewport, arrangement: "placed", can: "yes", touch: true };

			const idle = await reading(p, opts);
			expect(idle.button, "the button is built").not.toBeNull();
			expect([idle.button!.shown, idle.button!.inPane, idle.button!.takesTap, idle.button!.onFirstRow]).toEqual([true, true, true, true]);
			expect(idle.focus).toBe("none");
			await p.touchscreen.tap(idle.button!.centre.x, idle.button!.centre.y);
			const tapped = await read(p);
			expect(tapped.ran).toEqual([INSERT]);
			expect([tapped.focus, tapped.editorFocusEvents, tapped.focusAsks]).toEqual(["none", 0, []]);

			await p.evaluate((o) => window.__insert.build(o), opts);
			await p.evaluate(() => window.__insert.focusEditor());
			const typing = await read(p);
			expect([typing.focus, typing.editorFocusEvents]).toEqual(["editor", 1]);
			await p.touchscreen.tap(typing.button!.centre.x, typing.button!.centre.y);
			const kept = await read(p);
			expect(kept.ran).toEqual([INSERT]);
			expect([kept.focus, kept.editorFocusEvents, kept.focusAsks]).toEqual(["editor", 1, []]);
			expect(errors).toEqual([]);
		}, 120_000);
	}

	it("Reading view: the pane's note takes no block, the button is dimmed and a tap runs nothing", async () => {
		const { page: p, errors } = await page({ width: 1500, height: 900 }, false);
		const before = await reading(p, { width: 1400, height: 800, arrangement: "placed", can: "no" });
		expect(before.button, "the button is built").not.toBeNull();
		expect(before.button!.dimmed).toBe(true);
		await p.mouse.click(before.button!.centre.x, before.button!.centre.y);
		const after = await read(p);
		expect(after.ran).toEqual([]);
		expect(errors).toEqual([]);
	}, 120_000);

	it("a PDF, a board and slides build no such button, though the arrangement names it", async () => {
		const { page: p, errors } = await page({ width: 1500, height: 900 }, false);
		const base = { width: 1400, height: 800, arrangement: "placed" } as const;
		const note = await reading(p, { ...base, can: "yes" });
		expect(note.built, "the control: a note pane builds it").toContain(INSERT);
		const pdf = await reading(p, { ...base, can: "absent" });
		expect(pdf.built).toEqual(note.built.filter((id) => id !== INSERT));
		for (const [name, supported] of [["board", BOARD], ["slides", SLIDES]] as const) {
			for (const can of ["absent", "yes"] as const) {
				const probe = await reading(p, { ...base, can, supported: [...supported] });
				expect(probe.built, `${name}, pane answer ${can}`).not.toContain(INSERT);
				expect(probe.built.length, `${name} builds its own buttons`).toBeGreaterThan(0);
			}
		}
		expect(errors).toEqual([]);
	}, 120_000);

	it("a toolbar nobody arranged, a fresh install's too: the same buttons with or without a pane that can take a block", async () => {
		const { page: p, errors } = await page({ width: 1500, height: 900 }, false);
		const placed = await reading(p, { width: 1400, height: 800, arrangement: "placed", can: "yes" });
		expect(placed.built, "the control: dragged on, it is built").toContain(INSERT);
		for (const width of [1400, 390]) {
			const note = await reading(p, { width, height: 800, arrangement: "unset", can: "yes" });
			const none = await reading(p, { width, height: 800, arrangement: "unset", can: "absent" });
			expect(note.built, `at ${width} px`).not.toContain(INSERT);
			expect(note.built, `at ${width} px`).toEqual(none.built);
			expect(note.built.length).toBeGreaterThan(8);
		}
		expect(errors).toEqual([]);
	}, 120_000);
});
