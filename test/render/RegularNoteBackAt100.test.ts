import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Mount, Read } from "./regularNoteRoomPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
let script = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./regularNoteRoomPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Step = [string, ...unknown[]];
const call = <T = Read>(p: Page, [m, ...a]: Step): Promise<T> => p.evaluate(([m, a]) => (window as any).room[m](...a), [m, a] as const) as Promise<T>;
async function note<T>(m: Mount, run: (page: Page, start: Read) => Promise<T>): Promise<T> {
	const page = await browser.newPage({ viewport: { width: 960, height: 960 } }), errors: string[] = [];
	try {
		page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
		await page.setContent('<!doctype html><body class="theme-light"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + "body{margin:0;background:#fff;overflow:hidden}" });
		await page.addScriptTag({ content: script });
		const out = await run(page, await call(page, ["mount", m]));
		expect(errors).toEqual([]);
		return out;
	} finally { await page.close(); }
}
const px = (n: number) => Math.round(n) || 0;
const END: Step = ["scroll", 1e6], HUNDRED: Step = ["bar", 1];
type Ways = Record<string, Step[]>;
async function each(m: Mount, ways: Ways, say: (page: Page, start: Read, at: Read) => Promise<string>): Promise<Record<string, string>> {
	const left = Object.entries(ways), got: Record<string, string> = {};
	await Promise.all(Array.from({ length: 4 }, async () => {
		for (let next = left.shift(); next; next = left.shift()) {
			const [way, steps] = next;
			got[way] = await note(m, async (page, start) => {
				let at = start;
				for (const step of steps) at = await call(page, step);
				return say(page, start, at);
			});
		}
	}));
	return got;
}
const all = (ways: Ways, line: string) => Object.fromEntries(Object.keys(ways).map(way => [way, line]));

const BAR: Ways = {
	"bar 50, bar 100": [["bar", 0.5], HUNDRED],
	"bar 25, bar 100": [["bar", 0.25], HUNDRED],
	"fingers to a half, bar 100": [["pinch", 0.5], HUNDRED],
	"at the end, bar 200, the end, bar 100": [END, ["bar", 2], END, HUNDRED],
	"one tap out, 100": [["tap", "-"], ["tap", "100"]],
	"six taps out, 100": [...Array.from({ length: 6 }, (): Step => ["tap", "-"]), ["tap", "100"]],
	"three taps out, three in": [...Array.from({ length: 3 }, (): Step => ["tap", "-"]), ...Array.from({ length: 3 }, (): Step => ["tap", "+"])],
};
const HANDS: Ways = {
	"bar 50, fingers to 100": [["bar", 0.5], ["pinch", 1]],
	"bar 25, fingers to 100": [["bar", 0.25], ["pinch", 1]],
	"fingers there and back": [["pinch", 0.6, 200, -150], ["pinch", 1, 200, 100]],
	"bar 25, a mouse's wheel to 100": [["bar", 0.25], ["ctrlWheel", 1, "mouse"]],
	"bar 25, a touchpad to 100": [["bar", 0.25], ["ctrlWheel", 1, "touchpad"]],
	"at the end, bar 200, the end, fingers to 100": [END, ["bar", 2], END, ["pinch", 1]],
};
const SIXTY: Mount = { lines: 60, inkTo: 0, paneH: 900 }, WIDE: Mount = { lines: 1, inkTo: 1200, paneH: 900, wide: 1600 };
const NOTES: [string, Mount, Ways][] = [
	["four typed lines nobody wrote on", { lines: 4, inkTo: 0, paneH: 900 }, { ...BAR, ...HANDS }],
	["twelve typed lines nobody wrote on", { lines: 12, inkTo: 0, paneH: 900 }, BAR],
	["twenty typed lines nobody wrote on", { lines: 20, inkTo: 0, paneH: 900 }, { ...BAR, ...HANDS }],
	["the same twenty with a title and properties above", { lines: 20, inkTo: 0, paneH: 900, above: 140 }, BAR],
	["the same twenty in a low pane", { lines: 20, inkTo: 0, paneH: 500 }, BAR],
	["the same twenty with backlinks under them", { lines: 20, inkTo: 0, paneH: 900, backlinks: true }, BAR],
	["forty typed lines nobody wrote on", { lines: 40, inkTo: 0, paneH: 900 }, BAR],
	["sixty typed lines nobody wrote on", SIXTY, { ...BAR, ...HANDS }],
	["one line of handwriting", { lines: 1, inkTo: 80, paneH: 900 }, { ...BAR, ...HANDS }],
	["a long handwritten note", { lines: 1, inkTo: 3000, paneH: 900 }, BAR],
	["handwriting wider than the pane", WIDE, { ...BAR, ...HANDS }],
];

describe("zoomed and back at 100 percent, the page stands where its scroll holds it and its first line is reached", () => {
	for (const [name, m, ways] of NOTES) it(name, async () => {
		const say = (up: number, across: number, hangs: number, r: Read, zoomed: boolean) =>
			`scrolled up, the text is ${up} px off its first place, ${across} across; before it hung by ${hangs}; at ${r.k * 100} percent the page is ${r.height}, its room ${r.grant}, the zoom's layout ${zoomed ? "on" : "off"}`;
		let want = "";
		const got = await each(m, ways, async (page, start, at) => {
			want = say(0, 0, 0, start, false);
			const hangs = px(at.text + at.top - start.text - start.top), up = await call(page, ["wheel", -400, 40]);
			return say(px(up.text - start.text), px(up.across + up.left - start.across), hangs, at, up.zoomed);
		});
		expect(got).toEqual(all(ways, want));
	}, 180_000);

	const MIDDLE: Ways = {
		"bar 50, bar 100": BAR["bar 50, bar 100"]!, "bar 200, bar 100": [["bar", 2], HUNDRED],
		"bar 50, fingers to 100": HANDS["bar 50, fingers to 100"]!, "bar 200, fingers to 100": [["bar", 2], ["pinch", 1]],
		"bar 50, a mouse's wheel to 100": [["bar", 0.5], ["ctrlWheel", 1, "mouse"]], "bar 50, a touchpad to 100": [["bar", 0.5], ["ctrlWheel", 1, "touchpad"]],
	};
	for (const [name, m] of [["a long typed note nobody wrote on", { lines: 250, inkTo: 0, paneH: 900 }], ["a long handwritten note", { lines: 1, inkTo: 5000, paneH: 900 }]] as [string, Mount][]) it(`${name}, in the middle of its scroll: what stood in the middle of the pane stands there again`, async () => {
		for (const [way, steps] of Object.entries(MIDDLE)) await note(m, async page => {
			const from = await call(page, ["scroll", 2400]);
			let at = from;
			for (const step of steps) at = await call(page, step);
			expect(at.k, `${way}: premise: back at 100 percent`).toBe(1);
			expect(from.top, `${way}: premise: from the middle`).toBeGreaterThan(2000);
			expect(Math.abs(at.text - from.text), `${way}: the text's way, px`).toBeLessThanOrEqual(1);
		});
	}, 120_000);
});

describe("at rest under 100 percent, the page stands where its scroll holds it and its first line is reached", () => {
	const UNDER: Ways = {
		"bar 25, bar 75": [["bar", 0.25], ["bar", 0.75]],
		"bar 25, fingers to 90": [["bar", 0.25], ["pinch", 0.9]],
		"at the end, bar 50": [END, ["bar", 0.5]],
		"at the end, fingers to 75": [END, ["pinch", 0.75]],
		"at the end, bar 200, the end, fingers to 70": [END, ["bar", 2], END, ["pinch", 0.7]],
	};
	for (const [name, m] of [["sixty typed lines nobody wrote on", SIXTY], ["handwriting wider than the pane", WIDE]] as [string, Mount][]) it(name, async () => {
		const got = await each(m, UNDER, async (page, start, at) => {
			const up = await call(page, ["wheel", -600, 25]);
			expect(at.k, "premise: under 100 percent").toBeLessThan(1);
			return `off by ${Math.trunc(up.text - start.pane[1] - (start.text - start.pane[1]) * at.k) || 0}`;
		});
		expect(got).toEqual(all(UNDER, "off by 0"));
	}, 120_000);
});

describe("two fingers on a short typed note nobody wrote on", () => {
	it("in a low pane, beside its middle: the page has its place under the fingers and goes no further sideways after the lift", async () => {
		await note({ lines: 3, inkTo: 0, paneH: 411 }, async page => {
			await call(page, ["pinch", 15 / 23, 200, -150]);
			const at = await call<Read & { held: Read }>(page, ["pinch", 33 / 23, 200, 100]);
			expect(at.k, "premise: zoomed in").toBeCloseTo(33 / 23, 6);
			expect(at.held.page![2], "premise: its right edge is held with less blank beside it than the page may rest with").toBeGreaterThan(at.pane[2] - 64);
			expect(at.held.page![2], "premise: and left of the pane's").toBeLessThan(at.pane[2] - 40);
			expect(Math.abs(at.across - at.held.across), "the way sideways after the lift, px").toBeLessThanOrEqual(1);
		});
	}, 60_000);
});
