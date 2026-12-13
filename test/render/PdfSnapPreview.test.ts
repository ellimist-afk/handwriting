/**
 * The held shape on a PDF page, in a real browser (issue 72, the preview).
 *
 * What the user would see if it fails: on a PDF a pen held still at the end of a line shows nothing; the clean shape
 * appears only once the pen lifts, so there is nothing to resize or turn, and no way to see what will land. On a note the
 * shape shows while the pen holds.
 *
 * THE PAGE: the PDF page stand-in (pdfSnapPreviewPage.ts) under the real PdfInkController, device scale 1, page zoom 1 and
 * 2, scrolled 300 px down. A wobbly line is drawn through the controller's own pen callbacks, one sample a frame, and
 * the pen is held still on the page's real clock.
 *
 * THE READ, each zoom: before DWELL_MS no preview canvas; after it one, on the stroke's page div, with ink pixels, inside
 * the page, and nothing saved yet. At the lift, 12 px off the hold: one stroke saved, straight, its box where the preview
 * showed it (the preview canvas is the shape's box plus 2 px, SnapPreview.ts SnapPreviewCanvas), the preview gone, and the
 * page and its scroll where they were. A zoom while the shape shows: the preview goes and the freehand lands. A file
 * switch while the shape shows: the preview goes, the pen held on shows nothing more, and the lift lands nothing. A pane
 * resize or a same-width redraw of the page while the shape shows: the stroke lands freehand. Right to left: as left to right.
 *
 * Run: npx vitest run --config vitest.render.mts test/render/PdfSnapPreview.test.ts
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { launch, stylesCss } from "./harness";
import type {} from "./pdfSnapPreviewPage";

let browser: Browser, bundle: string;
beforeAll(async () => {
	const result = await build({
		entryPoints: [fileURLToPath(new URL("./pdfSnapPreviewPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("../obsidian-stub.ts", import.meta.url)) },
	});
	bundle = result.outputFiles[0]!.text;
	browser = await launch();
}, 180_000);
afterAll(async () => {
	await browser?.close();
});

/** The line, in the scroller's client px: on the page, well inside it, at either zoom. */
const A = { x: 120, y: 300 }, B = { x: 400, y: 300 };
const SCROLL = 300;

async function openPdf(zoom: number, errors: string[], rtl = false): Promise<Page> {
	const page = await browser.newPage({ viewport: { width: 760, height: 900 }, deviceScaleFactor: 1 });
	page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
	await page.setContent("<!doctype html><html><body style='margin:0'></body></html>");
	await page.addStyleTag({ content: stylesCss() });
	await page.addScriptTag({ content: bundle });
	await page.evaluate(([z, s, r]) => window.pdfSnap.open(z as number, s as number, r as boolean), [zoom, SCROLL, rtl] as const);
	return page;
}

const read = (page: Page) => page.evaluate(() => window.pdfSnap.read());

for (const zoom of [1, 2]) {
	it(`page zoom ${zoom}: a pen held still shows the shape on the page before the lift, and the lift lands it there`, async () => {
		const errors: string[] = [];
		const page = await openPdf(zoom, errors);
		try {
			await page.evaluate(([a, b]) => window.pdfSnap.stroke(a!, b!), [A, B]);
			const early = await read(page);
			expect(early.scroll.top, "premise: the page is scrolled").toBe(SCROLL);
			expect(early.previews, "nothing shows before the hold").toBe(0);
			await page.evaluate(() => window.pdfSnap.still(450));
			const held = await read(page);
			expect(held.previews, "the shape shows while the pen holds").toBe(1);
			expect(held.parentIsPage, "on the stroke's own page div").toBe(true);
			expect(held.paint, "with ink in it").toBeGreaterThan(50);
			expect(held.opacity, "as the note shows it").toBe("0.45");
			const box = held.box!;
			expect(box.left).toBeGreaterThanOrEqual(0);
			expect(box.top).toBeGreaterThanOrEqual(0);
			expect(box.left + box.width).toBeLessThanOrEqual(held.pageBox.width);
			expect(box.top + box.height).toBeLessThanOrEqual(held.pageBox.height);
			expect(held.stored, "nothing is saved before the lift").toEqual([]);
			await page.evaluate(() => window.pdfSnap.lift({ x: 12, y: 0 }));
			const landed = await read(page);
			expect(landed.previews, "the preview is off once the shape is in").toBe(0);
			expect(landed.stored.length).toBe(1);
			const s = landed.stored[0]!;
			expect(s.page).toBe(1);
			expect(s.wobble, "the clean shape landed").toBeLessThan(1e-6);
			// The preview's canvas is the shape's box, 2 px out each side, at whole px (SnapPreviewCanvas.show).
			expect(Math.abs(box.left - (s.bbox.x - 2)), `left: shown ${box.left}, landed ${s.bbox.x}`).toBeLessThanOrEqual(1);
			expect(Math.abs(box.top - (s.bbox.y - 2)), `top: shown ${box.top}, landed ${s.bbox.y}`).toBeLessThanOrEqual(1);
			expect(Math.abs(box.width - (s.bbox.width + 4)), `width: shown ${box.width}, landed ${s.bbox.width}`).toBeLessThanOrEqual(2);
			expect(Math.abs(box.height - (s.bbox.height + 4)), `height: shown ${box.height}, landed ${s.bbox.height}`).toBeLessThanOrEqual(2);
			expect(landed.scroll, "the scroll did not move at the lift").toEqual(held.scroll);
			expect(landed.pageBox, "the page did not move at the lift").toEqual(held.pageBox);
			expect(errors).toEqual([]);
		} finally {
			await page.close();
		}
	}, 60_000);
}

it("a drag after the shape shows grows it on the page, and the lift lands it as last shown", async () => {
	const errors: string[] = [];
	const page = await openPdf(1, errors);
	try {
		await page.evaluate(([a, b]) => window.pdfSnap.stroke(a!, b!), [A, B]);
		await page.evaluate(() => window.pdfSnap.still(450));
		const held = await read(page);
		expect(held.previews, "premise: the shape shows").toBe(1);
		await page.evaluate((b) => window.pdfSnap.dragTo({ x: b.x + 120, y: b.y }), B);
		const dragged = await read(page);
		expect(dragged.previews).toBe(1);
		expect(dragged.box!.width, "the drag outward grew it").toBeGreaterThan(held.box!.width * 1.3);
		await page.evaluate(() => window.pdfSnap.lift());
		const landed = await read(page);
		expect(landed.stored.length).toBe(1);
		const s = landed.stored[0]!;
		expect(s.wobble).toBeLessThan(1e-6);
		expect(s.bbox.width, "it landed at the size it showed").toBeGreaterThan(held.box!.width * 1.3 - 4);
		expect(Math.abs(dragged.box!.left - (s.bbox.x - 2))).toBeLessThanOrEqual(1);
		expect(errors).toEqual([]);
	} finally {
		await page.close();
	}
}, 60_000);

it("a zoom while the shape shows takes it off, and the stroke lands freehand", async () => {
	const errors: string[] = [];
	const page = await openPdf(1, errors);
	try {
		await page.evaluate(([a, b]) => window.pdfSnap.stroke(a!, b!), [A, B]);
		await page.evaluate(() => window.pdfSnap.still(450));
		expect((await read(page)).previews, "premise: the shape shows").toBe(1);
		await page.evaluate(() => window.pdfSnap.zoomTo(1.25));
		const after = await read(page);
		expect(after.previews, "the zoom took the shape off").toBe(0);
		expect(after.stored.length, "the zoom ended the stroke").toBe(1);
		expect(after.stored[0]!.wobble, "freehand, as drawn").toBeGreaterThan(0.5);
		expect(errors).toEqual([]);
	} finally {
		await page.close();
	}
}, 60_000);

it("the pane resized while the shape shows takes it off, and the stroke lands freehand", async () => {
	const errors: string[] = [];
	const page = await openPdf(1, errors);
	try {
		await page.evaluate(([a, b]) => window.pdfSnap.stroke(a!, b!), [A, B]);
		await page.evaluate(() => window.pdfSnap.still(450));
		const held = await read(page);
		expect(held.previews, "premise: the shape shows").toBe(1);
		await page.evaluate(() => window.pdfSnap.resizePane(600));
		const after = await read(page);
		expect(after.pageBox.width, "premise: the page kept its width").toBe(held.pageBox.width);
		expect(after.previews, "the resize took the shape off").toBe(0);
		await page.evaluate(() => window.pdfSnap.lift());
		const landed = await read(page);
		expect(landed.stored.length).toBe(1);
		expect(landed.stored[0]!.wobble, "freehand, as drawn").toBeGreaterThan(0.5);
		expect(errors).toEqual([]);
	} finally {
		await page.close();
	}
}, 60_000);

it("the page drawn again at the same width while the shape shows: the stroke lands freehand, not a shape no longer on screen", async () => {
	const errors: string[] = [];
	const page = await openPdf(1, errors);
	try {
		await page.evaluate(([a, b]) => window.pdfSnap.stroke(a!, b!), [A, B]);
		await page.evaluate(() => window.pdfSnap.still(450));
		const held = await read(page);
		expect(held.previews, "premise: the shape shows").toBe(1);
		await page.evaluate(() => window.pdfSnap.rerender());
		const after = await read(page);
		expect(after.inkCanvases, "premise: the page's own ink canvases were put back").toBe(held.inkCanvases);
		expect(after.pageBox, "premise: the page kept its place and width").toEqual(held.pageBox);
		expect(after.previews, "the shape is not on screen").toBe(0);
		await page.evaluate(() => window.pdfSnap.still(100));
		await page.evaluate(() => window.pdfSnap.lift());
		const landed = await read(page);
		expect(landed.stored.length).toBe(1);
		expect(landed.stored[0]!.wobble, "freehand, as drawn: what was on screen at the lift").toBeGreaterThan(0.5);
		expect(errors).toEqual([]);
	} finally {
		await page.close();
	}
}, 60_000);

it("control: the viewer rebuilt with its page still inside while the shape shows: the stroke lands freehand, as drawn, as a zoom lands it", async () => {
	const errors: string[] = [];
	const page = await openPdf(1, errors);
	try {
		await page.evaluate(([a, b]) => window.pdfSnap.stroke(a!, b!), [A, B]);
		await page.evaluate(() => window.pdfSnap.still(450));
		const held = await read(page);
		expect(held.previews, "premise: the shape shows").toBe(1);
		expect(held.stored, "premise: nothing saved yet").toEqual([]);
		await page.evaluate(() => window.pdfSnap.rebuild());
		const after = await read(page);
		expect(after.pageBox, "premise: the new page sits where the old one did").toEqual(held.pageBox);
		expect(after.previews, "the shape is not on screen").toBe(0);
		expect(after.stored.length, "the rebuild ended the stroke").toBe(1);
		expect(after.stored[0]!.wobble, "freehand, as drawn: the shape went with the old page").toBeGreaterThan(0.5);
		expect(errors).toEqual([]);
	} finally {
		await page.close();
	}
}, 60_000);

it("the viewer rebuilt with its page taken out first while the shape shows: the stroke lands freehand, as drawn", async () => {
	const errors: string[] = [];
	const page = await openPdf(1, errors);
	try {
		await page.evaluate(([a, b]) => window.pdfSnap.stroke(a!, b!), [A, B]);
		await page.evaluate(() => window.pdfSnap.still(450));
		const held = await read(page);
		expect(held.previews, "premise: the shape shows").toBe(1);
		expect(held.stored, "premise: nothing saved yet").toEqual([]);
		await page.evaluate(() => window.pdfSnap.rebuild(true));
		const after = await read(page);
		expect(after.pageBox, "premise: the new page sits where the old one did").toEqual(held.pageBox);
		expect(after.previews, "the shape is not on screen").toBe(0);
		expect(after.stored.length, "the rebuild ended the stroke").toBe(1);
		expect(after.stored[0]!.wobble, "freehand, as drawn: not the shape that went with the old page").toBeGreaterThan(0.5);
		expect(errors).toEqual([]);
	} finally {
		await page.close();
	}
}, 60_000);

it("right to left: the shape shows where it lands", async () => {
	const errors: string[] = [];
	const page = await openPdf(1, errors, true);
	try {
		await page.evaluate(([a, b]) => window.pdfSnap.stroke(a!, b!), [A, B]);
		await page.evaluate(() => window.pdfSnap.still(450));
		const held = await read(page);
		expect(held.previews, "premise: the shape shows").toBe(1);
		const box = held.box!;
		await page.evaluate(() => window.pdfSnap.lift());
		const landed = await read(page);
		expect(landed.stored.length).toBe(1);
		const s = landed.stored[0]!;
		expect(s.wobble, "premise: the shape landed").toBeLessThan(1e-6);
		expect(Math.abs(box.left - (s.bbox.x - 2)), `left: shown ${box.left}, landed ${s.bbox.x}`).toBeLessThanOrEqual(1);
		expect(Math.abs(box.top - (s.bbox.y - 2)), `top: shown ${box.top}, landed ${s.bbox.y}`).toBeLessThanOrEqual(1);
		expect(Math.abs(box.width - (s.bbox.width + 4)), `width: shown ${box.width}, landed ${s.bbox.width}`).toBeLessThanOrEqual(2);
		expect(errors).toEqual([]);
	} finally {
		await page.close();
	}
}, 60_000);

it("switching to another file while the shape shows takes it off, and nothing of it lands in the new file", async () => {
	const errors: string[] = [];
	const page = await openPdf(1, errors);
	try {
		await page.evaluate(([a, b]) => window.pdfSnap.stroke(a!, b!), [A, B]);
		await page.evaluate(() => window.pdfSnap.still(450));
		const held = await read(page);
		expect(held.previews, "premise: the shape shows").toBe(1);
		expect(held.stored, "premise: nothing saved yet").toEqual([]);
		await page.evaluate(() => window.pdfSnap.switchFile());
		expect((await read(page)).previews, "the switch took the shape off").toBe(0);
		await page.evaluate((b) => window.pdfSnap.dragTo({ x: b.x + 120, y: b.y }), B);
		await page.evaluate(() => window.pdfSnap.still(450));
		expect((await read(page)).previews, "the pen held on after the switch shows nothing").toBe(0);
		await page.evaluate(() => window.pdfSnap.lift());
		const landed = await read(page);
		expect(landed.previews).toBe(0);
		expect(landed.stored, "nothing landed in the new file").toEqual([]);
		expect(errors).toEqual([]);
	} finally {
		await page.close();
	}
}, 60_000);
