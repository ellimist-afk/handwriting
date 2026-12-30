import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import type { Mount, Read } from "./marginsInPinchPage";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const EXTRA_CSS = `body{--file-line-width:530px;--file-margins:32px 32px;margin:0;background:#fff;overflow:hidden}
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins)}
body{--scrollbar-width:12px;--scrollbar-height:12px}
body.styled-scrollbars ::-webkit-scrollbar{width:var(--scrollbar-width);height:var(--scrollbar-height)}
body.styled-scrollbars ::-webkit-scrollbar-thumb{background-color:rgba(0,0,0,.2);background-clip:padding-box;border:2px solid transparent;border-width:3px 3px 3px 2px;min-height:45px}`;
const LOW = 0.437, HIGH = 1.88, NEAR = 130, FAR = NEAR * HIGH / LOW, STEPS = 45, GAP = 64, GIVE = 96;

let script = "", minimal = "", browser: Browser;
beforeAll(async () => {
	script = (await build({ entryPoints: [here("./marginsInPinchPage.ts")], bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	minimal = readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8");
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Rig = { page: Page; cdp: CDPSession; start: Read; x: number; y: number };
type Case = { paneW: number; viewW?: number; minimal?: boolean; plain?: boolean; canvas?: boolean; camera?: Mount["camera"] };
const call = <T>(p: Page, m: string, ...a: unknown[]): Promise<T> => p.evaluate(([m, a]) => (window as any).margins[m](...a), [m, a] as const) as Promise<T>;
async function note<T>(c: Case, run: (rig: Rig) => Promise<T>): Promise<T> {
	const context = await browser.newContext({ viewport: { width: c.viewW ?? 1440, height: 912 }, deviceScaleFactor: 2, hasTouch: true }), page = await context.newPage(), errors: string[] = [];
	try {
		page.on("pageerror", e => errors.push(e.message.slice(0, 200)));
		await page.setContent('<!doctype html><body class="theme-light styled-scrollbars"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + (c.minimal ? minimal : "") + EXTRA_CSS });
		await page.addScriptTag({ content: script });
		const paneX = c.paneW < 1440 ? 300 : 0, start = await call<Read>(page, "mount", { readable: !c.plain, canvas: !!c.canvas, paneX, paneW: c.paneW, paneH: 840, camera: c.camera });
		const got = await run({ page, cdp: await context.newCDPSession(page), start, x: paneX + 0.33 * c.paneW, y: 460 });
		expect(errors).toEqual([]);
		return got;
	} finally { await context.close(); }
}

async function fingers({ page, cdp, x, y }: Rig, from: number, to: number, { dx = 0, drag = 0, back = false, steps = STEPS, halfway }: { dx?: number; drag?: number; back?: boolean; steps?: number; halfway?: () => Promise<unknown> } = {}): Promise<void> {
	const put = (type: "touchStart" | "touchMove", d: number, at: number) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: [-1, 1].map((side, i) => ({ id: i + 1, x: at, y: y + side * d / 2, radiusX: 11, radiusY: 11, force: 1 })) });
	await put("touchStart", from, x);
	for (let i = 1; i <= steps; i++) { await put("touchMove", from + (to - from) * i / steps, x + dx * i / steps); await page.waitForTimeout(12); if (i === steps >> 1) await halfway?.(); }
	if (drag) for (let i = 1; i <= 20; i++) { await put("touchMove", to, x + dx + drag * i / 20); await page.waitForTimeout(12); }
	if (back) for (let i = 1; i <= steps; i++) { await put("touchMove", to + (from - to) * i / steps, x + dx); await page.waitForTimeout(12); }
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
async function finger({ page, cdp, y }: Rig, x: number, dx: number, held?: () => Promise<unknown>): Promise<void> {
	const put = (type: "touchStart" | "touchMove" | "touchEnd", at?: number) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at === undefined ? [] : [{ id: 1, x: at, y, radiusX: 11, radiusY: 11, force: 1 }] });
	await put("touchStart", x);
	if (dx) for (let i = 1; i <= 20; i++) { await put("touchMove", x + dx * i / 20); await page.waitForTimeout(12); }
	await page.waitForTimeout(60);
	await held?.();
	await put("touchEnd");
}
async function filmed(rig: Rig, move: () => Promise<void>): Promise<{ frames: Read[]; live: Read[]; rest: Read }> {
	await call(rig.page, "record");
	await move();
	const rest = await call<Read>(rig.page, "rest"), frames = await call<Read[]>(rig.page, "taken"), live = frames.filter(f => f.live);
	expect(live.length, "premise: frames under the fingers").toBeGreaterThan(10);
	return { frames, live, rest };
}

const say = (v: number) => Math.round(v * 10) / 10;
const left = (r: Read) => (r.text - r.edge![0]) / r.k, right = (r: Read) => (r.edge![1] - r.text) / r.k;
function same(all: Read[], want: number, of: (r: Read) => number, what: string): void {
	expect(all.every(f => f.edge), "premise: the page shows its edge").toBe(true);
	const off = all.map(f => ({ k: f.k, px: of(f) - want })).sort((a, b) => Math.abs(b.px) - Math.abs(a.px))[0]!;
	expect(Math.abs(off.px), `${what}: ${say(want)} px of the page at 100 percent, ${say(want + off.px)} at ${say(off.k * 100)} percent`).toBeLessThanOrEqual(1);
}
const slip = (all: Read[], x: number, from = all[0]!) => Math.max(...all.map(f => Math.abs((x - f.text) / f.k - (x - from.text) / from.k)));
const inset = (r: Read) => r.text - r.pane[0];
function atLeftEdge(r: Read, what: string, spare = 0): void {
	expect(r.edge![0] - r.pane[0], `${what}: page's left edge, px from the pane's`).toBeGreaterThanOrEqual(-1);
	expect(r.edge![0] - r.pane[0], `${what}: page's left edge, px from the pane's`).toBeLessThanOrEqual(GAP + 1 + spare);
}

describe("a two-finger zoom from 43.7 to 188 percent and back", () => {
	const QUICK_TEXT = 291.07;
	const CASES: [string, Case, number | null][] = [["pane 1440", { paneW: 1440 }, 291.07], ["pane 740", { paneW: 740 }, 432.11], ["a theme that centres its own lines", { paneW: 1440, minimal: true }, null]];
	for (const [name, c, rests] of CASES) {
		const walked = () => note(c, async rig => {
			await call(rig.page, "bar", LOW);
			const inward = await filmed(rig, () => fingers(rig, NEAR, FAR)), outward = await filmed(rig, () => fingers(rig, FAR, NEAR));
			expect([inward.rest.k, outward.rest.k].map(k => say(k * 100)), "premise: the zooms the fingers asked for").toEqual([188, 43.7]);
			return { start: rig.start, x: rig.x, inward, outward };
		});
		let done: ReturnType<typeof walked> | undefined;
		const both = () => (done ??= walked());
		for (const above of [false, true]) it(`${name}: the page's room beside the text keeps its size, ${above ? "above" : "below"} 100 percent`, async () => {
			const { start, inward, outward } = await both(), of = (r: Read) => (above ? r.k > 1 : r.k < 1);
			const all = [inward, outward].flatMap(w => [...w.frames, w.rest]).filter(of);
			same(all, inset(start), left, "left of the text");
			same(all, start.pane[1] - start.text, right, "right of the text's left");
		}, 120_000);
		it(`${name}: the note's point under the fingers stays there, and the glide starts where the fingers left the page`, async () => {
			const { x, inward, outward } = await both();
			for (const w of [inward, outward]) {
				expect(slip(w.live, x), "px of the note").toBeLessThanOrEqual(1);
				const glide = w.frames.find(f => f.glide)!;
				expect(Math.abs(w.rest.text + glide.from - w.live.at(-1)!.text), "client px between the last frame under the fingers and the glide's start").toBeLessThanOrEqual(1);
			}
		}, 120_000);
		if (rests !== null) it(`${name}: the text comes to rest where it did`, async () => {
			expect(Math.abs((await both()).inward.rest.text - rests), "client px").toBeLessThanOrEqual(1);
		}, 120_000);
	}

	it("one gesture from 40 to 190 percent and back: both edges keep their distance from the text in every frame, with no turn at 100 percent", async () => note({ paneW: 1440 }, async rig => {
		await call(rig.page, "bar", 0.4);
		const { frames, live } = await filmed(rig, () => fingers(rig, NEAR, NEAR * 1.9 / 0.4, { back: true })), far = live.findIndex(f => f.k === Math.max(...live.map(f => f.k)));
		expect(live[far]!.k, "premise: the furthest zoom").toBeCloseTo(1.9, 1);
		for (const way of [live.slice(0, far + 1), live.slice(far)]) for (const above of [false, true]) expect(way.filter(f => (f.k > 1) === above).length, "premise: frames both ways, below and above 100 percent").toBeGreaterThan(5);
		const drawn = frames.filter(f => f.edge);
		expect(live.filter(f => !f.edge && f.k !== 1).map(f => f.k), "zooms with no page edge under the fingers, 100 percent itself left out").toEqual([]);
		same(drawn, inset(rig.start), left, "left of the text");
		same(drawn, rig.start.pane[1] - rig.start.text, right, "right of the text's left");
		expect(slip(live.slice(0, far + 1), rig.x), "px of the note under the fingers on the way in").toBeLessThanOrEqual(1);
	}), 120_000);

	it("two zooms close on each other, the second begun while the page glides home: the text rests where it did", async () => note({ paneW: 1440 }, async rig => {
		await call(rig.page, "bar", LOW);
		await fingers(rig, NEAR, NEAR * 1.3 / LOW, { steps: 25 });
		await rig.page.waitForTimeout(60);
		const { live, rest } = await filmed(rig, () => fingers(rig, NEAR, NEAR * HIGH / 1.3, { steps: 25 }));
		expect(live[0]!.text - live[0]!.pane[0], "premise: the page was still out when the second began").toBeGreaterThan(400);
		expect(Math.abs(rest.k - HIGH)).toBeLessThan(0.02);
		expect(Math.abs(rest.text - QUICK_TEXT), "client px").toBeLessThanOrEqual(1);
		same([rest], inset(rig.start), left, "left of the text");
	}), 120_000);

	it("fingers that zoom in and then drag right stop at the page's left edge", async () => note({ paneW: 1440 }, async rig => {
		await call(rig.page, "bar", LOW);
		const { live, rest } = await filmed(rig, () => fingers(rig, NEAR, FAR, { drag: 700 }));
		const out = Math.max(...live.slice(-15).map(f => f.edge![0] - f.pane[0]));
		expect(out, "px the page's left edge stands in the pane under the fingers").toBeLessThanOrEqual(GAP + GIVE + 5);
		expect(out, "premise: the drag brought it there").toBeGreaterThan(GAP);
		same([...live.filter(f => f.k > 1), rest], inset(rig.start), left, "left of the text");
	}), 120_000);
});

describe("a pan of the zoomed-in page", () => {
	for (const paneW of [1440, 740]) for (const k of [1.25, 1.5, 2]) it(`reaches the page's left and right edge at ${k * 100} percent, pane ${paneW}`, async () => note({ paneW }, async rig => {
		const rest = await call<Read>(rig.page, "bar", k), out = await call<Read>(rig.page, "wheel", -120, 25), over = await call<Read>(rig.page, "wheel", 120, 60);
		same([rest, out, over], inset(rig.start), left, "left of the text");
		atLeftEdge(out, "wheel to the left");
		expect(over.pane[1] - over.edge![1], "page's right edge, px from the pane's").toBeGreaterThanOrEqual(-1);
		expect(over.pane[1] - over.edge![1], "page's right edge, px from the pane's").toBeLessThanOrEqual(GAP + 1);
	}), 120_000);

	const WAYS: Record<string, (rig: Rig) => Promise<unknown>> = {
		"the wheel": rig => call(rig.page, "wheel", -120, 25),
		"one finger": async rig => { for (let i = 0; i < 2; i++) { await finger(rig, 500, 600); await call(rig.page, "rest", 60); } },
		"two fingers that change no zoom": async rig => { for (let i = 0; i < 2; i++) { await fingers(rig, 330, 344, { drag: 600, steps: 4 }); await call(rig.page, "rest", 60); } },
		"the hand tool": async rig => { for (let i = 0; i < 2; i++) await call(rig.page, "drag", Array.from({ length: 21 }, (_, i) => [500 + 30 * i, 460])); },
	};
	for (const [name, go] of Object.entries(WAYS)) it(`${name}: to the page's left edge at 150 percent, and there it stays through a tap, a key and a narrower pane`, async () => note({ paneW: 1440 }, async rig => {
		await call(rig.page, "bar", 1.5);
		await go(rig);
		const there = await call<Read>(rig.page, "rest", 60);
		atLeftEdge(there, name);
		await finger(rig, 700, 0);
		atLeftEdge(await call<Read>(rig.page, "rest", 60), "after a tap");
		await call(rig.page, "caret");
		await rig.page.keyboard.press("a");
		atLeftEdge(await call<Read>(rig.page, "rest", 60), "after a key");
		atLeftEdge(await call<Read>(rig.page, "width", 1400), "in a pane 40 px narrower", 20);
	}), 120_000);

	const ZOOMS: Record<string, (rig: Rig) => Promise<unknown>> = {
		"two fingers": rig => fingers(rig, 200, 214, { steps: 20 }), "Ctrl and the wheel": rig => call(rig.page, "ctrlWheel", rig.x, rig.y, -5, 4),
	};
	for (const [name, zoom] of Object.entries(ZOOMS)) it(`a small zoom begun out there stays where it is made: ${name}`, async () => note({ paneW: 1440 }, async rig => {
		await call(rig.page, "bar", 1.5);
		const out = await call<Read>(rig.page, "wheel", -120, 25);
		await zoom(rig);
		const rest = await call<Read>(rig.page, "rest", 120);
		expect(rest.k / out.k, "premise: a small zoom, more than a drag's drift").toBeGreaterThan(1.055);
		expect(rest.k / out.k).toBeLessThan(1.35);
		expect(slip([rest], rig.x, out), "px of the note under the fingers").toBeLessThanOrEqual(2);
	}), 120_000);

	it("the ink in the left margin is on the page and shows, and a new stroke stops at the page's edge", async () => note({ paneW: 1440 }, async rig => {
		type Ink = { strokes: [number, number][]; drawn: [number, number] | null };
		const x = rig.start.text - 380;
		expect(await call(rig.page, "pen", [[x, 440], [x + 20, 445], [x + 40, 440]]), "premise: a stroke in the margin").toBe(1);
		const beside = async (r: Read) => { const { drawn } = await call<Ink>(rig.page, "ink"); return ((drawn![0] + drawn![1]) / 2 - r.text) / r.k; }, before = await beside(rig.start);
		const off = (await call<Ink>(rig.page, "ink")).strokes[0]![0] - x;
		await call(rig.page, "bar", 1.5);
		const out = await call<Read>(rig.page, "wheel", -120, 25), ink = await call<Ink>(rig.page, "ink"), edge = out.edge![0];
		atLeftEdge(out, "wheel to the left");
		expect(ink.drawn![0], "ink left of the page's edge").toBeGreaterThan(edge);
		expect(Math.abs(await beside(out) - before), "px of the note the painted ink moved against the text").toBeLessThanOrEqual(1);
		expect(await call(rig.page, "pen", Array.from({ length: 61 }, (_, i) => [edge + 70 - 2 * i, 600])), "a stroke begun on the page").toBe(1);
		const last = (await call<Ink>(rig.page, "ink")).strokes[1]![0] - off * out.k;
		expect(last - edge, "the new stroke's end, px right of the page's edge").toBeGreaterThanOrEqual(-0.5);
		expect(last - edge, "the new stroke's end, px right of the page's edge").toBeLessThanOrEqual(8);
	}), 120_000);

	it("a note left in its margin, its pane made narrower, opens again inside the page's limits and stays", async () => note({ paneW: 1440 }, async rig => {
		await call(rig.page, "bar", 1.5);
		atLeftEdge(await call<Read>(rig.page, "wheel", -120, 25), "wheel to the left");
		await call(rig.page, "width", 740);
		await rig.page.waitForTimeout(900);
		const again = await call<Read>(rig.page, "reopen", 740);
		expect(again.k, "premise: it opened at the zoom it was left at").toBeCloseTo(1.5, 6);
		expect(again.edge![0] - again.pane[0], "page's left edge, px from the pane's").toBeLessThanOrEqual(GAP + 1);
		expect(again.pane[1] - again.edge![1], "page's right edge, px from the pane's").toBeLessThanOrEqual(GAP + 1);
		await finger(rig, 700, 0);
		expect(Math.abs((await call<Read>(rig.page, "rest", 60)).text - again.text), "client px the text moved after a tap").toBeLessThanOrEqual(1);
	}), 120_000);

	for (const paneW of [1440, 740]) it(`a note left in its margin opens there again and stays, pane ${paneW}`, async () => note({ paneW, camera: { zoom: 1.5, left: -200, top: 700 } }, async rig => {
		expect(rig.start.k, "premise: the note opened at its remembered zoom").toBeCloseTo(1.5, 6);
		await finger(rig, 700, 0);
		const rest = await call<Read>(rig.page, "rest", 60);
		expect(Math.abs(rest.text - rig.start.text), "client px the text moved after a tap").toBeLessThanOrEqual(1);
		if (paneW === 740) atLeftEdge(rest, "opened again");
		else expect(rest.text - rest.pane[0], "client px of the text from the pane's left").toBeGreaterThan(450);
	}), 120_000);
});

describe("the pane of a zoomed-in note gets narrower or wider", () => {
	for (const k of [1.5, 2, 4]) it(`narrower with the page's left edge in it, ${k * 100} percent: the edge stands no further in than it rests, untouched, and the note opens there again`, async () => note({ paneW: 1440 }, async rig => {
		await call(rig.page, "bar", k);
		atLeftEdge(await call<Read>(rig.page, "wheel", -120, 60), "premise: wheel to the left");
		const now = await call<Read>(rig.page, "width", 1140);
		atLeftEdge(now, "in a pane 300 px narrower");
		expect(Math.abs((await call<Read>(rig.page, "rest", 60)).text - now.text), "client px the text moved after that").toBeLessThanOrEqual(0.5);
		await rig.page.waitForTimeout(900);
		expect(Math.abs((await call<Read>(rig.page, "reopen", 1140)).text - now.text), "client px of the text, opened again").toBeLessThanOrEqual(1);
	}), 120_000);

	for (const [from, to, x] of [[800, 1200, 1080], [1200, 800, 820]] as const) it(`from ${from} to ${to} px at 200 percent, ink ${x + 40} px right of the text's left: the page ends where that note's page ends in such a pane, the ink can be reached and written beside`, async () => note({ paneW: 1900, viewW: 1900 }, async rig => {
		type Ink = { strokes: [number, number][]; drawn: [number, number] | null };
		const at = rig.start.text + x;
		expect(await call(rig.page, "pen", [[at, 440], [at + 20, 445], [at + 40, 440]]), "premise: a stroke far out").toBe(1);
		await call(rig.page, "width", from);
		await call(rig.page, "bar", 2);
		await call(rig.page, "width", to);
		const now = await call<Read>(rig.page, "wheel", 120, 60), ink = (await call<Ink>(rig.page, "ink")).strokes[0]!;
		expect(ink[1], "the ink's right end, client px").toBeLessThanOrEqual(now.pane[1]);
		expect(ink[0], "the ink's left end, client px").toBeGreaterThanOrEqual(now.pane[0]);
		expect(await call(rig.page, "pen", [[ink[1] - 60, 620], [ink[1] - 40, 625], [ink[1] - 20, 620]]), "a stroke under it").toBe(1);
		await rig.page.waitForTimeout(900);
		const fresh = await call<Read>(rig.page, "reopen", to);
		expect(fresh.k, "premise: it opened at the zoom it was left at").toBeCloseTo(2, 6);
		expect([left, right].map(of => Math.abs(of(now) - of(fresh))).filter(off => off > 1), `px of the page beside the text, ${say(left(now))} and ${say(right(now))}, opened again ${say(left(fresh))} and ${say(right(fresh))}`).toEqual([]);
	}), 120_000);

	const between = (name: string, run: (rig: Rig, own: number) => Promise<Read>, far?: (rig: Rig) => Promise<number>) => it(`from 1440 to 1140 px in the middle of ${name}, 200 percent, the page's left edge in the pane: no jump, and the page glides to its rest once it is let go`, async () => note({ paneW: 1440, viewW: 1740 }, async rig => {
		const free = await call<Read>(rig.page, "bar", 2), own = far ? await far(rig) : (await call<Read>(rig.page, "width", 1140)).text - free.text;
		expect(Math.abs(own), "premise: a page far from its edges, its text goes with the pane").toBeGreaterThan(50);
		await call(rig.page, "width", 1440);
		await call(rig.page, "bar", 2);
		const out = await call<Read>(rig.page, "wheel", -120, 60), room = (r: Read) => r.edge![0] - r.pane[0];
		expect(Math.abs(room(out) - GAP), "premise: the page's edge stands at its rest").toBeLessThanOrEqual(1);
		const rest = await run(rig, own);
		expect(rest.pane[1] - rest.pane[0] - (out.pane[1] - out.pane[0]), "premise: the pane changed, 300 px less what its scrollbar changes with the zoom").toBeLessThan(-290);
		expect(room(rest), "at rest: the page's edge, px from the pane's").toBeLessThanOrEqual(GAP + 1);
	}), 120_000);
	const points = Array.from({ length: 21 }, (_, i) => [290 + Math.abs(10 - i), 460]);
	for (const [tool, name, went] of [["nib", "a pen stroke", 0], ["hand", "a drag of the hand tool", -10], ["pen only", "a Pen only drag beside the text", -3]] as const) between(name, async (rig, own) => {
		if (tool === "nib") await call(rig.page, "rest", 60);
		const { before, lift, rest } = await call<Record<"before" | "lift" | "rest", Read>>(rig.page, "widthUnderPen", points, 1140, tool);
		expect(Math.abs(lift.text - before.text - own - went), `client px as the pen lifts, the pane's own ${say(own)} and the pen's own ${went} taken off`).toBeLessThanOrEqual(1.5);
		expect(Math.abs(rest.text - lift.text), "premise: a way to go").toBeGreaterThan(100);
		return rest;
	});
	between("a finger's rest on the page", async (rig, own) => {
		const before = await call<Read>(rig.page, "read");
		let held = before;
		await finger(rig, 300, 0, async () => { held = await call<Read>(rig.page, "width", 1140); });
		expect(Math.abs(held.text - before.text - own), `client px under the finger, the pane's own ${say(own)} taken off`).toBeLessThanOrEqual(1.5);
		return call<Read>(rig.page, "rest");
	});
	const zoomed = async (rig: Rig) => {
		const { frames, live, rest } = await filmed(rig, () => fingers(rig, 320, 280, { halfway: () => call(rig.page, "widthNow", 1140) })), last = live.at(-1)!;
		return { last, glide: frames.slice(frames.lastIndexOf(last)).find(f => f.glide), rest };
	};
	between("a two-finger zoom", async (rig, own) => {
		const { last, glide, rest } = await zoomed(rig);
		expect(glide, "a frame of a glide after the lift").toBeDefined();
		expect(Math.abs(rest.text + glide!.from - last.text - own), `client px between the last frame under the fingers and the glide's start, the pane's own ${say(own)} taken off`).toBeLessThanOrEqual(1);
		return rest;
	}, async rig => {
		const { last, glide, rest } = await zoomed(rig);
		expect(glide, "premise: far from the page's edges, no glide").toBeUndefined();
		return rest.text - last.text;
	});
});

describe("a zoomed-in note whose line gets another length, or whose pane changes behind another tab", () => {
	type Ink = { strokes: [number, number][]; drawn: [number, number] | null };
	const readable = (on: boolean) => (rig: Rig) => rig.page.evaluate(on => { document.querySelector(".markdown-source-view")!.classList.toggle("is-readable-line-width", on); }, on);
	const tab = async (rig: Rig, front: boolean) => { await rig.page.evaluate(front => { document.querySelector<HTMLElement>(".view-content")!.style.display = front ? "" : "none"; }, front); await call(rig.page, "rest", 5); };
	const behind = (change: (rig: Rig) => Promise<unknown>) => async (rig: Rig) => { await tab(rig, false); await change(rig); await tab(rig, true); };
	const width = (w: number) => (rig: Rig) => call(rig.page, "widthNow", w);
	const CHANGES: [string, Case, "left" | "right", number, (rig: Rig) => Promise<unknown>][] = [
		["Readable line length switched off", { paneW: 1440 }, "left", 60, readable(false)],
		["Readable line length switched on", { paneW: 1440, plain: true }, "right", 800, readable(true)],
		["the pane 300 px narrower behind another tab", { paneW: 1440, viewW: 1740 }, "left", 60, behind(width(1140))],
		["the pane 300 px narrower behind another tab", { paneW: 1440, viewW: 1740 }, "right", 400, behind(width(1140))],
		["Readable line length switched off behind another tab", { paneW: 1440 }, "left", 60, behind(readable(false))],
	];
	for (const [name, c, edge, x, change] of CHANGES) it(`${name}, 200 percent, the page's ${edge} edge in the pane: the edge stands no further in than it rests, untouched, and the ink stands by its text`, async () => note(c, async rig => {
		const room = (r: Read) => (edge === "left" ? r.edge![0] - r.pane[0] : r.pane[1] - r.edge![1]);
		const top = await call<Read>(rig.page, "wheel", 0, 30, -120), at = top.text + x;
		expect(await call(rig.page, "pen", [[at, 110], [at + 20, 115], [at + 40, 110]]), "premise: a stroke").toBe(1);
		const beside = async (r: Read) => { const { drawn } = await call<Ink>(rig.page, "ink"); return ((drawn![0] + drawn![1]) / 2 - r.text) / r.k; }, before = await beside(top);
		await call(rig.page, "bar", 2);
		const out = await call<Read>(rig.page, "wheel", edge === "left" ? -120 : 120, 60, -120);
		expect(Math.abs(room(out) - GAP), "premise: the page's edge stands at its rest").toBeLessThanOrEqual(1);
		await call(rig.page, "record");
		await change(rig);
		const rest = await call<Read>(rig.page, "rest", 60), frames = await call<Read[]>(rig.page, "taken");
		expect(room(rest), "the page's edge, px from the pane's").toBeGreaterThanOrEqual(-1);
		expect(room(rest), "the page's edge, px from the pane's").toBeLessThanOrEqual(GAP + 1);
		expect(frames.filter(f => f.glide).length, "frames of a glide").toBe(0);
		expect(Math.abs(await beside(rest) - before), "px of the note the painted ink moved against the text").toBeLessThanOrEqual(1);
		await finger(rig, 700, 0);
		expect(Math.abs((await call<Read>(rig.page, "rest", 60)).text - rest.text), "client px the text moved after a tap").toBeLessThanOrEqual(1);
	}), 120_000);

	it("Readable line length switched off in the middle of a pen stroke, 200 percent, the page's left edge in the pane: the page is back at its rest after the lift, and the stroke is kept", async () => note({ paneW: 1440 }, async rig => {
		await call(rig.page, "bar", 2);
		atLeftEdge(await call<Read>(rig.page, "wheel", -120, 60), "premise: wheel to the left");
		const { rest } = await call<Record<"rest", Read>>(rig.page, "widthUnderPen", Array.from({ length: 21 }, (_, i) => [300 + 10 * i, 460]), null, "nib");
		atLeftEdge(rest, "after the lift");
		expect((await call<Ink>(rig.page, "ink")).strokes.length, "strokes").toBe(1);
	}), 120_000);

	const STAYS: [string, Case, [number, number], (rig: Rig) => Promise<unknown>][] = [
		["at 100 percent, after a zoom", { paneW: 1440 }, [38, 455], async rig => { await call(rig.page, "bar", 2); await call(rig.page, "bar", 1); }],
		["at 50 percent", { paneW: 1440 }, [376, 584.5], rig => call(rig.page, "bar", 0.5)],
		["at 200 percent, the text in the middle", { paneW: 1440 }, [70, 190], rig => call(rig.page, "bar", 2)],
		["at 200 percent with Infinite canvas on", { paneW: 1440, canvas: true }, [70, 190], rig => call(rig.page, "bar", 2)],
	];
	for (const [name, c, rests, go] of STAYS) it(`Readable line length switched off and on, ${name}: the text goes where it did, in one step, with no glide`, async () => note(c, async rig => {
		await go(rig);
		for (const [i, on] of [false, true].entries()) {
			await call(rig.page, "record");
			await readable(on)(rig);
			const rest = await call<Read>(rig.page, "rest", 60), frames = await call<Read[]>(rig.page, "taken");
			expect(frames.filter(f => f.glide).length, "frames of a glide").toBe(0);
			expect(new Set(frames.map(f => f.text)).size, "places the text stood in").toBeLessThanOrEqual(2);
			expect(Math.abs(rest.text - rests[i]!), "client px of the text from where it stood before").toBeLessThanOrEqual(0.5);
		}
	}), 120_000);
});

describe("what a two-finger zoom of the page leaves alone", () => {
	const CANVAS_RESTS: [number, [number, number]][] = [[1440, [-1000.28, 132.22]], [740, [-456.23, 311.64]]];
	for (const [paneW, rests] of CANVAS_RESTS) it(`a note with Infinite canvas on, pane ${paneW}: no page edge, and the text rests where it did`, async () => note({ paneW, canvas: true }, async rig => {
		await call(rig.page, "bar", 0.4);
		await filmed(rig, () => fingers(rig, NEAR, NEAR * 1.9 / 0.4, { back: true }));
		await call(rig.page, "bar", LOW);
		const inward = await filmed(rig, () => fingers(rig, NEAR, FAR)), outward = await filmed(rig, () => fingers(rig, FAR, NEAR));
		expect([...inward.frames, ...outward.frames].filter(f => f.edge).length, "frames with a page edge").toBe(0);
		expect([inward.rest, outward.rest].map((r, i) => Math.abs(r.text - rests[i]!)).filter(off => off > 0.5), "client px off").toEqual([]);
	}), 120_000);

	const VIEWS = { editor: "a second pane of the same note", reading: "the same note in reading view", pdf: "a PDF with ink" };
	for (const [kind, name] of Object.entries(VIEWS)) it(`${name} beside it: nothing in it moves in any frame, and its ink is drawn as before`, async () => note({ paneW: 1000 }, async rig => {
		type Stood = { boxes: string; ink: string[] };
		const x = rig.start.text - 100;
		expect(await call(rig.page, "pen", [[x, 440], [x + 20, 445], [x + 40, 440], [x + 160, 470]]), "premise: a stroke on the note").toBe(1);
		await call(rig.page, "beside", kind, 0, 290);
		const was = await call<Stood>(rig.page, "besideNow");
		expect(was.ink.some(c => +c.split(" ")[1]! > 0), "premise: it shows ink").toBe(true);
		await call(rig.page, "bar", LOW);
		for (const [from, to] of [[NEAR, FAR], [FAR, NEAR]] as const) {
			await filmed(rig, () => fingers(rig, from, to));
			expect((await call<string[]>(rig.page, "stood")).filter(b => b !== was.boxes).length, "places it stood in besides its own").toBe(0);
		}
		expect(await call<Stood>(rig.page, "besideNow")).toEqual(was);
	}), 120_000);
});

describe("the zoomed-in page dragged by the hand tool, or with Pen only on by a pen beside the text", () => {
	const MOVES: [number, number][] = [[0, 0], [-10, 0], [-22, 7], [-22, 16], [-14, 9], [-40, -8], [-30, -8]];
	const PLACES: [string, [number, number], number, [number, number]][] = [["the middle", [0, 0], 120, [0, 0]], ["the left edge", [-120, 0], 300, [1, 0]], ["the right edge", [120, 0], 900, [-1, 0]], ["the top", [0, -120], 120, [0, 1]]];
	async function drag(rig: Rig, [, [dx, dy], x]: (typeof PLACES)[number], penOnly: boolean, moves = MOVES, at = x): Promise<Read[]> {
		await call(rig.page, "bar", 1);
		await call(rig.page, "bar", 1.5);
		if (dx || dy) await call(rig.page, "wheel", dx, 60, dy);
		return call<Read[]>(rig.page, "drag", moves.map(([mx, my]) => [at + mx, 460 + my]), penOnly);
	}
	for (const penOnly of [false, true]) for (const place of PLACES) it(`${penOnly ? "Pen only" : "the hand tool"}, from ${place[0]}: the page goes by the pen's own step, and no further out than it stands`, async () => note({ paneW: 1440 }, async rig => {
		const stood = await drag(rig, place, penOnly), [outX, outY] = place[3], want = [0, 0];
		expect(stood[0]!.k, "premise: the zoom").toBeCloseTo(1.5, 6);
		for (let i = 1; i < MOVES.length; i++) {
			const [dx, dy] = [0, 1].map(a => MOVES[i]![a]! - MOVES[i - 1]![a]!) as [number, number], now = stood[i]!;
			if (dx * outX <= 0) want[0]! += dx;
			if (dy * outY <= 0) want[1]! += dy;
			expect(Math.abs(now.text - stood[0]!.text - want[0]!), `move ${i}: ${say(now.text - stood[0]!.text)} px sideways, the pen ${want[0]}`).toBeLessThanOrEqual(1);
			expect(Math.abs(now.top - stood[0]!.top - want[1]!), `move ${i}: ${say(now.top - stood[0]!.top)} px up or down, the pen ${want[1]}`).toBeLessThanOrEqual(1);
			if (!dx) expect(now.text, `move ${i} is up and down alone`).toBe(stood[i - 1]!.text);
		}
		if (!penOnly) expect(Math.abs(stood.at(-1)!.text - stood.at(-2)!.text), "client px it moves once the pen is up").toBeLessThanOrEqual(1);
	}), 120_000);

	for (const [name, side, moves] of [["left", 1, [0, -40, -80, 120, 220]], ["right", 2, [0, 40, 80, -120, -220]]] as const) it(`the room beside the page's ${name} edge goes away with the pen and does not come again`, async () => note({ paneW: 1440 }, async rig => {
		const stood = await drag(rig, PLACES[side]!, false, moves.map(x => [x, 0] as [number, number])), room = (r: Read) => (side === 1 ? r.edge![0] - r.pane[0] : r.pane[1] - r.edge![1]);
		expect(Math.abs(room(stood[0]!) - GAP), "premise: the page stands its resting gap from the edge").toBeLessThanOrEqual(1);
		expect(stood.slice(1, 3).map(r => Math.round(room(r))), "px, after 40 and after 80 px of the pen").toEqual([GAP - 40, GAP - 80]);
		for (const r of stood.slice(3)) expect(Math.abs(room(r)), "px, the pen gone back past where it began").toBeLessThanOrEqual(1);
	}), 120_000);

	it("the hand tool brings the page's right edge in, and there it stays through a tap", async () => note({ paneW: 1440 }, async rig => {
		await call(rig.page, "bar", 1.5);
		for (let i = 0; i < 2; i++) await call(rig.page, "drag", Array.from({ length: 21 }, (_, i) => [1100 - 40 * i, 460]));
		const there = await call<Read>(rig.page, "rest", 60);
		await finger(rig, 700, 0);
		for (const [r, what] of [[there, "at rest"], [await call<Read>(rig.page, "rest", 60), "after a tap"]] as const) {
			expect(r.pane[1] - r.edge![1], `${what}: page's right edge, px from the pane's`).toBeGreaterThanOrEqual(-1);
			expect(r.pane[1] - r.edge![1], `${what}: page's right edge, px from the pane's`).toBeLessThanOrEqual(GAP + 1);
		}
	}), 120_000);

	it("a drag that begins while the page glides home takes it from where it is, and each move is the pen's own", async () => note({ paneW: 1440 }, async rig => {
		await call(rig.page, "bar", LOW);
		await fingers(rig, NEAR, FAR, { steps: 25 });
		await rig.page.waitForTimeout(60);
		const stood = await call<Read[]>(rig.page, "drag", MOVES.map(([x, y]) => [rig.x + x, 460 + y]));
		expect(stood[0]!.text - stood[0]!.pane[0], "premise: the page was still out when the pen came down").toBeGreaterThan(400);
		const off = MOVES.slice(1).map(([x, y], i) => Math.max(Math.abs(stood[i + 1]!.text - stood[i]!.text - (x - MOVES[i]![0])), Math.abs(stood[i + 1]!.top - stood[i]!.top - (y - MOVES[i]![1]))));
		expect(Math.max(...off), `client px the page moved more or less than the pen, move for move: ${off.map(say).join(", ")}`).toBeLessThanOrEqual(1.5);
	}), 120_000);

	const BEFORE: [string, Case, [number, number][][]][] = [
		["a note without a readable line length", { paneW: 1440, plain: true }, [[[-303, 0], [-313.5, 0], [-333, -7.5], [-333, -7.5]], [[121, 0], [110.5, 0], [91, -7.5], [91, -7.5]], [[-721, 0], [-721, 0], [-710.5, -7.5], [-710.5, -7.5]], [[-303, 0], [-313.5, 0], [-333, -24], [-333, -24]]]],
		["a pane narrower than the readable line", { paneW: 500 }, [[[232, 0], [221.5, 0], [202, -7.5], [202, -7.5]], [[397.67, 0], [387.17, 0], [367.67, -7.5], [367.67, -7.5]], [[72.33, 0], [72.33, 0], [82.83, -7.5], [82.83, -7.5]], [[232, 0], [221.5, 0], [202, -24], [202, -24]]]],
		["a note with Infinite canvas on", { paneW: 1440, canvas: true }, [[[322.5, 0], [312, 0], [292.5, -7.5], [292.5, -7.5]], [[325.5, 0], [315, 0], [295.5, -7.5], [295.5, -7.5]], [[-10477.5, 0], [-10488, 0], [-10507.5, -7.5], [-10507.5, -7.5]], [[322.5, 0], [312, 0], [292.5, -24], [292.5, -24]]]],
	];
	for (const [name, c, rows] of BEFORE) it(`${name}: a drag of the hand tool moves the note as it did`, async () => note(c, async rig => {
		for (const [i, place] of PLACES.entries()) {
			const stood = await drag(rig, place, false, MOVES, rig.x), now = [0, 1, 6, 7].map(j => [stood[j]!.text, stood[j]!.top - stood[0]!.top]);
			expect(Math.max(...now.flatMap((r, j) => r.map((v, a) => Math.abs(v - rows[i]![j]![a]!)))), `client px off, from ${place[0]}: ${JSON.stringify(now)}`).toBeLessThanOrEqual(0.5);
		}
	}), 120_000);
});
