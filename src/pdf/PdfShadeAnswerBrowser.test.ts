import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";

declare const process: { env: Record<string, string | undefined>; cwd(): string; platform: string };

const GPU_ARGS = process.platform === "win32" ? ["--ignore-gpu-blocklist", "--enable-gpu-rasterization", "--use-angle=d3d11"] : [];

const SCENES = `
window.createEl = (tag) => document.createElement(tag);
window.solid = (color, w, h) => {
	const c = document.createElement("canvas");
	c.width = w;
	c.height = h;
	const ctx = c.getContext("2d", { alpha: false });
	ctx.fillStyle = color;
	ctx.fillRect(0, 0, w, h);
	return c;
};
window.alignedText = (w, h) => {
	const c = window.solid("#ffffff", w, h);
	const ctx = c.getContext("2d");
	ctx.fillStyle = "#202020";
	for (let y = 40; y + 12 < h; y += 24) for (let x = 35; x + 8 < w; x += 11) ctx.fillRect(x, y, 8, 12);
	return c;
};
window.solidDark = (color, w, h) => window.readCanvasDark(window.solid(color, w, h));
window.textDark = (w, h) => window.readCanvasDark(window.alignedText(w, h));
window.twoCanvases = (w, h) => {
	const white = window.solid("#ffffff", w, h);
	const black = window.solid("#000000", w, h);
	return [window.readCanvasDark(white), window.readCanvasDark(black)];
};
window.readAndRelease = (c) => {
	const dark = window.readCanvasDark(c);
	c.width = 0;
	c.height = 0;
	return dark;
};
window.band = (axis, pct, w, h) => {
	const c = window.solid("#ffffff", w, h);
	const ctx = c.getContext("2d");
	ctx.fillStyle = "#000000";
	if (axis === "x") ctx.fillRect(0, 0, Math.round((pct / 100) * w), h);
	else ctx.fillRect(0, 0, w, Math.round((pct / 100) * h));
	return c;
};
window.bandSweep = (w, h) => {
	const out = [];
	for (const axis of ["x", "y"]) {
		for (let pct = 30; pct <= 70; pct++) {
			if (pct > 45 && pct < 55) continue;
			out.push({ step: axis + " " + pct + "%", dark: window.readAndRelease(window.band(axis, pct, w, h)), want: pct >= 55 });
		}
	}
	return out;
};
window.stripes = (axis, width, offset, side) => {
	const c = window.solid("#ffffff", side, side);
	const ctx = c.getContext("2d");
	ctx.fillStyle = "#000000";
	for (let at = offset - 8; at < side; at += 8) {
		if (axis === "x") ctx.fillRect(at, 0, width, side);
		else ctx.fillRect(0, at, side, width);
	}
	return c;
};
window.stripeSweep = (side) => {
	const out = [];
	for (const axis of ["x", "y"]) {
		for (const width of [2, 6]) {
			for (let offset = 0; offset < 8; offset++) {
				out.push({ step: axis + " " + width + " px wide from " + offset, dark: window.readAndRelease(window.stripes(axis, width, offset, side)), want: width === 6 });
			}
		}
	}
	return out;
};
`;

type Step = { step: string; dark: boolean | null; want: boolean };
const wrongSteps = (steps: Step[]) => steps.filter((s) => s.dark !== s.want).map((s) => `${s.step} read ${s.dark === null ? "null" : s.dark ? "dark" : "light"}`);

describe.skipIf(process.env.CX5_BROWSER !== "1")("PDF page shade read, answers a cheaper read gets wrong, in a real browser", () => {
	let browser: Browser;
	let page: Page;
	beforeAll(async () => {
		const bundled = await build({
			stdin: {
				contents: `import { readCanvasDark } from "./src/pdf/PdfViewerProbe";\n(window as any).readCanvasDark = readCanvasDark;\n`,
				resolveDir: process.cwd(),
				loader: "ts",
			},
			bundle: true,
			write: false,
			format: "iife",
			platform: "browser",
		});
		browser = await chromium.launch({ headless: true, args: GPU_ARGS });
		page = await browser.newPage({ viewport: { width: 800, height: 600 } });
		await page.setContent("<html><body></body></html>");
		await page.addScriptTag({ content: bundled.outputFiles[0]!.text });
		await page.addScriptTag({ content: SCENES });
		console.log(`Shade answer browser: ${browser.version()}`);
	}, 60_000);
	afterAll(async () => {
		await browser?.close();
	}, 60_000);

	const solidDark = (color: string, w: number, h: number) =>
		page.evaluate(([c, cw, ch]) => (window as any).solidDark(c, cw, ch) as boolean | null, [color, w, h] as const);

	it("a light text page whose glyph pitch falls on the read's grid reads light, 1232 x 1536", async () => {
		const dark = await page.evaluate(([w, h]) => (window as any).textDark(w, h) as boolean | null, [1232, 1536] as const);
		expect(dark, "a light text page read dark: the read samples points, not patches").toBe(false);
	});

	it("#777777 reads dark at 2462 x 3194 and at 4000 x 4000", async () => {
		expect(await solidDark("#777777", 2462, 3194), "a dark page read light at 2462 x 3194").toBe(true);
		expect(await solidDark("#777777", 4000, 4000), "a dark page read light at 4000 x 4000").toBe(true);
	});

	it("a black page canvas of 2051 x 2660 answers dark in the call that reads it", async () => {
		expect(await solidDark("#000000", 2051, 2660), "a dark page did not answer dark in the call that read it").toBe(true);
	});

	it("two canvases of one size, white then black, get their own answers", async () => {
		const answers = await page.evaluate(([w, h]) => (window as any).twoCanvases(w, h) as (boolean | null)[], [1231, 1597] as const);
		expect(answers, "the second canvas got the first one's answer").toEqual([false, true]);
	});

	for (const [w, h] of [
		[1231, 1597],
		[2462, 3194],
	] as const) {
		it(`a black band from one edge on white reads as its share of the page, each axis, ${w} x ${h}: 30 to 45% light, 55 to 70% dark`, async () => {
			const steps = await page.evaluate(([cw, ch]) => (window as any).bandSweep(cw, ch) as Step[], [w, h] as const);
			expect(steps.length, "precondition: the band sweep did not make 64 steps").toBe(64);
			expect(wrongSteps(steps), `a band page at ${w} x ${h} read other than its mean`).toEqual([]);
		}, 60_000);
	}

	it("black stripes 8 px apart on white, each axis, all 8 offsets, 2048 x 2048: 2 px wide light, 6 px wide dark", async () => {
		const steps = await page.evaluate((side) => (window as any).stripeSweep(side) as Step[], 2048);
		expect(steps.length, "precondition: the stripe sweep did not make 32 steps").toBe(32);
		expect(wrongSteps(steps), "a striped page read other than its mean: the read takes one point per stripe period").toEqual([]);
	}, 60_000);
});
