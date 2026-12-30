import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import { hostVars, launch, openStrip } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const HOST_BUTTON_SHADOW_CSS = [
	"button:not(.clickable-icon) { box-shadow: var(--input-shadow); }",
	"button:hover { box-shadow: var(--input-shadow-hover); }",
	"button:focus-visible { box-shadow: 0 0 0 3px var(--background-modifier-border-focus); }",
].join("\n");

const HOST_DARK_VARS = hostVars({
	"--input-shadow":
		"inset 0 .5px .5px .5px rgba(255, 255, 255, .09), 0 2px 4px 0 rgba(0, 0, 0, .15), 0 1px 1.5px 0 rgba(0, 0, 0, .1), 0 1px 2px 0 rgba(0, 0, 0, .2), 0 0 0 0 transparent",
	"--input-shadow-hover":
		"inset 0 .5px 1px .5px rgba(255, 255, 255, .16), 0 2px 3px 0 rgba(0, 0, 0, .3), 0 1px 1.5px 0 rgba(0, 0, 0, .2), 0 1px 2px 0 rgba(0, 0, 0, .4), 0 0 0 0 transparent",
	"--background-modifier-border-focus": "rgb(170, 170, 170)",
	"--background-secondary": "rgb(38, 38, 38)",
	"--background-modifier-border": "rgb(54, 54, 54)",
});

const open = async () => {
	const h = await openStrip(browser, { hostCss: [HOST_BUTTON_SHADOW_CSS, HOST_DARK_VARS], deviceScaleFactor: 2 });
	await h.pop({ tool: "pen", presets: 4 });
	await h.page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
	return h;
};

const shadows = (page: Page) =>
	page.evaluate(() => {
		const pop = document.querySelector(".handwriting-pop-presets")!.closest(".handwriting-slider-pop")!;
		const read = (sel: string) =>
			[...pop.querySelectorAll<HTMLElement>(sel)].map((el) => ({
				current: el.classList.contains("is-current"),
				shadow: getComputedStyle(el).boxShadow,
			}));
		return {
			swatches: read(".handwriting-color-swatch"),
			chips: read(".handwriting-preset-chip, .handwriting-preset-star"),
		};
	});

describe("the host's button shadow does not reach the pen pop's circles", () => {
	it("leaves every unpicked colour swatch with no shadow", async () => {
		const h = await open();
		try {
			const { swatches } = await shadows(h.page);
			const resting = swatches.filter((s) => !s.current);
			expect(swatches.length).toBeGreaterThanOrEqual(8);
			expect(resting.length).toBe(swatches.length - 1);
			for (const s of resting) expect(s.shadow, "an unpicked swatch carries the host's button shadow").toBe("none");
		} finally {
			await h.close();
		}
	});

	it("leaves every saved-pen chip and the star with no shadow", async () => {
		const h = await open();
		try {
			const { chips } = await shadows(h.page);
			expect(chips.length).toBe(5);
			for (const c of chips.filter((c) => !c.current)) {
				expect(c.shadow, "a saved-pen chip carries the host's button shadow").toBe("none");
			}
		} finally {
			await h.close();
		}
	});

	it("paints an unpicked swatch's rim the same above and below its colour", async () => {
		const h = await open();
		try {
			const box = await h.page.evaluate(() => {
				const pop = document.querySelector(".handwriting-pop-presets")!.closest(".handwriting-slider-pop")!;
				const sw = [...pop.querySelectorAll<HTMLElement>(".handwriting-color-swatch")].find(
					(el) => !el.classList.contains("is-current")
				)!;
				sw.style.backgroundColor = "rgb(222, 107, 18)";
				const r = sw.getBoundingClientRect();
				return { x: r.left, y: r.top, w: r.width, h: r.height };
			});
			const pad = 4;
			const png = await h.page.screenshot({
				clip: { x: box.x - pad, y: box.y - pad, width: box.w + 2 * pad, height: box.h + 2 * pad },
			});
			const column = await h.page.evaluate(async (b64) => {
				const img = new Image();
				img.src = `data:image/png;base64,${b64}`;
				await img.decode();
				const c = document.createElement("canvas");
				c.width = img.width;
				c.height = img.height;
				const ctx = c.getContext("2d")!;
				ctx.drawImage(img, 0, 0);
				const x = Math.floor(img.width / 2);
				const d = ctx.getImageData(x, 0, 1, img.height).data;
				const out: number[] = [];
				for (let y = 0; y < img.height; y++) out.push(Math.round((d[y * 4]! + d[y * 4 + 1]! + d[y * 4 + 2]!) / 3));
				return out;
			}, png.toString("base64"));
			const isFill = (v: number) => v > 90;
			const top = column.findIndex(isFill);
			const bottom = column.length - 1 - [...column].reverse().findIndex(isFill);
			expect(top, "no swatch fill found in the shot").toBeGreaterThan(0);
			const bg = column[0]!;
			const rim = (from: number, to: number) => {
				let n = 0;
				for (let y = from; y < to; y++) if (Math.abs(column[y]! - bg) > 2) n++;
				return n;
			};
			const above = rim(0, top);
			const below = rim(bottom + 1, column.length);
			expect(below, `rim ${above}px above the colour and ${below}px below it`).toBe(above);
		} finally {
			await h.close();
		}
	});

	it("keeps the picked swatch's ring", async () => {
		const h = await open();
		try {
			const { swatches } = await shadows(h.page);
			const picked = swatches.filter((s) => s.current);
			expect(picked.length).toBe(1);
			expect(picked[0]!.shadow).toMatch(/0px 0px 0px 2px.*0px 0px 0px 3\.5px/);
		} finally {
			await h.close();
		}
	});

	it("keeps the hover ring on an unpicked swatch", async () => {
		const h = await open();
		try {
			const sel = ".handwriting-pop-presets";
			const handle = await h.page.evaluateHandle((s) => {
				const pop = document.querySelector(s)!.closest(".handwriting-slider-pop")!;
				return [...pop.querySelectorAll<HTMLElement>(".handwriting-color-swatch")].find(
					(el) => !el.classList.contains("is-current")
				)!;
			}, sel);
			await handle.asElement()!.hover();
			const shadow = await handle.evaluate((el) => getComputedStyle(el as HTMLElement).boxShadow);
			expect(shadow).toMatch(/0px 0px 0px 2px.*0px 0px 0px 3\.5px/);
		} finally {
			await h.close();
		}
	});

	it("keeps the host's keyboard focus ring on a swatch", async () => {
		const h = await open();
		try {
			const seen = await h.page.evaluate(() => {
				const pop = document.querySelector(".handwriting-pop-presets")!.closest(".handwriting-slider-pop")!;
				const sw = [...pop.querySelectorAll<HTMLElement>(".handwriting-color-swatch")].find(
					(el) => !el.classList.contains("is-current")
				)!;
				sw.focus({ focusVisible: true } as FocusOptions);
				return { visible: sw.matches(":focus-visible"), shadow: getComputedStyle(sw).boxShadow };
			});
			expect(seen.visible).toBe(true);
			expect(seen.shadow).toMatch(/0px 0px 0px 3px/);
		} finally {
			await h.close();
		}
	});
});
