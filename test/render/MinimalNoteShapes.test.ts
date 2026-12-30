import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { ChildKind, ShapeReading, ShapeRequest } from "./shapesPage";
import originSource from "../../src/inline/ContentOrigin.ts?raw";

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

const RESET_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html { font-size: 16px; }
body { margin: 0; }
`;

const CM_BASE_CSS = `
.cm-content {
  margin: 0;
  display: block;
  white-space: pre;
  word-wrap: normal;
  box-sizing: border-box;
  min-height: 100%;
  padding: 4px 0;
}
.cm-lineWrapping {
  white-space: break-spaces;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.cm-line { display: block; padding: 0 2px 0 6px; }
.cm-widgetBuffer { vertical-align: text-top; height: 1em; width: 0; display: inline; }
`;

const LINE_WIDTH_VARS = `
body { --line-width: 40rem; --max-width: 88%; }
body { --line-width-wide: calc(var(--line-width) + 12.5%); }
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

const NON_DIV_RULE = `
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > *:not(div) {
  max-width: var(--content-line-width);
  margin-inline-start: var(--content-margin-start) !important;
}
`;

const BLOCK_VARS = `
body {
  --container-table-max-width: var(--max-width);
  --table-max-width: none;
  --table-width: auto;
  --table-margin: inherit;
  --table-wrapper-width: fit-content;
  --container-dataview-table-width: var(--line-width);
  --container-img-width: var(--line-width);
  --container-img-max-width: var(--max-width);
  --img-max-width: 100%;
  --img-width: auto;
  --img-margin-start: var(--content-margin-start);
  --img-line-width: var(--content-line-width);
  --container-iframe-width: var(--line-width);
  --container-iframe-max-width: var(--max-width);
}
body .wide {
  --line-width: var(--line-width-wide);
  --container-table-width: var(--line-width-wide);
  --container-dataview-table-width: var(--line-width-wide);
  --container-img-width: var(--line-width-wide);
  --container-iframe-width: var(--line-width-wide);
}
`;

const TABLE_DRAG_VARS = `
body {
  --table-drag-space: 16px;
  --container-table-margin: calc(var(--content-margin-start) - var(--table-drag-space));
  --container-table-width: calc(var(--line-width) + var(--table-drag-space)*2);
  --table-drag-padding: var(--table-drag-space);
}
`;

const IMG_CLASS_VARS = `
.img-wide, .img-max, .img-100 { --img-max-width: 100%; --img-width: 100%; }
.img-wide {
  --container-img-width: var(--line-width-wide);
  --img-line-width: var(--line-width-wide);
  --img-margin-start: calc(50% - var(--line-width-wide)/2);
}
.img-100 {
  --container-img-width: 100%;
  --container-img-max-width: 100%;
  --img-line-width: 100%;
  --img-margin-start: 0;
}
`;

const WIDE_BLOCK_RULES = `
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content .cm-table-widget,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > div:has(table) {
  width: var(--container-table-width);
  max-width: var(--container-table-max-width);
  margin-inline: var(--container-table-margin) !important;
  padding-inline-start: var(--table-drag-padding);
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > .bases-embed,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > div:has(:is(.block-language-base, .bases-embed)),
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > :has(> :is(.block-language-dataview, .block-language-dataviewjs) table) {
  width: var(--container-dataview-table-width);
  max-width: var(--container-table-max-width);
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content table {
  width: var(--table-width);
  max-width: var(--table-max-width);
  margin-inline: var(--table-margin);
}
.cm-embed-block.cm-table-widget.markdown-rendered {
  padding: var(--table-drag-padding);
}
`;

const IMAGE_RULES = `
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > .image-embed,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > div:has(.image-embed) {
  width: var(--container-img-width);
  max-width: var(--container-img-max-width);
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > .image-embed img,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > div:has(.image-embed) img {
  max-width: var(--img-max-width);
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > img {
  max-width: var(--img-line-width);
  margin-inline-start: var(--img-margin-start) !important;
}
`;

const HTML_EMBED_RULE = `
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > div:has(> :is(iframe, .cm-html-embed)) {
  width: var(--container-iframe-width);
  max-width: var(--container-iframe-max-width);
}
`;

const MINIMAL_CSS = [
	LINE_WIDTH_VARS,
	CONTENT_MARGIN_VARS,
	COLUMN_RULE,
	NON_DIV_RULE,
	BLOCK_VARS,
	TABLE_DRAG_VARS,
	IMG_CLASS_VARS,
	WIDE_BLOCK_RULES,
	IMAGE_RULES,
	HTML_EMBED_RULE,
].join("\n");

let bundled: string | null = null;

async function pageBundle(): Promise<string> {
	if (bundled) return bundled;
	const out = await build({
		entryPoints: [here("./shapesPage.ts")],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
	});
	const file = out.outputFiles[0];
	if (!file) throw new Error("esbuild produced no output for shapesPage.ts");
	bundled = file.text;
	return bundled;
}

let browser: Browser;
let page: Page;

beforeAll(async () => {
	browser = await chromium.launch();
	page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
	await page.setContent("<!doctype html><meta charset=utf-8><title>note shapes</title>");
	await page.addStyleTag({ content: RESET_CSS });
	await page.addStyleTag({ content: CM_BASE_CSS });
	await page.addStyleTag({ content: MINIMAL_CSS });
	await page.addScriptTag({ content: await pageBundle() });
});
afterAll(async () => {
	await browser?.close();
});

const rep = (kind: ChildKind, n: number): ChildKind[] => Array.from({ length: n }, () => kind);

interface Scenario {
	name: string;
	note: string;
	req: ShapeRequest;
}

const SCENARIOS: Scenario[] = [
	{
		name: "prose control",
		note: "an ordinary note: twelve lines of text",
		req: { kinds: rep("prose", 12) },
	},
	{
		name: "mixed prose note",
		note: "headings, blanks, list items and code lines - all still .cm-line",
		req: {
			kinds: [
				"heading",
				"blank",
				"prose",
				"prose",
				"blank",
				"listItem",
				"listItem",
				"blank",
				"heading",
				"prose",
				"codeLine",
				"codeLine",
			],
		},
	},
	{
		name: "table first, prose after",
		note: "a note that opens with a table, then text",
		req: { kinds: ["tableWidget", ...rep("prose", 11)] },
	},
	{
		name: "twelve table widgets",
		note: "twelve rendered tables before any text line",
		req: { kinds: rep("tableWidget", 12) },
	},
	{
		name: "twelve table lines",
		note: "twelve .cm-line children that each hold a rendered table",
		req: { kinds: rep("tableSourceLine", 12) },
	},
	{
		name: "twelve dataview tables",
		note: "a dashboard note: twelve dataview table blocks",
		req: { kinds: rep("dataviewTable", 12) },
	},
	{
		name: "twelve bases embeds",
		note: "twelve Bases embeds before any text",
		req: { kinds: rep("basesEmbed", 12) },
	},
	{
		name: "image first, prose after",
		note: "a note that opens with an image, then text",
		req: { kinds: ["imageContainer", ...rep("prose", 11)] },
	},
	{
		name: "twelve image blocks",
		note: "a gallery note: twelve image embeds, no text between them",
		req: { kinds: rep("imageContainer", 12) },
	},
	{
		name: "twelve image blocks, img-100",
		note: "the same gallery with Minimal's `cssclasses: img-100`",
		req: { kinds: rep("imageContainer", 12), noteClass: "img-100" },
	},
	{
		name: "twelve image blocks, img-wide",
		note: "the same gallery with Minimal's `cssclasses: img-wide`",
		req: { kinds: rep("imageContainer", 12), noteClass: "img-wide" },
	},
	{
		name: "twelve direct image embeds",
		note: "the embed element itself as the child (`> .cm-content > .image-embed`)",
		req: { kinds: rep("imageDirect", 12) },
	},
	{
		name: "twelve callouts",
		note: "a note built out of callouts",
		req: { kinds: rep("callout", 12) },
	},
	{
		name: "twelve code lines",
		note: "a note that opens with a long fenced code block",
		req: { kinds: rep("codeLine", 12) },
	},
	{
		name: "twelve math blocks",
		note: "a note that opens with twelve display-math blocks",
		req: { kinds: rep("mathBlock", 12) },
	},
	{
		name: "twelve hidden html embeds",
		note: "twelve blocks that render to nothing - the shape a hidden HTML comment takes",
		req: { kinds: rep("htmlEmbedHidden", 12) },
	},
	{
		name: "twelve collapsed markers",
		note: "twelve zero-by-zero block markers",
		req: { kinds: rep("markerCollapsed", 12) },
	},
	{
		name: "widgets only, all degenerate",
		note: "collapsed markers alternating with CodeMirror widget buffers",
		req: {
			kinds: Array.from({ length: 12 }, (_, i) =>
				i % 2 === 0 ? "markerCollapsed" : "widgetBuffer"
			),
		},
	},
	{
		name: "virtualised: gap then prose",
		note: "scrolled mid-document: CodeMirror's cm-gap, then text",
		req: { kinds: ["gap", ...rep("prose", 11)] },
	},
	{
		name: "virtualised: gap then tables",
		note: "scrolled into a run of tables, with the gap above them",
		req: { kinds: ["gap", ...rep("tableWidget", 11)] },
	},
	{
		name: "twelve external images",
		note: "bare `img` children (`> .cm-content > img`)",
		req: { kinds: rep("externalImg", 12) },
	},
	{
		name: "RTL prose control",
		note: "an ordinary RTL note",
		req: { kinds: rep("prose", 12), rtl: true },
	},
	{
		name: "RTL twelve table widgets",
		note: "the table run, in an RTL note",
		req: { kinds: rep("tableWidget", 12), rtl: true },
	},
	{
		name: "RTL twelve external images",
		note: "bare `img` children in an RTL note - the start margin is on the right",
		req: { kinds: rep("externalImg", 12), rtl: true },
	},
	{
		name: "narrow pane, prose",
		note: "a 600px pane, where --max-width (88%) beats --line-width",
		req: { kinds: rep("prose", 12), paneWidth: 600 },
	},
	{
		name: "narrow pane, table widgets",
		note: "the table run in a 600px pane",
		req: { kinds: rep("tableWidget", 12), paneWidth: 600 },
	},
	{
		name: "readable line length off",
		note: "the control for the whole file: no centring at all",
		req: { kinds: rep("prose", 12), readable: false },
	},
	{
		name: "wide cssclass, prose",
		note: "`cssclasses: wide` widens the column itself",
		req: { kinds: rep("prose", 12), noteClass: "wide" },
	},
	{
		name: "img-100 gallery, blank lines",
		note: "the same img-100 gallery with the blank lines Markdown usually puts between blocks",
		req: {
			kinds: Array.from({ length: 12 }, (_, i) =>
				i % 2 === 0 ? "imageContainer" : "blank"
			),
			noteClass: "img-100",
		},
	},
	{
		name: "table run, blank lines",
		note: "tables separated by blank lines - what consecutive Markdown tables actually need",
		req: {
			kinds: Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? "tableWidget" : "blank")),
		},
	},
	{
		name: "hidden html embeds, no text at all",
		note: "the same flat blocks, in a note that holds no text line anywhere",
		req: { kinds: rep("htmlEmbedHidden", 12), tail: false },
	},
	{
		name: "collapsed markers, no text at all",
		note: "zero-by-zero children only: nothing in the viewport can be measured",
		req: { kinds: rep("markerCollapsed", 12), tail: false },
	},
];

const CONTROLS = [
	"prose control",
	"mixed prose note",
	"table first, prose after",
	"twelve bases embeds",
	"image first, prose after",
	"twelve image blocks",
	"twelve direct image embeds",
	"twelve callouts",
	"twelve code lines",
	"twelve math blocks",
	"virtualised: gap then prose",
	"virtualised: gap then tables",
	"RTL prose control",
	"narrow pane, prose",
	"readable line length off",
	"wide cssclass, prose",
	"img-100 gallery, blank lines",
	"table run, blank lines",
];

const WIDE_BLOCKS = [
	"twelve table widgets",
	"twelve dataview tables",
	"RTL twelve table widgets",
	"narrow pane, table widgets",
];

const WIDE_LINES = ["twelve table lines"];

const IMAGE_CLASSES = ["twelve image blocks, img-100", "twelve image blocks, img-wide"];

const FLAT_BLOCKS = ["twelve hidden html embeds", "hidden html embeds, no text at all"];

const NOTHING_MEASURABLE = ["twelve collapsed markers", "widgets only, all degenerate"];

const RESIDUAL = ["collapsed markers, no text at all"];

const NON_DIV = ["twelve external images", "RTL twelve external images"];

const readings = new Map<string, ShapeReading>();

async function measure(name: string): Promise<ShapeReading> {
	const cached = readings.get(name);
	if (cached) return cached;
	const scenario = SCENARIOS.find((s) => s.name === name);
	if (!scenario) throw new Error(`no scenario named ${name}`);
	const reading = await page.evaluate((req) => window.__hwshapes.measure(req), scenario.req);
	readings.set(name, reading);
	return reading;
}

async function measureAll(): Promise<void> {
	for (const scenario of SCENARIOS) await measure(scenario.name);
}

const px = (n: number): string => n.toFixed(2).padStart(9);

describe("the sweep: every shape, measured", () => {
	it("reports origin, column and error for every note shape", async () => {
		await measureAll();
		const rows = SCENARIOS.map((s) => {
			const r = readings.get(s.name);
			if (!r) throw new Error(`unmeasured: ${s.name}`);
			return [
				s.name.padEnd(34),
				px(r.originLeft),
				px(r.columnLeft),
				px(r.error),
				px(r.originWidthOnly - r.columnLeft),
				px(r.originProposed - r.columnLeft),
				String(r.linesInWindow).padStart(5),
				String(r.usableInWindow).padStart(6),
				String(r.linesInDoc).padStart(5),
			].join(" ");
		});
		// eslint-disable-next-line no-console
		console.log(
			[
				`${"shape".padEnd(34)} ${"origin".padStart(9)} ${"column".padStart(9)} ${"error".padStart(9)} ${"errW".padStart(9)} ${"errFix".padStart(9)} lines usable doc`,
				...rows,
			].join("\n")
		);
		expect(readings.size).toBe(SCENARIOS.length);
	});

	it("the ruler is honest: it agrees with a prose line past the scan window", async () => {
		await measureAll();
		for (const scenario of SCENARIOS) {
			const r = readings.get(scenario.name);
			if (!r || r.tailProseLeft === null) continue;
			expect(
				Math.abs(r.tailProseLeft - r.columnLeft),
				`${scenario.name}: tail prose ${r.tailProseLeft} vs ruler ${r.columnLeft}`
			).toBeLessThan(0.5);
		}
	});

	it("every shape is classified: control, defect, or documented residual", () => {
		const classified = new Set([
			...CONTROLS,
			...WIDE_BLOCKS,
			...WIDE_LINES,
			...IMAGE_CLASSES,
			...FLAT_BLOCKS,
			...NOTHING_MEASURABLE,
			...RESIDUAL,
			...NON_DIV,
		]);
		expect([...classified].sort()).toEqual(SCENARIOS.map((s) => s.name).sort());
	});

	it("the scan window this file probes is the one the source scans", async () => {
		const declared = /const SCAN_LIMIT = (\d+);/.exec(originSource.replace(/\r\n/g, "\n"));
		expect(declared, "SCAN_LIMIT declaration not found in ContentOrigin.ts").not.toBeNull();
		expect(declared?.[1]).toBe("12");
	});
});

const at = (name: string): ShapeReading => {
	const reading = readings.get(name);
	if (!reading) throw new Error(`unmeasured scenario: ${name}`);
	return reading;
};

function expectOnColumn(names: string[]): void {
	for (const name of names) {
		const r = at(name);
		expect(
			Math.abs(r.error),
			`${name}: origin ${r.originLeft}, column ${r.columnLeft}`
		).toBeLessThanOrEqual(1);
	}
}

describe("REFUTED: shapes the twelve-child scan already gets right", () => {
	it("eighteen note shapes measure the column to within 1px", async () => {
		await measureAll();
		expectOnColumn(CONTROLS);
	});

	it("a blank line between blocks is what rescues the two worst shapes", async () => {
		await measureAll();
		for (const name of ["img-100 gallery, blank lines", "table run, blank lines"]) {
			expect(at(name).linesInWindow).toBe(6);
			expect(Math.abs(at(name).error)).toBeLessThanOrEqual(1);
		}
	});
});

describe("CONFIRMED: a leading run of wide blocks drags the origin left", () => {
	it("the shapes reproduce: no line in the window, every block left of the column", async () => {
		await measureAll();
		for (const name of WIDE_BLOCKS) {
			const r = at(name);
			expect(r.linesInWindow, name).toBe(0);
			expect(r.usableInWindow, name).toBe(12);
			for (const child of r.window) {
				expect(child.left, `${name}: ${child.cls}`).toBeLessThan(r.columnLeft - 1);
			}
			expect(r.linesInDoc, name).toBeGreaterThanOrEqual(1);
		}
	});

	it("the origin sits on the text column for a run of wide blocks", async () => {
		await measureAll();
		expectOnColumn(WIDE_BLOCKS);
	});
});

describe("CONFIRMED: a leading run of wide LINES poisons the preferred pool", () => {
	it("the shapes reproduce: twelve `.cm-line`s, all of them wide", async () => {
		await measureAll();
		for (const name of WIDE_LINES) {
			const r = at(name);
			expect(r.linesInWindow, name).toBe(12);
			for (const child of r.window) {
				expect(child.isLine, `${name}: ${child.cls}`).toBe(true);
				expect(child.left, `${name}: ${child.cls}`).toBeLessThan(r.columnLeft - 1);
			}
			expect(r.linesInDoc, name).toBe(13);
		}
	});

	it("the origin sits on the text column for a run of wide lines", async () => {
		await measureAll();
		expectOnColumn(WIDE_LINES);
	});
});

describe("CONFIRMED: Minimal's image cssclasses widen the leading blocks", () => {
	it("the shapes reproduce: wide image blocks, no line in the window", async () => {
		await measureAll();
		for (const name of IMAGE_CLASSES) {
			const r = at(name);
			expect(r.linesInWindow, name).toBe(0);
			for (const child of r.window) {
				expect(child.width, `${name}: ${child.cls}`).toBeGreaterThan(r.columnWidth);
				expect(child.left, `${name}: ${child.cls}`).toBeLessThan(r.columnLeft - 1);
			}
		}
		const hundred = at("twelve image blocks, img-100");
		for (const child of hundred.window) {
			expect(child.left, child.cls).toBeCloseTo(hundred.contentLeft, 1);
		}
		expect(hundred.originWidthOnly).toBeCloseTo(hundred.contentLeft, 1);
		expect(hundred.columnLeft - hundred.contentLeft).toBeGreaterThan(100);
	});

	it("the origin sits on the text column under img-100 and img-wide", async () => {
		await measureAll();
		expectOnColumn(IMAGE_CLASSES);
	});
});

describe("CONFIRMED: flat blocks are discarded although their edge is the column", () => {
	it("the shapes reproduce: zero height, full column width, correct left", async () => {
		await measureAll();
		for (const name of FLAT_BLOCKS) {
			const r = at(name);
			for (const child of r.window) {
				expect(child.height, `${name}: ${child.cls}`).toBe(0);
				expect(child.width, `${name}: ${child.cls}`).toBeGreaterThan(0);
				expect(Math.abs(child.left - r.columnLeft), name).toBeLessThan(0.5);
			}
			expect(r.usableInWindow, name).toBe(0);
			expect(Math.abs(r.originWidthOnly - r.columnLeft), name).toBeLessThanOrEqual(1);
		}
	});

	it("the origin sits on the text column for a run of flat blocks", async () => {
		await measureAll();
		expectOnColumn(FLAT_BLOCKS);
	});
});

describe("CONFIRMED: an unmeasurable window falls back to `.cm-content`", () => {
	it("the shapes reproduce: no width in the window, text below it", async () => {
		await measureAll();
		for (const name of NOTHING_MEASURABLE) {
			const r = at(name);
			for (const child of r.window) {
				expect(child.width, `${name}: ${child.cls}`).toBe(0);
			}
			expect(r.usableInWindow, name).toBe(0);
			expect(r.originWidthOnly, name).toBeCloseTo(r.contentLeft, 1);
			expect(r.linesInDoc, name).toBe(1);
		}
	});

	it("the origin sits on the text column when only the window is blank", async () => {
		await measureAll();
		expectOnColumn(NOTHING_MEASURABLE);
	});

	it("the residual, stated: nothing measurable anywhere leaves nothing to measure", async () => {
		await measureAll();
		for (const name of RESIDUAL) {
			const r = at(name);
			expect(r.linesInDoc, name).toBe(0);
			expect(r.usableInWindow, name).toBe(0);
			expect(r.originLeft, name).toBeCloseTo(r.contentLeft, 1);
			expect(r.originProposed, name).toBeCloseTo(r.contentLeft, 1);
		}
	});
});

describe("CONFIRMED mechanism, unattested shape: a non-div child right of the column", () => {
	it("the shape reproduces: a child right of the column wins the maximum", async () => {
		await measureAll();
		for (const name of NON_DIV) {
			const r = at(name);
			expect(r.linesInWindow, name).toBe(0);
			const maxLeft = Math.max(...r.window.map((child) => child.left));
			expect(maxLeft, name).toBeGreaterThan(r.columnLeft + 1);
			expect(r.originWidthOnly, name).toBeCloseTo(maxLeft, 1);
			expect(r.originWidthOnly - r.columnLeft, name).toBeGreaterThan(1);
		}
	});

	it("the origin sits on the text column with a non-div child in the window", async () => {
		await measureAll();
		expectOnColumn(NON_DIV);
	});
});

describe("what a wider scan would cost, counted rather than timed", () => {
	it("the proposal reads no more rects than today's, at any note length", async () => {
		const small = await page.evaluate(() => window.__hwshapes.cost(50));
		const large = await page.evaluate(() => window.__hwshapes.cost(400));
		// eslint-disable-next-line no-console
		console.log("cost:", JSON.stringify({ small, large }));

		expect(small.todayRects).toBeLessThanOrEqual(12);
		expect(large.todayRects).toBeLessThanOrEqual(12);
		expect(small.proposedRects).toBeLessThanOrEqual(12);
		expect(large.proposedRects).toBeLessThanOrEqual(12);
		expect(large.proposedRects).toBe(small.proposedRects);
		expect(large.proposedVisited).toBe(400);
	});
});
