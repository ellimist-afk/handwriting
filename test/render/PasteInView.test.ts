import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import type { Page } from "playwright";
import { fileURLToPath } from "node:url";
import { launch, stylesCss, type Browser } from "./harness";
import type { PasteAsk, PasteView } from "./pasteInViewPage";

let browser: Browser, page: Page;
const errors: string[] = [];

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./pasteInViewPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./mouseUndoObsidianStub.ts", import.meta.url)) },
	});
	browser = await launch();
	page = await browser.newPage({ viewport: { width: 700, height: 540 } });
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
	await page.setContent("<!doctype html><body style='margin:0'></body>");
	await page.addStyleTag({ content: stylesCss() });
	await page.addScriptTag({ content: out.outputFiles[0]!.text });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const EXCEL = { text: "a\tb\n1\t2\n", html: "<table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table>", picture: true };
const TALL = { ...EXCEL, rows: 60 };
const WEB = { text: "a b 1 2", html: "<p>a b 1 2</p>", picture: false };
const PLAIN = { text: "one plain row", html: "", picture: false };
const PICTURE = { text: "", html: "<img src=\"https://example.com/cat\">", picture: true };

async function paste(ask: PasteAsk): Promise<PasteView> {
	const r = await page.evaluate((a) => (window as unknown as { pasteInView(ask: PasteAsk): Promise<PasteView> }).pasteInView(a), ask);
	expect(errors).toEqual([]);
	expect(r.zoom, "premise: the note's zoom").toBeCloseTo(ask.zoom ?? 1, 6);
	return r;
}

it.each([
	["cells from Excel, the cursor above the screen", { ...EXCEL, cursor: "above" }],
	["cells from Excel, the cursor below the screen", { ...EXCEL, cursor: "below" }],
	["cells from Excel, the cursor at the very end of the note", { ...EXCEL, cursor: "end" }],
	["words from a web page, the cursor above the screen", { ...WEB, cursor: "above" }],
	["cells from Excel in a note at 200 percent, the cursor above the screen", { ...EXCEL, cursor: "above", zoom: 2 }],
	["cells from Excel in a note at 200 percent, the cursor below the screen", { ...EXCEL, cursor: "below", zoom: 2 }],
	["cells from Excel in a note at 200 percent, the cursor's row on the screen but its start past the left edge", { ...EXCEL, cursor: "left", zoom: 2 }],
	["cells from Excel in a note at 50 percent, the cursor above the screen", { ...EXCEL, cursor: "above", zoom: 0.5 }],
	["cells from Excel in a note at 50 percent, the cursor below the screen", { ...EXCEL, cursor: "below", zoom: 0.5 }],
] as const)("after writing, %s: the page goes to all of the pasted text", async (_name, ask) => {
	expect(await paste({ ...ask, input: "writing" })).toMatchObject({ pasted: true, input: "typing", shown: true });
});

it.each(["above", "below", "end"] as const)("after writing, more cells than the pane holds, the cursor %s: the first row at the top and as much after it as fits", async (cursor) => {
	const r = await paste({ ...TALL, cursor, input: "writing" });
	expect(r.pasted).toBe(true);
	expect(r.first).toBeGreaterThanOrEqual(0);
	expect(r.first).toBeLessThanOrEqual(61);
	expect(r.last, "premise: the table goes on under the pane").toBeGreaterThan(r.pane);
});

it.each(["above", "shown", "below", "end"] as const)("after writing, a paste of cells is exactly one step of the editor, the cursor %s", async (cursor) => {
	expect((await paste({ ...EXCEL, cursor, input: "writing" })).steps).toBe(1);
});

it.each(["above", "shown", "below", "end"] as const)("after writing, the cursor stays behind the pasted cells and does not go into the last row, the cursor %s", async (cursor) => {
	expect(await paste({ ...EXCEL, cursor, input: "writing" })).toMatchObject({ pasted: true, cursorBehind: true });
});

it.each([
	["the cursor on the screen", { ...EXCEL, cursor: "shown", input: "writing" }, { pasted: true, shown: true }],
	["the cursor on the screen, more cells than the pane holds", { ...TALL, cursor: "shown", input: "writing" }, { pasted: true, cursorBehind: true }],
	["the cursor on the screen in a note at 200 percent", { ...EXCEL, cursor: "shown", input: "writing", zoom: 2 }, { pasted: true, shown: true }],
	["a picture, the cursor above the screen", { ...PICTURE, cursor: "above", input: "writing" }, { pasted: false, input: "writing", steps: 0 }],
] as const)("CONTROL (green with no scroll of ours): %s: the page stays where it is", async (_name, ask, want) => {
	const r = await paste(ask);
	expect(r).toMatchObject(want);
	expect(r.topRow[1]).toBe(r.topRow[0]);
});

it("CONTROL (green with no scroll of ours): typing before the paste, the cursor above the screen: the page does not go there", async () => {
	const r = await paste({ ...EXCEL, cursor: "above", input: "typing" });
	expect(r).toMatchObject({ pasted: true, shown: false });
	expect(Math.abs(r.topRow[1] - r.topRow[0])).toBeLessThanOrEqual(1);
});

it("CONTROL (green with no scroll of ours): the pane shows another note as soon as the text is in: that note is not taken to the paste's row", async () => {
	expect((await paste({ ...EXCEL, cursor: "above", input: "writing", then: "shows another note" })).topRow[1]).toBeGreaterThan(100);
});

it("CONTROL (green with no scroll of ours): the pane closes as soon as the text is in: nothing is asked of it", async () => {
	expect((await paste({ ...EXCEL, cursor: "above", input: "writing", then: "closes" })).pasted).toBe(true);
});

it("CONTROL (green with no scroll of ours): plain text, which the editor scrolls to by itself: one move, to the same place as while typing", async () => {
	const typing = await paste({ ...PLAIN, cursor: "above", input: "typing" }), writing = await paste({ ...PLAIN, cursor: "above", input: "writing" });
	expect(typing).toMatchObject({ pasted: true, shown: true, moves: 1 });
	expect([writing.shown, writing.moves, writing.end, writing.steps]).toEqual([true, 1, typing.end, typing.steps]);
});
