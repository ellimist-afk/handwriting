import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";

let browser: Browser, script: string;
const OBSIDIAN_CAMERA_CSS = readFileSync(fileURLToPath(new URL("./noteViewportCamera.css", import.meta.url)), "utf8");

beforeAll(async () => {
	const b = await build({
		entryPoints: [fileURLToPath(new URL("./noteViewportCameraPage.ts", import.meta.url))],
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) },
	});
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);

afterAll(async () => { await browser?.close(); });

const ROW_SCALES_WITH_TEXT = ".camera-proof .cm-content { line-height: 1.5 !important; }";

async function mountPaper(p: Page, kind: "lines" | "grid" | "dots", font = 1, id = "paper") {
	await p.setContent(`<!doctype html><body class="handwriting-paper-${kind}" style="margin:0; background:#ffffff; --background-modifier-border:#777777"></body>`);
	await p.addStyleTag({ content: css + OBSIDIAN_CAMERA_CSS + ROW_SCALES_WITH_TEXT });
	await p.addScriptTag({ content: script });
	await p.evaluate(({ id, font }) => (window as any).viewportFixture.setup(id, "far", font), { id, font });
}

const glyphSpanWidthPx = (p: Page): Promise<number> =>
	p.evaluate(() => {
		const line = document.querySelector(".camera-proof .cm-line")!;
		const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
		const textNode = walker.nextNode() as Text | null;
		if (!textNode) throw new Error("no text node found in the first .cm-line - the fixture's default doc changed shape");
		const range = document.createRange();
		range.setStart(textNode, 0);
		range.setEnd(textNode, Math.min(10, textNode.length));
		return range.getBoundingClientRect().width;
	});

const readPitchRuleLayout = (p: Page): Promise<{ pitchLayout: number; ruleLayout: number }> =>
	p.evaluate(() => {
		const host = document.querySelector(".cm-editor") as HTMLElement;
		return {
			pitchLayout: Number.parseFloat(host.style.getPropertyValue("--handwriting-paper-pitch")),
			ruleLayout: Number.parseFloat(host.style.getPropertyValue("--handwriting-paper-rule")),
		};
	});

const readDotsSizeLayout = (p: Page): Promise<{ w: number; h: number }> =>
	p.evaluate(() => {
		const s = getComputedStyle(document.querySelector(".cm-scroller")!).backgroundSize;
		const [w, h] = s.split(" ").map(v => Number.parseFloat(v));
		return { w: w ?? Number.NaN, h: h ?? Number.NaN };
	});

const rowPx = (p: Page): Promise<number> =>
	p.evaluate(() => {
		const c = document.querySelector(".camera-proof .cm-content") as HTMLElement, lh = getComputedStyle(c).lineHeight;
		const line = c.querySelector(".cm-line") as HTMLElement | null;
		const row = /px$/.test(lh.trim()) ? Number.parseFloat(lh) : line ? line.offsetHeight : Number.NaN;
		return Math.round(row * 64) / 64;
	});

const setFontSizePx = (p: Page, px: number): Promise<void> =>
	p.evaluate(px => {
		const el = document.querySelector(".camera-proof .cm-content") as HTMLElement;
		el.style.fontSize = `${px}px`;
	}, px).then(() => p.evaluate(() => (window as any).viewportFixture.settle()));

it("1a: a live font-zoom-only change scales lined, grid and dots paper by the text's own growth factor", async () => {
	for (const kind of ["lines", "grid", "dots"] as const) {
		const p = await browser.newPage();
		try {
			await mountPaper(p, kind, 1);
			await p.evaluate(() => (window as any).edgeAudit.commit("paper", 1));
			const before = kind === "dots" ? await readDotsSizeLayout(p) : await readPitchRuleLayout(p);
			const lineBefore = await glyphSpanWidthPx(p), rowBefore = await rowPx(p);

			await setFontSizePx(p, 20);

			const lineAfter = await glyphSpanWidthPx(p), rowAfter = await rowPx(p);
			const lineRatio = lineAfter / lineBefore, rowRatio = rowAfter / rowBefore;
			expect(lineRatio, `[${kind}] premise failed - line width did not grow (before=${lineBefore}, after=${lineAfter})`).toBeCloseTo(1.25, 1);
			expect(rowRatio, `[${kind}] premise failed - the row did not grow with the text (before=${rowBefore}, after=${rowAfter}, lineRatio=${lineRatio})`).toBeCloseTo(lineRatio, 1);

			if (kind === "dots") {
				const after = await readDotsSizeLayout(p);
				const wRatio = after.w / (before as { w: number; h: number }).w;
				const hRatio = after.h / (before as { w: number; h: number }).h;
				expect(wRatio, `[dots] background-size width did not scale with the text's row (before=${(before as any).w} after=${after.w} rowRatio=${rowRatio})`).toBeCloseTo(rowRatio, 1);
				expect(hRatio, `[dots] background-size height did not scale with the text's row (before=${(before as any).h} after=${after.h} rowRatio=${rowRatio})`).toBeCloseTo(rowRatio, 1);
			} else {
				const after = await readPitchRuleLayout(p);
				const pitchRatio = after.pitchLayout / (before as { pitchLayout: number; ruleLayout: number }).pitchLayout;
				const ruleRatio = after.ruleLayout / (before as { pitchLayout: number; ruleLayout: number }).ruleLayout;
				expect(pitchRatio, `[${kind}] pitch did not scale with the text's row (before=${(before as any).pitchLayout} after=${after.pitchLayout} rowRatio=${rowRatio})`).toBeCloseTo(rowRatio, 1);
				expect(ruleRatio, `[${kind}] rule did not scale with the text (before=${(before as any).ruleLayout} after=${after.ruleLayout} lineRatio=${lineRatio})`).toBeCloseTo(lineRatio, 1);
			}
		} finally {
			await p.close();
		}
	}
});

it("1b: combined pinch x font at rest - commit z 0.5 with font already at 1.25x gives the text's row x 0.5 screen px spacing, all three styles", async () => {
	const z = 0.5;
	for (const kind of ["lines", "grid", "dots"] as const) {
		const p = await browser.newPage();
		try {
			await mountPaper(p, kind, 1.25);
			const fontSizePx = await p.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector(".camera-proof .cm-content")!).fontSize));
			expect(fontSizePx, `[${kind}] mount-time font did not reach 1.25x (16px base): got ${fontSizePx}px`).toBeCloseTo(20, 0);

			await p.evaluate(z => (window as any).edgeAudit.commit("paper", z), z);
			const row = await rowPx(p), expectedScreen = row * z;
			expect(Number.isFinite(row) && row > 0, `[${kind}] premise: a row height was read off the page (${row})`).toBe(true);

			if (kind === "dots") {
				const { w, h } = await readDotsSizeLayout(p);
				expect(w * z, `[dots] screen background-size width: layout=${w} z=${z}`).toBeCloseTo(expectedScreen, 0);
				expect(h * z, `[dots] screen background-size height: layout=${h} z=${z}`).toBeCloseTo(expectedScreen, 0);
			} else {
				const { pitchLayout } = await readPitchRuleLayout(p);
				const screen = pitchLayout * z;
				expect(screen, `[${kind}] screen pitch: layout=${pitchLayout} z=${z}, row ${row}`).toBeCloseTo(expectedScreen, 0);
			}
		} finally {
			await p.close();
		}
	}
});
