import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import type { ColumnReading } from "./columnPage";

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

const LINE_WIDTH_VARS = `
body { --line-width: 40rem; --max-width: 88%; }
`;

const CONTENT_MARGIN_VARS = `
body {
  --content-margin: auto;
  --content-margin-start: max(
    calc(50% - var(--line-width)/2),
    calc(50% - var(--max-width)/2) );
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

const MINIMAL_CSS = [
  LINE_WIDTH_VARS,
  CONTENT_MARGIN_VARS,
  COLUMN_RULE,
  TABLE_VARS,
  WIDE_BLOCK_RULE,
].join("\n");

const STOCK_CSS = `
body { --file-line-width: 700px; }
.markdown-source-view.mod-cm6.is-readable-line-width .cm-content {
  max-width: var(--file-line-width);
  margin: 0 auto;
}
`;

const RESET_CSS = `
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; }
`;

let bundled: string | null = null;

async function pageBundle(): Promise<string> {
  if (bundled) return bundled;
  const out = await build({
    entryPoints: [here("./columnPage.ts")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
  });
  const file = out.outputFiles[0];
  if (!file) throw new Error("esbuild produced no output for columnPage.ts");
  bundled = file.text;
  return bundled;
}

async function openColumnPage(browser: Browser, css: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.setContent("<!doctype html><meta charset=utf-8><title>content origin</title>");
  await page.addStyleTag({ content: RESET_CSS });
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: await pageBundle() });
  await page.evaluate(() => window.__hwcol.build());
  return page;
}

async function readColumn(page: Page, readable: boolean, paneWidth: number): Promise<ColumnReading> {
  return page.evaluate(
    (args) => {
      window.__hwcol.setPaneWidth(args.paneWidth);
      window.__hwcol.setReadable(args.readable);
      return window.__hwcol.read();
    },
    { readable, paneWidth }
  );
}

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

describe("Minimal: readable-line-width moves the column without moving .cm-content", () => {
  it("RED, demonstrated: the pre-1.4.9 measurement does not track the column", async () => {
    const page = await openColumnPage(browser, MINIMAL_CSS);
    const off = await readColumn(page, false, 1400);
    const on = await readColumn(page, true, 1400);
    await page.close();

    // eslint-disable-next-line no-console
    console.log("Minimal, readable OFF:", JSON.stringify(off));
    // eslint-disable-next-line no-console
    console.log("Minimal, readable ON: ", JSON.stringify(on));

    expect(on.textLeft - off.textLeft).toBeGreaterThan(100);

    expect(Math.abs(on.contentLeft - off.contentLeft)).toBeLessThan(0.5);
  });

  it("GREEN: contentOriginLeft tracks the column in both states", async () => {
    const page = await openColumnPage(browser, MINIMAL_CSS);
    const off = await readColumn(page, false, 1400);
    const on = await readColumn(page, true, 1400);
    await page.close();

    expect(off.originLeft).toBeCloseTo(off.textLeft, 1);
    expect(on.originLeft).toBeCloseTo(on.textLeft, 1);
    expect(on.originLeft - off.originLeft).toBeGreaterThan(100);
  });

  it("a wider block (a table line) starts left of the column and is ignored", async () => {
    const page = await openColumnPage(browser, MINIMAL_CSS);
    const on = await readColumn(page, true, 1400);
    await page.close();

    expect(on.wideLeft).toBeLessThan(on.textLeft - 1);
    expect(on.originLeft).toBeCloseTo(on.textLeft, 1);
  });

  it("the collapsed block marker (zero-size) cannot drag the origin to a point", async () => {
    const page = await openColumnPage(browser, MINIMAL_CSS);
    const on = await readColumn(page, true, 1400);
    await page.close();

    expect(on.markerWidth).toBe(0);
    expect(on.markerHeight).toBe(0);
    expect(on.originLeft).toBeCloseTo(on.textLeft, 1);
  });
});

describe("stock Obsidian: the two readings are the same number, to the pixel", () => {
  it("contentOriginLeft equals .cm-content's own left in both readable states", async () => {
    const page = await openColumnPage(browser, STOCK_CSS);
    const off = await readColumn(page, false, 1400);
    const on = await readColumn(page, true, 1400);
    await page.close();

    expect(Math.abs(on.contentLeft - off.contentLeft)).toBeGreaterThan(100);

    expect(off.originLeft).toBeCloseTo(off.contentLeft, 1);
    expect(on.originLeft).toBeCloseTo(on.contentLeft, 1);
  });
});
