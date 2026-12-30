import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { Reading, SweepConfig } from "./minimalSweepPage";
import { fontZoomFactor, noteToVisual, visualToNote } from "../../src/inline/ZoomScale";

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

const LINE_WIDTH_VARS = `
body {
  --line-width: 40rem;
  --max-width: 88%;
}
body {
  --line-width-wide:calc(var(--line-width) + 12.5%);
}
`;

const CONTENT_MARGIN_VARS = `
body {
  --content-margin: auto;
  --content-margin-start: max(
  	calc(50% - var(--line-width)/2),
  	calc(50% - var(--max-width)/2) );
  --content-line-width: min(var(--line-width), var(--max-width));
  --map-header-padding: 2px;
}
`;

const SCROLLER_RULE = `
.markdown-source-view.mod-cm6 .cm-scroller {
  padding-inline-end: 0;
  padding-inline-start: 0;
}
`;

const COLUMN_RULE = `
.markdown-source-view.mod-cm6.is-readable-line-width .cm-content,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-sizer {
  max-width: 100%;
  width: 100%;
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > div,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-sizer > .inline-title,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-sizer > .embedded-backlinks,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-sizer > .metadata-container {
  max-width: var(--max-width);
  width: var(--line-width);
  margin-inline: var(--content-margin) !important;
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > *:not(div) {
  max-width: var(--content-line-width);
  margin-inline-start: var(--content-margin-start) !important;
}
`;

const FILE_MARGINS_RULE = `
.is-readable-line-width {
  --file-margins: 1rem 0 0 0;
}
`;

const CONTAINER_VARS = `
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
  --container-chart-width: var(--line-width);
  --container-chart-max-width: var(--max-width);
  --chart-max-width: none;
  --chart-width: auto;
  --container-map-width: var(--line-width);
  --container-map-max-width: var(--max-width);
  --map-max-width: none;
  --map-width: auto;
  --container-iframe-width: var(--line-width);
  --container-iframe-max-width: var(--max-width);
  --iframe-max-width: none;
  --iframe-width: auto;
}
`;

const WIDE_MAX_HELPERS = `
body .wide {
  --line-width: var(--line-width-wide);
  --container-table-width: var(--line-width-wide);
  --container-dataview-table-width: var(--line-width-wide);
  --container-img-width: var(--line-width-wide);
  --container-iframe-width: var(--line-width-wide);
  --container-map-width: var(--line-width-wide);
  --container-chart-width: var(--line-width-wide);
}
body .max {
  --line-width: var(--max-width);
  --container-table-width: var(--max-width);
  --container-dataview-table-width: var(--max-width);
  --container-img-width: var(--max-width);
  --container-iframe-width: var(--max-width);
  --container-map-width: var(--max-width);
  --container-chart-width: var(--max-width);
}
`;

const TABLE_VARS = `
body {
  --table-drag-space: 16px;
  --container-table-margin: calc(var(--content-margin-start) - var(--table-drag-space));
  --container-table-width: calc(var(--line-width) + var(--table-drag-space)*2);
  --table-drag-padding: var(--table-drag-space);
}
`;

const MAXIMIZE_TABLES = `
.maximize-tables-auto {
  --container-table-max-width: 100%;
  --container-table-width: 100%;
  --container-dataview-table-width: 100%;
  --container-table-margin: 0;
  --table-drag-padding: var(--table-drag-space) 0;
  --table-max-width: 100%;
  --table-margin: var(--content-margin-start) auto;
  --table-width: auto;
}
.maximize-tables {
  --container-table-max-width: 100%;
  --container-table-width: 100%;
  --container-table-margin: 0;
  --table-drag-padding: var(--table-drag-space) 0;
  --table-min-width: min(var(--line-width), var(--max-width));
  --table-max-width: 100%;
  --table-margin: auto;
  --table-width: auto;
  --table-edge-cell-padding-first: 8px;
  --table-edge-cell-padding-last: 8px;
  --table-wrapper-width: auto;
}
`;

const TABLE_HELPERS = `
.table-wide,
.table-max,
.table-100 {
  --table-max-width: 100%;
  --table-width: 100%;
}
.table-wide {
  --container-table-width: var(--line-width-wide);
  --container-dataview-table-width: var(--line-width-wide);
  --container-table-margin: auto;
  --table-edge-cell-padding-first: 0px;
}
.table-max {
  --container-table-width: var(--max-width);
  --container-table-max-width: calc(var(--max-width) + var(--table-drag-space)*2);
  --container-dataview-table-width: var(--max-width);
  --container-table-margin: auto;
  --table-edge-cell-padding-first: 0px;
  --table-margin: 0;
}
.table-100 {
  --container-table-width: 100%;
  --container-dataview-table-width: 100%;
  --container-table-max-width: 100%;
  --container-table-margin: 0;
  --table-edge-cell-padding-first: 16px;
  --table-edge-cell-padding-last: 16px;
  --table-margin: 0;
  --table-drag-padding: var(--table-drag-space) 0;
  --table-wrapper-width: min(fit-content, 100%);
}
`;

const IMG_HELPERS = `
.img-wide,
.img-max,
.img-100 {
  --img-max-width: 100%;
  --img-width: 100%;
}
.img-wide {
  --container-img-width: var(--line-width-wide);
  --img-line-width: var(--line-width-wide);
  --img-margin-start: calc(50% - var(--line-width-wide)/2);
}
.img-max {
  --container-img-width: var(--max-width);
  --img-line-width: var(--max-width);
  --img-margin-start: calc(50% - var(--max-width)/2);
}
.img-100 {
  --container-img-width: 100%;
  --container-img-max-width: 100%;
  --img-line-width: 100%;
  --img-margin-start:0;
}
`;

const BLOCK_RULES = `
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content .cm-table-widget,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > div:has(table) {
  width: var(--container-table-width);
  max-width: var(--container-table-max-width);
  margin-inline: var(--container-table-margin) !important;
  padding-inline-start: var(--table-drag-padding);
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content table {
  width: var(--table-width);
  max-width: var(--table-max-width);
  margin-inline: var(--table-margin);
  min-width: var(--table-min-width);
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > .image-embed,
.markdown-source-view.mod-cm6.is-readable-line-width .cm-contentContainer.cm-contentContainer > .cm-content > div:has(.image-embed) {
  width: var(--container-img-width);
  max-width: var(--container-img-max-width);
}
`;

const MINIMAL_CSS = [
	LINE_WIDTH_VARS,
	CONTENT_MARGIN_VARS,
	SCROLLER_RULE,
	COLUMN_RULE,
	FILE_MARGINS_RULE,
	CONTAINER_VARS,
	WIDE_MAX_HELPERS,
	TABLE_VARS,
	MAXIMIZE_TABLES,
	TABLE_HELPERS,
	IMG_HELPERS,
	BLOCK_RULES,
].join("\n");

const STOCK_APP_CSS = `
body {
  --size-4-2: 8px;
  --size-4-5: 20px;
  --size-4-8: 32px;
  --file-margins: var(--size-4-8);
  --font-text-size: 16px;
  --editor-font-size: 16px;
  --file-line-width: 700px;
}
.markdown-source-view.mod-cm6 .cm-scroller { padding: var(--file-margins); }
`;

const STOCK_READABLE_RULE = `
.markdown-source-view.mod-cm6.is-readable-line-width .cm-content {
  max-width: var(--file-line-width);
  margin: 0 auto;
}
`;

const FIXTURE_CSS = `
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; }
.cm-content { line-height: 1.5; }
.cm-line { min-height: 1.5em; }
.internal-embed.image-embed { display: block; height: 120px; background: #eee; }
.cm-scroller { position: relative; }
.handwriting-ink-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
`;

let bundled: string | null = null;

async function pageBundle(): Promise<string> {
	if (bundled) return bundled;
	const out = await build({
		entryPoints: [here("./minimalSweepPage.ts")],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
	});
	const file = out.outputFiles[0];
	if (!file) throw new Error("esbuild produced no output for minimalSweepPage.ts");
	bundled = file.text;
	return bundled;
}

interface OpenOptions {
	css?: string;
	deviceScaleFactor?: number;
}

async function openSweep(browser: Browser, opts: OpenOptions = {}): Promise<Page> {
	const page = await browser.newPage({
		viewport: { width: 1500, height: 900 },
		...(opts.deviceScaleFactor === undefined
			? {}
			: { deviceScaleFactor: opts.deviceScaleFactor }),
	});
	await page.setContent("<!doctype html><meta charset=utf-8><title>minimal sweep</title>");
	await page.addStyleTag({ content: FIXTURE_CSS });
	await page.addStyleTag({ content: STOCK_APP_CSS });
	await page.addStyleTag({ content: opts.css ?? MINIMAL_CSS });
	await page.addScriptTag({ content: await pageBundle() });
	return page;
}

const BASE: SweepConfig = {
	shape: "prose",
	lineWidth: "40rem",
	maxWidth: "88%",
	viewClasses: [],
	bodyClasses: [],
	paneWidth: 1400,
	fontSize: "16px",
	readable: true,
	editorScale: 1,
};

const cfg = (over: Partial<SweepConfig> = {}): SweepConfig => ({ ...BASE, ...over });

async function read(page: Page, c: SweepConfig): Promise<Reading> {
	return page.evaluate((x) => window.__hwmin.apply(x), c);
}

async function toggle(page: Page, c: SweepConfig): Promise<{ off: Reading; on: Reading }> {
	const off = await read(page, { ...c, readable: false });
	const on = await read(page, { ...c, readable: true });
	return { off, on };
}

const noteXof = (clientX: number, origin: number, scale: number): number =>
	visualToNote(clientX - origin, scale);
const paintedXof = (noteX: number, origin: number, scale: number): number =>
	origin + noteToVisual(noteX, scale);

const totalScale = (r: Reading, refFontPx: number): number =>
	r.cssScale * fontZoomFactor(r.fontPx, refFontPx);

interface Row {
	name: string;
	helper: string;
	originError: number;
	paintError: number;
	columnMove: number;
	colWidth: number;
	contentWidth: number;
	detail: string;
}

const geom = (r: Reading, helper = ""): Pick<Row, "helper" | "colWidth" | "contentWidth"> => ({
	helper,
	colWidth: r.textWidth,
	contentWidth: r.contentWidth,
});

const TOL = 1;

const table = (title: string, rows: Row[]): void => {
	const lines = rows.map(
		(r) =>
			`  ${r.name.padEnd(52)} origin ${r.originError.toFixed(2).padStart(9)}  ` +
			`paint ${r.paintError.toFixed(2).padStart(9)}  move ${r.columnMove.toFixed(2).padStart(9)}  ${r.detail}`
	);
	// eslint-disable-next-line no-console
	console.log(`\n${title}\n${lines.join("\n")}`);
};

let browser: Browser;
beforeAll(async () => {
	browser = await chromium.launch();
});
afterAll(async () => {
	await browser?.close();
});

const LINE_WIDTHS = ["30rem", "40rem", "50rem", "100%"];
const MAX_WIDTHS = ["80%", "88%", "100%"];
const CLASS_CASES: { name: string; viewClasses: string[]; bodyClasses: string[] }[] = [
	{ name: "(none)", viewClasses: [], bodyClasses: [] },
	{ name: "wide", viewClasses: ["wide"], bodyClasses: [] },
	{ name: "max", viewClasses: ["max"], bodyClasses: [] },
	{ name: "table-wide", viewClasses: ["table-wide"], bodyClasses: [] },
	{ name: "table-max", viewClasses: ["table-max"], bodyClasses: [] },
	{ name: "table-100", viewClasses: ["table-100"], bodyClasses: [] },
	{ name: "img-wide", viewClasses: ["img-wide"], bodyClasses: [] },
	{ name: "img-max", viewClasses: ["img-max"], bodyClasses: [] },
	{ name: "img-100", viewClasses: ["img-100"], bodyClasses: [] },
	{ name: "body.maximize-tables", viewClasses: [], bodyClasses: ["maximize-tables"] },
	{ name: "body.maximize-tables-auto", viewClasses: [], bodyClasses: ["maximize-tables-auto"] },
];
const PANES = [1400, 760];

async function sweepMatrix(page: Page): Promise<Row[]> {
	const rows: Row[] = [];
	for (const lineWidth of LINE_WIDTHS) {
		for (const maxWidth of MAX_WIDTHS) {
			for (const cc of CLASS_CASES) {
				for (const paneWidth of PANES) {
					const c = cfg({
						lineWidth,
						maxWidth,
						viewClasses: cc.viewClasses,
						bodyClasses: cc.bodyClasses,
						paneWidth,
					});
					const { off, on } = await toggle(page, c);
					const scaleOff = totalScale(off, off.fontPx);
					const scaleOn = totalScale(on, off.fontPx);
					const noteX = noteXof(off.wordLeft, off.originLeft, scaleOff);
					const painted = paintedXof(noteX, on.originLeft, scaleOn);
					rows.push({
						name: `${lineWidth}/${maxWidth}/${cc.name}/${paneWidth}px`,
						helper: cc.name === "(none)" ? "" : cc.name,
						originError: on.originLeft - on.textLeft,
						paintError: painted - on.wordLeft,
						columnMove: on.textLeft - off.textLeft,
						colWidth: on.textWidth,
						contentWidth: on.contentWidth,
						detail:
							`col ${on.textLeft.toFixed(1)} w ${on.textWidth.toFixed(1)} ` +
							`content ${on.contentLeft.toFixed(1)}/${on.contentWidth.toFixed(1)} ` +
							`tbl ${on.tableLeft?.toFixed(1) ?? "-"} img ${on.imgLeft?.toFixed(1) ?? "-"}`,
					});
				}
			}
		}
	}
	return rows;
}

describe("A. the Minimal settings matrix, ordinary prose", () => {
	let rows: Row[];
	beforeAll(async () => {
		const page = await openSweep(browser);
		rows = await sweepMatrix(page);
		await page.close();
		table("A. matrix, cells past the one-pixel tolerance", rows.filter((r) => Math.abs(r.originError) > TOL || Math.abs(r.paintError) > TOL));
		table("A. matrix, shipped defaults", rows.filter((r) => r.name.startsWith("40rem/88%/")));
	}, 180_000);

	it("preconditions: every cell really is a Minimal cell that moves", () => {
		expect(rows.length).toBe(
			LINE_WIDTHS.length * MAX_WIDTHS.length * CLASS_CASES.length * PANES.length
		);
		const moved = rows.filter((r) => Math.abs(r.columnMove) > TOL);
		const flat = rows.filter((r) => Math.abs(r.columnMove) <= TOL);
		expect(moved.length).toBeGreaterThan(200);
		for (const r of flat) expect(r.colWidth).toBeCloseTo(r.contentWidth, 1);
	});

	it("outside the wide/max helpers, origin and ink are exact in every cell", () => {
		const scoped = rows.filter((r) => r.helper !== "wide" && r.helper !== "max");
		expect(scoped.length).toBe(rows.length - LINE_WIDTHS.length * MAX_WIDTHS.length * 2 * PANES.length);
		expect(scoped.filter((r) => Math.abs(r.originError) > TOL).map((r) => r.name)).toEqual([]);
		expect(scoped.filter((r) => Math.abs(r.paintError) > TOL).map((r) => r.name)).toEqual([]);
	});

	it("mechanism: under wide/max the table line lands RIGHT of the text column", async () => {
		const page = await openSweep(browser);
		const wide = await read(page, cfg({ viewClasses: ["wide"] }));
		const max = await read(page, cfg({ viewClasses: ["max"] }));
		const none = await read(page, cfg());
		await page.close();

		expect(none.tableLeft).toBeCloseTo(none.textLeft - 16, 1);
		expect(none.originLeft).toBeCloseTo(none.textLeft, 1);

		expect(wide.textWidth).toBeGreaterThan(none.textWidth + 100);
		expect(wide.textLeft).toBeLessThan(none.textLeft - 50);
		expect(wide.tableLeft).toBeCloseTo(none.textLeft - 16, 1);
		expect(wide.tableLeft as number).toBeGreaterThan(wide.textLeft + 50);

		expect(max.tableLeft).toBeCloseTo(none.textLeft - 16, 1);
		expect(max.tableLeft as number).toBeGreaterThan(max.textLeft + 200);
	}, 120_000);

	it("CONFIRMED: contentOriginLeft equals the visible text column in every cell", () => {
		const bad = rows.filter((r) => Math.abs(r.originError) > TOL);
		expect(bad.map((r) => r.name)).toEqual([]);
	});

	it("CONFIRMED: the reduced paint law survives the toggle in every cell", () => {
		const bad = rows.filter((r) => Math.abs(r.paintError) > TOL);
		expect(bad.map((r) => r.name)).toEqual([]);
	});
});

describe("B. Windows display scaling (deviceScaleFactor)", () => {
	it("1, 1.25, 1.5 and 2 are the same geometry to the pixel", async () => {
		const rows: Row[] = [];
		for (const dpr of [1, 1.25, 1.5, 2]) {
			const page = await openSweep(browser, { deviceScaleFactor: dpr });
			for (const cc of CLASS_CASES.slice(0, 3)) {
				for (const paneWidth of PANES) {
					const c = cfg({
						viewClasses: cc.viewClasses,
						bodyClasses: cc.bodyClasses,
						paneWidth,
					});
					const { off, on } = await toggle(page, c);
					const scaleOff = totalScale(off, off.fontPx);
					const scaleOn = totalScale(on, off.fontPx);
					const noteX = noteXof(off.wordLeft, off.originLeft, scaleOff);
					rows.push({
						name: `dpr ${dpr} / ${cc.name} / ${paneWidth}px`,
						helper: cc.name === "(none)" ? "" : cc.name,
						originError: on.originLeft - on.textLeft,
						paintError: paintedXof(noteX, on.originLeft, scaleOn) - on.wordLeft,
						columnMove: on.textLeft - off.textLeft,
						colWidth: on.textWidth,
						contentWidth: on.contentWidth,
						detail: `cssScale ${on.cssScale.toFixed(4)} col ${on.textLeft.toFixed(2)}`,
					});
				}
			}
			await page.close();
		}
		table("B. device scale factor", rows);

		for (const r of rows) expect(Math.abs(r.columnMove)).toBeGreaterThan(TOL);

		const perDpr = [1, 1.25, 1.5, 2].map((d) => rows.filter((r) => r.name.startsWith(`dpr ${d} /`)));
		const first = perDpr[0];
		if (!first) throw new Error("no dpr 1 rows");
		for (const set of perDpr.slice(1)) {
			expect(set.length).toBe(first.length);
			for (let i = 0; i < set.length; i++) {
				const a = first[i];
				const b = set[i];
				if (!a || !b) throw new Error("dpr row mismatch");
				expect(b.originError).toBeCloseTo(a.originError, 4);
				expect(b.colWidth).toBeCloseTo(a.colWidth, 4);
			}
		}
		const plain = rows.filter((r) => r.helper === "");
		expect(plain.filter((r) => Math.abs(r.originError) > TOL).map((r) => r.name)).toEqual([]);
		expect(plain.filter((r) => Math.abs(r.paintError) > TOL).map((r) => r.name)).toEqual([]);
	}, 180_000);
});

describe("C. a font-size change on .cm-content", () => {
	it("does not move Minimal's rem column, and the origin agrees at every size", async () => {
		const page = await openSweep(browser);
		const rows: Row[] = [];
		const base = await read(page, cfg({ fontSize: "16px" }));
		for (const fontSize of ["12px", "16px", "20px", "26px"]) {
			const r = await read(page, cfg({ fontSize }));
			const noteX = noteXof(base.wordLeft, base.originLeft, totalScale(base, base.fontPx));
			rows.push({
				name: `font ${fontSize}`,
				...geom(r),
				originError: r.originLeft - r.textLeft,
				paintError: paintedXof(noteX, r.originLeft, totalScale(r, base.fontPx)) - r.wordLeft,
				columnMove: r.textLeft - base.textLeft,
				detail:
					`col ${r.textLeft.toFixed(2)} w ${r.textWidth.toFixed(2)} ` +
					`fontZoom ${fontZoomFactor(r.fontPx, base.fontPx).toFixed(4)} ` +
					`word ${r.wordLeft.toFixed(2)}`,
			});
		}
		await page.close();
		table("C. font zoom", rows);

		expect(rows.filter((r) => Math.abs(r.originError) > TOL).map((r) => r.name)).toEqual([]);
		for (const r of rows) expect(Math.abs(r.columnMove)).toBeLessThanOrEqual(TOL);
	}, 120_000);
});

describe("D. a CSS transform on .cm-editor", () => {
	it("origin and scale come from one frame, so the toggle still lands", async () => {
		const page = await openSweep(browser);
		const rows: Row[] = [];
		for (const editorScale of [1, 1.25, 1.75]) {
			const { off, on } = await toggle(page, cfg({ editorScale }));
			const scaleOff = totalScale(off, off.fontPx);
			const scaleOn = totalScale(on, off.fontPx);
			const noteX = noteXof(off.wordLeft, off.originLeft, scaleOff);
			rows.push({
				name: `editor scale ${editorScale}`,
				...geom(on),
				originError: on.originLeft - on.textLeft,
				paintError: paintedXof(noteX, on.originLeft, scaleOn) - on.wordLeft,
				columnMove: on.textLeft - off.textLeft,
				detail: `cssScale ${on.cssScale.toFixed(4)} noteX ${noteX.toFixed(2)}`,
			});
		}
		await page.close();
		table("D. transform zoom", rows);
		const scaled = rows.filter((r) => r.name !== "editor scale 1");
		expect(scaled.length).toBe(2);
		for (const r of scaled) expect(r.detail).not.toContain("cssScale 1.0000");
		expect(rows.filter((r) => Math.abs(r.originError) > TOL).map((r) => r.name)).toEqual([]);
		expect(rows.filter((r) => Math.abs(r.paintError) > TOL).map((r) => r.name)).toEqual([]);
	}, 120_000);
});

describe("E. a viewport whose scanned children are all wide block lines", () => {
	let img100: { off: Reading; on: Reading };
	let imgDefault: { off: Reading; on: Reading };
	let tableDefault: { off: Reading; on: Reading };
	let mixed: { off: Reading; on: Reading };

	beforeAll(async () => {
		const page = await openSweep(browser);
		img100 = await toggle(page, cfg({ shape: "gallery-img", viewClasses: ["img-100"] }));
		imgDefault = await toggle(page, cfg({ shape: "gallery-img" }));
		tableDefault = await toggle(page, cfg({ shape: "gallery-table" }));
		mixed = await toggle(page, cfg({ shape: "gallery-mixed", viewClasses: ["img-100"] }));
		await page.close();
		const eRow = (name: string, t: { off: Reading; on: Reading }, helper: string): Row => {
			const noteX = noteXof(t.off.wordLeft, t.off.originLeft, totalScale(t.off, t.off.fontPx));
			return {
				name,
				...geom(t.on, helper),
				originError: t.on.originLeft - t.on.textLeft,
				paintError:
					paintedXof(noteX, t.on.originLeft, totalScale(t.on, t.off.fontPx)) - t.on.wordLeft,
				columnMove: t.on.textLeft - t.off.textLeft,
				detail:
					`origin ${t.on.originLeft.toFixed(2)} col ${t.on.textLeft.toFixed(2)} ` +
					`img ${t.on.imgLeft?.toFixed(2) ?? "-"} tbl ${t.on.tableLeft?.toFixed(2) ?? "-"}`,
			};
		};
		table("E. wide-block viewports", [
			eRow("gallery-img + img-100", img100, "img-100"),
			eRow("gallery-img + default Minimal", imgDefault, ""),
			eRow("gallery-table + default Minimal", tableDefault, ""),
			eRow("gallery-mixed + img-100 (control)", mixed, "img-100"),
		]);
	}, 120_000);

	it("setup: the scan window really is closed before any text line", () => {
		expect(img100.on.childCount).toBeGreaterThan(12);
		expect(tableDefault.on.childCount).toBeGreaterThan(12);
		expect(img100.on.textLeft).toBeGreaterThan(img100.on.contentLeft + 100);
		expect(tableDefault.on.textLeft).toBeGreaterThan(tableDefault.on.contentLeft + 100);
		expect(img100.on.imgLeft).toBeCloseTo(img100.on.contentLeft, 1);
		expect(tableDefault.on.tableLeft).toBeCloseTo(tableDefault.on.textLeft - 16, 1);
	});

	it("control: with one ordinary line co-visible the maximum rule picks the column", () => {
		expect(mixed.on.imgLeft).toBeCloseTo(mixed.on.contentLeft, 1);
		expect(mixed.on.originLeft).toBeCloseTo(mixed.on.textLeft, 1);
	});

	it("an image line under DEFAULT Minimal sits on the column, so default galleries are safe", () => {
		expect(imgDefault.on.imgLeft).toBeCloseTo(imgDefault.on.textLeft, 1);
		expect(imgDefault.on.originLeft).toBeCloseTo(imgDefault.on.textLeft, 1);
	});

	it(
		"CONFIRMED (img-100): the origin follows the images, not the text column",
		() => {
			expect(img100.on.originLeft).toBeCloseTo(img100.on.textLeft, 1);
		}
	);

	it(
		"CONFIRMED (default Minimal, tables): the origin is short by --table-drag-space",
		() => {
			expect(tableDefault.on.originLeft).toBeCloseTo(tableDefault.on.textLeft, 1);
		}
	);
});

describe("F. stock Obsidian, the same sweep", () => {
	it("the origin stays on .cm-content's own left, wide blocks and all", async () => {
		const page = await openSweep(browser, {
			css: [STOCK_READABLE_RULE, LINE_WIDTH_VARS].join("\n"),
		});
		const prose = await toggle(page, cfg());
		const gallery = await read(page, cfg({ shape: "gallery-img" }));
		await page.close();
		expect(Math.abs(prose.on.contentLeft - prose.off.contentLeft)).toBeGreaterThan(100);
		expect(prose.off.originLeft).toBeCloseTo(prose.off.contentLeft, 1);
		expect(prose.on.originLeft).toBeCloseTo(prose.on.contentLeft, 1);
		expect(prose.on.originLeft).toBeCloseTo(prose.on.textLeft, 1);
		expect(gallery.originLeft).toBeCloseTo(gallery.textLeft, 1);
	}, 120_000);
});

describe("G. ordinary lines carrying an inline image embed", () => {
	let wide: Reading;
	let stockish: Reading;

	beforeAll(async () => {
		const page = await openSweep(browser);
		wide = await read(page, cfg({ shape: "inline-img", viewClasses: ["wide"] }));
		stockish = await read(page, cfg({ shape: "inline-img" }));
		await page.close();
		table("G. inline image embeds", [
			{
				name: "inline-img + wide",
				...geom(wide, "wide"),
				originError: wide.originLeft - wide.textLeft,
				paintError: 0,
				columnMove: 0,
				detail:
					`origin ${wide.originLeft.toFixed(2)} col ${wide.textLeft.toFixed(2)} ` +
					`tbl ${wide.tableLeft?.toFixed(2) ?? "-"}`,
			},
			{
				name: "inline-img + default Minimal",
				...geom(stockish, ""),
				originError: stockish.originLeft - stockish.textLeft,
				paintError: 0,
				columnMove: 0,
				detail:
					`origin ${stockish.originLeft.toFixed(2)} col ${stockish.textLeft.toFixed(2)} ` +
					`tbl ${stockish.tableLeft?.toFixed(2) ?? "-"}`,
			},
		]);
	}, 120_000);

	it("setup: the hazard is present - a wide table line right of the column", () => {
		expect(wide.tableLeft).not.toBeNull();
		expect(wide.tableLeft ?? 0).toBeGreaterThan(wide.textLeft + 1);
		expect(wide.childCount).toBe(13);
		expect(wide.scannedLines).toBe(12);
	});

	it("the origin is the text column, not the wide table line beside it", () => {
		expect(wide.originLeft).toBeCloseTo(wide.textLeft, 1);
	});

	it("holds under default Minimal too, where the table sits LEFT of the text", () => {
		expect(stockish.originLeft).toBeCloseTo(stockish.textLeft, 1);
	});
});
