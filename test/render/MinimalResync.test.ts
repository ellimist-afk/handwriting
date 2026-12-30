import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { BuildOptions, Kind, Trial } from "./minimalResyncPage";

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

const RESET_CSS = `
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; font-size: 16px; }
`;

const CM_BASE_CSS = `
.cm-editor { position: relative; box-sizing: border-box; }
.cm-scroller {
  height: 100%;
  overflow-x: auto;
  position: relative;
  z-index: 0;
  overflow-anchor: none;
  line-height: 1.4;
}
.cm-content {
  margin: 0;
  display: block;
  white-space: pre;
  word-wrap: normal;
  box-sizing: border-box;
  min-height: 100%;
  padding: 4px 0;
  outline: none;
}
.cm-lineWrapping {
  white-space: break-spaces;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.cm-line { display: block; padding: 0 2px 0 6px; }
`;

const HOST_CSS = `
.hw-pane { position: relative; overflow: hidden; }
.markdown-source-view { height: 100%; }
.cm-editor { height: 100%; }
`;

const PAGE_CSS = [RESET_CSS, CM_BASE_CSS, HOST_CSS].join("\n");

const LINE_WIDTH_VARS = `
body { --line-width: 40rem; --max-width: 88%; }
`;

const CONTENT_MARGIN_VARS = `
body {
  --content-margin: auto;
  --content-margin-start: max(
    calc(50% - var(--line-width)/2),
    calc(50% - var(--max-width)/2) );
  --content-line-width: min(var(--line-width), var(--max-width));
}
`;

const COLUMN_RULE = `
.markdown-source-view.mod-cm6.is-readable-line-width .cm-content,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-sizer {
  max-width: 100%;
  width: 100%;
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > div {
  max-width: var(--max-width);
  width: var(--line-width);
  margin-inline: var(--content-margin) !important;
}
`;

const TABLE_VARS = `
body { --container-table-max-width: var(--max-width); }
body {
  --table-drag-space: 16px;
  --container-table-margin: calc(var(--content-margin-start) - var(--table-drag-space));
  --container-table-width: calc(var(--line-width) + var(--table-drag-space)*2);
}
`;

const WIDE_BLOCK_RULE = `
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > div:has(table) {
  width: var(--container-table-width);
  max-width: var(--container-table-max-width);
  margin-inline: var(--container-table-margin) !important;
}
`;

const WIDE_MAX_HELPERS = `
body { --line-width-wide: calc(var(--line-width) + 12.5%); }
body .wide {
  --line-width: var(--line-width-wide);
  --container-table-width: var(--line-width-wide);
}
body .max {
  --line-width: var(--max-width);
  --container-table-width: var(--max-width);
}
`;

const MINIMAL_CSS = [
	LINE_WIDTH_VARS,
	CONTENT_MARGIN_VARS,
	COLUMN_RULE,
	TABLE_VARS,
	WIDE_BLOCK_RULE,
	WIDE_MAX_HELPERS,
].join("\n");

const STOCK_CSS = `
body { --file-line-width: 700px; }
.markdown-source-view.mod-cm6.is-readable-line-width .cm-content {
  max-width: var(--file-line-width);
  margin: 0 auto;
}
`;

let bundled: string | null = null;

async function pageBundle(): Promise<string> {
	if (bundled) return bundled;
	const out = await esbuild({
		entryPoints: [here("./minimalResyncPage.ts")],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
	});
	const file = out.outputFiles[0];
	if (!file) throw new Error("esbuild produced no output for minimalResyncPage.ts");
	bundled = file.text;
	return bundled;
}

async function openPage(browser: Browser, css: string): Promise<Page> {
	const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
	await page.setContent("<!doctype html><meta charset=utf-8><title>resync trigger</title>");
	await page.addStyleTag({ content: PAGE_CSS });
	await page.addStyleTag({ content: css });
	await page.addScriptTag({ content: await pageBundle() });
	return page;
}

async function trial(
	page: Page,
	opts: BuildOptions,
	kind: Kind,
	arg?: string | number
): Promise<Trial> {
	const t = await page.evaluate(
		async (a) => {
			window.__hwsync.build(a.opts);
			return window.__hwsync.trial(a.kind, a.arg);
		},
		{ opts, kind, arg }
	);
	assertFixtureSane(t);
	return t;
}

async function trialAfter(
	page: Page,
	opts: BuildOptions,
	first: Kind,
	second: Kind
): Promise<Trial> {
	const t = await page.evaluate(
		async (a) => {
			window.__hwsync.build(a.opts);
			await window.__hwsync.trial(a.first);
			return window.__hwsync.trial(a.second);
		},
		{ opts, first, second }
	);
	assertFixtureSane(t);
	return t;
}

function assertFixtureSane(t: Trial): void {
	for (const s of [t.before, t.after]) {
		expect(s.container.width).toBeCloseTo(s.scrollerClientWidth, 0);
	}
}

const SHORT = (paneWidth: number): BuildOptions => ({
	paneWidth,
	paneHeight: 600,
	wrap: false,
});
const PROSE = (paneWidth: number): BuildOptions => ({
	paneWidth,
	paneHeight: 600,
	wrap: true,
});

const pluginNoticed = (t: Trial): boolean =>
	t.fired.editorRO > 0 ||
	t.fired.contentRO > 0 ||
	t.fired.metadataMO > 0 ||
	t.fired.originLineRO > 0;

const COLUMN_MOVED_PX = 1;

let browser: Browser;
beforeAll(async () => {
	browser = await chromium.launch();
});
afterAll(async () => {
	await browser?.close();
});


describe("control: the mirrored observers do fire, and the fixture is sane", () => {
	it("narrowing the pane reaches the editor observer, under both width bindings", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const cap = await trial(page, SHORT(1400), "pane-width", 1100);
		const pct = await trial(page, SHORT(700), "pane-width", 600);
		await page.close();

		expect(Math.abs(cap.columnShift)).toBeGreaterThan(COLUMN_MOVED_PX);
		expect(Math.abs(pct.columnShift)).toBeGreaterThan(COLUMN_MOVED_PX);

		expect(cap.fired.editorRO).toBeGreaterThan(0);
		expect(pct.fired.editorRO).toBeGreaterThan(0);

		expect(cap.before.textWidth).toBeCloseTo(cap.after.textWidth, 1);
		expect(cap.fired.lineRO).toBe(0);
		expect(pct.after.textWidth).toBeLessThan(pct.before.textWidth - 1);
		expect(pct.fired.lineRO).toBeGreaterThan(0);
	});

	it("the production origin rule agrees with the text column in the ordinary case", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const t = await trial(page, SHORT(1400), "pane-width", 1100);
		await page.close();

		expect(t.before.originLeft).toBeCloseTo(t.before.textLeft, 1);
		expect(t.after.originLeft).toBeCloseTo(t.after.textLeft, 1);
	});
});

describe("Minimal, short lines: readable line length", () => {
	it("the column moves while `.cm-content` neither moves nor resizes", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const off = await trial(page, SHORT(1400), "readable-off");
		const on = await trialAfter(page, SHORT(1400), "readable-off", "readable-on");
		await page.close();

		expect(off.columnShift).toBeLessThan(-COLUMN_MOVED_PX);
		expect(on.columnShift).toBeGreaterThan(COLUMN_MOVED_PX);

		for (const t of [off, on]) {
			expect(t.contentShift).toBeLessThan(0.5);
			expect(t.contentResize).toBeLessThan(0.5);
			expect(t.editorResize).toBeLessThan(0.5);
		}

		for (const t of [off, on]) {
			expect(t.fired.lineRO).toBeGreaterThan(0);
			expect(t.fired.textLineRO).toBeGreaterThan(0);
			expect(t.fired.viewClassMO).toBeGreaterThan(0);
		}
	});

	it("an overlay observer fires when readable line length moves the column", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const off = await trial(page, SHORT(1400), "readable-off");
		await page.close();
		expect(Math.abs(off.columnShift)).toBeGreaterThan(COLUMN_MOVED_PX);
		expect(pluginNoticed(off)).toBe(true);
	});
});

describe("Minimal, short lines: the theme's own line-width setting", () => {
	it("`--line-width` moves the column by either delivery route", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const narrow = await trial(page, SHORT(1400), "line-width-inline", "30rem");
		const wide = await trial(page, SHORT(1400), "line-width-inline", "50rem");
		const viaTag = await trial(page, SHORT(1400), "line-width-style-tag", "30rem");
		await page.close();

		expect(narrow.columnShift).toBeGreaterThan(COLUMN_MOVED_PX);
		expect(wide.columnShift).toBeLessThan(-COLUMN_MOVED_PX);
		expect(viaTag.columnShift).toBeCloseTo(narrow.columnShift, 1);

		for (const t of [narrow, wide, viaTag]) {
			expect(t.contentShift).toBeLessThan(0.5);
			expect(t.contentResize).toBeLessThan(0.5);
		}

		for (const t of [narrow, wide, viaTag]) {
			expect(t.fired.viewClassMO).toBe(0);
			expect(t.fired.bodyClassMO).toBe(0);
			expect(t.fired.lineRO).toBeGreaterThan(0);
		}
		expect(narrow.fired.headStyleMO).toBe(0);
		expect(viaTag.fired.headStyleMO).toBeGreaterThan(0);
	});

	it("an overlay observer fires when `--line-width` moves the column", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const narrow = await trial(page, SHORT(1400), "line-width-inline", "30rem");
		await page.close();
		expect(Math.abs(narrow.columnShift)).toBeGreaterThan(COLUMN_MOVED_PX);
		expect(pluginNoticed(narrow)).toBe(true);
	});
});

describe("Minimal, short lines: a per-note `cssclasses` width helper", () => {
	it("`wide` and `max` on the view element move the column", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const wide = await trial(page, SHORT(1400), "view-wide");
		const max = await trial(page, SHORT(1400), "view-max");
		await page.close();

		expect(wide.columnShift).toBeLessThan(-COLUMN_MOVED_PX);
		expect(max.columnShift).toBeLessThan(-COLUMN_MOVED_PX);
		for (const t of [wide, max]) {
			expect(t.contentShift).toBeLessThan(0.5);
			expect(t.contentResize).toBeLessThan(0.5);
			expect(t.fired.lineRO).toBeGreaterThan(0);
			expect(t.fired.viewClassMO).toBeGreaterThan(0);
		}

		expect(wide.after.originLeft).toBeCloseTo(wide.after.textLeft, 1);
		expect(max.after.originLeft).toBeCloseTo(max.after.textLeft, 1);
	});

	it("an overlay observer fires when a width helper moves the column", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const wide = await trial(page, SHORT(1400), "view-wide");
		await page.close();
		expect(Math.abs(wide.columnShift)).toBeGreaterThan(COLUMN_MOVED_PX);
		expect(pluginNoticed(wide)).toBe(true);
	});
});

describe("Minimal, wrapping prose: the content observer fires after all", () => {
	it("all three perturbations reach `contentResizeObserver` when lines rewrap", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const readable = await trial(page, PROSE(1400), "readable-off");
		const lineWidth = await trial(page, PROSE(1400), "line-width-inline", "30rem");
		const helper = await trial(page, PROSE(1400), "view-wide");
		await page.close();

		for (const t of [readable, lineWidth, helper]) {
			expect(Math.abs(t.columnShift)).toBeGreaterThan(COLUMN_MOVED_PX);
			expect(t.contentShift).toBeLessThan(0.5);
			expect(t.after.content.width).toBeCloseTo(t.before.content.width, 1);
			expect(Math.abs(t.after.content.height - t.before.content.height)).toBeGreaterThan(1);
			expect(t.fired.contentRO).toBeGreaterThan(0);
			expect(pluginNoticed(t)).toBe(true);
		}
	});
});

describe("Minimal: perturbations that do not move the column", () => {
	it("`wide` / `max` on `body` itself match nothing and move nothing", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const wide = await trial(page, SHORT(1400), "body-wide");
		const max = await trial(page, SHORT(1400), "body-max");
		await page.close();

		for (const t of [wide, max]) {
			expect(t.columnShift).toBeCloseTo(0, 1);
			expect(t.after.textWidth).toBeCloseTo(t.before.textWidth, 1);
			expect(t.fired.bodyClassMO).toBeGreaterThan(0);
		}
	});

	it("focus mode at constant pane width does not move the column", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const t = await trial(page, SHORT(1400), "focus-mode");
		await page.close();
		expect(t.columnShift).toBeCloseTo(0, 1);
		expect(pluginNoticed(t)).toBe(false);
	});

	it("editor font size changes the column's height, not its left edge", async () => {
		const page = await openPage(browser, MINIMAL_CSS);
		const t = await trial(page, SHORT(1400), "font-size", "24px");
		await page.close();

		expect(t.columnShift).toBeCloseTo(0, 1);
		expect(t.after.textWidth).toBeCloseTo(t.before.textWidth, 1);
		expect(t.after.content.height).toBeGreaterThan(t.before.content.height + 1);
		expect(t.fired.contentRO).toBeGreaterThan(0);
	});
});

describe("stock Obsidian: every column move already reaches an observer", () => {
	it("readable line length resizes `.cm-content` itself", async () => {
		const page = await openPage(browser, STOCK_CSS);
		const off = await trial(page, SHORT(1400), "readable-off");
		const on = await trialAfter(page, SHORT(1400), "readable-off", "readable-on");
		await page.close();

		for (const t of [off, on]) {
			expect(Math.abs(t.columnShift)).toBeGreaterThan(COLUMN_MOVED_PX);
			expect(t.contentShift).toBeGreaterThan(COLUMN_MOVED_PX);
			expect(t.contentResize).toBeGreaterThan(COLUMN_MOVED_PX);
			expect(t.fired.contentRO).toBeGreaterThan(0);
		}
	});

	it("a sidebar at the cap moves `.cm-content` without resizing it", async () => {
		const page = await openPage(browser, STOCK_CSS);
		const t = await trial(page, SHORT(1400), "pane-width", 1100);
		await page.close();

		expect(Math.abs(t.columnShift)).toBeGreaterThan(COLUMN_MOVED_PX);
		expect(t.contentShift).toBeGreaterThan(COLUMN_MOVED_PX);
		expect(t.after.content.width).toBeCloseTo(t.before.content.width, 1);
		expect(t.fired.contentRO).toBe(0);
		expect(t.fired.editorRO).toBeGreaterThan(0);
	});

	it("Minimal's own knobs move nothing under stock rules", async () => {
		const page = await openPage(browser, STOCK_CSS);
		const lineWidth = await trial(page, SHORT(1400), "line-width-inline", "30rem");
		const wide = await trial(page, SHORT(1400), "view-wide");
		const max = await trial(page, SHORT(1400), "view-max");
		await page.close();

		for (const t of [lineWidth, wide, max]) {
			expect(t.columnShift).toBeCloseTo(0, 1);
			expect(t.after.textWidth).toBeCloseTo(t.before.textWidth, 1);
		}
	});
});
