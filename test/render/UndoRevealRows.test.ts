// Undo and Redo of a change off screen: its middle comes to the pane's middle in one step and nothing moves after, among rows of two heights the editor has not drawn, and for a lone Enter.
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
	script = (await build({ entryPoints: [root + "test/render/undoRevealRowsPage.ts"], bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: root + "test/render/iphoneObsidianStub.ts" } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
});
afterAll(async () => { await browser?.close(); if (process.env.HW_UNDO_ROWS_EVIDENCE) writeFileSync(process.env.HW_UNDO_ROWS_EVIDENCE, JSON.stringify(evidence, null, 2)); });

type Box = { left: number; top: number; right: number; bottom: number };
type Read = { scroll: { left: number; top: number; maxLeft: number; maxTop: number }; unit: number; zoom: number; pane: Box; box: Box; drawn: boolean | null; mid: { x: number; y: number }; paneMid: { x: number; y: number }; onScreen: boolean; doc: string; strokes: string };
type After = Read & { frames: { left: number; top: number }[]; rowsAbove: { anchorLine: number; count: number } };
const call = <T>(page: Page, fn: string, ...args: unknown[]): Promise<T> => page.evaluate(({ fn, args }) => (window as any).undoRows[fn](...args), { fn, args });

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
// The scroller stops on whole scroll px, so the tolerance is half of one in screen px, at least 1 px. An axis the box spans
// from pane edge to pane edge holds.
function check(label: string, pre: Read, done: After, want: { doc: string; strokes: string }) {
	const tol = Math.max(1, done.unit / 2 + 0.01);
	const miss = (mid: number, paneMid: number) => `wanted ${paneMid.toFixed(1)}, got ${mid.toFixed(1)}, off ${(mid - paneMid).toFixed(1)} px, page at ${done.scroll.top.toFixed(1)} (was ${pre.scroll.top.toFixed(1)}), tolerance ${tol}`;
	expect.soft(done.zoom, `${label}: zoom`).toBe(pre.zoom);
	expect.soft(done.doc, `${label}: text`).toBe(want.doc);
	expect.soft(done.strokes, `${label}: ink byte for byte`).toBe(want.strokes);
	expect.soft(oneStep(pre, done), `${label}: one step, nothing after`).toBe(true);
	if (pre.box.left <= pre.pane.left && pre.box.right >= pre.pane.right) expect.soft(done.scroll.left - pre.scroll.left, `${label}: page across (box spans the pane across)`).toBe(0);
	else expect.soft(centred(done.mid.x, done.paneMid.x, done.scroll.left, done.scroll.maxLeft, tol), `${label}: middle across, ${miss(done.mid.x, done.paneMid.x)}`).toBe(true);
	if (pre.box.top <= pre.pane.top && pre.box.bottom >= pre.pane.bottom) expect.soft(done.scroll.top - pre.scroll.top, `${label}: page down (box spans the pane down)`).toBe(0);
	else expect.soft(centred(done.mid.y, done.paneMid.y, done.scroll.top, done.scroll.maxTop, tol), `${label}: middle down, ${miss(done.mid.y, done.paneMid.y)}`).toBe(true);
}

// Pane heights: 480 px, and 1040 px, where the pane's top half is more than the rows the editor draws over a place it is sent to.
const PANES = [480, 1040] as const;
async function open(paneHeight: number): Promise<Page> {
	const page = await browser.newPage({ viewport: { width: 1000, height: paneHeight + 160 } });
	await page.setContent("<!doctype html><body style='margin:0'></body>"); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: script });
	return page;
}

// Every third row is drawn 60 px high and the editor guesses 24 px for a row it has not drawn. The change is high in the note and
// the page is far below it. Before each step the page goes far down and the note zooms in and back out, so the editor guesses
// again every row it does not draw. Each step must draw rows above the page's earlier place.
for (const paneHeight of PANES) for (const kind of ["ink", "letter"] as const) {
	it(`${kind === "ink" ? "an ink stroke" : "a typed letter"} off screen above rows of two heights the editor has not drawn, pane ${paneHeight} px, canvas on, zoom 1: undo and redo after a zoom in and out far below, by key`, async () => {
		const page = await open(paneHeight);
		const row: Record<string, unknown> = { kind, rows: "two heights", paneHeight };
		evidence.push(row);
		try {
			const setup = await call<{ zoom: number; canvas: boolean; anchor: { x: number; y: number } | null; oracle: { lineHeight: number } | null; tallDrawn: number | null; pane: Box }>(page, "setup", kind, true, paneHeight);
			row.setup = setup;
			expect(setup.pane.bottom - setup.pane.top, "pane height, px").toBeCloseTo(paneHeight, 0);
			expect(setup.zoom).toBe(1); expect(setup.canvas).toBe(true); expect(setup.anchor, "work spot drawn on screen").not.toBeNull();
			expect(setup.tallDrawn, "a tall row as drawn, px").toBeCloseTo(60, 0);
			expect(setup.oracle?.lineHeight, "the editor's guess for a row it has not drawn, px").toBeCloseTo(24, 0);
			let made: any = await call(page, "change");
			if (kind === "letter") { expect(await call(page, "focusEditor")).toBe(true); await page.keyboard.type("Q"); made = await call(page, "typedBox"); expect(made.typed).toBe("Q"); expect(made.box).not.toBeNull(); }
			else { expect(made.drawn).toBe(1); expect(made.penMidInBox).toBe(true); }
			row.change = made;
			const before = await call<{ doc: string; strokes: string }>(page, "before"), changed = await call<{ doc: string; strokes: string }>(page, "afterChange");
			for (const [step, want] of [["Undo", before], ["Redo", changed]] as const) {
				if (kind === "ink") { const tail = await call<{ over: boolean }>(page, "guardTailOver"); row[`tail${step}`] = tail; expect(tail.over, "pen guard tail over before the step").toBe(true); }
				await call(page, "place");
				const z = await call<{ took: boolean; zoom: number }[]>(page, "zoomInAndOut"); row[`zoom${step}`] = z;
				expect(z[0]!.zoom, "zoomed in").toBeCloseTo(2, 2); expect(z[1]!.zoom, "zoomed back out").toBe(1);
				const pre = await call<Read>(page, "place");
				row[`pre${step}`] = pre;
				expect(pre.onScreen, "change off screen before the step").toBe(false); expect(pre.zoom).toBe(1);
				expect(await call(page, "focusEditor")).toBe(true); await page.keyboard.press(step === "Undo" ? "Control+z" : "Control+y");
				const done = await call<After>(page, "after");
				row[`after${step}`] = done;
				expect.soft(done.rowsAbove.count, `${step}: rows above the page's earlier place that the step drew at a new height`).toBeGreaterThan(0);
				check(step, pre, done, want);
			}
		} finally { await page.close(); }
	});
}

// A lone Enter at the end of a line: the change is the line break, from the end of that line to the start of the new one.
for (const paneHeight of PANES) it(`a lone Enter off screen, rows of one height, pane ${paneHeight} px, canvas on, zoom 1: undo and redo by key`, async () => {
	const page = await open(paneHeight);
	const row: Record<string, unknown> = { kind: "enter", rows: "one height", paneHeight };
	evidence.push(row);
	try {
		const setup = await call<{ zoom: number; canvas: boolean; anchor: { x: number; y: number } | null; pane: Box }>(page, "setup", "enter", false, paneHeight);
		row.setup = setup;
		expect(setup.pane.bottom - setup.pane.top, "pane height, px").toBeCloseTo(paneHeight, 0);
		expect(setup.zoom).toBe(1); expect(setup.canvas).toBe(true); expect(setup.anchor, "work spot drawn on screen").not.toBeNull();
		await call(page, "change");
		expect(await call(page, "focusEditor")).toBe(true); await page.keyboard.press("Enter");
		const made = await call<{ typed: string | null; box: Box | null }>(page, "typedBox");
		row.change = made;
		expect(made.typed, "one line break at the end of the line").toBe("\n"); expect(made.box).not.toBeNull();
		const before = await call<{ doc: string; strokes: string }>(page, "before"), changed = await call<{ doc: string; strokes: string }>(page, "afterChange");
		for (const [step, want] of [["Undo", before], ["Redo", changed]] as const) {
			const pre = await call<Read>(page, "place");
			row[`pre${step}`] = pre;
			expect(pre.onScreen, "change off screen before the step").toBe(false);
			expect(await call(page, "focusEditor")).toBe(true); await page.keyboard.press(step === "Undo" ? "Control+z" : "Control+y");
			const done = await call<After>(page, "after");
			row[`after${step}`] = done;
			check(step, pre, done, want);
		}
	} finally { await page.close(); }
});

// An attached group shows at its group's correction: lines typed above its line, with no history step, take it down 40 rows
// from where it was drawn. The step is a new colour on it. Undo with the page where the ink shows: the page stays. Redo with
// the page far above it: the middle of where it shows comes to the pane's middle.
it("an ink stroke attached to its line, 40 lines typed above it, rows of one height, pane 480 px, canvas on, zoom 1: a colour undone where it shows and redone far above, by key", async () => {
	const page = await open(480);
	const row: Record<string, unknown> = { kind: "attached", rows: "one height", paneHeight: 480 };
	evidence.push(row);
	try {
		const setup = await call<{ zoom: number; canvas: boolean; anchor: { x: number; y: number } | null }>(page, "setup", "attached", false, 480);
		row.setup = setup;
		expect(setup.zoom).toBe(1); expect(setup.canvas).toBe(true); expect(setup.anchor, "work spot drawn on screen").not.toBeNull();
		const made: any = await call(page, "change"); row.change = made;
		expect(made.drawn).toBe(1); expect(made.penMidInBox).toBe(true);
		const tail = await call<{ over: boolean }>(page, "guardTailOver"); expect(tail.over, "pen guard tail over").toBe(true);
		const att: any = await call(page, "attach"); row.attach = att;
		expect(att.groups, "one group").toBe(1); expect(att.member, "the stroke is a member of it").toBe(true);
		const typed: any = await call(page, "typeAbove", 40); row.typed = typed;
		expect(typed.shown.box.top - att.shown.box.top, "the group shows 40 rows lower, px").toBeCloseTo(40 * 24, 0);
		const rc: any = await call(page, "recolour"); row.recolour = rc;
		expect(rc.took, "the colour took").toBe(true);
		const before = await call<{ doc: string; strokes: string }>(page, "before"), changed = await call<{ doc: string; strokes: string }>(page, "afterChange");
		// Undo where the ink shows: the page stays.
		const near = await call<Read>(page, "centreChange"); row.preUndo = near;
		expect(near.onScreen, "the ink in the pane before the undo").toBe(true);
		expect(await call(page, "focusEditor")).toBe(true); await page.keyboard.press("Control+z");
		const undone = await call<After>(page, "after"); row.afterUndo = undone;
		expect.soft(undone.strokes, "Undo: ink byte for byte").toBe(before.strokes);
		expect.soft(undone.doc, "Undo: text").toBe(before.doc);
		expect.soft(undone.scroll.top - near.scroll.top, "Undo: page down, px").toBe(0);
		expect.soft(undone.scroll.left - near.scroll.left, "Undo: page across, px").toBe(0);
		// Redo far above it.
		const far = await call<Read>(page, "placeAt", 0, -1e6); row.preRedo = far;
		expect(far.onScreen, "change off screen before the step").toBe(false);
		expect(await call(page, "focusEditor")).toBe(true); await page.keyboard.press("Control+y");
		const redone = await call<After>(page, "after"); row.afterRedo = redone;
		check("Redo", far, redone, changed);
	} finally { await page.close(); }
});

// The text an undo takes out, far above, where the editor has not drawn its row at the key press (the caret is moved to the
// document's end first, so the editor does not draw the word's row for it): across, the box is the place the word was taken
// from, its caret point (its width was never read), never the note's whole width. Before the step the note's text spans the
// pane across, and the place is right of the pane's middle, so the pass is by the middle, never by the page's end. Redo: the
// word put back, as the editor draws it.
it("a word typed at the end of a long line far above, rows of one height, pane 480 px, canvas on, zoom 1, the text spanning the pane across: undo and redo by key", async () => {
	const page = await open(480);
	const row: Record<string, unknown> = { kind: "word", rows: "one height", paneHeight: 480 };
	evidence.push(row);
	try {
		const setup = await call<{ zoom: number; canvas: boolean; anchor: { x: number; y: number } | null }>(page, "setup", "word", false, 480);
		row.setup = setup;
		expect(setup.zoom).toBe(1); expect(setup.canvas).toBe(true); expect(setup.anchor, "work spot drawn on screen").not.toBeNull();
		await call(page, "change");
		expect(await call(page, "focusEditor")).toBe(true); await page.keyboard.type(" Wordy");
		const made: any = await call(page, "typedBox"); row.change = made;
		expect(made.typed).toBe(" Wordy"); expect(made.box, "the word drawn").not.toBeNull();
		const before = await call<{ doc: string; strokes: string }>(page, "before"), changed = await call<{ doc: string; strokes: string }>(page, "afterChange");
		for (const [step, want] of [["Undo", before], ["Redo", changed]] as const) {
			const moved = await call<{ head: number; end: number; sameText: boolean; depthBefore: number; depthAfter: number }>(page, "caretToEnd");
			row[`caret${step}`] = moved;
			expect(moved.head, "the caret at the document's end before the step").toBe(moved.end);
			expect(moved.sameText, "the caret move leaves the text as it was").toBe(true);
			expect(moved.depthAfter, "the caret move leaves the undo depth as it was").toBe(moved.depthBefore);
			const pre = await call<Read>(page, "placeAt", 0, 1e6);
			row[`pre${step}`] = pre;
			expect(pre.onScreen, "change off screen before the step").toBe(false); expect(pre.zoom).toBe(1);
			expect(await call(page, "focusEditor")).toBe(true);
			const premise = await call<{ rowDrawn: boolean; spans: boolean }>(page, "premises");
			row[`premise${step}`] = premise;
			expect(premise.rowDrawn, "at the key press the change's row is outside the editor's drawn range").toBe(false);
			expect(premise.spans, "before the step the note's text spans the pane across").toBe(true);
			await page.keyboard.press(step === "Undo" ? "Control+z" : "Control+y");
			const done = await call<After>(page, "after");
			row[`after${step}`] = done;
			// Undo: the box across is the caret point at the place; Redo: the word as drawn.
			const caret = <T extends Read>(r: T): T => (step === "Undo" ? { ...r, box: { ...r.box, right: r.box.left }, mid: { ...r.mid, x: r.box.left } } : r);
			const p = caret(pre), d = caret(done), tol = Math.max(1, done.unit / 2 + 0.01);
			expect.soft(Math.abs(d.mid.x - d.paneMid.x) <= tol, `${step}: middle across by the middle, wanted ${d.paneMid.x.toFixed(1)}, got ${d.mid.x.toFixed(1)}, page across at ${done.scroll.left} of ${done.scroll.maxLeft}`).toBe(true);
			expect.soft(Math.abs(d.mid.y - d.paneMid.y) <= tol, `${step}: middle down by the middle, wanted ${d.paneMid.y.toFixed(1)}, got ${d.mid.y.toFixed(1)}`).toBe(true);
			check(step, p, d, want);
		}
	} finally { await page.close(); }
});
