/**
 * A pen hovering and moving over a PDF leaves the page still and shows the reticle once per approach.
 *
 * The rig: pdfHoverLoopPage.ts (the real PdfInkController over a stand-in viewer, two pages smaller than the pane) and
 * real pen hover through Input.dispatchMouseEvent (pointerType pen, no buttons, no pressure): one move a frame for 120
 * frames, from the first page's centre to the pane beside it and back, three times, never leaving the pane, so one
 * approach. Arms: white pages, the app's dark pages ("Adapt to theme" under a dark theme), a file whose own pages are
 * dark. Device scale 2 with a fractional pane, under Obsidian's styled scrollbars (12 px, they take room) and under
 * hidden ones; device scale 1 with a whole pane as the control. One more arm zooms the viewer far out, so a page is a
 * small part of the pane: device scale 2, fractional pane, styled bars, on the three page kinds, the path on the first
 * page's lower quarter. Every cell checks that each path point lands inside the scroller and records what any other
 * point hits, with the floating strip's box. One far cell keeps the page-centre path, where a small page sits under the
 * top band, so a real pen crosses it: no show-count or in-scroller premise there, only the page and the sync held still.
 *
 * Per frame: scroll offsets, client size, scroll size, the first page's box, resumed rows, syncs, the scroller's
 * observer deliveries and reticle hides by caller. Everything is printed, and written when HW_HOVER_LOOP_EVIDENCE names
 * a folder.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import { stylesCss } from "./harness";
import type { Arm, FrameRead, OpenOptions } from "./pdfHoverLoopPage";
declare const process: { env: Record<string, string | undefined> };

/** Obsidian 1.13.7 app.css: the styled-scrollbars rules as shipped (as in ScrollbarWidthZoom.test.ts); colours stand-ins. */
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

type Pt = { x: number; y: number };
interface Cell {
	name: string;
	arm: Arm;
	dsf: 1 | 2;
	pane: { w: number; h: number };
	styledBars: boolean;
	zoom: number;
	/** Where the path runs on the first page: its centre, or its lower quarter. */
	path: "centre" | "lower";
}

/** The viewer's zoom: a 600 x 800 page shows 300 x 400, so two pages sit inside the pane. */
const ZOOM = 0.5;
/** Zoomed far out: a page shows 60 x 80, a small part of the pane. */
const FAR_ZOOM = 0.1;
const FRAC = { w: 1000.6, h: 860.6 };
const WHOLE = { w: 1000, h: 860 };
const ARMS: Arm[] = ["white", "app-dark", "file-dark"];
const CELLS: Cell[] = [
	...ARMS.map((arm) => ({ name: `${arm}, scale 2, fractional pane, styled bars`, arm, dsf: 2 as const, pane: FRAC, styledBars: true, zoom: ZOOM, path: "centre" as const })),
	...ARMS.map((arm) => ({ name: `${arm}, scale 2, fractional pane, hidden bars`, arm, dsf: 2 as const, pane: FRAC, styledBars: false, zoom: ZOOM, path: "centre" as const })),
	...ARMS.map((arm) => ({ name: `${arm}, scale 1, whole pane, styled bars`, arm, dsf: 1 as const, pane: WHOLE, styledBars: true, zoom: ZOOM, path: "centre" as const })),
	...ARMS.map((arm) => ({ name: `${arm}, scale 2, fractional pane, styled bars, zoomed far out, lower quarter`, arm, dsf: 2 as const, pane: FRAC, styledBars: true, zoom: FAR_ZOOM, path: "lower" as const })),
	{ name: "white, scale 2, fractional pane, styled bars, zoomed far out, page centre", arm: "white", dsf: 2, pane: FRAC, styledBars: true, zoom: FAR_ZOOM, path: "centre" },
];
const MOVES_EACH_WAY = 20;
const ROUND_TRIPS = 3;

let bundle = "";
const browsers = new Map<string, Browser>();
const records: unknown[] = [];
const dir = process.env.HW_HOVER_LOOP_EVIDENCE;

beforeAll(async () => {
	const result = await build({
		entryPoints: [fileURLToPath(new URL("./pdfHoverLoopPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		keepNames: true,
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	bundle = result.outputFiles[0]!.text;
}, 120_000);
afterAll(async () => {
	for (const b of browsers.values()) await b.close();
	if (dir) writeFileSync(`${dir}/SUMMARY.json`, JSON.stringify(records, null, 1));
});

/** One browser per scale and bar kind: the real scale flag, and Playwright's --hide-scrollbars dropped for styled bars. */
async function browserFor(c: Cell): Promise<Browser> {
	const key = `${c.dsf}:${c.styledBars}`;
	let b = browsers.get(key);
	if (!b) {
		b = await chromium.launch({
			headless: true,
			args: [`--force-device-scale-factor=${c.dsf}`, "--window-size=1440,912"],
			...(c.styledBars ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {}),
		});
		browsers.set(key, b);
	}
	return b;
}

const frame = (p: Page, n = 1): Promise<boolean> => p.evaluate((k) => window.pdfHoverLoop.frames(k), n);
const hover = (cdp: CDPSession, p: Pt): Promise<unknown> =>
	cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, button: "none", buttons: 0, pointerType: "pen", force: 0 } as never);

type Outside = { i: number; x: number; y: number; hit: string | null };
type Hits = { outside: Outside[]; strip: { x: number; y: number; w: number; h: number } | null };
/** Every path point not inside the scroller, with what it hits, and the floating strip's box. */
const hitsOf = (p: Page, pts: Pt[]): Promise<Hits> =>
	p.evaluate((list) => {
		const s = document.querySelector(".pdf-viewer-container");
		const strip = document.querySelector(".handwriting-mobile-tools")?.getBoundingClientRect();
		const outside: Outside[] = [];
		list.forEach((q, i) => {
			const el = document.elementFromPoint(q.x, q.y);
			if (el && s && s.contains(el)) return;
			outside.push({ i, x: q.x, y: q.y, hit: el ? `${el.tagName.toLowerCase()}.${(el.getAttribute("class") ?? "").trim().replace(/\s+/g, ".")}` : null });
		});
		return { outside, strip: strip ? { x: strip.x, y: strip.y, w: strip.width, h: strip.height } : null };
	}, pts);

/** Page centre to beside the page and back, ROUND_TRIPS times, with a small sway so every move is a real move. */
function hoverPath(a: Pt, b: Pt): Pt[] {
	const out: Pt[] = [];
	const at = (from: Pt, to: Pt, f: number): Pt => ({ x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f + 4 * Math.sin(out.length / 3) });
	for (let r = 0; r < ROUND_TRIPS; r++) {
		for (let i = 0; i < MOVES_EACH_WAY; i++) out.push(at(a, b, i / MOVES_EACH_WAY));
		for (let i = 0; i < MOVES_EACH_WAY; i++) out.push(at(b, a, i / MOVES_EACH_WAY));
	}
	return out;
}

function analyse(frames: FrameRead[]) {
	const base = frames[0]!;
	const last = frames[frames.length - 1]!;
	let boxMoved = 0;
	let boxMax = 0;
	let scrollMoved = 0;
	let clientFlips = 0;
	let scrollSizeFlips = 0;
	const clientSizes = new Set<string>();
	const scrollSizes = new Set<string>();
	frames.forEach((f, i) => {
		const d = Math.max(Math.abs(f.box.x - base.box.x), Math.abs(f.box.y - base.box.y));
		boxMax = Math.max(boxMax, d);
		if (d > 0.01) boxMoved++;
		if (f.scrollTop !== base.scrollTop || f.scrollLeft !== base.scrollLeft) scrollMoved++;
		clientSizes.add(`${f.clientW}x${f.clientH}`);
		scrollSizes.add(`${f.scrollW}x${f.scrollH}`);
		if (i === 0) return;
		const p = frames[i - 1]!;
		if (f.clientW !== p.clientW || f.clientH !== p.clientH) clientFlips++;
		if (f.scrollW !== p.scrollW || f.scrollH !== p.scrollH) scrollSizeFlips++;
	});
	return {
		frames: frames.length,
		boxMoved,
		boxMax: Math.round(boxMax * 1000) / 1000,
		scrollMoved,
		clientFlips,
		scrollSizeFlips,
		clientSizes: [...clientSizes],
		scrollSizes: [...scrollSizes],
		resumed: last.resumed,
		shows: last.shows,
		syncs: last.syncs,
		roScroller: last.roScroller,
		hides: last.hides,
	};
}

const slug = (s: string): string => s.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();

it.each(CELLS)("$name", async (c) => {
	const context = await (await browserFor(c)).newContext({ viewport: null });
	try {
		const page = await context.newPage();
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
		await page.setContent("<!doctype html><html><body style='margin:0'></body></html>");
		await page.addStyleTag({ content: stylesCss() + OBSIDIAN_SCROLLBAR_CSS });
		await page.addScriptTag({ content: bundle });
		const o: OpenOptions = { arm: c.arm, paneW: c.pane.w, paneH: c.pane.h, scale: c.zoom, styledBars: c.styledBars };
		const opened = await page.evaluate((x) => window.pdfHoverLoop.open(x), o);
		const dpr = await page.evaluate(() => devicePixelRatio);
		const cdp = await context.newCDPSession(page);
		const pts = await page.evaluate(() => window.pdfHoverLoop.points());
		// The lower quarter: the centre's x, a quarter of the page's height below its centre.
		const down = c.path === "lower" ? opened.box.h / 4 : 0;
		const ends = { onPage: { x: pts.onPage.x, y: pts.onPage.y + down }, beside: { x: pts.beside.x, y: pts.beside.y + down } };
		const path = hoverPath(ends.onPage, ends.beside);
		const hitsBefore = await hitsOf(page, path);
		await page.evaluate(() => window.pdfHoverLoop.start());
		await frame(page, 4);
		for (const p of path) {
			await hover(cdp, p);
			await frame(page, 1);
		}
		await frame(page, 6);
		const out = await page.evaluate(() => window.pdfHoverLoop.stop());
		const hitsAfter = await hitsOf(page, path);
		const a = analyse(out.frames);
		const rec = { cell: c.name, dpr, opened, points: pts, path: c.path, ends, hitsBefore, hitsAfter, ...a, sameRouter: out.sameRouter, otherStacks: out.otherStacks, errors };
		records.push(rec);
		console.log(`[hover-loop] ${c.name}: ${JSON.stringify({ boxMoved: a.boxMoved, boxMax: a.boxMax, scrollMoved: a.scrollMoved, clientFlips: a.clientFlips, scrollSizeFlips: a.scrollSizeFlips, clientSizes: a.clientSizes, scrollSizes: a.scrollSizes, resumed: a.resumed, shows: a.shows, syncs: a.syncs, roScroller: a.roScroller, hides: a.hides, outside: [hitsBefore.outside.length, hitsAfter.outside.length], strip: hitsAfter.strip })}`);
		if (dir) writeFileSync(`${dir}/${slug(c.name)}.json`, JSON.stringify({ ...rec, frames: out.frames }, null, 1));

		expect(errors, "no page errors").toEqual([]);
		expect(dpr, "premise: the device scale").toBe(c.dsf);
		expect(opened.wrapped && out.sameRouter, "premise: one router, bound before the hover and kept").toBe(true);
		// The far page-centre cell crosses the top band, as a real pen does: no in-scroller or show-count premise there.
		const crossesBand = c.zoom === FAR_ZOOM && c.path === "centre";
		if (!crossesBand) {
			expect(hitsBefore.outside.length + hitsAfter.outside.length, "premise: every path point lands inside the scroller").toBe(0);
			expect(a.shows, "premise: the moves reached the reticle").toBeGreaterThanOrEqual(100);
		}
		expect(opened.box.w < opened.clientW && opened.scrollH <= opened.clientH, "premise: the pages are smaller than the pane").toBe(true);
		expect(opened.box.w, "premise: the page shows at the cell's zoom").toBeCloseTo(600 * c.zoom, 2);
		expect(opened.pane.w % 1 !== 0, "premise: the pane is fractional exactly when the cell says").toBe(c.pane.w % 1 !== 0);

		expect.soft(a.boxMoved, "the first page's box never moves").toBe(0);
		expect.soft(a.scrollMoved, "the scroll never moves").toBe(0);
		expect.soft(a.clientFlips, "the scroller's client size never changes").toBe(0);
		expect.soft(a.scrollSizeFlips, "the scroller's scroll size never changes").toBe(0);
		if (crossesBand) {
			expect.soft(a.hides.observer, "the scroller's observer never hides the reticle").toBe(0);
			expect.soft(a.syncs, "one sync for the hover").toBe(1);
		} else expect.soft(a.resumed, "one resumed row for one approach").toBe(1);
	} finally {
		await context.close();
	}
});
