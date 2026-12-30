import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import { hostFixture, hostVars, INJECTED, launch, openStrip, stylesCss } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const RATIOS = [1.389, 1] as const;

const NUDGES = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9] as const;

interface KnobPixels {
	imageWidth: number;
	imageHeight: number;
	thumbCentre: number;
	trackCentre: number;
	thumbHeight: number;
	trackHeight: number;
	thumbMass: number;
	trackMass: number;
	accentSeparation: number;
	trackSeparation: number;
}

const readKnob = async (page: Page, dataUrl: string): Promise<KnobPixels> =>
	page.evaluate(async (url: string) => {
		const img = new Image();
		img.src = url;
		await img.decode();
		const canvas = document.createElement("canvas");
		canvas.width = img.naturalWidth;
		canvas.height = img.naturalHeight;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("no 2d context for the knob screenshot");
		ctx.drawImage(img, 0, 0);
		const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
		const px = (x: number, y: number): [number, number, number] => {
			const i = (y * width + x) * 4;
			return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
		};
		const blueness = (p: [number, number, number]): number => p[2] - (p[0] + p[1]) / 2;

		const bg = px(1, 1);
		const bgBlue = blueness(bg);

		let accentBlue = bgBlue;
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const b = blueness(px(x, y));
				if (b > accentBlue) accentBlue = b;
			}
		}
		const accentSeparation = accentBlue - bgBlue;
		if (accentSeparation < 20) {
			throw new Error(
				`no accent-coloured thumb in the screenshot: bluest pixel is ${accentBlue.toFixed(
					2
				)} against a background of ${bgBlue.toFixed(2)}`
			);
		}
		const accentAt = (x: number, y: number): number => {
			const a = (blueness(px(x, y)) - bgBlue) / accentSeparation;
			return a < 0 ? 0 : a > 1 ? 1 : a;
		};

		let first = -1;
		let last = -1;
		for (let x = 0; x < width; x++) {
			let col = 0;
			for (let y = 0; y < height; y++) col += accentAt(x, y);
			if (col > 0.5) {
				if (first < 0) first = x;
				last = x;
			}
		}
		if (first < 0) throw new Error("the thumb painted no accent columns");

		let thumbMass = 0;
		let thumbMoment = 0;
		let thumbHeight = 0;
		for (let x = first; x <= last; x++) {
			let col = 0;
			for (let y = 0; y < height; y++) {
				const a = accentAt(x, y);
				col += a;
				thumbMass += a;
				thumbMoment += a * (y + 0.5);
			}
			if (col > thumbHeight) thumbHeight = col;
		}

		const clear = Math.ceil(8 * (width / 128));
		const columns: number[] = [];
		for (let x = 2; x < width - 2; x++) {
			if (x < first - clear || x > last + clear) columns.push(x);
		}
		if (columns.length < 8) throw new Error(`only ${columns.length} columns clear of the thumb`);

		const bgBlueChannel = bg[2];
		let trackBlueChannel = bgBlueChannel;
		for (const x of columns) {
			for (let y = 0; y < height; y++) {
				const v = px(x, y)[2];
				if (v < trackBlueChannel) trackBlueChannel = v;
			}
		}
		const trackSeparation = bgBlueChannel - trackBlueChannel;
		if (trackSeparation < 8) {
			throw new Error(
				`no track line in the screenshot: darkest pixel clear of the thumb is ${trackBlueChannel} against a background of ${bgBlueChannel}`
			);
		}
		let trackMass = 0;
		let trackMoment = 0;
		for (const x of columns) {
			for (let y = 0; y < height; y++) {
				const raw = (bgBlueChannel - px(x, y)[2]) / trackSeparation;
				const a = raw < 0 ? 0 : raw > 1 ? 1 : raw;
				trackMass += a;
				trackMoment += a * (y + 0.5);
			}
		}

		return {
			imageWidth: width,
			imageHeight: height,
			thumbCentre: thumbMoment / thumbMass,
			trackCentre: trackMoment / trackMass,
			thumbHeight,
			trackHeight: trackMass / columns.length,
			thumbMass,
			trackMass,
			accentSeparation,
			trackSeparation,
		};
	}, dataUrl);

const readControlBox = async (
	page: Page,
	dataUrl: string
): Promise<{ controlTop: number; controlBottom: number }> =>
	page.evaluate(async (url: string) => {
		const img = new Image();
		img.src = url;
		await img.decode();
		const canvas = document.createElement("canvas");
		canvas.width = img.naturalWidth;
		canvas.height = img.naturalHeight;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("no 2d context for the control screenshot");
		ctx.drawImage(img, 0, 0);
		const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
		const redness = (x: number, y: number): number => {
			const i = (y * width + x) * 4;
			return (data[i] ?? 0) - ((data[i + 1] ?? 0) + (data[i + 2] ?? 0)) / 2;
		};
		const rows: number[] = [];
		let most = 0;
		for (let y = 0; y < height; y++) {
			let r = 0;
			for (let x = 0; x < width; x++) {
				const v = redness(x, y);
				if (v > r) r = v;
			}
			rows.push(r);
			if (r > most) most = r;
		}
		if (most < 20) throw new Error(`the painted control did not reach the screenshot: reddest row is ${most.toFixed(2)}`);
		const cover = rows.map((r) => Math.min(1, Math.max(0, r / most)));
		let first = -1;
		let last = -1;
		cover.forEach((c, y) => {
			if (c > 0.02) {
				if (first < 0) first = y;
				last = y;
			}
		});
		if (first < 0) throw new Error("the painted control has no rows");
		return {
			controlTop: first + (1 - (cover[first] ?? 1)),
			controlBottom: last + (cover[last] ?? 1),
		};
	}, dataUrl);

type KnobReading = KnobPixels & { nudge: number; controlTop: number; controlBottom: number };

const knobAt = async (ratio: number): Promise<{ worst: KnobReading; all: KnobReading[] }> => {
	const h = await openStrip(browser, { deviceScaleFactor: ratio });
	try {
		await h.pop({ tool: "eraser", presets: 0 });
		const slider = h.page.locator('input[aria-label="Eraser size"]');
		await slider.evaluate((el: HTMLInputElement) => {
			const min = Number(el.min || "0");
			const max = Number(el.max || "100");
			el.value = String((min + max) / 2);
		});
		const all: KnobReading[] = [];
		for (const nudge of NUDGES) {
			await h.page.evaluate((n: number) => {
				document.body.style.paddingTop = `${n}px`;
			}, nudge);
			const shot = await slider.screenshot();
			const read = await readKnob(h.page, `data:image/png;base64,${shot.toString("base64")}`);
			await slider.evaluate((el: HTMLInputElement) => {
				el.style.backgroundColor = "rgb(255, 200, 200)";
			});
			const painted = await slider.screenshot();
			await slider.evaluate((el: HTMLInputElement) => {
				el.style.backgroundColor = "";
			});
			const box = await readControlBox(h.page, `data:image/png;base64,${painted.toString("base64")}`);
			all.push({ ...read, ...box, nudge });
		}
		const worst = all.reduce((a, b) =>
			Math.abs(a.thumbCentre - a.trackCentre) >= Math.abs(b.thumbCentre - b.trackCentre)
				? a
				: b
		);
		return { worst, all };
	} finally {
		await h.close();
	}
};

describe("the eraser pop's knob sits on the track's centre line", () => {
	const TOLERANCE = 1;

	for (const ratio of RATIOS) {
		it(`centres the thumb on the track at device pixel ratio ${ratio}`, async () => {
			const { worst, all } = await knobAt(ratio);

			expect(worst.imageWidth / 128).toBeCloseTo(ratio, 1);

			expect(worst.thumbMass).toBeGreaterThan(50 * ratio * ratio);
			expect(worst.trackMass).toBeGreaterThan(50 * ratio * ratio);
			expect(worst.thumbHeight).toBeGreaterThan(10 * ratio);
			expect(worst.trackHeight).toBeGreaterThan(2 * ratio);
			expect(worst.trackHeight).toBeLessThan(7 * ratio);

			const offsets = all.map(
				(r) => `${r.nudge}: ${(r.thumbCentre - r.trackCentre).toFixed(3)}`
			);
			// eslint-disable-next-line no-console
			console.log(
				`knob @ dpr ${ratio}: image ${worst.imageWidth}x${
					worst.imageHeight
				} device px; thumb centre ${worst.thumbCentre.toFixed(
					3
				)} (height ${worst.thumbHeight.toFixed(
					2
				)}), track centre ${worst.trackCentre.toFixed(
					3
				)} (thickness ${worst.trackHeight.toFixed(2)}); worst offset ${(
					worst.thumbCentre - worst.trackCentre
				).toFixed(3)} at nudge ${worst.nudge}; by nudge: ${offsets.join(", ")}`
			);
			expect(
				Math.abs(worst.thumbCentre - worst.trackCentre),
				`dpr ${ratio}, thumb ${worst.thumbCentre.toFixed(
					3
				)} vs track ${worst.trackCentre.toFixed(3)} device px; by nudge: ${offsets.join(
					", "
				)}`
			).toBeLessThanOrEqual(TOLERANCE);
		});
	}

	it("keeps the knob in the same place in its control at every sub-pixel position and ratio", async () => {
		const high = await knobAt(1.389);
		const one = await knobAt(1);
		const inControl = (all: KnobReading[], ratio: number) =>
			all.map((r) => ({
				nudge: r.nudge,
				thumb: (r.thumbCentre - r.controlTop) / ratio,
				track: (r.trackCentre - r.controlTop) / ratio,
				height: (r.controlBottom - r.controlTop) / ratio,
			}));
		const readings = [...inControl(high.all, 1.389), ...inControl(one.all, 1)];
		for (const r of readings) expect(r.height, "the painted box is not the 22px control").toBeCloseTo(22, 0);

		const spread = (key: "thumb" | "track") => {
			const v = readings.map((r) => r[key]);
			return Math.max(...v) - Math.min(...v);
		};
		const show = (all: ReturnType<typeof inControl>) =>
			all.map((r) => `${r.nudge}: ${r.thumb.toFixed(3)}/${r.track.toFixed(3)}`).join(", ");
		// eslint-disable-next-line no-console
		console.log(
			`knob in the control (thumb/track css from its top edge) @1.389: ${show(
				inControl(high.all, 1.389)
			)}; @1: ${show(inControl(one.all, 1))}; spread thumb ${spread("thumb").toFixed(
				3
			)}, track ${spread("track").toFixed(3)}`
		);
		expect(spread("thumb"), "the thumb's place in its control moves with the nudge or the ratio").toBeLessThan(0.25);
		expect(spread("track"), "the track's place in its control moves with the nudge or the ratio").toBeLessThan(0.25);
	});

	it("builds the knob from two equal boxes and no offset", () => {
		const css = stylesCss();
		const block = (pseudo: string): string => {
			const open = `.handwriting-slider-pop .handwriting-eraser-slider::${pseudo} {`;
			const start = css.indexOf(open);
			if (start < 0) throw new Error(`no ::${pseudo} block for the eraser slider`);
			const close = css.indexOf("}", start);
			if (close < 0) throw new Error(`the ::${pseudo} block never closes`);
			return css.slice(start + open.length, close);
		};
		const declared = (body: string, prop: string): string | undefined => {
			const bare = body.replace(/\/\*[\s\S]*?\*\//g, "");
			const m = bare.match(new RegExp("(?:^|;)\\s*" + prop + "\\s*:\\s*([^;]+);", "m"));
			return m?.[1]?.trim();
		};
		const track = block("-webkit-slider-runnable-track");
		const thumb = block("-webkit-slider-thumb");
		const trackHeight = declared(track, "height");
		const thumbHeight = declared(thumb, "height");
		expect(trackHeight, "the track declares no height").toMatch(/^\d+px$/);
		expect(thumbHeight, "the thumb declares no height").toMatch(/^\d+px$/);
		expect(trackHeight, "the track box is not the thumb's height").toBe(thumbHeight);
		expect(declared(thumb, "margin-top"), "the thumb carries an offset").toBe("0");
		expect(declared(thumb, "position"), "the host's `top` can reach the thumb").toBe("static");
	});
});

const luminance = (rgb: [number, number, number]): number => {
	const chan = (v: number): number => {
		const s = v / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * chan(rgb[0]) + 0.7152 * chan(rgb[1]) + 0.0722 * chan(rgb[2]);
};
const contrast = (a: [number, number, number], b: [number, number, number]): number => {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
	return (hi + 0.05) / (lo + 0.05);
};

const parseRgb = (css: string): [number, number, number] => {
	const m = css.match(/(-?[\d.]+)[,\s]+(-?[\d.]+)[,\s]+(-?[\d.]+)/);
	if (!m) throw new Error(`not a colour: ${css}`);
	return [Number(m[1]), Number(m[2]), Number(m[3])];
};

interface DotsProbe {
	backgroundImage: string;
	muted: string;
	faint: string;
	darkest: [number, number, number];
	behind: [number, number, number];
	inked: number;
	total: number;
}

describe("the strip's grip is visible", () => {
	for (const ratio of RATIOS) {
		it(`paints its dots in a token above the faintest at device pixel ratio ${ratio}`, async () => {
			const h = await openStrip(browser, { deviceScaleFactor: ratio });
			try {
				const dots = h.page.locator(".handwriting-tools-grip-dots");
				expect(await dots.count(), "the grip's dots are not in the strip").toBe(1);

				const probe = await h.page.evaluate(async () => {
					const el = document.querySelector<HTMLElement>(
						".handwriting-tools-grip-dots"
					);
					if (!el) throw new Error("no grip dots");
					const root = getComputedStyle(document.documentElement);
					const strip = el.closest<HTMLElement>(".handwriting-mobile-tools-face");
					if (!strip) throw new Error("the grip is not inside a strip");
					return {
						backgroundImage: getComputedStyle(el).backgroundImage,
						muted: root.getPropertyValue("--text-muted").trim(),
						faint: root.getPropertyValue("--text-faint").trim(),
						behindCss: getComputedStyle(strip).backgroundColor,
					};
				});

				const asRgb = (hex: string): string => {
					const n = parseInt(hex.slice(1), 16);
					return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
				};
				expect(probe.muted).not.toBe(probe.faint);
				expect(probe.backgroundImage).toContain(asRgb(probe.muted));
				expect(
					probe.backgroundImage,
					"the grip's dots are painted in the faintest token the theme has"
				).not.toContain(asRgb(probe.faint));

				const shot = await dots.screenshot();
				const pixels = await h.page.evaluate(async (url: string) => {
					const img = new Image();
					img.src = url;
					await img.decode();
					const canvas = document.createElement("canvas");
					canvas.width = img.naturalWidth;
					canvas.height = img.naturalHeight;
					const ctx = canvas.getContext("2d");
					if (!ctx) throw new Error("no 2d context for the grip screenshot");
					ctx.drawImage(img, 0, 0);
					const { data, width, height } = ctx.getImageData(
						0,
						0,
						canvas.width,
						canvas.height
					);
					let darkest: [number, number, number] = [255, 255, 255];
					let lightest: [number, number, number] = [0, 0, 0];
					for (let i = 0; i < data.length; i += 4) {
						const p: [number, number, number] = [
							data[i] ?? 0,
							data[i + 1] ?? 0,
							data[i + 2] ?? 0,
						];
						const sum = p[0] + p[1] + p[2];
						if (sum < darkest[0] + darkest[1] + darkest[2]) darkest = p;
						if (sum > lightest[0] + lightest[1] + lightest[2]) lightest = p;
					}
					const mid = (darkest[0] + lightest[0]) / 2;
					let inked = 0;
					for (let i = 0; i < data.length; i += 4) if ((data[i] ?? 0) <= mid) inked++;
					return { darkest, lightest, inked, total: width * height };
				}, `data:image/png;base64,${shot.toString("base64")}`);

				const behind = parseRgb(probe.behindCss);
				const probed: DotsProbe = {
					backgroundImage: probe.backgroundImage,
					muted: probe.muted,
					faint: probe.faint,
					darkest: pixels.darkest,
					behind,
					inked: pixels.inked,
					total: pixels.total,
				};

				expect(probed.inked, "the grip painted no dots at all").toBeGreaterThan(4);

				const painted = contrast(probed.darkest, probed.behind);
				const asMuted = contrast(parseRgb(asRgb(probe.muted)), behind);
				const asFaint = contrast(parseRgb(asRgb(probe.faint)), behind);
				// eslint-disable-next-line no-console
				console.log(
					`grip dots @ dpr ${ratio}: painted rgb(${probed.darkest.join(
						", "
					)}) on rgb(${behind.join(", ")}) = ${painted.toFixed(
						2
					)}:1; the token it uses would give ${asMuted.toFixed(
						2
					)}:1 and the faintest token ${asFaint.toFixed(2)}:1; ${probed.inked}/${
						probed.total
					} device px inked`
				);

				expect(painted).toBeGreaterThan(asFaint);
				expect(painted).toBeGreaterThan((asMuted + asFaint) / 2);
			} finally {
				await h.close();
			}
		});
	}

	it("still injects a faintest token distinct from the muted one", () => {
		expect(INJECTED.cosmetic["--text-faint"]).not.toBe(INJECTED.cosmetic["--text-muted"]);
	});
});

const HOST_RANGE_CSS = hostFixture("obsidian-range-rules.css");

const HOST_SHIFTS = [-6, -9] as const;

const POPS = {
	eraser: "Eraser size",
	pen: "Pen size",
	highlighter: "Highlighter size",
} as const;

const knobUnderHost = async (
	tool: keyof typeof POPS,
	shift: number,
	ratio: number
): Promise<{ worst: KnobPixels & { nudge: number }; all: (KnobPixels & { nudge: number })[] }> => {
	const h = await openStrip(browser, {
		deviceScaleFactor: ratio,
		hostCss: [HOST_RANGE_CSS, hostVars({ "--slider-thumb-y": `${shift}px` })],
	});
	try {
		await h.pop({ tool, presets: 0 });
		const slider = h.page.locator(`input[aria-label="${POPS[tool]}"]`);
		await slider.evaluate((el: HTMLInputElement) => {
			const min = Number(el.min || "0");
			const max = Number(el.max || "100");
			el.value = String((min + max) / 2);
		});
		await h.page.evaluate(() => {
			for (const el of document.querySelectorAll<HTMLElement>(".handwriting-mode-chips")) {
				el.style.visibility = "hidden";
			}
		});
		const PAD = 7;
		const all: (KnobPixels & { nudge: number })[] = [];
		for (const nudge of NUDGES) {
			await h.page.evaluate((n: number) => {
				document.body.style.paddingTop = `${n}px`;
			}, nudge);
			const box = await slider.boundingBox();
			if (!box) throw new Error(`the ${tool} slider has no box`);
			const shot = await h.page.screenshot({
				clip: { x: box.x, y: box.y - PAD, width: box.width, height: box.height + PAD },
			});
			const read = await readKnob(h.page, `data:image/png;base64,${shot.toString("base64")}`);
			all.push({ ...read, nudge });
		}
		const worst = all.reduce((a, b) =>
			Math.abs(a.thumbCentre - a.trackCentre) >= Math.abs(b.thumbCentre - b.trackCentre)
				? a
				: b
		);
		return { worst, all };
	} finally {
		await h.close();
	}
};

describe("the knob sits on the track's centre line under the host's own range rules", () => {
	const TOLERANCE = 1;

	for (const shift of HOST_SHIFTS) {
		for (const ratio of RATIOS) {
			for (const tool of Object.keys(POPS) as (keyof typeof POPS)[]) {
				it(`centres the ${tool} thumb with --slider-thumb-y: ${shift}px at device pixel ratio ${ratio}`, async () => {
					const { worst, all } = await knobUnderHost(tool, shift, ratio);

					expect(worst.imageWidth / 128).toBeCloseTo(ratio, 1);
					expect(worst.thumbMass).toBeGreaterThan(50 * ratio * ratio);
					expect(worst.trackMass).toBeGreaterThan(50 * ratio * ratio);
					expect(worst.thumbHeight).toBeGreaterThan(10 * ratio);
					expect(worst.trackHeight).toBeGreaterThan(2 * ratio);
					expect(worst.trackHeight).toBeLessThan(7 * ratio);

					const offsets = all.map(
						(r) => `${r.nudge}: ${(r.thumbCentre - r.trackCentre).toFixed(3)}`
					);
					// eslint-disable-next-line no-console
					console.log(
						`knob under host ${shift}px, ${tool} @ dpr ${ratio}: thumb centre ${worst.thumbCentre.toFixed(
							3
						)}, track centre ${worst.trackCentre.toFixed(3)} device px; worst offset ${(
							worst.thumbCentre - worst.trackCentre
						).toFixed(3)} at nudge ${worst.nudge}; by nudge: ${offsets.join(", ")}`
					);
					expect(
						Math.abs(worst.thumbCentre - worst.trackCentre),
						`host shift ${shift}px, ${tool}, dpr ${ratio}: thumb ${worst.thumbCentre.toFixed(
							3
						)} vs track ${worst.trackCentre.toFixed(3)} device px; by nudge: ${offsets.join(", ")}`
					).toBeLessThanOrEqual(TOLERANCE);
				});
			}
		}
	}
});
