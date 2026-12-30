import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { decodePng } from "./pngInk";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

let browser: Browser, desktop: Browser, bundle: string;

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./regularNoteZoomPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
	});
	bundle = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
	desktop = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);

afterAll(async () => { await browser?.close(); await desktop?.close(); });

const PANE = { w: 945, h: 834 } as const;
const CX = PANE.w / 2, CY = PANE.h / 2;
type Read = { k: number; preview: boolean; busy: boolean; canvas: boolean; scrollLeft: number; scrollTop: number; allowance: number };
type Bar = { hidden: boolean; busy: boolean } | null;

const OBSIDIAN_SCROLLBAR_CSS = `
body { --scrollbar-width: 12px; --scrollbar-height: 12px; --scrollbar-border-width: 3px 3px 3px 2px; --scrollbar-radius: 12px;
  --scrollbar-bg: transparent; --scrollbar-thumb-bg: rgba(255,255,255,0.1); --scrollbar-active-thumb-bg: rgba(255,255,255,0.2); --scrollbar-native-width: auto; }
* { scrollbar-width: var(--scrollbar-native-width); }
body:not(.styled-scrollbars) { scrollbar-color: var(--scrollbar-thumb-bg) var(--scrollbar-bg); }
body.styled-scrollbars ::-webkit-scrollbar { background-color: var(--scrollbar-bg); width: var(--scrollbar-width); height: var(--scrollbar-height);
  -webkit-border-radius: var(--scrollbar-radius); background-color: transparent; }
body.styled-scrollbars ::-webkit-scrollbar-track { background-color: transparent; }
body.styled-scrollbars ::-webkit-scrollbar-thumb { background-color: var(--scrollbar-thumb-bg); -webkit-border-radius: var(--scrollbar-radius);
  background-clip: padding-box; border: 2px solid transparent; border-width: var(--scrollbar-border-width); min-height: 45px; }
body.styled-scrollbars ::-webkit-scrollbar-corner { background: transparent; }
`;
async function mounted(canvas: boolean, regularZoom: boolean, scrollbar?: "hidden" | "native" | "styled"): Promise<Page> {
	const page = await (scrollbar ? desktop : browser).newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addScriptTag({ content: bundle });
	if (scrollbar) {
		await page.addStyleTag({ content: OBSIDIAN_SCROLLBAR_CSS });
		if (scrollbar === "hidden") await page.addStyleTag({ content: ".cm-scroller { scrollbar-width: none }" });
		await page.evaluate(styled => (window as any).regularZoom.desktopBars(styled), scrollbar === "styled");
	}
	await page.evaluate(() => (window as any).canvasMode.install());
	await page.evaluate(([pane]) => (window as any).scrollColumnAnchor.runTearMount(1, 0, pane, true, { fx: 0.5, fy: 0.5 }), [{ w: PANE.w, h: PANE.h }] as const);
	await page.evaluate(g => (window as any).scrollColumnAnchor.setScrollExpansionEnabled(g), canvas);
	await page.evaluate(g => (window as any).regularZoom.setBarCanvas(g), canvas);
	await page.evaluate(on => (window as any).regularZoom.setEnabled(on), regularZoom);
	await page.evaluate(() => (window as any).canvasMode.settle(2));
	if (!canvas) await page.evaluate(() => (window as any).regularZoom.ownRoom());
	return page;
}

const call = (page: Page, method: string, ...args: unknown[]) => page.evaluate(([m, a]) => (window as any).canvasMode[m](...a), [method, args] as const);
const rz = (page: Page, method: string, ...args: unknown[]) => page.evaluate(([m, a]) => (window as any).regularZoom[m](...a), [method, args] as const);
const pinchTo = (page: Page, to: number) => call(page, "pinchTo", to, 20, CX, CY) as Promise<Read[]>;
const show = (rows: Read[]) => rows.map(r => `${r.k.toFixed(3)}${r.preview ? "p" : ""}`).join(" ");
const stickyLand = (to: number) => Math.abs(to - 1) < 0.08 ? 1 : to / (to > 1 ? 1.08 : 0.92);

it("Z1: regular zoom on, a pinch zooms a regular note and settles where the fingers ended, from the 8 percent mark, with the bar ready", async () => {
	const page = await mounted(false, true);
	try {
		const before = await call(page, "read") as Read;
		expect(before.canvas, "premise: the note reads canvas off").toBe(false);
		expect(before.busy, "a regular note with zoom on reads busy before any gesture").toBe(false);
		const rows = await pinchTo(page, 2);
		expect(rows.some(r => r.preview), `no preview frame opened: ${show(rows)}`).toBe(true);
		const final = await call(page, "settle", 4) as Read;
		expect(final.k, `did not settle at ${stickyLand(2).toFixed(3)}: ${show(rows)}`).toBeCloseTo(stickyLand(2), 2);
		expect(final.busy, "the bar reads busy after the pinch landed").toBe(false);
	} finally { await page.close(); }
}, 120_000);

it("Z1c: regular zoom on, two real contacts on a regular note are the plugin's pinch", async () => {
	const page = await mounted(false, true);
	try {
		const claim = await call(page, "twoFingerContacts", CX, CY) as { touches: number; guarded: number; watched: number; touchAction: string; pinchCalls: number };
		expect(claim.touches, `the second contact was not recorded: ${JSON.stringify(claim)}`).toBe(2);
		expect(claim.watched, `no pinch was watched: ${JSON.stringify(claim)}`).not.toBe(0);
	} finally { await page.close(); }
}, 120_000);

it("Z1o: switch off, a regular note is untouched by a pinch and the plugin claims nothing", async () => {
	const page = await mounted(false, false);
	try {
		const before = await call(page, "read") as Read;
		expect(before.busy, "with the switch off the zoom bar stands down").toBe(true);
		const rows = await pinchTo(page, 2);
		expect(rows.some(r => r.preview), `a preview frame was opened: ${show(rows)}`).toBe(false);
		const final = await call(page, "settle", 4) as Read;
		expect(final.k, `the scale moved: ${show(rows)}`).toBeCloseTo(1, 5);
		expect([final.scrollLeft, final.scrollTop], "the gesture wrote the scroller").toEqual([before.scrollLeft, before.scrollTop]);
		const claim = await call(page, "twoFingerContacts", CX, CY) as { touches: number; watched: number; pinchCalls: number };
		expect(claim.watched, `a pinch was watched: ${JSON.stringify(claim)}`).toBe(0);
		expect(claim.pinchCalls, `onPinch was called: ${JSON.stringify(claim)}`).toBe(0);
	} finally { await page.close(); }
}, 120_000);

it("Z2: regular zoom on, ctrl+wheel zooms a regular note and the host's text size nudge is stopped", async () => {
	const page = await mounted(false, true);
	try {
		const r = await rz(page, "wheel", 3, -100) as { prevented: number; after: Read };
		expect(r.prevented, "no wheel event was prevented, so Obsidian's text size would change too").toBeGreaterThan(0);
		expect(r.after.k, "ctrl+wheel did not zoom in").toBeGreaterThan(1.01);
	} finally { await page.close(); }
}, 120_000);

it("Z2o: switch off, ctrl+wheel on a regular note is the host's and nothing zooms", async () => {
	const page = await mounted(false, false);
	try {
		const r = await rz(page, "wheel", 3, -100) as { prevented: number; after: Read };
		expect(r.prevented, "a wheel event was prevented with the switch off").toBe(0);
		expect(r.after.k, "ctrl+wheel zoomed with the switch off").toBeCloseTo(1, 5);
	} finally { await page.close(); }
}, 120_000);

type Runs = { ks: number[]; page: boolean };
const runs = (page: Page, count: number, n: number, dy: number) => rz(page, "runs", count, n, dy) as Promise<Runs>;
const CLICK = Math.exp(0.2);

it("Z2s: at 100 percent one click of the mouse wheel zooms a regular note, and three slow clicks zoom it three times", async () => {
	for (const [dy, step] of [[-100, CLICK], [100, 1 / CLICK]] as const) {
		const page = await mounted(false, true);
		try {
			const one = await runs(page, 1, 1, dy);
			expect(one.ks[0], `one click of ${dy} px did nothing`).toBeCloseTo(step, 6);
			const { ks } = await runs(page, 2, 1, dy);
			expect(ks[1], `three slow clicks of ${dy} px: ${one.ks[0]}, ${ks.join(", ")}`).toBeCloseTo(step ** 3, 6);
		} finally { await page.close(); }
	}
}, 120_000);

it("Z2b: slow clicks of the mouse wheel and the same number back leave a regular note at exactly 100 percent, its zoomed page gone", async () => {
	for (const [n, dy] of [[3, -100], [1, 125], [5, 100], [6, 80]] as const) {
		const page = await mounted(false, true);
		try {
			const out = await runs(page, n, 1, dy);
			expect(out.page, `premise: a zoomed page after ${out.ks.join(", ")}`).toBe(true);
			const back = await runs(page, n, 1, -dy);
			expect(back.ks.at(-1), `${n} clicks of ${dy} px and back: ${back.ks.join(", ")}`).toBe(1);
			expect(back.page, "the note still looks zoomed").toBe(false);
		} finally { await page.close(); }
	}
}, 120_000);

it("Z2t: at 100 percent a trackpad pinch is held for its first 8 percent, then zooms from there", async () => {
	const page = await mounted(false, true);
	try {
		expect((await runs(page, 1, 3, -4)).ks[0], "a trackpad pinch of 6 percent left 100").toBe(1);
		expect((await runs(page, 1, 3, 4)).ks[0], "a trackpad pinch of 6 percent out left 100").toBe(1);
		expect((await runs(page, 1, 5, -4)).ks[0], "past the mark the zoom does not start from there").toBeCloseTo(Math.exp(0.1) / 1.08, 6);
	} finally { await page.close(); }
}, 120_000);

const rowCases: { choice: "auto" | "show" | "hide"; on: boolean; canvas: boolean; bar: boolean; zooms: boolean }[] = [
	{ choice: "auto", on: true, canvas: false, bar: true, zooms: true },
	{ choice: "show", on: true, canvas: false, bar: true, zooms: true },
	{ choice: "hide", on: true, canvas: false, bar: false, zooms: true },
	{ choice: "auto", on: false, canvas: false, bar: false, zooms: false },
	{ choice: "show", on: false, canvas: false, bar: false, zooms: false },
	{ choice: "hide", on: false, canvas: false, bar: false, zooms: false },
	{ choice: "auto", on: true, canvas: true, bar: true, zooms: true },
	{ choice: "show", on: true, canvas: true, bar: true, zooms: true },
	{ choice: "hide", on: true, canvas: true, bar: false, zooms: true },
	{ choice: "auto", on: false, canvas: true, bar: true, zooms: true },
	{ choice: "show", on: false, canvas: true, bar: true, zooms: true },
	{ choice: "hide", on: false, canvas: true, bar: false, zooms: true },
];
for (const { choice, on, canvas, bar, zooms } of rowCases) {
	it(`Z3: row ${choice}, switch ${on ? "on" : "off"}, ${canvas ? "Infinite canvas" : "regular"} note: bar ${bar ? "shows" : "hidden"}, ${zooms ? "zooms" : "does not zoom"}`, async () => {
		const page = await mounted(canvas, on);
		try {
			expect(await rz(page, "setRow", choice)).toBe(true);
			const b = await rz(page, "bar") as Bar;
			expect(b, "premise: the note has a zoom bar").not.toBeNull();
			expect(b!.hidden, "bar").toBe(!bar);
			if (bar) expect(b!.busy, "the shown bar is busy").toBe(false);
			const r = await rz(page, "wheel", 3, -100) as { prevented: number; after: Read };
			expect(r.after.k > 1.01, "ctrl+wheel zoom").toBe(zooms);
		} finally { await page.close(); }
	}, 120_000);
}

it("Z4: turning the switch off with a zoomed regular note brings it back to 100 percent in one step, bar down", async () => {
	const page = await mounted(false, true);
	try {
		await pinchTo(page, 2);
		const zoomed = await call(page, "settle", 4) as Read;
		expect(zoomed.k, "premise: zoomed").toBeCloseTo(stickyLand(2), 2);
		expect(await rz(page, "setEnabled", false)).toBe(true);
		const reads: Read[] = [];
		for (let i = 0; i < 6; i++) reads.push(await call(page, "settle", 1) as Read);
		const ks = reads.map(r => r.k);
		expect(ks[0], "the first frame after the switch was not at 100 percent").toBeCloseTo(1, 5);
		expect(ks.every(k => Math.abs(k - 1) < 1e-6), `it did not hold 100 percent: ${ks.join(", ")}`).toBe(true);
		expect(reads.at(-1)!.busy, "with the switch off the bar is still live").toBe(true);
	} finally { await page.close(); }
}, 120_000);

const palm = (page: Page, tail: boolean, penOnly: boolean) => rz(page, "palmAnswer", tail, penOnly) as Promise<boolean | null>;

it("Z5: regular zoom on, a regular note's pinch passes the palm guard: a touch joins no pinch within the pen's tail or with pen only on", async () => {
	const page = await mounted(false, true);
	try {
		expect(await palm(page, false, false), "pen away, pen only off: the touch may pinch").toBe(false);
		expect(await palm(page, true, false), "pen down or lifted under 350 ms ago: the touch joins no pinch").toBe(true);
		expect(await palm(page, false, true), "pen only on: the touch joins no pinch").toBe(true);
	} finally { await page.close(); }
}, 120_000);

it("Z5c: an Infinite canvas note's pinch is as it was: the palm ask answers no, pen near or pen only on", async () => {
	const page = await mounted(true, true);
	try {
		expect(await palm(page, true, false), "pen within its tail").toBe(false);
		expect(await palm(page, false, true), "pen only on").toBe(false);
	} finally { await page.close(); }
}, 120_000);

const at100 = (r: Read) => Math.abs(r.k - 1) < 1e-6;

it("Z6: regular zoom on, a regular note at 100 percent holds 100 while the fingers spread 7 percent", async () => {
	const page = await mounted(false, true);
	try {
		const rows = await pinchTo(page, 1.07);
		expect(rows.every(at100), `a frame left 100 percent: ${show(rows)}`).toBe(true);
		expect(((await call(page, "settle", 4)) as Read).k).toBeCloseTo(1, 6);
	} finally { await page.close(); }
}, 120_000);

it("Z6i: regular zoom on, a regular note at 100 percent holds 100 while the fingers close 7 percent", async () => {
	const page = await mounted(false, true);
	try {
		const rows = await pinchTo(page, 0.93);
		expect(rows.every(at100), `a frame left 100 percent: ${show(rows)}`).toBe(true);
		expect(((await call(page, "settle", 4)) as Read).k).toBeCloseTo(1, 6);
	} finally { await page.close(); }
}, 120_000);

it("Z6j: regular zoom on, past 8 percent a regular note zooms from 100 with no jump and lands where the fingers end", async () => {
	const page = await mounted(false, true);
	try {
		const rows = await call(page, "pinchTo", 1.5, 40, CX, CY) as Read[];
		expect(rows.slice(0, 6).every(at100), `a frame before the 8 percent mark left 100 percent: ${show(rows)}`).toBe(true);
		const first = rows.find(r => !at100(r));
		expect(first, `nothing zoomed: ${show(rows)}`).toBeDefined();
		expect(first!.k, `the first zoomed frame jumped: ${show(rows)}`).toBeLessThan(1.02);
		expect(((await call(page, "settle", 4)) as Read).k, show(rows)).toBeCloseTo(stickyLand(1.5), 2);
	} finally { await page.close(); }
}, 120_000);

it("Z6m: regular zoom on, the same pinch from 100 percent lands at the same scale in 40 moves and in 3, in and out", async () => {
	for (const to of [2, 0.4]) {
		const ks: number[] = [];
		for (const moves of [40, 3]) {
			const page = await mounted(false, true);
			try {
				await call(page, "pinchTo", to, moves, CX, CY);
				ks.push(((await call(page, "settle", 4)) as Read).k);
			} finally { await page.close(); }
		}
		for (const [i, k] of ks.entries()) expect(k, `a pinch to ${to} in ${[40, 3][i]} moves; in 40 and in 3: ${ks.join(", ")}`).toBeCloseTo(stickyLand(to), 4);
	}
}, 120_000);

it("Z6c: an Infinite canvas note at 100 percent zooms on a 7 percent spread, as it did", async () => {
	const page = await mounted(true, true);
	try {
		const rows = await pinchTo(page, 1.07);
		expect(((await call(page, "settle", 4)) as Read).k, show(rows)).toBeCloseTo(1.07, 2);
	} finally { await page.close(); }
}, 120_000);

it("Z6z: regular zoom on, a zoomed regular note zooms on a 5 percent spread: the hold is at 100 percent only", async () => {
	const page = await mounted(false, true);
	try {
		await pinchTo(page, 2);
		const k = ((await call(page, "settle", 4)) as Read).k;
		expect(k, "premise: zoomed").toBeCloseTo(stickyLand(2), 2);
		const rows = await pinchTo(page, k * 1.05);
		expect(((await call(page, "settle", 4)) as Read).k, show(rows)).toBeCloseTo(k * 1.05, 2);
	} finally { await page.close(); }
}, 120_000);

it("Z7: regular zoom on, turning Infinite canvas off on a note at 200 percent keeps it at 200 percent", async () => {
	const page = await mounted(true, true);
	try {
		await pinchTo(page, 2);
		const zoomed = await call(page, "settle", 4) as Read;
		expect(zoomed.k, "premise: zoomed").toBeCloseTo(2, 2);
		const off = await call(page, "setGlobal", false) as Read;
		expect(off.canvas, "premise: the canvas went off").toBe(false);
		const held = await call(page, "settle", 8) as Read;
		expect(held.k, "the canvas going off dropped the zoom").toBeCloseTo(2, 2);
		expect(held.busy, "the regular note's zoom stood down").toBe(false);
	} finally { await page.close(); }
}, 120_000);

it("Z7o: switch off, turning Infinite canvas off on a note at 200 percent lands it at 100 percent", async () => {
	const page = await mounted(true, false);
	try {
		await pinchTo(page, 2);
		expect(((await call(page, "settle", 4)) as Read).k, "premise: zoomed").toBeCloseTo(2, 2);
		await call(page, "setGlobal", false);
		const held = await call(page, "settle", 8) as Read;
		expect(held.k, "the canvas going off left the note zoomed with the switch off").toBeCloseTo(1, 2);
	} finally { await page.close(); }
}, 120_000);

type Room = { sw: number; cw: number; scrollLeft: number; textX: number | null; k: number };
const roomOf = (page: Page) => rz(page, "room") as Promise<Room>;
const roomFrames = (page: Page, n: number) => rz(page, "roomFrames", n) as Promise<Room[]>;

async function zoomThenBack(page: Page, back: () => Promise<unknown>): Promise<Room[]> {
	await rz(page, "ink", 0.45);
	await call(page, "settle", 4);
	const at100 = await roomOf(page);
	expect(at100.sw, `premise: a regular note at 100 percent has no sideways room (${at100.sw} vs ${at100.cw})`).toBeLessThanOrEqual(at100.cw);
	await pinchTo(page, 2.61);
	expect(((await call(page, "settle", 4)) as Read).k, "premise: zoomed").toBeCloseTo(stickyLand(2.61), 2);
	const wide = await roomOf(page);
	expect(wide.sw, "premise: zoomed, the pane scrolls sideways").toBeGreaterThan(wide.cw);
	await back();
	return roomFrames(page, 90);
}

function landsWithNoRoom(frames: Room[]) {
	const end = frames.at(-1)!;
	expect(end.k, "premise: back at 100 percent").toBeCloseTo(1, 5);
	expect(end.sw, `a regular note back at 100 percent kept ${end.sw - end.cw} px of sideways room`).toBeLessThanOrEqual(end.cw);
	const atOne = frames.filter(f => Math.abs(f.k - 1) < 1e-6);
	const xs = atOne.map(f => f.textX ?? NaN), ls = atOne.map(f => f.scrollLeft);
	expect(Math.max(...xs) - Math.min(...xs), `the text moved while the room came back: ${xs.join(", ")}`).toBeLessThan(0.5);
	expect(Math.max(...ls) - Math.min(...ls), `the scroll moved while the room came back: ${ls.join(", ")}`).toBeLessThan(0.5);
}

it("Z16b: regular zoom on, a regular note zoomed in and brought back by the bar's 100% gives its sideways room back", async () => {
	const page = await mounted(false, true);
	try {
		landsWithNoRoom(await zoomThenBack(page, () => rz(page, "reset")));
	} finally { await page.close(); }
}, 120_000);

it("Z16s: turning the switch off with a zoomed regular note gives its sideways room back at 100 percent", async () => {
	const page = await mounted(false, true);
	try {
		landsWithNoRoom(await zoomThenBack(page, () => rz(page, "setEnabled", false)));
	} finally { await page.close(); }
}, 120_000);

it("Z16z: regular zoom on, a regular note with ink that stays zoomed keeps its sideways room", async () => {
	const page = await mounted(false, true);
	try {
		await rz(page, "ink", 0.45);
		await call(page, "settle", 4);
		await pinchTo(page, 2.61);
		expect(((await call(page, "settle", 40)) as Read).k, "premise: zoomed").toBeCloseTo(stickyLand(2.61), 2);
		const wide = await roomOf(page);
		expect(wide.sw, "premise: zoomed, the pane scrolls sideways").toBeGreaterThan(wide.cw);
		const later = await roomFrames(page, 90);
		const sws = later.map(f => f.sw);
		expect(Math.min(...sws), `the zoomed note lost sideways room: ${wide.sw} then ${sws.join(", ")}`).toBe(wide.sw);
	} finally { await page.close(); }
}, 120_000);

it("Z16i: regular zoom on, ink past the pane's right edge keeps its room after a zoom and the bar's 100%", async () => {
	const page = await mounted(false, true);
	try {
		const right = await rz(page, "ink", 1.1) as number;
		await call(page, "settle", 4);
		const before = await roomOf(page);
		expect(before.sw, "premise: the ink past the pane's edge has room at 100 percent").toBeGreaterThanOrEqual(right);
		await pinchTo(page, 2.61);
		await call(page, "settle", 4);
		await rz(page, "reset");
		const end = (await roomFrames(page, 90)).at(-1)!;
		expect(end.k, "premise: back at 100 percent").toBeCloseTo(1, 5);
		expect(end.sw, `the ink at ${right} px lost its room: ${end.sw}`).toBeGreaterThanOrEqual(right);
	} finally { await page.close(); }
}, 120_000);

it("Z15r: regular zoom on, a regular note pinched to 200 percent and back to 100 percent gives the zoom's layout back", async () => {
	const page = await mounted(false, true);
	try {
		expect(await rz(page, "owns"), "premise: a regular note at 100 percent that never zoomed has no zoom layout").toBe(false);
		await pinchTo(page, 2);
		expect(((await call(page, "settle", 4)) as Read).k, "premise: zoomed").toBeCloseTo(stickyLand(2), 2);
		expect(await rz(page, "owns"), "premise: a zoomed regular note holds the zoom layout").toBe(true);
		await pinchTo(page, 1);
		const back = await call(page, "settle", 90) as Read;
		expect(back.k, "premise: back at 100 percent").toBeCloseTo(1, 5);
		expect(await rz(page, "owns"), "a regular note back at 100 percent kept the zoom's layout").toBe(false);
	} finally { await page.close(); }
}, 120_000);

type PageBox = { width: number; x: number; y: number; scale: number; pan: number[];
	box?: { x: number; y: number; width: number; height: number }; room?: { x: number; width: number }; hidden: string | null; events: string | null };
const pageBox = (p: Page) => rz(p, "pageBox") as Promise<PageBox>;
const regularPage = ".handwriting-regular-page";

it("Z5a: at 60% a white page starts at the top in the middle, darker outside and with no line at its edge", async () => {
	const p = await mounted(false, true);
	try {
		await rz(p, "scaleTo", .6);
		const { box, room, width, y, hidden, events } = await pageBox(p);
		expect(box).toBeDefined();
		expect(hidden).toBe("true");
		expect(events).toBe("none");
		expect(box!.x).toBeCloseTo(room!.x + (room!.width - box!.width) / 2, 1);
		expect(box!.y).toBeCloseTo(y, 1);
		expect(box!.width).toBeCloseTo(width, 1);
		expect(box!.height).toBeGreaterThanOrEqual(PANE.h * .6 - 1);
		const edge = Math.floor(box!.x + box!.width);
		const shot = decodePng(await p.screenshot({ clip: { x: edge - 10, y: 235, width: 24, height: 1 } }));
		const row = Array.from({ length: shot.width }, (_, i) =>
			Array.from(shot.px.slice(i * shot.channels, i * shot.channels + 3)).join(","));
		expect(row.slice(-8)).toEqual(Array(8).fill("230,230,234"));
		expect(row.slice(0, 8)).toContain("255,255,255");
		expect(row.filter(rgb => Number(rgb.split(",")[0]) < 230), row.join(" ")).toEqual([]);
	} finally { await p.close(); }
}, 120_000);

it("Z5a: the layer changes neither hit targets nor scroll ranges", async () => {
	const p = await mounted(false, true);
	try {
		await rz(p, "scaleTo", .6);
		const result = await rz(p, "layerCheck") as { on: number[]; off: number[]; same: boolean };
		expect(result).not.toBeNull();
		expect(result.same).toBe(true);
		expect(result.on).toEqual(result.off);
	} finally { await p.close(); }
}, 120_000);

it("Z5a: 100% and Infinite canvas never show the regular page", async () => {
	const p = await mounted(false, true);
	try {
		await rz(p, "scaleTo", .6);
		await rz(p, "scaleTo", 1);
		expect(await p.locator(regularPage).count()).toBe(0);
		await p.evaluate(() => (window as any).scrollColumnAnchor.setScrollExpansionEnabled(true));
		await rz(p, "scaleTo", .6);
		expect(await p.locator(regularPage).count()).toBe(0);
	} finally { await p.close(); }
}, 120_000);

type Draw = { claimed: boolean; built: boolean; count: number; points: number[]; busy: boolean };
const drawAcross = (p: Page, xs: number[], y: number, id: number) => rz(p, "drawAcross", xs, y, id) as Promise<Draw>;

it("Z5b: a pen down outside draws nothing through lift and the next inside stroke saves", async () => {
	const p = await mounted(false, true);
	try {
		await rz(p, "scaleTo", .6);
		const { x, box } = await pageBox(p);
		const right = box!.x + box!.width, across = Math.round(box!.x - x);
		const outside = await drawAcross(p, [right + 32, right + 12, right - 50, right - 100], 315, 871);
		const inside = await drawAcross(p, [420, 450, 480, 510].map(v => v + across), 375, 872);
		expect(inside, JSON.stringify({ outside, inside })).toMatchObject({ claimed: true, built: true, count: 1, busy: false });
		expect(outside).toMatchObject({ claimed: true, built: false, count: 0, busy: false });
	} finally { await p.close(); }
}, 120_000);

type Contact = { claimed: boolean; built: boolean; count: number; busy: boolean;
	points: number[][]; wet: number[][]; width: number };
const contact = (p: Page, coords: number[][], tool: string, id: number, batch = "single", end = "pointerup") =>
	rz(p, "contact", coords, tool === "mouse" ? "pen" : tool, tool === "mouse" ? "mouse" : "pen", batch, end, id) as Promise<Contact>;

it.each(["pen", "highlighter", "mouse"])("Z5b: %s stops at the last whole nib before exit in every delivery", async tool => {
	const p = await mounted(false, true);
	try {
		await rz(p, "scaleTo", .6);
		const { box, scale } = await pageBox(p);
		const right = box!.x + box!.width;
		let id = 873;
		for (const batch of ["single", "pointermove", "pointerrawupdate"]) {
			const y = 340 + 30 * (id - 873);
			const offsets = tool === "mouse" ? [-50, -40, -30, 4, -70] : [-150, -95, -50, -6, -1, 20, -195];
			const line = await contact(p, offsets.map(d => [right + d, y]), tool, id++, batch);
			expect(line, JSON.stringify({ batch, line })).toMatchObject({ claimed: true, built: true, count: 1, busy: false });
			const radius = line.width * (tool === "highlighter" ? 1 : 3.2) / 2;
			expect(line.width).toBeCloseTo((tool === "highlighter" ? 16 : 2.2) * scale, 3);
			const expected = tool === "mouse" ? [-50, -40, -35] : offsets.slice(0, 4);
			for (const trace of [line.wet, line.points]) {
				expect(trace, JSON.stringify({ batch, line, right })).toHaveLength(expected.length);
				trace.forEach(([x, at], i) => {
					expect(x).toBeCloseTo(right + expected[i]!, 3);
					expect(at).toBeCloseTo(y, 3);
					expect(x! + radius).toBeLessThanOrEqual(right);
				});
			}
		}
	} finally { await p.close(); }
}, 120_000);

it("Z5b: a highlighter cannot move the edge on save or refresh", async () => {
	const p = await mounted(false, true);
	try {
		await rz(p, "scaleTo", .6);
		const first = (await pageBox(p)).box!, middle = first.x + first.width / 2;
		expect(await contact(p, [[middle, 400], [middle, 420]], "highlighter", 883)).toMatchObject({ count: 1, busy: false });
		const before = (await pageBox(p)).box!;
		const x = before.x + before.width - 5;
		const line = await contact(p, [[x, 300], [x, 325], [x, 350]], "highlighter", 884);
		expect(line).toMatchObject({ count: 1, busy: false });
		expect((await pageBox(p)).box).toEqual(before);
		const bytes = await rz(p, "inkBytes");
		await rz(p, "scaleTo", 1);
		await rz(p, "scaleTo", .6);
		expect((await pageBox(p)).box).toEqual(before);
		expect(await rz(p, "inkBytes")).toBe(bytes);
	} finally { await p.close(); }
}, 120_000);

it("Z5b: taps and parallel highlighter strokes one pixel inside each edge leave no wash", async () => {
	const p = await mounted(false, true);
	try {
		await rz(p, "scaleTo", .6);
		const { box, x } = await pageBox(p), b = box!;
		const a = Math.round(b.x - x);
		let id = 890;
		for (const [side, coords] of [
			[[b.x + 1, 310], [b.x + 1, 355]], [[b.x + b.width - 1, 310], [b.x + b.width - 1, 355]],
			[[480 + a, b.y + 1], [535 + a, b.y + 1]], [[480 + a, 0], [535 + a, 0]],
		].entries()) {
			if (side === 3) await rz(p, "nearBottom", true);
			for (const end of ["pointerup", "pointercancel", "blur"]) {
				if (side === 3) {
					const now = (await pageBox(p)).box!;
					for (const pt of coords) pt[1] = now.y + now.height - 1;
				}
				const r = await contact(p, end === "pointerup" ? coords.slice(0, 1) : coords, "highlighter", id++, "single", end);
				expect(r, JSON.stringify({ b, coords, end, r })).toMatchObject({ claimed: true, built: false, count: 0, busy: false });
			}
		}
		expect(await contact(p, [[480 + a, 315], [515 + a, 320]], "highlighter", id)).toMatchObject({ count: 1, busy: false });
	} finally { await p.close(); }
}, 120_000);

it("Z13: print hides the page edge and switching back preserves ink", async () => {
	const p = await mounted(false, true);
	try {
		await rz(p, "ink", .3);
		const before = await rz(p, "inkBytes");
		await rz(p, "scaleTo", .6);
		const box = p.locator(regularPage);
		expect(await box.isVisible()).toBe(true);
		await p.emulateMedia({ media: "print" });
		expect(await box.evaluate(el => getComputedStyle(el).display)).toBe("none");
		await p.emulateMedia({ media: "screen" });
		expect(await box.isVisible()).toBe(true);
		await rz(p, "scaleTo", 1);
		expect(await rz(p, "inkBytes")).toBe(before);
	} finally { await p.close(); }
}, 120_000);

it("Z5a: a preview pan moves the edge with the text", async () => {
	const p = await mounted(false, true);
	try {
		await rz(p, "scaleTo", .6);
		const shifts = await rz(p, "panCheck") as { x: number; y: number }[];
		expect(shifts).not.toBeNull();
		for (const shift of shifts) {
			expect(shift.x).toBeCloseTo(-11.25, 2);
			expect(shift.y).toBeCloseTo(-4.5, 2);
		}
	} finally { await p.close(); }
}, 120_000);

const onBlock = (() => { let got: Promise<{ had: number | null; line: number | null; moved: number; block: number }> | null = null; return () => (got ??= (async () => {
	const p = await mounted(false, true);
	try { await rz(p, "ink", .92); return await rz(p, "takesLine"); } finally { await p.close(); }
})()); })();
it("Z5a, the scene of the known limit: an old stroke on the place of a block above line 3 takes line 3", async () => {
	const r = await onBlock();
	expect([r.had, r.line, r.block], "its line before and after, and how high the block is").toEqual([null, 3, 120]);
	expect([0, 120], "it stays, or goes down by the block as the known limit has it").toContain(Math.round(r.moved));
}, 120_000);
it.fails("Z5a, known limit: an old stroke on the place of a block above line 3 stays where it was written as it takes line 3", async () => {
	expect(Math.abs((await onBlock()).moved), "note px from where it was written").toBeLessThanOrEqual(1);
}, 120_000);

it("Z5a: a padded old stroke keeps its painted location under pan and scroll", async () => {
	const p = await mounted(false, true);
	try {
		const right = await rz(p, "ink", .92, 250) as number;
		expect(await rz(p, "takesLine")).toMatchObject({ line: 6 });
		const before = await rz(p, "inkBytes");
		await rz(p, "scaleTo", .6);
		let first: { x: number; text: number; edge: number } | undefined;
		for (const [pan, scroll] of [[0, 0], [-11.25, 12], [0, 0]] as const) {
			const mark = await rz(p, "landmark", pan, scroll) as { x: number; y: number; text: number;
				edge: number; width: number; origin: number; left: number; scale: number; zoom: number; scroll: number;
				check: { on: number[]; off: number[]; same: boolean } };
			const info = JSON.stringify(mark);
			expect(mark.width, info).toBeCloseTo((mark.origin - mark.left + (right + 1) * mark.zoom) * mark.scale, 1);
			expect(mark.scroll).toBeCloseTo(scroll, 0);
			expect(mark.check.on).toEqual(mark.check.off);
			expect(mark.check.same, info).toBe(true);
			first ??= mark;
			expect(mark.x - first.x).toBeCloseTo(mark.text - first.text, 1);
			expect(mark.edge - first.edge).toBeCloseTo(mark.text - first.text, 1);
			const shot = decodePng(await p.screenshot({ clip: { x: mark.x - 2, y: mark.y - 2, width: 6, height: 6 } }));
			const dark = Array.from({ length: shot.width * shot.height }, (_, i) => shot.px[i * shot.channels]!).filter(x => x < 130);
			expect(dark.length, info).toBeGreaterThan(0);
			expect(await rz(p, "inkBytes")).toBe(before);
		}
		await rz(p, "scaleTo", 1);
		expect(await rz(p, "inkBytes")).toBe(before);
	} finally { await p.close(); }
}, 120_000);

type GapRead = { k: number; x: number; y: number; inset: number; left: number; top: number; w: number; h: number;
	range: number[]; bounce: boolean; clock?: number; gaps?: number[] };
type Pull = { held: GapRead; lift: GapRead; rows: GapRead[]; rest: GapRead };
const gapRead = (p: Page) => rz(p, "gapRead") as Promise<GapRead>;
const expectedGap = (px: number, k: number) => Math.min(64, px / 12) * Math.min(1, Math.max(0, (k - 1) * 4));
const gapCase = (name: string, k: number, test: (p: Page) => Promise<void>) => it(name, async () => {
	const p = await mounted(false, true);
	try {
		if (k !== 1) { await rz(p, "scaleTo", k); await rz(p, "gapFlush"); }
		expect(await gapRead(p)).toMatchObject({ k, x: 0 });
		await test(p);
	} finally { await p.close(); }
}, 120_000);

for (const [name, k] of [["G1 full gap on all four edges at 200%", 2], ["G2 half gap on all four edges at 112.5%", 1.125]] as const) {
	gapCase(name, k, async p => {
		const nearPull = await rz(p, "gapPull", false) as Pull, farPull = await rz(p, "gapPull", true) as Pull;
		const near = nearPull.rest, far = farPull.rest;

		expect(near.k).toBe(k);
		expect(far.k).toBe(k);
		expect.soft(farPull.lift.gaps).toEqual(farPull.held.gaps);
		const gx = expectedGap(near.w, k), gy = expectedGap(near.h, k);
		expect.soft(near.x).toBeCloseTo(gx, 0);
		expect.soft(near.y).toBeCloseTo(gy, 0);
		expect.soft(near.gaps?.slice(0, 2)).toEqual([expect.closeTo(gx, 0), expect.closeTo(gy, 0)]);
		expect(far.gaps?.slice(2)).toEqual([expect.closeTo(gx, 0), expect.closeTo(gy, 0)]);
	});
}

gapCase("G3 returning to 100% restores the native range", 1, async p => {
	const before = await gapRead(p);
	await rz(p, "scaleTo", 2);
	await rz(p, "scaleTo", 1);
	await call(p, "settle", 72);
	const after = await gapRead(p);

	expect(after.k).toBe(1);
	expect(after.gaps).toBeUndefined();
	expect(after.range).toEqual(before.range);
	expect([after.x, after.y]).toEqual([before.x, before.y]);
});

gapCase("G4 fingers pull past the resting gap and bounce back", 2, async p => {
	const { held, lift, rows, rest } = await rz(p, "gapPull", false) as Pull;

	const gx = expectedGap(rest.w, 2);
	expect(held.x).toBeGreaterThan(gx);
	expect(lift.x).toBe(held.x);
	expect(new Set([lift, ...rows].filter(r => r.bounce).map(r => r.clock)).size).toBe(1);
	expect(rows.some(r => r.bounce && r.x > gx && r.x < held.x)).toBe(true);
	expect(rest.bounce).toBe(false);
	expect(rest.x).toBeCloseTo(gx, 0);
});

gapCase("G5 a wheel stops at the edge of the gap", 2, async p => {
	const before = await gapRead(p);
	await p.mouse.move(before.left + before.w / 2, before.top + before.h / 2);
	await p.mouse.wheel(-500, -500);
	await call(p, "settle", 8);
	const after = await gapRead(p);

	expect(after.bounce).toBe(false);
	expect(after.x).toBeCloseTo(expectedGap(before.w, 2), 0);
	expect(after.y).toBeCloseTo(expectedGap(before.h, 2), 0);
});

gapCase("G6 a pen down inside a seeded gap makes no ink through lift", 2, async p => {
	await rz(p, "gapSeed");
	const start = await gapRead(p);
	expect(start.x).toBe(expectedGap(start.w, 2));
	const x = start.left + start.x;
	const outside = await drawAcross(p, [x - 24, x - 8, x + 80, x + 120], start.top + 315, 891);
	const inside = await drawAcross(p, [x + 150, x + 190, x + 220], start.top + 375, 892);

	expect(inside).toMatchObject({ claimed: true, built: true, count: 1, busy: false });
	expect(outside).toMatchObject({ claimed: true, built: false, count: 0, busy: false });
});

for (const start of ["flush", "seed", "pull", "far"] as const) {
	for (const route of ["leave", "switch"] as const) {
		if (start === "far" && route === "leave") continue;
		gapCase("G7 preserve the camera at " + start + " " + route, 2, async p => {
			const errors: string[] = [];
			p.on("pageerror", e => errors.push(e.message));

			const r = await rz(p, "departure", start, route);

			const a = "scroll-anchor-tear.md", b = "zoom-probe-second.md";
			const switched = route === "switch", path = switched ? b : a;
			const before = r.before, after = r.after;
			const offset = start === "far" ? 2 : 0;
			const target = start === "flush" ? [0, 0] : [expectedGap(before.w, 2), expectedGap(before.h, 2)];
			const gaps = (m: GapRead) => m.gaps?.slice(offset, offset + 2);
			expect(errors).toEqual([]);
			expect(before).toMatchObject({ file: a, last: a, page: a, canvas: false, k: 2, bounce: false });
			expect(!!before.preview).toBe(false);
			expect(gaps(before)).toEqual(target.map(g => expect.closeTo(g, 0)));
			expect(r.rest.zoom).toBe(2);
			expect(r.prior["handwriting:note-cameras"]).toBeTruthy();
			if (start === "seed" || start === "flush") {
				expect(before.native).toEqual([0, 0]);
				expect([r.rest.left, r.rest.top]).toEqual([target[0]! + before.inset, target[1]!].map(g => g ? -g / before.scale : 0));
			}
			expect(r.departure).toMatchObject({ file: path, last: path, destination: true, other: null, k: switched ? 1 : 2 });
			expect(r.sameEditor).toBe(switched);
			expect(after).toMatchObject({ file: a, last: a, page: a, canvas: false, k: 2, bounce: false });
			expect.soft(r.departure.old, "departing camera must match the valid rest camera").toEqual(r.rest);
			expect.soft(r.reread, "camera after store reset").toEqual(r.rest);
			expect.soft(gaps(after), "visible edges on reopening").toEqual(target.map(g => expect.closeTo(g, 0)));
			expect.soft(gaps(after), "visible page position on reopening").toEqual(gaps(before));
			const change = start === "far" ? (after.pageHeight - before.pageHeight) * before.scale : 0;
			expect.soft([after.x, after.y]).toEqual([before.x, before.y - change]);
			if (start === "far") {
				const saved = JSON.parse(r.prior["handwriting:note-cameras"]).cameras[a];
				expect(Object.keys(saved).sort()).toEqual(["at", "left", "top", "zoom"]);
				expect(saved).toMatchObject({ zoom: 2, left: -(before.x + before.inset) / 2, top: -before.y / 2 });
				expect.soft(before.end.text).toContain("line 399 ");
				expect.soft(before.end.top).toBeGreaterThanOrEqual(before.top);
				expect.soft(before.end.top).toBeLessThan(before.top + before.h - expectedGap(before.h, 2));
				expect.soft(after.end).toEqual(before.end);
			}
		});
	}
}

gapCase("G8 pinch from the gap at 400% to 100% uses one continuous ease", 4, async p => {
	const { held, lift, rows } = await rz(p, "returnHome");
	expect(held.k).toBe(1);
	expect(lift.k).toBe(1);
	expect(lift.text).toEqual(held.text);
	expect(lift.bounce).toBe(true);
	expect(rows.some((r: GapRead) => r.bounce)).toBe(true);
	for (const row of rows) {
		const t = Math.min(1, Math.max(0, (row.time - lift.clock) / 500));
		expect(row.clock).toBe(t < 1 ? lift.clock : undefined);
		expect(row.actual).toBe(row.expected);
		expect(row.k).toBe(1);
	}
	const after = rows.at(-1);
	expect([after.x, after.y, after.range[0]]).toEqual([0, 0, 0]);
	expect(after.gaps).toBeUndefined();
});

type Out = { k: number; rest: number; live: number; after: number[]; room: number; pushed: number };
const OUT: [number, number, number, boolean][] = [[64, 472, 0, false], [64, 472, 0, true], [64, 800, 0, false], [-100, 800, 0, false], [64, 472, 200, false], [64, 800, 300, false]];
for (const [edge, middle, drag, wide] of OUT) {
	it(`G8r: from 400 to exactly 100 percent, page's left edge ${edge} px in, fingers at ${middle}, dragged ${drag}${wide ? ", a wide thing in the note" : ""}: nothing is left to scroll sideways`, async () => {
		const p = await mounted(false, true);
		try {
			await rz(p, "scaleTo", 4);
			const out = await rz(p, "outTo100", edge, middle, drag, wide) as Out;
			expect([out.k, out.rest], "premise: the fingers ended at exactly 100 percent").toEqual([1, 1]);
			expect(out.room, "px the note is wider than its pane").toBe(0);
			expect(out.pushed, "the text's left after a push sideways").toBe(out.after.at(-1));
		} finally { await p.close(); }
	}, 120_000);
}
for (const [edge, middle] of [[64, 472], ["right", 800]] as const) {
	it(`G8j: a zoom to exactly 100 percent begun at the page's ${edge === "right" ? "right" : "left"} edge glides home from where the fingers left it, without a jump`, async () => {
		const p = await mounted(false, true);
		try {
			await rz(p, "scaleTo", 4);
			const { k, live, after } = await rz(p, "outTo100", edge, middle, 0, false) as Out, rest = after.at(-1)!, way = after.map(x => Math.abs(x - rest));
			expect(k, "premise: the fingers ended at exactly 100 percent").toBe(1);
			expect(Math.abs(live - rest), "premise: the page stood out").toBeGreaterThan(20);
			expect(Math.abs(after[0]! - live), "client px at the lift").toBeLessThanOrEqual(1);
			expect(way.filter((d, i) => i > 0 && d > way[i - 1]! + 0.05).length, `frames that went away from the rest: ${way.map(Math.round).join(" ")}`).toBe(0);
			expect(Math.max(...way.slice(-50)), "client px in the last 50 frames").toBeLessThanOrEqual(0.05);
		} finally { await p.close(); }
	}, 120_000);
}

gapCase("G9 a stranded pan past the gap returns to the gap", 2, async p => {
	await rz(p, "gapSeed");
	const result = await rz(p, "stranded", 37);
	expect(result.resumed).toBe(true);
	expect([result.start.x, result.start.y]).toEqual([101, 101]);
	expect([result.lift.x, result.lift.y]).toEqual([101, 101]);
	expect([result.rest.x, result.rest.y]).toEqual([64, 64]);
});

gapCase("Native scrolling spends a standing gap and stops at the bottom of the page", 2, async p => {
	const { mid, inset, foot, bottom, change, measured } = await rz(p, "nativeGap");
	expect.soft(mid).toEqual({ x: 0, y: 0, screen: [-80 - inset, -80] });
	expect(foot, "the native scroll ends with the page").toBeCloseTo(0, 0);
	expect(bottom).toBe(64);
	expect([change, measured]).toEqual([-24, 64]);
});

gapCase("One finger crosses from the left gap to the far edge and bounces back", 2, async p => {
	await rz(p, "gapSeed");
	const { edge, held, lift, rest } = await rz(p, "assistAcross");
	expect.soft(edge.usableGap).toBeCloseTo(0, 0);
	expect.soft(held.usableGap).toBeCloseTo(64 + 96, 0);
	expect.soft(lift.bounce).toBe(true);
	expect.soft(lift.gaps).toEqual(held.gaps);
	expect(rest.usableGap).toBeCloseTo(64, 0);
});

gapCase("One finger lifting inside the gap syncs the camera immediately", 2, async p => {
	const { lift, synced } = await rz(p, "assistInside");
	expect([lift.x, lift.y, lift.bounce]).toEqual([28, 32, false]);
	expect(synced).toBeGreaterThan(0);
});

for (const gap of [false, true]) {
	gapCase("Short note scroll size at 200% with gap " + gap, 1, async p => {
		const { lines, layer, size } = await rz(p, "shortNote", gap);
		expect([size.x, size.y]).toEqual(gap ? [64, 64] : [0, 0]);
		expect(lines).toBe(1);
		expect(layer).not.toBeNull();
		expect(layer.on).toEqual(layer.off);
	});
}

gapCase("G9 an interrupted pan inside the gap stays there", 2, async p => {
	await rz(p, "gapSeed");
	const result = await rz(p, "stranded") as { start: GapRead; resumed: boolean; rest: GapRead };

	expect(result.start.x).toBe(expectedGap(result.start.w, 2));
	expect(result.resumed).toBe(false);
	expect([result.rest.x, result.rest.y]).toEqual([result.start.x, result.start.y]);
});

for (const k of [1.05, 2]) {
	for (const mode of ["hidden", "native", "styled"] as const) {
		it("Right gap at the client edge with " + mode + " " + k, async () => {
			const p = await mounted(false, true, mode);
			try {
				await rz(p, "scaleTo", k);
				const { rest } = await rz(p, "gapPull", true) as Pull;
				const end = await rz(p, "clientEdge");
				const expected = expectedGap(rest.w, k);
				expect(end.canvas).toBe(false);
				expect(end.k).toBe(k);
				expect(end.preview || end.bounce).toBe(false);
				expect(end.anchored, "unsupported if client probe did not anchor to the scroller").toBe(true);
				expect(end.paneRight).toBeLessThanOrEqual(end.viewport);
				expect(end.scrollHeight).toBeGreaterThan(end.clientHeight);
				if (mode === "hidden") {
					expect(end.offsetWidth - end.clientWidth).toBe(0);
				} else {
					expect(end.offsetWidth - end.clientWidth, "unsupported if no scrollbar took space").toBeGreaterThan(0);
					expect(end.measuredBar, "unsupported if no painted width").toBeGreaterThan(0);
				}

				expect(end.usableGap, "right gap up to the actual client edge").toBeCloseTo(expected, 0);
			} finally { await p.close(); }
		}, 120_000);
	}
}
