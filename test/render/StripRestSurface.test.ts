import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import { hostFixture, hostVars, launch, openFoldOrder, openStrip } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const HOST_BUTTON_CSS = [hostFixture("obsidian-button-rules.css"), hostFixture("obsidian-button-surface-rules.css")];
const HOST_SURFACE = "#c8ccd2";
const HOST_BUTTON_VARS = hostVars({
	"--input-height": "30px",
	"--input-font-weight": "400",
	"--font-ui-small": "13px",
	"--button-radius": "5px",
	"--size-4-1": "4px",
	"--size-4-3": "12px",
	"--interactive-normal": HOST_SURFACE,
	"--input-shadow": "inset 0 0 0 1px rgba(0, 0, 0, 0.12)",
	"--text-color": "#1f1f1f",
});

const THEME_STATE_VARS = hostVars({
	"--background-modifier-hover": "#dfe3ea",
	"--background-modifier-active-hover": "#cfd5df",
});

type Rgb = [number, number, number];
const distance = (a: Rgb, b: Rgb): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const parseRgb = (css: string): Rgb => {
	const m = css.match(/(-?[\d.]+)[,\s]+(-?[\d.]+)[,\s]+(-?[\d.]+)/);
	if (!m) throw new Error(`not a colour: ${css}`);
	return [Number(m[1]), Number(m[2]), Number(m[3])];
};
const hexToRgb = (hex: string): Rgb => {
	const n = parseInt(hex.slice(1), 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const show = (c: Rgb): string => `rgb(${c.map((v) => v.toFixed(1)).join(", ")})`;

const TOLERANCE = 8;

interface StateRead {
	backgroundColor: string;
	boxShadow: string;
	color: string;
	className: string;
	inline: string;
}

interface SurfaceProbe {
	tag: string;
	hoverMedia: boolean;
	rest: StateRead;
	active: StateRead;
	pressed: StateRead;
	hover: StateRead;
	restPainted: Rgb;
	behindPainted: Rgb;
}

const patch = async (
	page: Page,
	png: { toString(encoding: "base64"): string },
	x: number,
	y: number
): Promise<Rgb> =>
	page.evaluate(
		async ({ url, x, y }: { url: string; x: number; y: number }) => {
			const img = new Image();
			img.src = url;
			await img.decode();
			const canvas = document.createElement("canvas");
			canvas.width = img.naturalWidth;
			canvas.height = img.naturalHeight;
			const ctx = canvas.getContext("2d");
			if (!ctx) throw new Error("no 2d context");
			ctx.drawImage(img, 0, 0);
			const { data, width } = ctx.getImageData(0, 0, canvas.width, canvas.height);
			const sum: [number, number, number] = [0, 0, 0];
			let n = 0;
			for (let yy = y - 1; yy <= y + 1; yy++) {
				for (let xx = x - 1; xx <= x + 1; xx++) {
					const i = (yy * width + xx) * 4;
					sum[0] += data[i] ?? 0;
					sum[1] += data[i + 1] ?? 0;
					sum[2] += data[i + 2] ?? 0;
					n++;
				}
			}
			return [sum[0] / n, sum[1] / n, sum[2] / n] as [number, number, number];
		},
		{ url: `data:image/png;base64,${png.toString("base64")}`, x, y }
	);

const surfaceAt = async (withHost: boolean): Promise<SurfaceProbe> => {
	const h = await openStrip(browser, {
		hostCss: withHost ? [...HOST_BUTTON_CSS, HOST_BUTTON_VARS, THEME_STATE_VARS] : [THEME_STATE_VARS],
	});
	try {
		const first = h.page
			.locator(".handwriting-mobile-tool:not(.is-active):not(.is-disabled):not([hidden])")
			.first();
		expect(await first.count(), "no idle tool on the strip").toBeGreaterThan(0);
		const idle = await first.elementHandle();
		if (!idle) throw new Error("the idle tool has no handle");

		const read = async (): Promise<StateRead> =>
			idle.evaluate((el: HTMLElement) => {
				const cs = getComputedStyle(el);
				return {
					backgroundColor: cs.backgroundColor,
					boxShadow: cs.boxShadow,
					color: cs.color,
					className: el.className,
					inline: el.getAttribute("style") ?? "",
				};
			});

		await h.page.mouse.move(0, 0);
		const meta = await idle.evaluate((el: HTMLElement) => ({
			tag: el.tagName,
			hoverMedia: window.matchMedia("(hover: hover)").matches,
		}));
		const rest = await read();

		await idle.evaluate((el: HTMLElement) => el.classList.add("is-active"));
		const active = await read();
		await idle.evaluate((el: HTMLElement) => el.classList.remove("is-active"));

		await idle.evaluate((el: HTMLElement) => el.classList.add("is-pressed"));
		const pressed = await read();
		await idle.evaluate((el: HTMLElement) => el.classList.remove("is-pressed"));

		await idle.hover();
		const hover = await read();
		await h.page.mouse.move(0, 0);

		const box = await idle.boundingBox();
		if (!box) throw new Error("the idle tool has no box");
		const strip = h.page.locator(".handwriting-mobile-tools").first();
		const sbox = await strip.boundingBox();
		if (!sbox) throw new Error("the strip has no box");
		const shot = await strip.screenshot();
		const restPainted = await patch(
			h.page,
			shot,
			Math.round(box.x - sbox.x + 4),
			Math.round(box.y - sbox.y + box.height / 2)
		);
		const behindPainted = await patch(h.page, shot, Math.round(box.x - sbox.x + 4), 2);

		return { ...meta, rest, active, pressed, hover, restPainted, behindPainted };
	} finally {
		await h.close();
	}
};

const fixedDivAt = async (withHost: boolean): Promise<{ tag: string; backgroundColor: string; count: number }> => {
	const h = await openFoldOrder(browser, {
		realStrip: true,
		modalWidth: 700,
		viewport: 1400,
		hostCss: withHost ? [...HOST_BUTTON_CSS, HOST_BUTTON_VARS] : undefined,
	});
	try {
		return await h.page.evaluate(() => {
			const divs = Array.from(document.querySelectorAll<HTMLElement>(".handwriting-blocks-bar .handwriting-blocks-zone.is-fixed .handwriting-blocks-block"));
			const first = divs[0];
			if (!first) throw new Error("no fixed-row buttons in the fold order control");
			return {
				tag: first.tagName,
				backgroundColor: getComputedStyle(first).backgroundColor,
				count: divs.length,
			};
		});
	} finally {
		await h.close();
	}
};

const TRANSPARENT = "rgba(0, 0, 0, 0)";

describe("the strip's buttons at rest show the host's button surface, on purpose", () => {
	it("keeps the host's resting surface, and keeps active, hover and pressed its own, on the same button with the host's rule and without it", async () => {
		const plain = await surfaceAt(false);
		const host = await surfaceAt(true);

		expect(plain.tag).toBe("BUTTON");
		expect(host.tag).toBe("BUTTON");
		expect(plain.hoverMedia, "this page has no hover; the hover reading below is vacuous").toBe(true);

		const surface = hexToRgb(HOST_SURFACE);
		// eslint-disable-next-line no-console
		console.log(
			`strip button read: "${plain.rest.className}" inline "${plain.rest.inline}"; as active "${plain.active.className}" inline "${plain.active.inline}"`
		);
		// eslint-disable-next-line no-console
		console.log(
			`strip rest: plain ${plain.rest.backgroundColor} / ${plain.rest.boxShadow} / ${plain.rest.color}, painted ${show(
				plain.restPainted
			)} on ${show(plain.behindPainted)}; with host ${host.rest.backgroundColor} / ${host.rest.boxShadow} / ${
				host.rest.color
			}, painted ${show(host.restPainted)} on ${show(host.behindPainted)}; active ${plain.active.backgroundColor} | ${
				host.active.backgroundColor
			}; hover ${plain.hover.backgroundColor} | ${host.hover.backgroundColor}; pressed ${
				plain.pressed.backgroundColor
			} | ${host.pressed.backgroundColor}`
		);

		expect(plain.rest.backgroundColor).toBe(TRANSPARENT);
		expect(plain.rest.boxShadow).toBe("none");
		expect(distance(plain.restPainted, plain.behindPainted), "the plain button paints a surface of its own").toBeLessThanOrEqual(
			TOLERANCE
		);

		expect(host.rest.backgroundColor).toBe(`rgb(${surface.join(", ")})`);
		expect(host.rest.boxShadow).not.toBe("none");
		expect(distance(host.restPainted, surface), `the host's surface did not paint: ${show(host.restPainted)}`).toBeLessThanOrEqual(
			2 * TOLERANCE
		);
		expect(distance(host.restPainted, surface), "the button's face is nearer the strip than the host's token").toBeLessThan(
			distance(host.restPainted, host.behindPainted)
		);
		expect(distance(host.restPainted, host.behindPainted), "with the host the button is indistinguishable from the strip").toBeGreaterThan(
			4 * TOLERANCE
		);

		for (const state of ["active", "hover", "pressed"] as const) {
			expect(host[state].backgroundColor, `${state} differs with the host's rule in the cascade`).toBe(
				plain[state].backgroundColor
			);
			expect(host[state].backgroundColor, `${state} is the host's surface`).not.toBe(host.rest.backgroundColor);
			expect(plain[state].backgroundColor, `${state} painted nothing`).not.toBe(TRANSPARENT);
		}
	});

	it("leaves the settings preview's DIV tools alone: no host rule ever reached them", async () => {
		const plain = await fixedDivAt(false);
		const host = await fixedDivAt(true);
		expect(plain.tag).toBe("DIV");
		expect(host.tag).toBe("DIV");
		expect(plain.count).toBe(4);
		expect(host.count).toBe(4);
		expect(plain.backgroundColor).toBe(TRANSPARENT);
		expect(host.backgroundColor).toBe(TRANSPARENT);
	});
});
