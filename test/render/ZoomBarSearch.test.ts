import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Box } from "./zoomBarSearchPage";

const SEARCH_CSS = `
:root{--layer-popover:30;--size-2-1:2px;--size-2-2:4px;--size-2-3:6px;--size-4-1:4px;--size-4-2:8px;--size-4-3:12px;--size-4-4:16px;--size-4-5:20px;--icon-size:16px;--input-height:30px;--touch-size-m:44px;--border-width:1px;--safe-area-inset-top:env(safe-area-inset-top)}
.is-mobile{--icon-size:20px;--input-height:var(--touch-size-m)}
.is-phone{--view-top-spacing-markdown:var(--size-4-2);--view-header-height:var(--touch-size-m)}
.is-phone.is-floating-nav,.is-phone.auto-full-screen{--view-top-spacing-markdown:calc(var(--safe-area-inset-top) + var(--view-header-height) + 16px)}
*{box-sizing:border-box}
body{margin:0;background:#fff;--background-primary:#fff}
.markdown-source-view.mod-cm6{height:100%;display:flex;flex-direction:column}
button{display:inline-flex;align-items:center;justify-content:center;border:0;padding:var(--size-4-1) var(--size-4-3);height:var(--input-height);font-family:inherit;outline:none;user-select:none;white-space:nowrap}
.is-tablet button:not(.clickable-icon){padding:var(--size-4-1) var(--size-4-5)}
input[type=text]{height:var(--input-height)}
.is-mobile input[type=text]{width:100%}
.clickable-icon{background-color:transparent;display:flex;align-items:center;justify-content:center;padding:var(--size-2-2) var(--size-2-3);height:auto}
svg.svg-icon{height:var(--icon-size);width:var(--icon-size)}
.mod-active .document-search-container{background-color:var(--background-primary)}
.document-search-container{display:flex;flex-direction:column;padding:var(--size-4-2) 0;margin:0 var(--size-4-4);gap:var(--size-4-2);z-index:var(--layer-popover)}
.document-search,.document-replace{width:100%;max-width:var(--file-line-width);margin:0 auto;display:flex;padding:0 var(--size-4-2);gap:var(--size-4-2)}
.document-replace{display:none}
.document-search-container.mod-replace-mode .document-replace{display:flex}
.document-search-input,.document-replace-input[type=text]{flex-grow:1}
.document-replace-buttons,.document-search-buttons{display:flex;gap:var(--size-4-1);align-items:center}
.markdown-source-view.mod-cm6 .document-search-container{flex:0 0 auto}
.is-mobile .document-search-container{margin-inline-end:0;margin-inline-start:0;padding:var(--size-4-4) var(--size-4-3);border-bottom:var(--border-width) solid #ddd;padding-top:var(--view-top-spacing-markdown)}
.is-mobile .document-search-container.mod-replace-mode{height:auto}
.is-mobile .document-search,.is-mobile .document-replace{height:auto;padding:0}
.is-mobile .document-search input,.is-mobile .document-replace input{flex-grow:1}
.is-mobile .document-search .document-search-buttons,.is-mobile .document-replace .document-replace-buttons{display:flex;flex-grow:1;align-items:stretch}
.is-phone .document-replace-buttons,.is-phone .document-search-buttons{gap:var(--size-2-1);padding-inline-start:var(--size-4-1);justify-content:flex-end}
.is-phone .document-search,.is-phone .document-replace{gap:var(--size-4-1)}
`;

const FIND = ["previous", "next", "X", "find all"], REPLACE = ["Replace", "Replace all"];
type Device = { name: string; body: string; w: number; h: number; under: [string[], string[]] };
const PHONE = "theme-light is-mobile is-phone is-floating-nav auto-full-screen";
const DEVICES: Device[] = [
	{ name: "a computer", body: "theme-light", w: 700, h: 760, under: [[], REPLACE] },
	{ name: "a computer, a narrow pane", body: "theme-light", w: 360, h: 760, under: [[], REPLACE] },
	{ name: "an iPhone", body: `${PHONE} is-ios`, w: 390, h: 760, under: [FIND, FIND] },
	{ name: "an Android phone", body: `${PHONE} is-android handwriting-android`, w: 390, h: 760, under: [[], REPLACE] },
	{ name: "an iPad", body: "theme-light is-mobile is-tablet is-ios", w: 820, h: 760, under: [[], REPLACE] },
];

let browser: Browser, bundle = "";
beforeAll(async () => {
	bundle = (await build({ entryPoints: [fileURLToPath(new URL("./zoomBarSearchPage.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const call = <T>(page: Page, api: "search" | "regularZoomBar", method: string, ...args: unknown[]): Promise<T> => page.evaluate(([o, m, a]) => (window as any)[o][m](...a), [api, method, args] as const) as Promise<T>;
const wait = (page: Page, ms: number) => call<void>(page, "regularZoomBar", "wait", ms);
type ZoomBar = { box: Box; buttons: Box[]; says: string };
async function note(canvas: boolean, device: Device, run: (page: Page) => Promise<void>): Promise<void> {
	const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
	try {
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + SEARCH_CSS });
		await page.addScriptTag({ content: bundle });
		await page.evaluate(body => { document.body.className = body; (window as any).canvasMode.install(); }, device.body);
		await page.evaluate(pane => (window as any).scrollColumnAnchor.runTearMount(1, 0, pane, true, { fx: 0.5, fy: 0.5 }), { w: device.w, h: device.h });
		await page.evaluate(on => { (window as any).scrollColumnAnchor.setScrollExpansionEnabled(on); (window as any).regularZoom.setBarCanvas(on); (window as any).regularZoom.setEnabled(true); }, canvas);
		await call(page, "regularZoomBar", "setRegularRow", "show");
		await call(page, "regularZoomBar", "setCanvasRow", "show");
		await page.evaluate(() => { document.querySelector(".workspace-leaf")!.classList.add("mod-active"); });
		await wait(page, 300);
		await run(page);
	} finally { await page.close(); }
}
const middle = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const press = (page: Page, b: Box) => page.mouse.click(middle(b).x, middle(b).y);
const inside = (b: Box, over: Box) => { const { x, y } = middle(b); return x > over.x && x < over.x + over.w && y > over.y && y < over.y + over.h; };

async function works(page: Page, when: string): Promise<void> {
	const { hidden, display, opacity } = await call<{ hidden: boolean; display: string; opacity: number }>(page, "regularZoomBar", "bar");
	expect({ hidden, display, opacity }, `${when}: on the screen`).toEqual({ hidden: false, display: "flex", opacity: 1 });
	const says = [(await call<ZoomBar>(page, "search", "zoomBar")).says];
	for (const n of [2, 1]) {
		await press(page, (await call<ZoomBar>(page, "search", "zoomBar")).buttons[n]!);
		await wait(page, 300);
		says.push((await call<ZoomBar>(page, "search", "zoomBar")).says);
	}
	expect(says, `${when}: at rest, after +, after the number`).toEqual(["100%", "125%", "100%"]);
}

for (const canvas of [false, true]) describe(canvas ? "an Infinite canvas note" : "a regular note", () => {
	for (const device of DEVICES) it(`${device.name}: every button of the search bar takes its press, with the pen toolbar in any place, and the zoom bar works as before once it is closed`, async () => note(canvas, device, async page => {
		await works(page, "before the search");
		for (const place of await call<string[]>(page, "search", "places")) for (const replace of [false, true]) {
			const when = `${replace ? "Find and replace" : "Find"}, toolbar ${place}`;
			await call(page, "search", "place", place);
			await wait(page, 60);
			const stood = await call<Box | null>(page, "search", "toolbar");
			expect(stood, `premise: a pen toolbar, ${place}`).not.toBeNull();
			await call(page, "search", "open", replace);
			await wait(page, 60);
			const { box } = await call<ZoomBar>(page, "search", "zoomBar"), buttons = await call<{ name: string; box: Box }[]>(page, "search", "buttons");
			const names = replace ? [...FIND, ...REPLACE] : FIND;
			expect(buttons.map(b => b.name).sort(), `premise: the buttons, ${when}`).toEqual([...names].sort());
			expect(buttons.filter(b => inside(b.box, box)).map(b => b.name).sort(), `premise: under the zoom bar, ${when}`).toEqual([...device.under[replace ? 1 : 0]].sort());
			for (const b of buttons) await press(page, b.box);
			expect.soft(await call(page, "search", "presses"), `the presses that arrived, ${when}`).toEqual(Object.fromEntries(names.map(name => [name, 1])));
			await wait(page, 60);
			expect.soft((await call<ZoomBar>(page, "search", "zoomBar")).says, `the note's zoom, ${when}`).toBe("100%");
			if (place === "right-edge") expect.soft(await call(page, "search", "toolbar"), `the toolbar stands still, ${when}`).toEqual(stood);
			await call(page, "search", "close");
			await wait(page, 60);
			expect.soft(await call(page, "search", "toolbar"), `the toolbar after the search, ${when}`).toEqual(stood);
			if ((await call<ZoomBar>(page, "search", "zoomBar")).says !== "100%") { await press(page, (await call<ZoomBar>(page, "search", "zoomBar")).buttons[1]!); await wait(page, 300); }
		}
		await works(page, "after the search");
	}), 240_000);

	it("a computer: the zoom bar stays and works below Find, and lies over the ink and the page with it and without", async () => note(canvas, DEVICES[0]!, async page => {
		const red = async (x: number, y: number, width: number, height: number) => call<number>(page, "search", "red", (await page.screenshot({ clip: { x, y, width, height } })).toString("base64"));
		for (const when of ["no search", "Find"]) {
			if (when === "Find") { await call(page, "search", "open", false); await wait(page, 60); }
			await works(page, when);
			await call(page, "search", "flood");
			const { box: b } = await call<ZoomBar>(page, "search", "zoomBar");
			expect(await red(b.x - 60, b.y + 4, 40, b.h - 8), `premise: ink beside the bar, ${when}`).toBeGreaterThan(0.9);
			expect(await red(b.x + 6, b.y + 6, b.w - 12, b.h - 12), `ink over the zoom bar, ${when}`).toBe(0);
		}
	}), 120_000);
});
