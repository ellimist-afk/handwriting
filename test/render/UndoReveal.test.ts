// Undo and Redo: a change still partly on screen leaves the page still (Insert space: moves it less than its rows' height); a change off screen comes to the middle of the pane in one step.
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import css from "../../styles.css?raw";
declare module "node:fs" { export function writeFileSync(path: string, data: string): void; }
declare const process: { env: Record<string, string | undefined> };

let browser: Browser, script: string;
const evidence: unknown[] = [];
beforeAll(async () => {
	const root = fileURLToPath(new URL("../../", import.meta.url));
	script = (await build({ entryPoints: [root + "test/render/undoRevealPage.ts"], bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: root + "test/render/iphoneObsidianStub.ts" } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
});
afterAll(async () => { await browser?.close(); if (process.env.HW_UNDO_REVEAL_EVIDENCE) writeFileSync(process.env.HW_UNDO_REVEAL_EVIDENCE, JSON.stringify(evidence, null, 2)); });

type Box = { left: number; top: number; right: number; bottom: number };
type Read = { scroll: { left: number; top: number; maxLeft: number; maxTop: number }; unit: number; zoom: number; pane: Box; box: Box; mid: { x: number; y: number }; paneMid: { x: number; y: number }; onScreen: boolean; wholly: boolean; doc: string; strokes: string; history: number; snapshots: number; caret: { anchor: number; head: number } };
type After = Read & { frames: { left: number; top: number }[] };
const call = <T>(page: Page, fn: string, ...args: unknown[]): Promise<T> => page.evaluate(({ fn, args }) => (window as any).undoReveal[fn](...args), { fn, args });
// A pen tap as the browser gets it from a pen: trusted pointer events with pointerType "pen", then the click.
async function penTap(page: Page, x: number, y: number) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, pointerType: "pen" });
	await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1, force: 0.5, pointerType: "pen" });
	await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1, pointerType: "pen" });
	await cdp.detach();
}

// One axis of the middle rule: the box's middle on the pane's middle, within the tolerance, or the page at the end of its room on that side.
function centred(mid: number, paneMid: number, at: number, max: number, tol: number): boolean {
	if (Math.abs(mid - paneMid) <= tol) return true;
	return (mid < paneMid && at <= 0.5) || (mid > paneMid && at >= max - 0.5);
}
// One step: every frame reads the place before the step or the place the page settles at, and never the first after the second.
function oneStep(pre: Read, done: After): boolean {
	const same = (a: { left: number; top: number }, b: { left: number; top: number }) => Math.abs(a.left - b.left) < 0.5 && Math.abs(a.top - b.top) < 0.5;
	let landed = false;
	for (const f of done.frames) {
		if (same(f, done.scroll)) landed = true;
		else if (!landed && same(f, pre.scroll)) continue;
		else return false;
	}
	return true;
}
// A scroller that stops only on whole scroll px cannot land nearer than half of one: the tolerance is half the grain in screen px, at least 1 px.
function check(label: string, kind: "ink" | "letter" | "space", where: "far" | "near", pre: Read, done: After, want: { doc: string; strokes: string }, grain: number) {
	const tol = Math.max(1, done.unit * grain / 2 + 0.01);
	const miss = (mid: number, paneMid: number) => `wanted ${paneMid.toFixed(1)}, got ${mid.toFixed(1)}, off ${(mid - paneMid).toFixed(1)} px = ${((mid - paneMid) / done.unit).toFixed(2)} scroll px, unit ${done.unit}, tolerance ${tol.toFixed(2)}`;
	expect.soft(done.zoom, `${label}: zoom`).toBe(pre.zoom);
	expect.soft(done.doc, `${label}: text`).toBe(want.doc);
	expect.soft(done.strokes, `${label}: ink byte for byte`).toBe(want.strokes);
	expect.soft(oneStep(pre, done), `${label}: one step, nothing after`).toBe(true);
	if (where === "near") {
		expect.soft(done.scroll.left - pre.scroll.left, `${label}: page across`).toBe(0);
		if (kind === "space") {
			// Insert space: the page moves down no more than the rows' height, and the rows end in the pane or less than their height outside it.
			const rows = done.box.bottom - done.box.top, moved = Math.abs(done.scroll.top - pre.scroll.top) * done.unit;
			const out = Math.max(0, done.pane.top - done.box.bottom, done.box.top - done.pane.bottom);
			expect.soft(moved <= rows + tol, `${label}: page down ${moved.toFixed(1)} px, rows ${rows.toFixed(1)} px, tolerance ${tol.toFixed(2)}`).toBe(true);
			expect.soft(out < rows, `${label}: rows ${done.box.top.toFixed(1)}..${done.box.bottom.toFixed(1)}, pane ${done.pane.top.toFixed(1)}..${done.pane.bottom.toFixed(1)}, ${out.toFixed(1)} px outside`).toBe(true);
		} else expect.soft(done.scroll.top - pre.scroll.top, `${label}: page down`).toBe(0);
	} else {
		// Far: an axis the box already spans from pane edge to pane edge holds; on any other axis the box's middle goes to the pane's middle.
		if (pre.box.left <= pre.pane.left && pre.box.right >= pre.pane.right) expect.soft(done.scroll.left - pre.scroll.left, `${label}: page across (box spans the pane across)`).toBe(0);
		else expect.soft(centred(done.mid.x, done.paneMid.x, done.scroll.left, done.scroll.maxLeft, tol), `${label}: middle across, ${miss(done.mid.x, done.paneMid.x)}`).toBe(true);
		if (pre.box.top <= pre.pane.top && pre.box.bottom >= pre.pane.bottom) expect.soft(done.scroll.top - pre.scroll.top, `${label}: page down (box spans the pane down)`).toBe(0);
		else expect.soft(centred(done.mid.y, done.paneMid.y, done.scroll.top, done.scroll.maxTop, tol), `${label}: middle down, ${miss(done.mid.y, done.paneMid.y)}`).toBe(true);
	}
}

// The last two configs run off screen by key only: the whole pane scaled from outside the note (ink and Insert space),
// and a note inked at a smaller font size than it opens at (ink only: Insert space places its rows from the text).
const configs = [{ canvas: true, zoom: 1, outer: 1, font: 1 }, { canvas: true, zoom: 8, outer: 1, font: 1 }, { canvas: false, zoom: 1, outer: 1, font: 1 }, { canvas: true, zoom: 1, outer: 1.25, font: 1 }, { canvas: true, zoom: 1, outer: 1, font: 1.25 }];
const kinds = ["ink", "letter", "space"] as const;
const names = { ink: "an ink stroke", letter: "a typed letter", space: "Insert space" };
for (const { canvas, zoom, outer, font } of configs) for (const kind of kinds) for (const where of ["far", "near"] as const) for (const input of ["key", "button"] as const) {
	if ((outer !== 1 || font !== 1) && (kind === "letter" || where === "near" || input === "button" || (font !== 1 && kind === "space"))) continue;
	it(`${names[kind]} ${where === "far" ? "off screen" : "half on screen"}, canvas ${canvas ? "on" : "off"}, zoom ${zoom}${outer !== 1 ? `, pane scaled ${outer} from outside` : ""}${font !== 1 ? `, font ${font}x the size the note was inked at` : ""}: undo and redo by ${input}`, async () => {
		const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
		const row: Record<string, unknown> = { kind, where, input, canvas, zoom, outer, font };
		evidence.push(row);
		try {
			await page.setContent("<!doctype html><body style='margin:0'></body>"); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: script });
			const setup = await call<{ zoom: number; canvas: boolean; button: boolean; anchor: { x: number; y: number } | null; outer: { unit: number }; font: { fontZoom: number } }>(page, "setup", kind, canvas, zoom, outer, font);
			row.setup = setup;
			expect(setup.zoom).toBe(zoom); expect(setup.canvas).toBe(canvas); expect(setup.anchor, "work spot drawn on screen").not.toBeNull();
			expect(setup.outer.unit, "screen px per scroll px: outside scale times zoom").toBeCloseTo(outer * zoom, 2);
			expect(setup.font.fontZoom, "font size over the size the note was inked at").toBeCloseTo(font, 2);
			if (input === "button") expect(setup.button).toBe(true);
			// Zoomed: a fractional place written to the scroller and read back sets the grain; zoom 1 keeps the 1 px floor.
			let grain = 0;
			if (zoom !== 1) { const g = await call<{ read: number; whole: boolean; grain: number; unit: number }>(page, "scrollGrain"); row.grain = g; grain = g.grain; }
			let made: any = await call(page, "change");
			if (kind === "letter") { await page.keyboard.type("Q"); made = await call(page, "letterBox"); }
			row.change = made;
			if (kind === "ink") { expect(made.drawn).toBe(1); expect(made.penMidInBox).toBe(true); } else { expect(made.inserted.length).toBeGreaterThan(0); expect(made.box).not.toBeNull(); }
			const before = await call<{ doc: string; strokes: string }>(page, "before"), changed = await call<{ doc: string; strokes: string }>(page, "afterChange");
			for (const [step, want] of [["Undo", before], ["Redo", changed]] as const) {
				if (input === "button") { const tail = await call<{ over: boolean; frames: number; waitedMs: number }>(page, "guardTailOver"); row[`tail${step}`] = tail; expect(tail.over, "pen guard tail over before the press").toBe(true); }
				const pre = await call<Read>(page, "place", where);
				row[`pre${step}`] = pre;
				expect(pre.onScreen).toBe(where === "near"); if (where === "near") expect(pre.wholly).toBe(false);
				if (input === "key") { expect(await call(page, "focusEditor")).toBe(true); await page.keyboard.press(step === "Undo" ? "Control+z" : "Control+y"); }
				else {
					const b = await call<{ x: number; y: number; hit: boolean; disabled: boolean; sameStrip: boolean } | null>(page, "buttonAt", step); row[`button${step}`] = b; expect(b).not.toBeNull(); expect(b!.hit).toBe(true); expect(b!.disabled).toBe(false); expect(b!.sameStrip, "strip as setup built it").toBe(true);
					const id = step === "Undo" ? "editor:undo" : "editor:redo", seen = await call<number>(page, "execSeen", id);
					await penTap(page, b!.x, b!.y);
					expect(await call<number>(page, "execSeen", id), "the pen tap reached the strip's button").toBe(seen + 1);
				}
				const done = await call<After>(page, "after");
				row[`after${step}`] = done;
				check(step, kind, where, pre, done, want, grain);
			}
		} finally { await page.close(); }
	});
}

// One thing places the page per ink step: off screen, the step's own move and no snapshot; half on screen, one snapshot put back. The caret stays.
it("an ink stroke, canvas on, zoom 1: undo off screen takes no snapshot, redo half on screen takes one, the caret stays both times", async () => {
	const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
	const row: Record<string, unknown> = { cell: "snapshots and caret" };
	evidence.push(row);
	try {
		await page.setContent("<!doctype html><body style='margin:0'></body>"); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: script });
		const setup = await call<{ anchor: { x: number; y: number } | null }>(page, "setup", "ink", true, 1);
		row.setup = setup; expect(setup.anchor, "work spot drawn on screen").not.toBeNull();
		const made: any = await call(page, "change");
		row.change = made; expect(made.drawn).toBe(1);
		const before = await call<{ doc: string; strokes: string }>(page, "before"), changed = await call<{ doc: string; strokes: string }>(page, "afterChange");
		for (const [step, where, want, snaps] of [["Undo", "far", before, 0], ["Redo", "near", changed, 1]] as const) {
			const pre = await call<Read>(page, "place", where);
			row[`pre${step}`] = pre; expect(pre.onScreen).toBe(where === "near");
			expect(await call(page, "focusEditor")).toBe(true);
			await page.keyboard.press(step === "Undo" ? "Control+z" : "Control+y");
			const done = await call<After>(page, "after");
			row[`after${step}`] = done;
			expect.soft(done.strokes, `${step}: ink byte for byte`).toBe(want.strokes);
			expect.soft(done.snapshots - pre.snapshots, `${step}: snapshots taken`).toBe(snaps);
			expect.soft(done.caret, `${step}: caret`).toEqual(pre.caret);
		}
	} finally { await page.close(); }
});
