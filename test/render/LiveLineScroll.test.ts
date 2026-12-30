import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { penMove, penPress, penRelease } from "./cdpPen";
import { decodePng, type Decoded } from "./pngInk";
import type { LiveLineApi, Mount, Now } from "./liveLineScrollPage";

const APP_CSS = `body{--file-margins:32px 32px;margin:0;background:#fff;overflow:hidden;--scrollbar-width:12px;--scrollbar-height:12px}
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
body.styled-scrollbars ::-webkit-scrollbar{width:var(--scrollbar-width);height:var(--scrollbar-height)}`;

let script = "", browser: Browser;
const errors: string[] = [];
beforeAll(async () => {
	const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
	const out = await build({ entryPoints: [here("./liveLineScrollPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

interface Box { x: number; y: number; width: number; height: number }
const FIRST: Box = { x: 744, y: 433, width: 100, height: 76 }, LATER: Box = { x: 880, y: 433, width: 90, height: 76 };
function zigzag(b: Box, u: number): [number, number] {
	const v = u * 9, i = Math.floor(v), f = v - i;
	return [b.x + b.width * (i % 2 ? 1 - f : f), b.y + b.height * u];
}

class Rig {
	private at: [number, number] = [0, 0];
	private later = 0;
	private constructor(readonly page: Page, private readonly cdp: CDPSession, readonly start: Now) {}

	static async open(m: Mount): Promise<Rig> {
		const context = await browser.newContext({ viewport: { width: 1440, height: 912 }, deviceScaleFactor: m.dpr ?? 2 }), page = await context.newPage();
		page.on("pageerror", (e) => { errors.push(e.message); });
		await page.setContent('<!doctype html><body class="theme-light styled-scrollbars"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + APP_CSS });
		await page.addScriptTag({ content: script });
		const start = await page.evaluate((a) => (window as unknown as { liveLine: LiveLineApi }).liveLine.mount(a), m);
		expect([Math.round(start.k * 100), start.canvasMode], "premise: the zoom, and Infinite canvas").toEqual([Math.round(m.k * 100), m.canvas]);
		return new Rig(page, await context.newCDPSession(page), start);
	}
	now(count = false): Promise<Now> { return this.page.evaluate((c) => (window as unknown as { liveLine: LiveLineApi }).liveLine.now(c), count); }
	saved(): Promise<ReturnType<LiveLineApi["saved"]>> { return this.page.evaluate(() => (window as unknown as { liveLine: LiveLineApi }).liveLine.saved()); }
	frames(n: number): Promise<void> { return this.page.evaluate((c) => (window as unknown as { liveLine: LiveLineApi }).liveLine.frames(c), n); }

	private async move(to: [number, number]): Promise<void> { this.at = to; await penMove(this.cdp, ...to); }
	async write(n = 70, on = 6): Promise<void> {
		this.at = zigzag(FIRST, 0);
		await penPress(this.cdp, ...this.at);
		for (let i = 1; i <= n; i++) await this.move(zigzag(FIRST, (i / n) * 0.999));
		await this.writeOn(on);
	}
	async writeOn(n: number): Promise<void> {
		for (let i = 0; i < n; i++) await this.move(zigzag(LATER, ++this.later / 160));
		await this.frames(2);
	}
	async rounds(x: number, n: number, lands = false): Promise<void> {
		for (let i = 0; i < n; i++) {
			const u = this.later++;
			this.at = [x + 9 * Math.sin(u * 0.9), 880 + 9 * Math.cos(u * 0.7)];
			await (lands && i === 0 ? penPress : penMove)(this.cdp, ...this.at);
		}
		await this.frames(2);
	}
	async home(): Promise<void> { await this.page.evaluate((top) => (window as unknown as { liveLine: LiveLineApi }).liveLine.scrollTo(top), this.start.top); }
	async glide(px: number, writes: boolean, step = 45): Promise<Now> {
		for (let i = 0; i < Math.round(Math.abs(px) / step); i++) {
			await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 850, y: 470, deltaX: 0, deltaY: Math.sign(px) * step });
			if (writes) await this.move(zigzag(LATER, (++this.later / 160) % 1));
			await this.frames(1);
		}
		await this.frames(3);
		return this.now();
	}
	async roundTrip(px: number, writes: boolean, step = 45): Promise<Now> {
		const far = await this.glide(px, writes, step);
		const y = FIRST.y + far.page - this.start.page;
		expect(px > 0 ? far.layer[0] - y - FIRST.height : y - far.layer[1], "premise: px of the screen the line's first part went past the ink layer").toBeGreaterThan(0);
		await this.glide(-px, writes, step);
		await this.home();
		return far;
	}
	async lift(): Promise<void> { await penRelease(this.cdp, ...this.at); await this.frames(12); }
	async picture(b: Box = FIRST): Promise<Decoded> {
		return decodePng(await this.page.screenshot({ clip: { x: b.x - 12, y: b.y - 12, width: b.width + 24, height: b.height + 24 } }));
	}
	close(): Promise<void> { return this.page.context().close(); }
}
async function on(m: Mount, run: (r: Rig) => Promise<void>): Promise<void> {
	errors.length = 0;
	const r = await Rig.open(m);
	try { await run(r); } finally { await r.close(); }
	expect(errors, "errors of the page").toEqual([]);
}

const SAME = 12;
function changed(a: Decoded, b: Decoded): number {
	expect([b.width, b.height]).toEqual([a.width, a.height]);
	let pixels = 0;
	for (let i = 0; i < a.width * a.height; i++) {
		let d = 0;
		for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(a.px[i * a.channels + c]! - b.px[i * b.channels + c]!));
		if (d > SAME) pixels++;
	}
	return pixels;
}
const inked = (d: Decoded): number => { let n = 0; for (let i = 0; i < d.px.length; i += d.channels) if (d.px[i]! - d.px[i + 1]! > 40) n++; return n; };
function missing(live: Decoded, lifted: Decoded): number {
	expect([lifted.width, lifted.height]).toEqual([live.width, live.height]);
	let n = 0;
	for (let i = 0; i < live.width * live.height; i++) {
		const a = i * live.channels, b = i * lifted.channels;
		if (live.px[a]! - live.px[a + 1]! < 60 && lifted.px[b]! - lifted.px[b + 1]! > 195) n++;
	}
	return n;
}
const NOT_SAME = "pixels of the line's first part that are not as they were before the page went away";
const ON_SEAMS = 50;

const ZOOMS = [0.4945, 1, 1.5], FAR = 900;

describe.each([true, false])("Infinite canvas %s", (canvas) => {
	describe.each(ZOOMS)("at zoom %d", (k) => {
		it.each([["down", 1], ["up", -1]] as const)("the page glides %s and back while the pen writes on: the line's first part stands as it stood", (_, way) =>
			on({ k, canvas, tool: "pen", top: 1500 / k }, async (r) => {
				await r.write();
				const before = await r.picture();
				expect(inked(before), "premise: the first part is on the glass").toBeGreaterThan(1000);
				await r.roundTrip(way * FAR, true);
				expect(changed(before, await r.picture()), NOT_SAME).toBeLessThanOrEqual(ON_SEAMS);
				await r.lift();
				const saved = await r.saved();
				expect(saved.lines).toBe(1);
				expect(saved.off, "px of the note between the line saved and the pen's own places").toBeLessThanOrEqual(1.5);
			}));
	});
});

it("a highlighter's line looks as the same line written with no scroll", async () => {
	const m: Mount = { k: 0.4945, canvas: true, tool: "highlighter", top: 3000 }, pictures: Decoded[] = [];
	for (const scrolls of [false, true]) await on(m, async (r) => {
		await r.write();
		if (scrolls) await r.roundTrip(FAR, false);
		pictures.push(await r.picture());
	});
	expect(inked(pictures[0]!), "premise: the line is on the glass").toBeGreaterThan(1000);
	expect(changed(pictures[0]!, pictures[1]!), "pixels that differ from the line written with no scroll").toBe(0);
});

it.each(["pen", "highlighter"] as const)("the ink layers are sized anew under the %s: the line stands as it stood", (tool) =>
	on({ k: 0.4945, canvas: true, tool, top: 3000 }, async (r) => {
		await r.write();
		const before = await r.picture();
		expect(await r.page.evaluate(() => (window as unknown as { liveLine: LiveLineApi }).liveLine.sizedAnew()), "premise: the live layer went blank").toBe(true);
		expect(changed(before, await r.picture()), "pixels that are not as they were").toBe(0);
	}));

it("a short line, the pen at rest while the page goes away and back: all of it stands as it stood, the tip too", () =>
	on({ k: 0.4945, canvas: true, tool: "pen", top: 3000 }, async (r) => {
		await r.write(9, 0);
		await r.glide(270, false);
		await r.glide(-270, false);
		await r.home();
		const before = await r.picture();
		expect(inked(before), "premise: the line is on the glass").toBeGreaterThan(500);
		await r.roundTrip(-FAR, false);
		expect(changed(before, await r.picture()), NOT_SAME).toBeLessThanOrEqual(ON_SEAMS);
	}));

it("one step longer than the ink layer, and back: the line stands as it stood, and the pen writes where the page is now", () =>
	on({ k: 1, canvas: true, tool: "pen", top: 1500 }, async (r) => {
		await r.write();
		const before = await r.picture();
		await r.glide(1400, true, 1400);
		await r.writeOn(6);
		const there = inked(await r.picture(LATER));
		await r.glide(-1400, true, 1400);
		await r.home();
		expect(there, "pixels of ink where the pen writes, the page far down").toBeGreaterThan(200);
		expect(changed(before, await r.picture()), NOT_SAME).toBeLessThanOrEqual(ON_SEAMS);
	}));

it.each([1.25, 1.5])("screen scale %d, the note at 250 percent, the page turned by wheel notches under a resting pen that then writes on: no cut across the line", (dpr) =>
	on({ k: 2.5, canvas: true, tool: "pen", top: 960, dpr }, async (r) => {
		await r.rounds(890, 13, true);
		const far = await r.glide(-700, false, 100);
		await r.rounds(890, 4);
		await r.glide(200, false, 100);
		await r.rounds(1100, 3);
		const along: Box = { x: 850, y: 100, width: 80, height: 796 }, live = await r.picture(along), page = (await r.now()).page;
		await r.lift();
		const lifted = await r.picture(along);
		expect(far.page - r.start.page, "premise: px of the screen the page went").toBeGreaterThan(1500);
		expect((await r.now()).page, "premise: the lift moves no page").toBeCloseTo(page, 1);
		expect(inked(lifted), "premise: the line runs down the pane").toBeGreaterThan(3000);
		expect(missing(live, lifted), "pixels of the line that were not on the glass before the lift").toBe(0);
	}));

it("the line is lifted while its first part is off the pane: back there it is whole, and no live ink is left over", () =>
	on({ k: 0.4945, canvas: true, tool: "pen", top: 3000 }, async (r) => {
		await r.write();
		const before = await r.picture();
		await r.glide(FAR, true);
		await r.glide(-540, true);
		await r.lift();
		await r.home();
		const after = await r.picture(), now = await r.now(true), saved = await r.saved();
		expect(Math.abs(inked(after) / inked(before) - 1), "how much more or less ink its first part has").toBeLessThan(0.03);
		expect([now.points, now.wet], "points in flight, and pixels of live ink left").toEqual([0, 0]);
		expect(saved.lines).toBe(1);
		expect(saved.off, "px of the note between the line saved and the pen's own places").toBeLessThanOrEqual(1.5);
	}));
