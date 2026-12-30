import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { BOX_SIZING_RESET, INJECTED, launch, stylesCss, type Browser } from "./harness";
import type { EveryButtonBuild, EveryButtonProbe } from "./toolbarEveryButtonPage";

let browser: Browser;
let script: string;
const open: Page[] = [];

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./toolbarEveryButtonPage.ts", import.meta.url))],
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
	for (const page of open.splice(0)) await page.close();
});

afterAll(async () => {
	await browser?.close();
});

async function page(): Promise<{ page: Page; errors: string[] }> {
	const p = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
	open.push(p);
	const errors: string[] = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const vars = Object.entries({ ...INJECTED.loadBearing, ...INJECTED.cosmetic })
		.map(([k, v]) => `${k}: ${v};`)
		.join("\n\t");
	await p.setContent("<!doctype html><meta charset=utf-8><title>every button on</title>");
	await p.addStyleTag({
		content: [BOX_SIZING_RESET, `:root {\n\t${vars}\n}`, "body { margin: 0; font-size: 16px; font-family: Arial, sans-serif; }"].join("\n"),
	});
	await p.addStyleTag({ content: stylesCss() });
	await p.addScriptTag({ content: script });
	return { page: p, errors };
}

async function reading(p: Page, opts: EveryButtonBuild): Promise<{ rest: EveryButtonProbe; reach: EveryButtonProbe }> {
	await p.evaluate((o) => window.__every.build(o), opts);
	const rest = await p.evaluate(() => window.__every.measure());
	const reach = rest.classes.moreNeeded ? await p.evaluate(() => window.__every.openMore()) : rest;
	return { rest, reach };
}

function allInReach(probe: EveryButtonProbe, at: string): void {
	expect(probe.built, `${at}: built`).toEqual(probe.asked);
	const out = probe.buttons.filter((b) => !(b.shown && b.inPane && b.takesTap)).map((b) => `${b.id} ${JSON.stringify(b)}`);
	expect(out, `${at}: buttons out of reach`).toEqual([]);
}

describe("a toolbar with every button on", () => {
	it("builds all fourteen: the four fixed tools and the ten that can move", async () => {
		const { page: p, errors } = await page();
		const { rest } = await reading(p, { corner: "top-right", width: 1400, height: 800 });
		expect(rest.asked).toHaveLength(14);
		expect(rest.asked).toContain("handwriting:insert-block");
		expect(rest.built).toEqual(rest.asked);
		expect(errors).toEqual([]);
	}, 120_000);

	it("desktop: one line, no More, every button in reach", async () => {
		const { page: p, errors } = await page();
		const { rest } = await reading(p, { corner: "top-right", width: 1400, height: 800 });
		expect([rest.classes.column, rest.classes.moreNeeded, rest.classes.wrapped]).toEqual([false, false, false]);
		expect(rest.lines).toBe(1);
		expect(rest.buttons.every((b) => b.place === "face")).toBe(true);
		allInReach(rest, "1400 px");
		expect(errors).toEqual([]);
	}, 120_000);

	it("390 px: More holds what the line cannot, and with More open every button is in reach", async () => {
		const { page: p, errors } = await page();
		const { rest, reach } = await reading(p, { corner: "top-right", width: 390, height: 700 });
		expect(rest.classes.moreNeeded).toBe(true);
		expect(rest.buttons.filter((b) => b.place === "more").length).toBeGreaterThan(0);
		expect(reach.classes.moreOpen).toBe(true);
		allInReach(reach, "390 px, More open");
		expect(errors).toEqual([]);
	}, 120_000);

	it("a narrowing row: More comes first, the wrap only after it, and every button stays in reach", async () => {
		const { page: p, errors } = await page();
		const widths = Array.from({ length: 32 }, (_, i) => 760 - i * 20);
		const states: { width: number; more: boolean; wrapped: boolean }[] = [];
		for (const width of widths) {
			const { rest, reach } = await reading(p, { corner: "top-right", width, height: 700 });
			states.push({ width, more: rest.classes.moreNeeded, wrapped: rest.classes.wrapped });
			allInReach(reach, `${width} px`);
		}
		const firstMore = states.find((s) => s.more)?.width ?? 0;
		const firstWrap = states.find((s) => s.wrapped)?.width ?? 0;
		expect(states[0], "the widest fits on one line").toEqual({ width: 760, more: false, wrapped: false });
		expect(firstMore, `More is needed somewhere in ${JSON.stringify(states)}`).toBeGreaterThan(0);
		expect(firstWrap, "the row wraps somewhere").toBeGreaterThan(0);
		expect(firstMore, "More before the wrap").toBeGreaterThan(firstWrap);
		expect(states.filter((s) => s.width < firstMore).every((s) => s.more)).toBe(true);
		expect(states.filter((s) => s.width < firstWrap).every((s) => s.wrapped)).toBe(true);
		expect(errors).toEqual([]);
	}, 240_000);

	for (const corner of ["left-edge", "right-edge"] as const) {
		it(`${corner}: one column while it fits, two columns first, More only after that, every button in reach`, async () => {
			const { page: p, errors } = await page();
			const heights = Array.from({ length: 34 }, (_, i) => 900 - i * 20);
			const states: { height: number; columns: number; more: boolean }[] = [];
			for (const height of heights) {
				const { rest, reach } = await reading(p, { corner, width: 1000, height });
				expect(rest.classes.column, `a column at ${height}`).toBe(true);
				states.push({ height, columns: rest.columns, more: rest.classes.moreNeeded });
				allInReach(reach, `${corner} at ${height} px`);
			}
			expect(states[0], "the tallest pane holds one column").toEqual({ height: 900, columns: 1, more: false });
			const firstTwo = states.find((s) => s.columns === 2)?.height ?? 0;
			const firstMore = states.find((s) => s.more)?.height ?? 0;
			expect(firstTwo, `two columns somewhere in ${JSON.stringify(states)}`).toBeGreaterThan(0);
			expect(firstMore, "More is needed somewhere").toBeGreaterThan(0);
			expect(firstTwo, "two columns before More").toBeGreaterThan(firstMore);
			expect(states.filter((s) => s.more).every((s) => s.columns === 2)).toBe(true);
			expect(states.every((s) => s.columns <= 2)).toBe(true);
			expect(errors).toEqual([]);
		}, 240_000);
	}
});
