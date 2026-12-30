import type { Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { holds, named, start, stop, zoomed, ZOOMS, type Aim, type Case, type More } from "./zoomLiftRig";

beforeAll(start, 180_000);
afterAll(stop);

const letters = (px: number) => `.cm-content{letter-spacing:calc(${px / 16}em - 1ch)}`;
const across = (page: Page) => page.evaluate(() => {
	const text = document.querySelector(".cm-content")!.getBoundingClientRect(), pane = document.querySelector(".cm-scroller")!.getBoundingClientRect();
	return { left: text.left, right: text.right, inPane: Math.min(text.right, pane.right) - Math.max(text.left, pane.left) };
});
const words = (page: Page, { x, y }: Aim) => page.evaluate(([x, y]) => Array.from(document.querySelectorAll(".cm-line")).some(line => {
	const row = document.createRange();
	row.selectNodeContents(line);
	return Array.from(row.getClientRects()).some(r => r.left < x && r.right > x && r.top - r.height < y && r.bottom + r.height > y);
}), [x, y] as const);
function onText(c: Case, meta: object): More {
	const seen = async (page: Page, when: string) => {
		const { left, right, inPane } = await across(page);
		Object.assign(meta, { [when]: { left, right, inPane } });
		expect(inPane, `premise: the text is in the pane ${when}, px of its width`).toBeGreaterThan(0);
	};
	return {
		css: c.canvas && c.zoom === ZOOMS.to100 ? letters(8.796875) : "",
		before: async (page, aim) => {
			const { left, right } = await across(page);
			if (aim.x >= right) aim = await page.evaluate(([x, y]) => (window as any).zl.again(x, y), [(left + right) / 2 + (c.off ?? 0), aim.y] as const) as Aim;
			Object.assign(meta, { fingers: aim.x });
			expect(await words(page, aim), `premise: words are under the fingers' middle at ${aim.x}, the text goes from ${left} to ${right}`).toBe(true);
			return aim;
		},
		lifted: page => seen(page, "at the lift"),
		rest: page => seen(page, "at rest"),
	};
}

const IN = [ZOOMS.to100, ZOOMS.to150, ZOOMS.to200];
const LIFTS = [[0, 0], [10, 7], [25, 14], [40, 21], [60, 28], [100, 35]] as const;
const CASES: Case[] = [
	...IN.flatMap(zoom => LIFTS.map(([gap, off]) => ({ zoom, gap, off }))),
	...IN.flatMap(zoom => [[25, 5], [60, 17]].map(([gap, off]) => ({ zoom, gap, off, lowerFirst: true }))),
	...IN.map(zoom => ({ zoom, gap: 60, drift: 20 })),
	...IN.flatMap(zoom => [[0, 0], [40, 11]].map(([gap, off]) => ({ zoom, gap, off, end: true }))),
	...IN.map(zoom => ({ zoom, gap: 40, off: 23, end: true, lowerFirst: true })),
	...IN.flatMap(zoom => [[0, 0], [40, 9]].map(([gap, off]) => ({ zoom, gap, off, canvas: true }))),
	{ zoom: ZOOMS.to150, gap: 40, end: true, canvas: true },
	...[ZOOMS.to90, ZOOMS.out60].flatMap(zoom => [0, 40].map(gap => ({ zoom, gap }))),
	...(["a paragraph far from any block", "a heading far from any block"] as const).flatMap(on => [ZOOMS.to90, ZOOMS.to150, ZOOMS.out60].flatMap(zoom =>
		[{ zoom, on, gap: 40 }, { zoom, on, by: "buttons" as const }])),
];
for (const c of CASES) it(`${named(c)}: it stays where it was`, ({ task }) => holds(c, task.meta, c.on ? undefined : onText(c, task.meta)), 120_000);

it("34 to 100 percent beside the text, Infinite canvas on, letters 8 px wide: the wheel brings the text back, and from its second painted frame on no row is missing (the first is a known limit)", async () => {
	type Frame = { inPane: number; white: number };
	let ends: number[] = [], frames: Frame[] = [];
	const { aim } = await zoomed({ zoom: ZOOMS.to100, canvas: true }, {
		css: letters(8),
		before: async (page, aim) => { ends = [(await across(page)).right]; return aim; },
		rest: async page => {
			ends.push((await across(page)).right);
			expect((await across(page)).inPane, "premise: the zoom took the text out of the pane").toBeLessThanOrEqual(0);
			await page.evaluate(() => {
				const w = window as any, painted = new MessageChannel(), text = document.querySelector(".cm-content")!, pane = document.querySelector(".cm-scroller")!;
				w.frames = [];
				painted.port1.onmessage = () => { w.frames.push({ inPane: text.getBoundingClientRect().right - pane.getBoundingClientRect().left, white: w.zl.page().white }); };
				const next = () => { requestAnimationFrame(next); painted.port2.postMessage(0); };
				requestAnimationFrame(next);
			});
			await page.mouse.move(700, 400);
			await page.mouse.wheel(-600, 0);
			await page.waitForFunction(() => (window as any).frames.filter((f: { inPane: number }) => f.inPane > 0).length >= 60, null, { timeout: 20_000 });
			frames = (await page.evaluate(() => (window as any).frames) as Frame[]).filter(f => f.inPane > 0);
		},
	});
	console.log(`BACK the text ended at ${ends[0]!.toFixed(1)} before the zoom, the fingers at ${aim.x.toFixed(1)}; it ended at ${ends[1]!.toFixed(1)} at rest | the first painted frame with it: ${frames[0]!.white} px of the pane's height without a row (known limit, not judged) | then at most ${Math.max(...frames.slice(1).map(f => f.white))} px in ${frames.length - 1} frames, ${frames.at(-1)!.white} px in the last, ${frames.at(-1)!.inPane.toFixed(1)} px of the text in the pane`);
	expect(ends[0], "premise: the text ended left of the fingers before the zoom").toBeLessThan(aim.x);
	expect(frames.at(-1)!.inPane, "premise: px of the text's width the wheel brought back").toBeGreaterThan(300);
	expect(frames.slice(1).filter(f => f.white > 0), "painted frames with the text in the pane and rows missing, the first left out").toEqual([]);
}, 120_000);

it("a scroll from elsewhere during the settle is kept: the settle does not pull the page back", async () => {
	const { aim, lift, end } = await zoomed({ zoom: ZOOMS.to150, foreign: 300 });
	expect(end.k / aim.k, "premise: it zoomed in").toBeGreaterThan(1.8);
	expect(Math.abs(end.scroll - lift.scroll), `the scroll is at ${lift.scroll} after the lift and at ${end.scroll} a second later`).toBeLessThanOrEqual(2);
}, 120_000);
