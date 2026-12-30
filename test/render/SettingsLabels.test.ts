import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import rawStyles from "../../styles.css?raw";
import { BOX_SIZING_RESET, launch } from "./harness";

const LABELS = ["Toolbar", "Zoom", "Colors", "Page", "Files", "Storage", "Modes", "Ink", "Pen", "Commands", "Developer"];

const hostCss = `:root { --font-ui-medium: 15px; --font-semibold: 600; --font-bold: 700; --size-4-2: 8px; --size-4-3: 12px;
	--size-4-4: 16px; --size-4-6: 24px; --size-4-8: 32px; --setting-item-name-size: 15px; --line-height-tight: 1.3;
	--setting-group-heading-size: var(--font-ui-medium); --setting-group-heading-weight: var(--font-semibold); }
body { margin: 0; font-family: Arial, sans-serif; font-size: 16px; }
.setting-item{position:relative;display:flex;align-items:flex-start;row-gap:var(--size-4-3);padding:var(--size-4-4);margin-bottom:var(--size-4-2)}
.setting-item-info{flex:1 1 auto;min-width:0}
.setting-item-name{font-size:var(--setting-item-name-size);line-height:var(--line-height-tight);text-overflow:ellipsis;overflow:hidden}
.setting-group+.setting-group{margin-top:var(--size-4-6)}
.setting-group .setting-group-search:empty{display:none}
.setting-group .setting-items:empty{display:none}
.setting-group .setting-item-heading{padding:0 var(--size-4-4);flex-wrap:wrap;background-color:transparent;margin-bottom:var(--size-4-4)}
.setting-item+div>.setting-item-heading,.setting-item+.setting-item-heading{margin-top:.75em}
.setting-item-heading{align-items:center;border:none;background-color:transparent;font-size:var(--setting-group-heading-size);font-weight:var(--setting-group-heading-weight);padding:0 var(--size-4-4);margin:0 0 var(--size-4-4)}
.setting-item-heading .setting-item-name{font-size:var(--setting-group-heading-size);font-weight:var(--setting-group-heading-weight)}`;

type Painted = { kind: "heading" | "row"; text: string; top: number; bottom: number; size: number };

let browser: Browser;
let page: Page;
let bundle: string;

beforeAll(async () => {
	browser = await launch();
	const out = await build({
		entryPoints: [fileURLToPath(new URL("./settingsLabelsPage.ts", import.meta.url))],
		bundle: true,
		write: false,
		format: "iife",
		platform: "browser",
		target: "es2022",
		alias: { obsidian: fileURLToPath(new URL("./settingsLabelsObsidian.ts", import.meta.url)) },
	});
	page = await browser.newPage({ viewport: { width: 700, height: 900 } });
	await page.setContent("<!doctype html><meta charset=utf-8><title>settings labels</title>");
	await page.addStyleTag({ content: BOX_SIZING_RESET });
	await page.addStyleTag({ content: hostCss });
	await page.addStyleTag({ content: rawStyles });
	bundle = out.outputFiles[0]!.text;
	await page.addScriptTag({ content: bundle });
	await page.evaluate(() => window.__labels.build());
}, 60_000);

afterAll(async () => {
	await browser?.close();
});

for (const [painter, id] of [["the 1.12 painter", "p112"], ["the 1.13 renderer", "p113"]] as const) {
	describe(`the big labels on ${painter}`, () => {
		const read = (): Promise<Painted[]> => page.evaluate((root) => window.__labels.painted(root), id);

		it("draws each label once, in the page's order", async () => {
			const drawn = await read();
			expect(drawn.filter((d) => LABELS.includes(d.text)).map((d) => d.text)).toEqual(LABELS);
		});

		it("draws the support line apart, last: in a box of its own, no other row or heading in it, clear space above it", async () => {
			const s = await page.evaluate((root) => window.__labels.support(root), id);
			expect(s.after, "rows drawn after it").toBe(0);
			expect(s.grouped, "a group of its own round it").toBe(true);
			expect(s.others, `rows or headings sharing its box, the row above it "${s.above}"`).toEqual([]);
			expect(s.gap, `space above it, under "${s.above}"`).toBeGreaterThanOrEqual(24);
		});

		it("draws each label above its first heading or row", async () => {
			const drawn = await read();
			for (const word of LABELS) {
				const at = drawn.findIndex((d) => d.text === word);
				expect(at, word).toBeGreaterThan(-1);
				const label = drawn[at]!;
				const next = drawn[at + 1];
				expect(label.bottom - label.top, `${word} is drawn`).toBeGreaterThan(0);
				if (next) expect(next.top, `${word} sits above ${next.text}`).toBeGreaterThanOrEqual(label.bottom);
			}
		});

		it("draws no small heading, no Advanced, and each label in larger text than any row", async () => {
			const drawn = await read();
			expect(drawn.filter((d) => d.kind === "heading" && !LABELS.includes(d.text)).map((d) => d.text), "small headings").toEqual([]);
			expect(drawn.filter((d) => d.text === "Advanced").map((d) => d.kind), "Advanced").toEqual([]);
			const rows = drawn.filter((d) => d.kind === "row" && !LABELS.includes(d.text));
			expect(rows.length, "rows drawn").toBeGreaterThan(0);
			const biggest = Math.max(...rows.map((d) => d.size));
			for (const word of LABELS) {
				const label = drawn.find((d) => d.text === word);
				expect(label?.kind, `${word} is a heading`).toBe("heading");
				expect(label?.size ?? 0, `${word} ${label?.size}px, biggest row ${biggest}px`).toBeGreaterThan(biggest);
			}
		});

		if (id === "p113") {
			it("puts the same gap above each big label", async () => {
				const gaps = await page.evaluate(() =>
					Array.from(document.querySelectorAll<HTMLElement>("#p113 > .setting-group.handwriting-settings-label"))
						.map((g) => [g.querySelector(".setting-item-name")?.textContent ?? "", getComputedStyle(g).marginTop]));
				expect(gaps.map(([name]) => name), "the big labels' boxes").toEqual(LABELS);
				const toolbar = gaps[0]![1];
				expect(parseFloat(toolbar ?? ""), "a gap above Toolbar").toBeGreaterThan(24);
				expect(gaps, "every big label's gap is Toolbar's").toEqual(LABELS.map((word) => [word, toolbar]));
			});
		}
	});
}

const sheets = {
	p112: "b85720948eff74a7e5f3e92a1518cb3b349a2724d729122d435b649541497fed",
	p113: "1bca212a6bd589fbfbbb8db28b6274524e79de8d20a455e3b25ad69b358e4895",
};

function supportCss(id: keyof typeof sheets): string {
	const legacy = id === "p112";
	return `
	html, body { margin:0; padding:0; height:100%; width:100%; overscroll-behavior:none }
	body.theme-dark {
		overflow:clip; contain:strict;
		--color-accent-1:hsl(255,89.76%,75.9%); --text-accent:var(--color-accent-1); --link-color:var(--text-accent);
		--font-ui-smaller:12px; --font-ui-small:13px; --font-ui-medium:15px; --line-height-tight:1.3;
		--font-bold:700; --font-semibold:600; --setting-group-heading-size:var(--font-ui-medium);
		--size-4-4:16px; --size-4-5:20px; --size-4-6:24px; --size-4-8:32px;
		--text-muted:#b3b3b3; --text-normal:#dadada;
		--background-primary:${legacy ? "#1e1e1e" : "#1c1c1c"};
		--setting-items-background:${legacy ? "#242424" : "#232323"};
		background:var(--background-primary); color:var(--text-normal);
		text-rendering:optimizeLegibility; font-size:var(--font-ui-medium); line-height:var(--line-height-tight);
		font-family:"??","??","??",ui-sans-serif,-apple-system,BlinkMacSystemFont,system-ui,"Segoe UI","Google Sans Flex",Roboto,"Inter Variable","Inter","Apple Color Emoji","Segoe UI Emoji","Segoe UI Symbol",sans-serif;
	}
	a { color:var(--link-color); text-decoration:underline }
	.setting-group + .setting-group { margin-top:var(--size-4-6) }
	.setting-group .setting-items, .setting-item { background-color:var(--setting-items-background); border-radius:12px; border:0 solid }
	.setting-item { display:flex; row-gap:12px; padding:16px; margin-bottom:8px; align-items:center }
	.setting-item-info { flex:1 1 auto; min-width:0 }
	.setting-item > *:first-child { margin-inline-end:var(--size-4-4) }
	.setting-item > *:last-child { margin-inline-end:0 }
	.setting-item-heading .setting-item-info { flex-grow:0; margin-inline-end:0 }
	.setting-item-name { color:var(--text-normal); font-size:${legacy ? "15px" : "13px"}; line-height:var(--line-height-tight); text-overflow:ellipsis; overflow:hidden }
	.setting-item-description { color:var(--text-muted); font-size:var(--font-ui-smaller); padding-top:4px; line-height:var(--line-height-tight); overflow:hidden; text-overflow:ellipsis }
	.setting-item-control:empty, .setting-item-description:empty, .setting-group .setting-items:empty, .setting-group .setting-group-search:empty { display:none }
	.setting-item + div > .setting-item-heading, .setting-item + .setting-item-heading { margin-top:.75em }
	.setting-item-heading { align-items:center; border-top:none; background-color:transparent; font-weight:600; padding:0 16px; margin:0 0 16px }
	.setting-item-heading .setting-item-name { font-size:var(--setting-group-heading-size); font-weight:600 }
	` + (legacy ? `
	.setting-group .setting-items { padding:var(--size-4-5) }
	.setting-group .setting-item { border:none; border-top:1px solid #363636; background-color:transparent; border-radius:0; padding:16px 0; margin-bottom:0 }
	.setting-group .setting-item:first-child { padding-top:0; border-top:none }
	.setting-group .setting-item:last-child { padding-bottom:0 }
	` : `
	.setting-group { width:100%; max-width:700px; margin-inline:auto }
	.setting-item { position:relative; align-items:flex-start }
	.setting-item-heading { align-items:center; border:none }
	.setting-group .setting-item-heading { flex-wrap:wrap }
	.setting-group .setting-item:not(.setting-item-heading) { border:none; background-color:transparent; border-radius:0; padding:var(--size-4-5); margin-bottom:0 }
	`);
}

async function checkEdges(p: Page, result: Awaited<ReturnType<Window["__labels"]["supportInsets"]>>) {
	const png = (await p.screenshot()).toString("base64");
	return p.evaluate(async ({ png, faces, background, scale }) => {
		const image = new Image();
		image.src = "data:image/png;base64," + png;
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = image.width;
		canvas.height = image.height;
		const ctx = canvas.getContext("2d")!;
		ctx.drawImage(image, 0, 0);
		const errors = [];
		for (const { rect, background: color } of faces) {
			const x = Math.floor((rect.left + rect.width / 2) * scale);
			for (const [y, expected] of [[rect.top - 2, background], [rect.top + 2, color],
				[rect.bottom - 2, color], [rect.bottom + 2, background]] as const) {
				const rgb = ctx.getImageData(x, Math.floor(y * scale), 1, 1).data;
				const seen = "rgb(" + rgb.slice(0, 3).join(", ") + ")";
				if (seen !== expected) errors.push("edge at " + y + " saw " + seen + " expected " + expected);
			}
		}
		return errors;
	}, { png, faces: [result.developer.face, result.actual.face, result.normal.face], background: result.pageColor, scale: result.scale });
}

it("keeps the support text balanced inside its own painted box", async () => {
	const results = [];
	for (const id of ["p112", "p113"] as const) {
		for (const width of [856, 320]) {
			const p = await browser.newPage({ viewport: { width: 1100, height: 1200 }, deviceScaleFactor: 2, colorScheme: "dark" });
			try {
				await p.route("**/*", (route) => route.abort());
				await p.setContent('<!doctype html><meta charset="utf-8"><body class="theme-dark mod-windows">');
				await p.addStyleTag({ content: BOX_SIZING_RESET });
				await p.addStyleTag({ content: supportCss(id) });
				await p.addStyleTag({ content: rawStyles });
				await p.addScriptTag({ content: bundle });
				const result = await p.evaluate((args) => window.__labels.supportInsets(args), { id, width });
				result.invalid.push(...await checkEdges(p, result));
				const labels = result.other.map(([name]) => name).filter((name) => LABELS.includes(String(name)));
				if (JSON.stringify(labels) !== JSON.stringify(LABELS)) result.invalid.push("label order");
				results.push(result);
			} catch (error) {
				results.push({ id, width, invalid: [String(error)], outer: NaN, delta: NaN });
			} finally {
				await p.close();
			}
		}
	}
	console.log(JSON.stringify({ sheets, results }));
	expect(results).toHaveLength(4);
	for (const r of results) expect(r.invalid, r.id + "/" + r.width).toEqual([]);
	for (const r of results) expect(r.outer, r.id + "/" + r.width).toBeGreaterThanOrEqual(24);
	for (const r of results) expect.soft(Math.abs(r.delta), r.id + "/" + r.width).toBeLessThanOrEqual(1);
}, 60_000);
