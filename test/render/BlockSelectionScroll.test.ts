import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import type { BlockSelectionScrollApi, Edges, Read } from "./blockSelectionScrollPage";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const TOLERANCE = 1.5;
const SIDES = ["l", "r", "t", "b"] as const;

let script = "";
let browser: Browser;

beforeAll(async () => {
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./blockSelectionScrollPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./blockColumnWidthObsidian.ts", import.meta.url)) },
	});
	script = out.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => {
	await browser?.close();
});

const call = <K extends keyof BlockSelectionScrollApi>(page: Page, fn: K, ...args: Parameters<BlockSelectionScrollApi[K]>): Promise<Awaited<ReturnType<BlockSelectionScrollApi[K]>>> =>
	page.evaluate(([f, a]) => (window as unknown as { blockSelectionScroll: Record<string, (...x: unknown[]) => unknown> }).blockSelectionScroll[f as string]!(...(a as unknown[])), [fn, args] as const) as Promise<
		Awaited<ReturnType<BlockSelectionScrollApi[K]>>
	>;

function gaps(r: Read, what: string): Edges {
	expect(r.ink, `${what}: the ink is not painted`).not.toBeNull();
	expect(r.box, `${what}: no box is painted`).not.toBeNull();
	return { l: r.ink!.l - r.box!.l, r: r.box!.r - r.ink!.r, t: r.ink!.t - r.box!.t, b: r.box!.b - r.ink!.b };
}

function onItsInk(now: Read, was: Edges, what: string): void {
	const g = gaps(now, what);
	for (const s of SIDES) {
		expect.soft(Math.abs(g[s] - was[s]), `${what}: side ${s} of the box stands ${g[s].toFixed(1)} px outside the ink, ${was[s].toFixed(1)} px at the loop`).toBeLessThanOrEqual(TOLERANCE);
	}
}

async function note(o: Parameters<BlockSelectionScrollApi["open"]>[0], run: (page: Page, first: Read, round: Edges, cdp: CDPSession) => Promise<Read>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 860 }, deviceScaleFactor: 1, hasTouch: true });
	try {
		const page = await context.newPage();
		await page.setContent(`<!doctype html><body class="theme-light"></body>`);
		await page.addStyleTag({ content: `*, *::before, *::after { box-sizing: border-box; } body { margin: 0; }${REAL_OBSIDIAN_CSS}${css}` });
		await page.addScriptTag({ content: script });
		const first = await call(page, "open", o);
		expect([first.inBlock, first.onNote, first.chosen], "premise: one stroke, in the block, chosen").toEqual([1, 0, 1]);
		const round = gaps(first, "premise");
		for (const s of SIDES) expect(round[s], `premise: the box is round the ink, side ${s}`).toBeGreaterThan(0);
		const last = await run(page, first, round, await context.newCDPSession(page));
		expect([last.inBlock, last.onNote, last.chosen], "one stroke, in the block, still chosen, and none on the note").toEqual([1, 0, 1]);
		expect(last.errors, "page errors").toEqual([]);
	} finally {
		await context.close();
	}
}

async function wheel(page: Page, dy: number, dx = 0): Promise<Read> {
	await page.mouse.move(300, 60);
	await page.mouse.wheel(dx, dy);
	return call(page, "still");
}

async function finger(page: Page, cdp: CDPSession, a: { x: number; y: number }, b: { x: number; y: number }, moves = 15): Promise<Read> {
	const touch = (type: string, x: number, y: number): Promise<unknown> =>
		cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 0.5 }] } as never);
	expect(await call(page, "handFree"), "premise: no touch counts as the palm of a pen any more").toBe(true);
	await touch("touchStart", a.x, a.y);
	for (let i = 1; i <= moves; i++) {
		await call(page, "frame");
		await touch("touchMove", a.x + ((b.x - a.x) * i) / moves, a.y + ((b.y - a.y) * i) / moves);
	}
	await call(page, "still");
	await touch("touchEnd", b.x, b.y);
	return call(page, "still");
}

const middle = (e: Edges): { x: number; y: number } => ({ x: (e.l + e.r) / 2, y: (e.t + e.b) / 2 });

it("the box stays on its ink through a short and a long turn of the wheel, and back", async () => {
	await note({}, async (page, first, round) => {
		const near = await wheel(page, 60);
		expect(near.scroll, "premise: a short scroll").toBe(first.scroll + 60);
		onItsInk(near, round, "60 px down");
		const far = await wheel(page, 380);
		expect(far.scroll, "premise: a long scroll").toBe(first.scroll + 440);
		expect(far.layer, "premise: the ink layer was placed anew").not.toBe(first.layer);
		onItsInk(far, round, "440 px down");
		const back = await wheel(page, -440);
		expect(back.scroll, "premise: scrolled back").toBe(first.scroll);
		onItsInk(back, round, "back again");
		return back;
	});
}, 120_000);

it("after a finger scrolls the note, the box is on its ink, and a finger on it moves the ink", async () => {
	await note({}, async (page, first, round, cdp) => {
		const down = await finger(page, cdp, { x: 300, y: 420 }, { x: 300, y: 200 });
		expect(down.scroll, "premise: the finger scrolled the note").toBeGreaterThan(first.scroll + 100);
		onItsInk(down, round, "after the finger's scroll");
		const at = middle(down.ink!);
		const moved = await finger(page, cdp, at, { x: at.x + 60, y: at.y });
		expect(Math.abs(moved.ink!.l - down.ink!.l - 60), `the finger moved the ink ${(moved.ink!.l - down.ink!.l).toFixed(1)} px of its 60`).toBeLessThanOrEqual(6);
		expect(moved.scroll, "the finger on the ink scrolled the note").toBe(down.scroll);
		onItsInk(moved, round, "after the move");
		return moved;
	});
}, 120_000);

it("a finger on the empty place the box used to drift to scrolls the note and writes nothing", async () => {
	await note({}, async (page, first, _round, cdp) => {
		const down = await wheel(page, 60);
		expect(down.scroll, "premise: scrolled").toBe(first.scroll + 60);
		expect(down.layer, "premise: the ink layer went with the text, so a box that drifts is 60 px up").toBeCloseTo(first.layer, 1);
		const at = middle(down.ink!), empty = { x: at.x - 30, y: at.y - 60 };
		const after = await finger(page, cdp, empty, { x: empty.x, y: empty.y - 100 });
		expect(after.onNote, "the finger wrote on the note").toBe(0);
		expect(after.scroll, "the finger did not scroll the note").toBeGreaterThan(down.scroll + 40);
		return after;
	});
}, 120_000);

it.each([{ page: "at rest", dy: 0 }, { page: "scrolled", dy: 160 }])("a finger that goes outward fast from the edge of the box moves the ink, from its corner handle sizes it, and writes nothing: $page", async ({ dy }) => {
	await note({}, async (page, first, round, cdp) => {
		const from = dy === 0 ? first : await wheel(page, dy);
		const edge = { x: middle(from.ink!).x, y: from.ink!.b + 5 };
		const moved = await finger(page, cdp, edge, { x: edge.x, y: edge.y + 60 }, 2);
		expect([moved.inBlock, moved.onNote], "from the edge: strokes in the block, on the note").toEqual([1, 0]);
		expect(Math.abs(moved.ink!.t - from.ink!.t - 60), `from the edge the finger moved the ink ${(moved.ink!.t - from.ink!.t).toFixed(1)} px of its 60`).toBeLessThanOrEqual(TOLERANCE);
		expect(moved.scroll, "the finger scrolled the note").toBe(from.scroll);
		onItsInk(moved, round, "after the move");
		const corner = { x: moved.box!.r - 3, y: moved.box!.b - 3 };
		const sized = await finger(page, cdp, corner, { x: corner.x + 60, y: corner.y + 15 }, 2);
		expect([sized.inBlock, sized.onNote], "from the handle: strokes in the block, on the note").toEqual([1, 0]);
		expect(sized.ink!.r - moved.ink!.r, "from the corner handle the finger did not make the ink wider").toBeGreaterThan(40);
		expect(Math.abs(sized.box!.l - moved.box!.l), "the far side of the box moved").toBeLessThanOrEqual(TOLERANCE);
		return sized;
	});
}, 120_000);

it("in a zoomed note the box is on its ink, before and after a scroll", async () => {
	await note({}, async (page, first, round) => {
		const k = 1.5, zoomed = await call(page, "zoom", k);
		const near = gaps(zoomed, "zoomed");
		for (const s of SIDES) {
			expect(near[s], `zoomed: side ${s} of the box, ${round[s].toFixed(1)} px outside the ink at 100 percent`).toBeGreaterThanOrEqual(round[s] - TOLERANCE);
			expect(near[s], `zoomed: side ${s} of the box, ${round[s].toFixed(1)} px outside the ink at 100 percent`).toBeLessThanOrEqual(k * round[s] + TOLERANCE);
		}
		const down = await wheel(page, 90);
		expect(down.scroll, "premise: scrolled").not.toBe(zoomed.scroll);
		onItsInk(down, near, "zoomed and scrolled");
		return down;
	});
}, 120_000);

it.each([1.5, 2])("in a note at zoom %s that is scrolled down, up and to the side, a slow and a fast finger on the ink take it their whole way", async (k) => {
	await note({}, async (page, _first, _round, cdp) => {
		let now = await call(page, "zoom", k);
		for (const [dy, dx] of [[37, 0], [53, 0], [0, 40], [-41, -23]] as const) {
			now = await wheel(page, dy, dx);
			for (const [speed, moves, way] of [["slow", 15, 60], ["fast", 2, -60]] as const) {
				const at = middle(now.ink!), after = await finger(page, cdp, at, { x: at.x + way, y: at.y }, moves);
				const went = after.ink!.l - now.ink!.l;
				expect.soft(Math.abs(went - way), `after the wheel by ${dx}, ${dy} a ${speed} finger moved the ink ${went.toFixed(1)} px of its ${way}`).toBeLessThanOrEqual(TOLERANCE);
				expect.soft(after.scroll, "the finger scrolled the note").toBe(now.scroll);
				now = after;
			}
		}
		return now;
	});
}, 120_000);

it("on an Infinite canvas with a pan the box is on its ink, after a scroll and after another pan", async () => {
	await note({ infinite: true, pan: { x: 40, y: 0 } }, async (page, first, round) => {
		const near = await wheel(page, 60);
		expect(near.scroll, "premise: a short scroll").toBeGreaterThan(first.scroll + 40);
		onItsInk(near, round, "scrolled a little");
		const down = await wheel(page, 300);
		expect(down.scroll, "premise: scrolled").toBeGreaterThan(first.scroll + 200);
		onItsInk(down, round, "scrolled");
		const panned = await call(page, "pan", 70, 0);
		expect(panned.pan.x, "premise: the note is panned").toBe(70);
		onItsInk(panned, round, "panned");
		return panned;
	});
}, 120_000);

it("on an Infinite canvas at 150 percent the box is on its ink after a turn of the wheel down and to the side", async () => {
	await note({ infinite: true }, async (page) => {
		const zoomed = await call(page, "zoom", 1.5), near = gaps(zoomed, "zoomed");
		const down = await wheel(page, 60, 40);
		expect(down.ink!.t, "premise: scrolled down").toBeLessThan(zoomed.ink!.t - 40);
		expect(down.ink!.l, "premise: and to the side").toBeLessThan(zoomed.ink!.l - 20);
		onItsInk(down, near, "zoomed and scrolled");
		const far = await wheel(page, 110, 50);
		onItsInk(far, near, "and further");
		return far;
	});
}, 120_000);
