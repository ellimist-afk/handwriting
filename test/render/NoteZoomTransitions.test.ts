import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";

import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

let browser: Browser, bundle: string;

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./noteZoomTransitionsPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
	});
	bundle = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => { await browser?.close(); });

const PANE = { w: 945, h: 834 } as const;

function check(title: string) {
	it(title, async () => {
		const page: Page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
		const errors: string[] = [];
		page.on("pageerror", e => errors.push(e.message));
		try {
			await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
			await page.addScriptTag({ content: bundle });
			await page.evaluate(([pane, name]) => (window as any).transition(pane, name), [PANE, title.split(" ")[0]!] as const);
			expect(errors).toEqual([]);
		} finally { await page.close(); }
	}, 90_000);
}

check("Z1a-direct turning zoom off during a spread keeps the next stroke");
check("Z1a-touch turning zoom off with two fingers down keeps the next stroke");
check("Z1b turning zoom off during the return stays at 100%");
check("Z1c turning zoom off after the return stays at 100%");
check("Z1d moving the fingers after turning zoom off does nothing");
check("Z1e the same fingers cannot restart a pinch");
check("Z1f further wheel ticks leave the note at 100%");
check("Z1g a pending zoom button step cannot move the page again");
check("Z1h a stroke pauses the return and keeps its path");
check("Z1i a zoomed note waits for the pen to lift");
check("Z1j showing the hidden tab resets the note");
check("Z1k the next stroke works at 100% after both panes reset");
check("Z1l the regular zoom setting leaves Infinite canvas alone");
check("Z1m a saved zoom does not open with zoom off");
check("Z1n a new pinch, wheel and button work again at 100%");
check("G1 fingers held past the whole return cannot restart zoom");
check("G2 turning Infinite canvas off ends the wheel run");
check("G3 a global canvas change ends the spread");
check("G4 the page stays put under the pen during a paused return");
check("G5-lift turning zoom off commits only 100%");
check("G5-wheel turning zoom off during a wheel run commits only 100%");
check("G6-undo undo during an erase lets the page reset");
check("G6-finger a second finger ends finger ink and lets the page reset");
check("G6-cancel a cancelled selection drag lets the page reset");
check("G7 turning zoom back on before lift restores the page for the next stroke");
check("G8 only a new pair of fingers can zoom again");
check("G9 fingers below the threshold cannot claim a new pinch with zoom off");
check("G11 a delayed settle cannot move the page under the pen");
check("G38 reopening at 100% restores native scrolling without zoom layout");

check("Z2c G34 a tab hidden through both restore attempts opens at its saved zoom");
check("Z2d a tab that never restored leaves the other pane's camera alone");
check("Z2e switching during the return keeps the first camera at 800%");
check("Z2f closing during the return leaves no delayed writes");
check("G20 the second note shows only its own ink and camera throughout the first return");
check("G21-wheel a new note can start a wheel run immediately");
check("G21-bar a new note can take a zoom button immediately");
check("G21-pinch a pinch on the next note survives the old wheel timer");
check("G22 a rest timer cannot overwrite the next note's pending restore");
check("G25 zoom controls and paper belong to the new note immediately");
check("G26 a renamed note takes ink and pans before another edit");
check("G27 a rest save follows a rename");
check("G29 a waiting restore follows a rename");
check("G30 a pending scroll correction follows a rename");
check("G32 closing the pane retires the four input listeners");
check("G37-pinch touching the note before restore keeps a pinch in place");
check("G37-pan touching the note before restore keeps a pan in place");
check("G37-wheel touching the note before restore keeps a wheel run in place");
check("G14 a new zoom retires a pending return to the native layout");
check("G16 a delayed gap restore cannot cross a change of canvas");
check("G17 a failed zoom does not follow the pane to another note");
check("G24 an old return does not block the next note's sideways room");
check("G39b an interrupted return from the right ends at 100 percent with no room owed");
check("G44 native scroll before a height change keeps the new place");
check("G23-hold reopening after a held overshoot never goes past 800%");
check("G23-wheel reopening after a wheel overshoot never goes past 800%");
check("G23-close closing during a return keeps 800% on reopen");
check("G33 a return refused while hidden finishes when the tab reappears");
check("G12-held turning off Infinite canvas finishes the held pinch");
check("G12-over turning off Infinite canvas puts the spread at 800%");
check("G12-wheel turning off Infinite canvas finishes the wheel run");
check("G13-now the page takes ink right after leaving Infinite canvas");
check("G13-rest the note cannot stay in empty canvas after the switch");
check("G15 switching to Infinite canvas removes the edge gap before the next stroke");
check("G10 turning zoom on and off updates touch behavior on the open note");

check("Z3a a word in the margin is in every zoom frame");
check("Z3b a word on a new line is in every zoom frame");
check("Z3c a word inside the old picture is in every zoom frame");
check("Z3d a word on Infinite canvas is in every zoom frame");
check("Z3e an erased word never comes back during zoom");
check("G42 a stroke made while the return is paused stays visible");

check("B1 Undo during an erase lets the very next pen stroke write at 100%");

check("B5 leaving wide empty canvas at 75% puts the paper under the pen");
check("B6-finger the first pair after lifting a drawing finger zooms");
check("B6-native the first pair after a native final lift zooms");
check("B7 changing canvas during a paused return keeps ink under the pen");
check("B8 changing height keeps the latest bottom gap with zero fractional correction");

check("B2 a margin word after scrolling does not hide the other ink");
check("B3-page at 75% a margin word keeps old ink throughout zoom-out");
check("B3-canvas at 75% a canvas margin word keeps old ink throughout zoom-out");
check("B4-building the first zoom frame includes ink while a replacement is unfinished");
check("B4-erase a whole stroke erase keeps the remaining ink visible during zoom-out");

import { describe } from "vitest";
import { writeFileSync } from "node:fs";
declare const process: { env: { HW_ZOOM_EVIDENCE?: string } };
import { decodePng } from "./pngInk";

function magenta(png: Uint8Array) {
	const { width, height, channels, px } = decodePng(png);
	expect([width, height]).toEqual([2880, 1920]);
	const hits: number[] = [];
	for (let i = 0; i < px.length; i += channels) {
		if (px[i]! - px[i + 1]! > 200 && px[i + 2]! - px[i + 1]! > 200) hits.push(i / channels);
	}
	return hits;
}

async function observeZoom(name: string, paint = false) {
	const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.stack ?? e.message));
	const prefix = process.env.HW_ZOOM_EVIDENCE;
	let result: any, pixels: number[] = [];
	try {
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: bundle });
		result = await page.evaluate(([size, arm]) => (window as any).zoomExperiment(size, arm), [PANE, name] as const);
		if (paint) {
			const first = await page.screenshot();
			if (prefix) writeFileSync(prefix + "-" + name + "-first.png", first, { flag: "wx" });
			result.firstPixels = magenta(first).length;
			result.beforeCapture = await page.evaluate(() => (window as any).settledPaintState());
			const image = await page.screenshot();
			if (prefix) writeFileSync(prefix + "-" + name + ".png", image, { flag: "wx" });
			pixels = magenta(image);
			result.afterCapture = await page.evaluate(() => (window as any).paintState());
		}
		const events = await page.evaluate(() => (window as any).zoomEvents);
		if (name.startsWith("undo-pen") || name.includes("contact")) {
			const contact = events.filter((e: any) => e.detail?.id === 7593);
			const across: number = events.find((e: any) => e.event === "contact across")?.detail ?? 0;
			expect(contact.map((e: any) => [e.event, e.detail.x, e.detail.y])).toEqual([
				["pointerdown", 420 + across, 375], ["pointermove", 450 + across, 375], ["pointermove", 480 + across, 375],
				["pointermove", 510 + across, 375], ["pointerup", 510 + across, 375],
			]);
			const lift = events.find((e: any) => e.event === "eraser lifted");
			const wait = name.includes("delayed") ? 1 : name.endsWith("late") ? 12 : 0;
			expect(contact.every((e: any) => e.frame === lift.frame + wait)).toBe(true);
		}
		expect(errors).toEqual([]);
		return { ...result, pixels };
	} finally {
		try {
			const events = await page.evaluate(() => (window as any).zoomEvents);
			const trace = JSON.stringify({ name, errors, events, result, pixels: pixels.length });
			if (prefix) writeFileSync(prefix + "-" + name + ".json", trace, { flag: "wx" });
			else console.info(trace);
		} finally { await page.close(); }
	}
}

describe("R5 #1 B1 G6 the first pen stroke after Undo", () => {
	let now: any, late: any;
	beforeAll(async () => {
		late = await observeZoom("undo-pen-late");
		expect(late).toMatchObject({ built: true, claimed: true, busy: false, count: 1, steps: 1,
			first: [1, 0, 1], commits: [1], zoom: 1 });
		expect(late.atLift[0].length).toBeGreaterThan(1);
		expect(late.atLift).toEqual(late.settled);
		now = await observeZoom("undo-pen");
	});
	it("R5 #1 B1 G6 writes at 100% with the same points and one Undo step before the next frame", () => {
		expect(now).toEqual(late);
	});
});

describe("R5 #2 a plain wheel turn after Undo", () => {
	let now: any;
	beforeAll(async () => {
		expect(await observeZoom("undo-wheel-late")).toMatchObject({ zoom: 1, pending: false, consumed: false, commits: [1] });
		now = await observeZoom("undo-wheel");
	});
	it("R5 #2 resets to 100% before a wheel turn can move the old page", () => {
		expect(now).toMatchObject({ zoom: 1, pending: false, consumed: false, commits: [1] });
	});
});

for (const scale of ["large", "small", "contact-large", "contact-small"]) {
	describe("R5 #3 leaving empty canvas at " + (scale.endsWith("small") ? "75%" : "200%"), () => {
		let seen: any;
		beforeAll(async () => {
			if (scale.startsWith("contact")) {
				const delayed = await observeZoom("undo-canvas-delayed-" + scale);
				expect([delayed.zoom, delayed.onPage]).toEqual([delayed.k, true]);
			}
			seen = await observeZoom("undo-canvas-" + scale);
		});
		it(scale.startsWith("contact") ? "R5 #3 the immediate pen stroke reaches the page" : "R5 #3 shows paper on the first frame after Undo", () => {
			expect([seen.zoom, seen.onPage]).toEqual([seen.k, true]);
		});
	});
}

function checkPaint(sample: any, zoom: number) {
	expect(sample.pose).toEqual([zoom, 0, zoom === 2 ? 80 : 0]);
	expect(sample.paint).toMatchObject({ visible: true, inView: true });
	expect(sample.firstPixels).toBeGreaterThan(256);
	expect(sample.pixels.length).toBeGreaterThan(256);
	expect(sample.beforeCapture).toEqual(sample.afterCapture);
	expect(sample.afterCapture.pose).toEqual(sample.pose);
	expect(sample.afterCapture.paint).toMatchObject({ visible: true, inView: true });
	const [left, top, right, bottom] = sample.afterCapture.paint.bounds;
	const margin = 5 * zoom;
	expect(sample.pixels.every((i: number) => {
		const x = (i % 2880) / 2, y = Math.floor(i / 2880) / 2;
		return x >= left - margin && x <= right + margin && y >= top - margin && y <= bottom + margin;
	}), JSON.stringify(sample.afterCapture.paint)).toBe(true);
}

function completion(sample: any, changed: boolean) {
	expect(sample.pending).toBeNull();
	expect(sample.waiting).toBe(false);
	expect(sample.anchors).toEqual([sample.key]);
	expect(sample.fonts).toEqual([sample.key]);
	expect(sample.calls).toEqual(expect.arrayContaining(["adoptStoredFontRef", "applyColumnHold", "restoreNoteCamera",
		"updateHandwritingPageClass", "lineAnchorInkLoaded", ...(changed ? ["scheduleRepaint"] : [])]));
}

describe("R5 G29 the saved marks have a visible reference at both sizes", () => {
	it("R5 G29 shows the same stroke at 100% and 200%", async () => {
		const small = await observeZoom("visible100", true), large = await observeZoom("visible200", true);
		checkPaint(small, 1);
		checkPaint(large, 2);
		expect(small.memory).toEqual(large.memory);
	});
});

for (const [arm, title] of [
	["rename", "#6 G29 the note changes name before ink arrives"],
	["cached-rename", "#6 G29 a reopened note changes name while checking the saved ink"],
	["join", "#6 G29 a pane joins the first read before a rename"],
	["editor-gap", "#7 G29 ink arrives before the vault moves the note"],
	["vault-gap", "#7 G29 ink arrives before the editor sees the new name"],
] as const) {
	describe("R5 " + title, () => {
		let sample: any, normal: any;
		const changed = arm !== "cached-rename";
		beforeAll(async () => {
			normal = await observeZoom("control-" + arm, true);
			completion(normal, changed);
			checkPaint(normal, 2);
			sample = await observeZoom(arm, true);
			expect(sample.memory).toEqual(normal.memory);
			expect(sample.afterCapture.pose).toEqual(sample.pose);
			expect(sample.beforeCapture).toEqual(sample.afterCapture);
			expect(sample.paint).toMatchObject({ inView: true, visible: true });
		});
		it("R5 " + title + " and the saved view returns once", () => {
			expect(sample.pose).toEqual(normal.pose);
			if (arm.endsWith("-gap")) expect(sample.early).toEqual([]);
			completion(sample, changed);
			checkPaint(sample, 2);
			expect(sample.pixels).toEqual(normal.pixels);
		});
	});
}

for (const arm of ["switch", "reuse", "remount"]) {
	describe("R5 #8 G29 " + arm, () => {
		let sample: any;
		beforeAll(async () => { sample = await observeZoom(arm); });
		it("R5 #8 a late read leaves the new view alone after " + arm, () => {
			expect(sample.obsolete).toEqual([]);
		});
	});
}

for (const order of ["editor-together", "vault-together", "editor", "vault"]) {
	describe("R5 #9 measuring during rename", () => {
		let sample: any;
		beforeAll(async () => { sample = await observeZoom("measure-" + order); });
		it("R5 #9 restores the saved position once with the " + order.split("-")[0] + " first" + (order.endsWith("together") ? " in the same turn" : " and a measure in between"), () => {
			expect(sample).toMatchObject({ pose: [2, 0, 80], pending: null, restored: 1 });
		});
	});
}

for (const arm of ["untouched", "refused", "drag", "release", "pinch", "wheel"]) {
	describe("R5 #10 G37 late restore after " + arm, () => {
		let sample: any;
		beforeAll(async () => { sample = await observeZoom("navigate-" + arm); });
		const restore = arm === "untouched" || arm === "refused";
		it("R5 #10 G37 " + arm + (restore ? " still opens the saved view" : " keeps the note at the top at 100%"), () => {
			expect(sample.poses).toEqual(Array(11).fill(restore ? [2, 0, 80] : [1, 0, 0]));
			expect(sample.pending).toBeNull();
		});
	});
}
