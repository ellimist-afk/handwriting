import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import { hostFixture, hostVars, launch, openStrip } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const RATIOS = [1, 1.389] as const;

const HOST_RANGE_CSS = hostFixture("obsidian-range-rules.css");
const HOST_RANGE_VARS = hostVars({
	"--slider-thumb-y": "-6px",
	"--slider-thumb-background-hover": "white",
	"--background-modifier-border-focus": "#8a8a8a",
	"--slider-thumb-shadow-hover": "0 0 2px 0 rgba(0, 0, 0, 0.1), 0 2px 6px 0 rgba(0, 0, 0, 0.1)",
});

const SETTLE_MS = 300;

const TOLERANCE = 24;

type Rgb = [number, number, number];

const distance = (a: Rgb, b: Rgb): number =>
	Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const parseRgb = (css: string): Rgb => {
	const m = css.match(/(-?[\d.]+)[,\s]+(-?[\d.]+)[,\s]+(-?[\d.]+)/);
	if (!m) throw new Error(`not a colour: ${css}`);
	return [Number(m[1]), Number(m[2]), Number(m[3])];
};

const show = (c: Rgb): string => `rgb(${c.map((v) => v.toFixed(1)).join(", ")})`;

const centreColour = async (page: Page, png: { toString(encoding: "base64"): string }): Promise<Rgb> =>
	page.evaluate(async (url: string) => {
		const img = new Image();
		img.src = url;
		await img.decode();
		const canvas = document.createElement("canvas");
		canvas.width = img.naturalWidth;
		canvas.height = img.naturalHeight;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("no 2d context for the thumb screenshot");
		ctx.drawImage(img, 0, 0);
		const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
		const cx = Math.floor(width / 2);
		const cy = Math.floor(height / 2);
		const sum: [number, number, number] = [0, 0, 0];
		let n = 0;
		for (let y = cy - 1; y <= cy + 1; y++) {
			for (let x = cx - 1; x <= cx + 1; x++) {
				const i = (y * width + x) * 4;
				sum[0] += data[i] ?? 0;
				sum[1] += data[i + 1] ?? 0;
				sum[2] += data[i + 2] ?? 0;
				n++;
			}
		}
		return [sum[0] / n, sum[1] / n, sum[2] / n] as [number, number, number];
	}, `data:image/png;base64,${png.toString("base64")}`);

interface ThumbColours {
	rest: Rgb;
	hover: Rgb;
	active: Rgb;
	accent: Rgb;
	hostHover: Rgb;
	hostHoverRules: number;
	sliderIsSubject: boolean;
}

const thumbColours = async (ratio: number): Promise<ThumbColours> => {
	const h = await openStrip(browser, {
		deviceScaleFactor: ratio,
		hostCss: [HOST_RANGE_CSS, HOST_RANGE_VARS],
	});
	try {
		await h.pop({ tool: "eraser", presets: 0 });
		const slider = h.page.locator('input[aria-label="Eraser size"]');
		await slider.evaluate((el: HTMLInputElement) => {
			const min = Number(el.min || "0");
			const max = Number(el.max || "100");
			el.value = String((min + max) / 2);
		});
		const tokens = await slider.evaluate((el: HTMLInputElement) => {
			const root = getComputedStyle(document.documentElement);
			const resolve = (token: string): string => {
				const probe = document.createElement("span");
				probe.style.color = root.getPropertyValue(token).trim();
				document.body.append(probe);
				const c = getComputedStyle(probe).color;
				probe.remove();
				return c;
			};
			let hostHoverRules = 0;
			let sliderIsSubject = false;
			for (const sheet of Array.from(document.styleSheets)) {
				for (const rule of Array.from(sheet.cssRules)) {
					if (!(rule instanceof CSSStyleRule)) continue;
					if (!rule.selectorText.includes("::-webkit-slider-thumb:hover")) continue;
					if (!rule.style.getPropertyValue("background").includes("--slider-thumb-background-hover")) continue;
					hostHoverRules++;
					for (const part of rule.selectorText.split(",")) {
						const subject = part.trim().replace(/::-webkit-slider-thumb:(hover|active)$/, "");
						if (el.matches(subject)) sliderIsSubject = true;
					}
				}
			}
			return {
				accent: resolve("--interactive-accent"),
				hostHover: resolve("--slider-thumb-background-hover"),
				hostHoverRules,
				sliderIsSubject,
			};
		});

		await h.page.mouse.move(0, 0);
		await h.page.waitForTimeout(SETTLE_MS);
		const rest = await centreColour(h.page, await slider.screenshot());

		await slider.hover();
		await h.page.waitForTimeout(SETTLE_MS);
		const hover = await centreColour(h.page, await slider.screenshot());

		await h.page.mouse.down();
		await h.page.waitForTimeout(SETTLE_MS);
		const active = await centreColour(h.page, await slider.screenshot());
		await h.page.mouse.up();

		return {
			rest,
			hover,
			active,
			accent: parseRgb(tokens.accent),
			hostHover: parseRgb(tokens.hostHover),
			hostHoverRules: tokens.hostHoverRules,
			sliderIsSubject: tokens.sliderIsSubject,
		};
	} finally {
		await h.close();
	}
};

describe("the eraser pop's knob keeps the accent under the mouse, with the host's own range rules in the cascade", () => {
	for (const ratio of RATIOS) {
		it(`paints the accent, not the host's hover colour, on hover and on press at device pixel ratio ${ratio}`, async () => {
			const c = await thumbColours(ratio);

			expect(c.hostHoverRules, "the host's hover rule is not in the page exactly once").toBe(1);
			expect(c.sliderIsSubject, "the host's hover rule does not reach this slider").toBe(true);

			const gap = distance(c.accent, c.hostHover);
			expect(gap, "the accent and the host's hover colour are not distinguishable").toBeGreaterThan(
				4 * TOLERANCE
			);

			// eslint-disable-next-line no-console
			console.log(
				`thumb @ dpr ${ratio}: rest ${show(c.rest)}, hover ${show(c.hover)}, active ${show(
					c.active
				)}; accent ${show(c.accent)}, host hover ${show(c.hostHover)}; distance to accent: rest ${distance(
					c.rest,
					c.accent
				).toFixed(1)}, hover ${distance(c.hover, c.accent).toFixed(1)}, active ${distance(
					c.active,
					c.accent
				).toFixed(1)}; distance to host hover: hover ${distance(c.hover, c.hostHover).toFixed(
					1
				)}, active ${distance(c.active, c.hostHover).toFixed(1)}; accent to host hover ${gap.toFixed(1)}`
			);

			expect(distance(c.rest, c.accent), `at rest the thumb is ${show(c.rest)}`).toBeLessThanOrEqual(
				TOLERANCE
			);

			const states: readonly (readonly [string, Rgb])[] = [
				["hover", c.hover],
				["active", c.active],
			];
			for (const [state, colour] of states) {
				expect(
					distance(colour, c.accent),
					`on ${state} the thumb is ${show(colour)}, ${distance(colour, c.accent).toFixed(
						1
					)} from the accent ${show(c.accent)} and ${distance(colour, c.hostHover).toFixed(
						1
					)} from the host's ${show(c.hostHover)}`
				).toBeLessThanOrEqual(TOLERANCE);
				expect(
					distance(colour, c.accent),
					`on ${state} the thumb is nearer the host's colour than the accent`
				).toBeLessThan(distance(colour, c.hostHover));
			}
		});
	}
});
