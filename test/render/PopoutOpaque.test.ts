import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import { hostVars, launch, openStrip, type Harness } from "./harness";
import type { DragProbe } from "./stripPage";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const INK = "#00ff00";

const DARK = hostVars({
	"--background-secondary": "#262626",
	"--background-modifier-border": "#363636",
	"--background-primary": "#1e1e1e",
	"--text-normal": "#dadada",
	"--text-muted": "#999999",
});

type Rgb = [number, number, number];
type Px = Rgb | { miss: string };

interface Point {
	x: number;
	y: number;
}

interface Spots {
	pop: Point;
	strip: Point;
	refStrip: Point;
	refSolid: Point;
	ink: Point;
}

interface Boxes {
	strip: { left: number; top: number; right: number; bottom: number };
	pop: { left: number; top: number; right: number; bottom: number; width: number };
	button: { left: number; right: number };
	viewport: { width: number };
}

const stage = async (page: Page): Promise<void> => {
	await page.evaluate((ink: string) => {
		const under = document.createElement("div");
		under.style.cssText = `position:fixed;inset:0;z-index:0;background:${ink};`;
		document.body.prepend(under);
		const ref = (opacity: string, left: number): void => {
			const box = document.createElement("div");
			box.className = "popout-opaque-ref";
			box.style.cssText =
				`position:fixed;left:${left}px;bottom:20px;width:40px;height:40px;z-index:1;` +
				`background:var(--background-secondary);opacity:${opacity};`;
			document.body.appendChild(box);
		};
		ref("0.92", 20);
		ref("1", 80);
	}, INK);
};

let settled = true;
const settle = async (page: Page): Promise<void> => {
	const ok = await page.evaluate(async () => {
		const frame = () => new Promise((r) => requestAnimationFrame(r));
		let last = "";
		for (let i = 0; i < 120; i++) {
			await frame();
			const pop = document.querySelector<HTMLElement>(".handwriting-slider-pop.is-showing");
			if (!pop) {
				last = "";
				continue;
			}
			const r = pop.getBoundingClientRect();
			const inside = r.left < innerWidth && r.right > 0 && r.top < innerHeight && r.bottom > 0;
			const key = `${r.left},${r.top},${r.right},${r.bottom}`;
			if (inside && key === last) return true;
			last = inside ? key : "";
		}
		return false;
	});
	if (!ok) settled = false;
};

const expectSettled = (): void => {
	expect(settled, "the open pen pop never held the same box, partly inside the viewport, for two frames").toBe(true);
};

const measure = async (page: Page): Promise<Boxes> => {
	await settle(page);
	return page.evaluate(() => {
		const strip = document.querySelector<HTMLElement>(".handwriting-mobile-tools");
		const pop = document.querySelector<HTMLElement>(".handwriting-slider-pop.is-showing");
		const button = [...document.querySelectorAll<HTMLElement>(".handwriting-mobile-tool")].find(
			(b) => (b.dataset.tipLabel ?? "").startsWith("Pen")
		);
		if (!strip || !pop || !button) {
			throw new Error(`missing: strip ${!!strip}, open pop ${!!pop}, pen button ${!!button}`);
		}
		const s = strip.getBoundingClientRect();
		const p = pop.getBoundingClientRect();
		const b = button.getBoundingClientRect();
		return {
			strip: { left: s.left, top: s.top, right: s.right, bottom: s.bottom },
			pop: { left: p.left, top: p.top, right: p.right, bottom: p.bottom, width: p.width },
			button: { left: b.left, right: b.right },
			viewport: { width: innerWidth },
		};
	});
};

const spotsFor = (b: Boxes): Spots => ({
	pop: { x: Math.round((Math.max(b.pop.left, 0) + Math.min(b.pop.right, b.viewport.width)) / 2), y: Math.round(b.pop.top) + 4 },
	strip: { x: Math.round((b.strip.left + b.strip.right) / 2), y: Math.round(b.strip.top) + 3 },
	refStrip: { x: 40, y: 900 - 40 },
	refSolid: { x: 100, y: 900 - 40 },
	ink: { x: 400, y: 880 },
});

type Png = Awaited<ReturnType<Page["screenshot"]>>;

const readShot = async <K extends string>(page: Page, png: Png, at: Record<K, Point>): Promise<Record<K, Px>> => {
	const url = `data:image/png;base64,${png.toString("base64")}`;
	return page.evaluate(
		async ({ url, at }) => {
			const img = new Image();
			img.src = url;
			await img.decode();
			const canvas = document.createElement("canvas");
			canvas.width = img.naturalWidth;
			canvas.height = img.naturalHeight;
			const ctx = canvas.getContext("2d");
			if (!ctx) throw new Error("no 2d context for the screenshot");
			ctx.drawImage(img, 0, 0);
			const out: Record<string, [number, number, number] | { miss: string }> = {};
			for (const [name, p] of Object.entries(at as Record<string, { x: number; y: number }>)) {
				if (p.x < 0 || p.y < 0 || p.x >= canvas.width || p.y >= canvas.height) {
					out[name] = { miss: `spot ${name} (${p.x}, ${p.y}) is outside the ${canvas.width}x${canvas.height} screenshot` };
					continue;
				}
				const d = ctx.getImageData(p.x, p.y, 1, 1).data;
				out[name] = [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
			}
			return out;
		},
		{ url, at }
	) as Promise<Record<K, Px>>;
};

const read = async <K extends string>(page: Page, at: Record<K, Point>): Promise<Record<K, Px>> =>
	readShot(page, await page.screenshot({ type: "png" }), at);

const near = (got: Px, want: Px, tol = 1): boolean => {
	if (!Array.isArray(got) || !Array.isArray(want)) return false;
	const w: Rgb = want;
	return got.every((v, i) => Math.abs(v - w[i]!) <= tol);
};

const say = (p: Px): string => (Array.isArray(p) ? `rgb(${p.join(", ")})` : p.miss);

const openPen = async (dark: boolean): Promise<Harness> => {
	const h = await openStrip(browser, dark ? { hostCss: DARK } : {});
	await h.pop({ tool: "pen", presets: 4 });
	await stage(h.page);
	return h;
};

const openBare = async (): Promise<Harness> => {
	const h = await openStrip(browser);
	await stage(h.page);
	return h;
};

const tapPen = async (page: Page): Promise<void> => {
	await page.evaluate(() => {
		const btn = [...document.querySelectorAll<HTMLElement>(".handwriting-mobile-tool")].find((b) =>
			(b.dataset.tipLabel ?? "").startsWith("Pen")
		);
		if (!btn) throw new Error("no Pen button was built");
		btn.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "touch" }));
	});
};

const rootClass = async (page: Page, cls: string, on: boolean, waitMs: number): Promise<void> => {
	await page.evaluate(
		({ cls, on }) => {
			document.querySelector(".handwriting-mobile-tools")?.classList.toggle(cls, on);
		},
		{ cls, on }
	);
	await page.waitForTimeout(waitMs);
};

const shutPops = async (page: Page): Promise<void> => {
	const ok = await page.evaluate(async () => {
		const frame = () => new Promise((r) => requestAnimationFrame(r));
		const outside = document.body.firstElementChild ?? document.body;
		outside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
		let clear = 0;
		for (let i = 0; i < 60 && clear < 2; i++) {
			await frame();
			clear = document.querySelector(".handwriting-slider-pop.is-showing") ? 0 : clear + 1;
		}
		return clear >= 2;
	});
	if (!ok) throw new Error("a pop was still showing two frames after a tap outside the strip");
};

const RETURN_MS = 450;
const HIDE_MS = 200;

describe("the open pen pop over ink", () => {
	for (const dark of [false, true]) {
		const theme = dark ? "dark" : "light";

		it(`is solid, and the strip is unchanged (${theme})`, async () => {
			settled = true;
			const h = await openPen(dark);
			try {
				const spots = spotsFor(await measure(h.page));
				const px = await read(h.page, spots);
				console.log("[px]", expect.getState().currentTestName, "px", JSON.stringify(px));
				expect.soft(near(px.ink, [0, 255, 0]), `ink reads ${say(px.ink)}`).toBe(true);
				expect.soft(near(px.refStrip, px.refSolid, 3), "the 0.92 reference shows no ink").toBe(false);
				expect.soft(
					near(px.pop, px.refSolid),
					`pop pixel ${say(px.pop)}, its fill ${say(px.refSolid)}, ink showing through it`
				).toBe(true);
				expect.soft(
					near(px.strip, px.refStrip),
					`strip pixel ${say(px.strip)}, today's 0.92 strip ${say(px.refStrip)}`
				).toBe(true);
				expectSettled();
			} finally {
				await h.close();
			}
		});
	}

	it("leaves the strip as it is with the pop shut", async () => {
		settled = true;
		const h = await openBare();
		try {
			const never = await h.page.screenshot({ type: "png" });
			await tapPen(h.page);
			const spots = spotsFor(await measure(h.page));
			await shutPops(h.page);
			const px = await read(h.page, spots);
			const before = await readShot(h.page, never, spots);
			console.log("[px]", expect.getState().currentTestName, "px", JSON.stringify(px), "never opened", JSON.stringify(before));
			expect.soft(
				near(px.strip, px.refStrip),
				`strip pixel ${say(px.strip)}, today's 0.92 strip ${say(px.refStrip)}`
			).toBe(true);
			expect.soft(near(px.pop, before.pop), `shut pop spot ${say(px.pop)}, never opened ${say(before.pop)}`).toBe(true);
			expectSettled();
		} finally {
			await h.close();
		}
	});

	it("is solid on a wrapped strip, and the wrapped strip is unchanged", async () => {
		settled = true;
		const h = await openBare();
		try {
			await h.page.evaluate(async () => {
				const strip = document.querySelector<HTMLElement>(".handwriting-mobile-tools");
				const pane = strip?.parentElement;
				if (!pane) throw new Error("no pane");
				pane.style.width = "180px";
				for (let i = 0; i < 60 && !strip?.classList.contains("is-wrapped"); i++) {
					await new Promise((r) => requestAnimationFrame(r));
				}
				if (!strip?.classList.contains("is-wrapped")) {
					throw new Error("a 180px pane did not wrap the strip within 60 frames");
				}
			});
			await tapPen(h.page);
			const spots = spotsFor(await measure(h.page));
			const open = await read(h.page, spots);
			console.log("[px]", expect.getState().currentTestName, "open", JSON.stringify(open));
			expect.soft(near(open.pop, open.refSolid), `wrapped pop pixel ${say(open.pop)}, fill ${say(open.refSolid)}`).toBe(
				true
			);
			expect.soft(
				near(open.strip, open.refStrip),
				`wrapped strip pixel ${say(open.strip)}, today's ${say(open.refStrip)}`
			).toBe(true);
			await shutPops(h.page);
			const shut = await read(h.page, spots);
			console.log("[px]", expect.getState().currentTestName, "shut", JSON.stringify(shut));
			expect.soft(
				near(shut.strip, shut.refStrip),
				`wrapped strip, pop shut ${say(shut.strip)}, today's ${say(shut.refStrip)}`
			).toBe(true);
			expectSettled();
		} finally {
			await h.close();
		}
	});

	it("paints nothing, strip or pop, while the strip is collapsed", async () => {
		settled = true;
		const h = await openPen(false);
		try {
			const spots = spotsFor(await measure(h.page));
			await rootClass(h.page, "is-collapsed", true, 50);
			const px = await read(h.page, spots);
			console.log("[px]", expect.getState().currentTestName, "px", JSON.stringify(px));
			expect.soft(near(px.strip, px.ink), `collapsed strip spot ${say(px.strip)}`).toBe(true);
			expect.soft(near(px.pop, px.ink), `collapsed pop spot ${say(px.pop)}`).toBe(true);
			expectSettled();
		} finally {
			await h.close();
		}
	});

	it("hides with the strip at pen-down and comes back with it at pen-up", async () => {
		settled = true;
		const h = await openPen(false);
		try {
			const spots = spotsFor(await measure(h.page));
			await rootClass(h.page, "is-inking", true, HIDE_MS);
			const down = await read(h.page, spots);
			console.log("[px]", expect.getState().currentTestName, "down", JSON.stringify(down));
			expect.soft(near(down.strip, down.ink), `pen-down strip ${say(down.strip)}`).toBe(true);
			expect.soft(near(down.pop, down.ink), `pen-down pop ${say(down.pop)}`).toBe(true);
			await rootClass(h.page, "is-inking", false, RETURN_MS);
			const up = await read(h.page, spots);
			console.log("[px]", expect.getState().currentTestName, "up", JSON.stringify(up));
			expect.soft(near(up.pop, up.refSolid), `pen-up pop ${say(up.pop)}, fill ${say(up.refSolid)}`).toBe(true);
			expect.soft(near(up.strip, up.refStrip), `pen-up strip ${say(up.strip)}, today's ${say(up.refStrip)}`).toBe(
				true
			);
			expectSettled();
		} finally {
			await h.close();
		}
	});

	it("hangs where it did, within a pixel", async () => {
		settled = true;
		const h = await openPen(false);
		try {
			const b = await measure(h.page);
			expect(Math.abs(b.pop.top - b.strip.bottom - 3), `gap ${b.pop.top - b.strip.bottom}`).toBeLessThanOrEqual(1);
			const popMid = (b.pop.left + b.pop.right) / 2;
			const btnMid = (b.button.left + b.button.right) / 2;
			expect(Math.abs(popMid - (btnMid - 1)), `pop centre ${popMid}, button centre ${btnMid}`).toBeLessThanOrEqual(1);
			expect(b.pop.width).toBe(144);
			expectSettled();
		} finally {
			await h.close();
		}
	});
});

describe("the fold decision at every pane width", () => {
	let h: Harness;
	let drag: DragProbe;
	beforeAll(async () => {
		h = await openStrip(browser);
		drag = await h.drag({ from: 520, to: 116, step: 1 });
	}, 300_000);
	afterAll(async () => {
		await h?.close();
	});

	it("walks the band one pixel at a time", () => {
		expect(drag.steps.length).toBe(520 - 116 + 1);
		expect(drag.steps.some((s) => s.wrapped)).toBe(true);
		expect(drag.steps.some((s) => !s.wrapped)).toBe(true);
	});

	it("never leaves the unwrapped row on two lines", () => {
		const split = drag.steps.filter((s) => !s.wrapped && s.lines !== 1).map((s) => `${s.width}px: ${s.lines} lines`);
		expect(split).toEqual([]);
	});
});
