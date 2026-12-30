import { describe, expect, it } from "vitest";
import { copyPreviewPaperBackground, fractionOf, offDevicePx, previewPaperCopyable, previewPaperPhase, previewPaperPitch, rulePaperLayers, shiftPaperLayers, wholeLength } from "./PaperPan";

describe("offDevicePx: what a layout length is past whole device px", () => {
	it.each([
		[30, 1.2999999286138524 * 1.5, .5, "130 percent as measured, DPR 1.5: 58.5 device px, the copy was drawn resampled"],
		[40, 1.3 * 1.5, 0, "130 percent, DPR 1.5: 78 device px"],
		[30, 1.3 * 2, 0, "130 percent, DPR 2: 78 device px"],
		[30, 1.2731 * 2, .386, "a zoom a pinch ends on: no whole length is whole device px"],
		[34, 1.2731 * 2, -.4292, "over a half comes back the other way"],
		[32, 1.2999999286138524 * 1.25, 0, "52 device px less 3 millionths, the scale's arithmetic: moving by it turned two rules"],
		[17 / .55, .549998072177668 * 2, 0, "55 percent under the host's zoom: 34 device px less a ten thousandth"],
	] as const)("%f px at %f: %f device px over (%s)", (length, ratio, over, _case) => {
		const lean = offDevicePx(length, ratio);
		expect(lean * ratio).toBeCloseTo(over, 4);
		const stands = (length - lean) * ratio;
		expect(Math.abs(stands - Math.round(stands))).toBeLessThan(1e-3);
	});
	it("nothing to take out without a usable length or ratio", () => {
		expect(offDevicePx(Number.NaN, 2)).toBe(0);
		expect(offDevicePx(30, 0)).toBe(0);
		expect(offDevicePx(30, Number.NaN)).toBe(0);
		expect(offDevicePx(30, Number.POSITIVE_INFINITY)).toBe(0);
	});
});

describe("wholeLength: a length the engine lays out whole, in CSS px and in device px", () => {
	it.each([
		[29.41, 1 / .55, 2, 17, "55 percent under the host's zoom, DPR 2: 16.2 CSS px goes up to 17"],
		[29.41, 1 / .55, 1.5, 18, "55 percent, DPR 1.5: 17 CSS px is 25.5 device px, 18 is 27"],
		[29.23, 1, 2, 30, "130 percent under a transform: whole layout px"],
		[29.23, 1, 1.5, 30, "130 percent, DPR 1.5: 30 layout px is 45 device px"],
		[29.5, 1, 1, 30, "100 percent"],
		[30, 1, 2, 30, "a need that is whole already is kept"],
		[28.6, 1, 1.25, 32, "DPR 1.25: the next multiple of four"],
	] as const)("need %f, unit %f, dpr %f: %i CSS px (%s)", (need, unit, dpr, css, _case) => {
		const length = wholeLength(need, unit, dpr);
		expect(length / unit).toBeCloseTo(css, 9);
		expect(length).toBeGreaterThanOrEqual(need - 1e-6);
		expect(Math.abs(css * dpr - Math.round(css * dpr))).toBeLessThan(1e-9);
	});
	it("a device ratio with no whole CSS px near gives whole device px", () => {
		const length = wholeLength(29.41, 1, 1.728);
		expect(length).toBeGreaterThanOrEqual(29.41);
		expect(length - 29.41).toBeLessThan(1 / 1.728 + 1e-9);
		expect(Math.abs(length * 1.728 - Math.round(length * 1.728))).toBeLessThan(1e-9);
	});
	it("without a usable unit or ratio the need is returned as it came", () => {
		expect(wholeLength(29.41, 0, 2)).toBe(29.41);
		expect(wholeLength(29.41, 1, Number.NaN)).toBe(29.41);
		expect(wholeLength(Number.NaN, 1, 2)).toBe(0);
	});
});

describe("shiftPaperLayers: a riding copy carries its stand-off and the scroll in its pattern", () => {
	const rows = "repeating-linear-gradient(rgba(0, 0, 0, 0) 2px, rgba(0, 0, 0, 0) 27.3125px, rgb(119, 119, 119) 27.3125px, rgb(119, 119, 119) 30.5px)";
	const columns = "repeating-linear-gradient(to right, rgba(0, 0, 0, 0) 0px, rgba(0, 0, 0, 0) 27.3125px, rgb(119, 119, 119) 27.3125px, rgb(119, 119, 119) 28.5px)";
	const dots = "radial-gradient(circle, rgb(119, 119, 119) 1px, rgba(0, 0, 0, 0) 1.5px)";

	it("moves a grid's rows by dy and its columns by dx, in the stops, and leaves their positions alone", () => {
		expect(shiftPaperLayers(rows + ", " + columns, "0px 0px, 0px 0px", -12, -8.5)).toEqual({
			image: "repeating-linear-gradient(rgba(0, 0, 0, 0) -6.5px, rgba(0, 0, 0, 0) 18.8125px, rgb(119, 119, 119) 18.8125px, rgb(119, 119, 119) 22px), "
				+ "repeating-linear-gradient(to right, rgba(0, 0, 0, 0) -12px, rgba(0, 0, 0, 0) 15.3125px, rgb(119, 119, 119) 15.3125px, rgb(119, 119, 119) 16.5px)",
			position: "0px 0px, 0px 0px",
		});
	});
	it("keeps every stop's distance from the next, so the pitch and the rule's width are what they were", () => {
		const moved = shiftPaperLayers(rows, "0px 0px", 0, -13.328125)!;
		const stops = (layer: string) => [...layer.matchAll(/(-?\d*\.?\d+)px/g)].map(m => Number(m[1]));
		const before = stops(rows), after = stops(moved.image);
		expect(after.map(v => v - after[0]!)).toEqual(before.map(v => v - before[0]!));
		expect(after[0]).toBe(2 - 13.328125);
	});
	it("moves a tile by its position and leaves its image alone", () => {
		expect(shiftPaperLayers(dots, "3px 4.25px", -1.5, -28)).toEqual({ image: dots, position: "1.5px -23.75px" });
	});
	it("a zero move returns the copy as taken", () => {
		expect(shiftPaperLayers(rows + ", " + columns, "0px 0px, 0px 0px", 0, -0)).toEqual({ image: rows + ", " + columns, position: "0px 0px, 0px 0px" });
	});
	it("one position serves every layer, as the cascade repeats it", () => {
		expect(shiftPaperLayers(rows + ", " + columns, "0px 0px", -1, -1)!.position).toBe("0px 0px, 0px 0px");
	});
	it.each([
		["a gradient along neither axis", "repeating-linear-gradient(45deg, red 0px, blue 28px)", "0px 0px"],
		["a tile placed by a percentage", dots, "50% 50%"],
		["a layer that is no paper", "url(\"paper.png\")", "0px 0px"],
		["no layer", "", "0px 0px"],
	] as const)("%s is not carried", (_, image, position) => {
		expect(shiftPaperLayers(image, position, -1, -1)).toBeNull();
	});
	it("a move that is not a number is not carried", () => {
		expect(shiftPaperLayers(rows, "0px 0px", Number.NaN, 0)).toBeNull();
	});
});

describe("rulePaperLayers: a copy's lines in another width", () => {
	const rows = "repeating-linear-gradient(rgba(0, 0, 0, 0) 4px, rgba(0, 0, 0, 0) 31px, rgb(119, 119, 119) 31px, rgb(119, 119, 119) 32px)";
	const columns = "repeating-linear-gradient(to right, rgba(0, 0, 0, 0) 0px, rgba(0, 0, 0, 0) 27px, rgb(119, 119, 119) 27px, rgb(119, 119, 119) 28px)";
	const dots = "radial-gradient(circle, rgb(119, 119, 119) 1px, rgba(0, 0, 0, 0) 1.5px)";

	it("moves only the edge before each line, on both axes, and moves it back", () => {
		const wide = rulePaperLayers(`${rows}, ${columns}`, 1, 2.03125);
		expect(wide).toBe("repeating-linear-gradient(rgba(0, 0, 0, 0) 4px, rgba(0, 0, 0, 0) 29.96875px, rgb(119, 119, 119) 29.96875px, rgb(119, 119, 119) 32px), "
			+ "repeating-linear-gradient(to right, rgba(0, 0, 0, 0) 0px, rgba(0, 0, 0, 0) 25.96875px, rgb(119, 119, 119) 25.96875px, rgb(119, 119, 119) 28px)");
		expect(rulePaperLayers(wide, 2.03125, 1)).toBe(`${rows}, ${columns}`);
	});
	it("a line wider than the row fills it and does not reach into the one before", () => {
		expect(rulePaperLayers(columns, 1, 40)).toBe("repeating-linear-gradient(to right, rgba(0, 0, 0, 0) 0px, rgba(0, 0, 0, 0) 0px, rgb(119, 119, 119) 0px, rgb(119, 119, 119) 28px)");
	});
	it.each([
		["dots", dots],
		["a line of another width than the overlay's", rows.replaceAll("31px", "29px")],
		["a soft line", rows.replace("31px, rgb", "30px, rgb")],
		["a gradient of two stops", "repeating-linear-gradient(45deg, red 0px, blue 28px)"],
		["no layer", ""],
	] as const)("%s stays as it is", (_, image) => {
		expect(rulePaperLayers(image, 1, 2)).toBe(image);
	});
	it("a width that is not known changes nothing", () => {
		expect(rulePaperLayers(rows, Number.NaN, 2)).toBe(rows);
	});
});

describe("previewPaperPhase and fractionOf: what the preview paper's rounding lands on the grid", () => {
	const phaseOf = (value: string) => previewPaperPhase({ getPropertyValue: (name: string) => name === "--handwriting-paper-phase" ? value : "" }, "--handwriting-paper-phase");
	it.each([["4px", 4], ["13.328125px", 13.328125], ["-2px", -2], ["0px", 0]] as const)("phase %j reads %s layout px", (value, phase) => {
		expect(phaseOf(value)).toBe(phase);
	});
	it.each([["1.5em"], [""], ["calc(4px)"]] as const)("phase %j is not planned here and reads 0", value => {
		expect(phaseOf(value)).toBe(0);
	});
	it.each([[12, 0], [12.4, 0.4], [-0.25, 0.75], [11.9999999, 0], [Number.NaN, 0]] as const)("the fraction of %s is %s", (v, f) => {
		expect(fractionOf(v)).toBeCloseTo(f, 9);
	});
});

const pitchOf = (value: string) => previewPaperPitch({ getPropertyValue: (name: string) => name === "--handwriting-paper-pitch" ? value : "" });

describe("previewPaperPitch: the preview paper folds only by a pitch that is a px length", () => {
	it.each([
		["28px", 28], [" 16.8px ", 16.8], [".5px", 0.5], ["40.25px", 40.25],
	] as const)("%j is a pitch of %s layout px", (value, pitch) => {
		expect(pitchOf(value)).toBe(pitch);
	});

	it.each([
		["2.5rem"], ["calc(28px)"], ["bogus"], [""], ["0px"], ["-28px"], ["28"], ["28 px"], ["NaNpx"],
	] as const)("%j is no pitch: the scroller's own route carries the note", value => {
		expect(pitchOf(value)).toBeNull();
	});
});

describe("previewPaperCopyable: only the paper this overlay planned, on its own pitch, attached to the text", () => {
	const lines = "repeating-linear-gradient(rgba(0, 0, 0, 0) 4px, rgba(0, 0, 0, 0) 31px, rgb(54, 54, 54) 31px, rgb(54, 54, 54) 32px)";
	const across = "repeating-linear-gradient(to right, rgba(0, 0, 0, 0) 0px, rgba(0, 0, 0, 0) 27px, rgb(54, 54, 54) 27px, rgb(54, 54, 54) 28px)";
	const dots = "radial-gradient(circle, rgb(54, 54, 54) 1px, rgba(0, 0, 0, 0) 1.5px)";
	const themeOwn = "repeating-linear-gradient(11deg, rgba(0, 0, 0, 0.02) 0px, rgba(0, 0, 0, 0.02) 1px, rgba(0, 0, 0, 0) 1px, rgba(0, 0, 0, 0) 6px)";

	it.each([
		["lined", lines, "local", "auto"],
		["grid, two layers whose stops carry commas", `${lines}, ${across}`, "local, local", "auto, auto"],
		["dotted, a tile one pitch square", dots, "local", "28px 28px"],
	] as const)("%s paper is copyable", (_label, image, attachment, size) => {
		expect(previewPaperCopyable({ backgroundImage: image, backgroundAttachment: attachment, backgroundSize: size }, 28)).toBe(true);
	});

	it.each([
		["no paper", "none", "local", "auto"],
		["an empty value", "", "local", "auto"],
		["a theme's image", 'url("paper.png")', "local", "auto"],
		["a gradient beside a theme's image", `${lines}, url("x.png")`, "local, local", "auto, auto"],
		["paper a theme attached to the pane", lines, "scroll", "auto"],
		["grid with one layer re-attached", `${lines}, ${across}`, "local, fixed", "auto, auto"],
		["a theme's own gradients, on their own period", themeOwn, "local", "auto"],
		["the paper's kind at another pitch", lines, "local", "auto"],
		["dots on a tile that is not the pitch", dots, "local", "20px 20px"],
	] as const)("%s is not copyable", (_label, image, attachment, size) => {
		const pitch = _label === "the paper's kind at another pitch" ? 42 : 28;
		expect(previewPaperCopyable({ backgroundImage: image, backgroundAttachment: attachment, backgroundSize: size }, pitch)).toBe(false);
	});
});

describe("copyPreviewPaperBackground: the resolved background, and not its attachment", () => {
	it("copies image, size, position, repeat, colour, origin and clip as the scroller resolved them", () => {
		const style: Record<string, string> = {};
		const cs = {
			getPropertyValue: () => "", backgroundImage: "radial-gradient(circle, red 1px, transparent 1.5px)", backgroundSize: "28px 28px",
			backgroundPosition: "3px 4px", backgroundRepeat: "repeat", backgroundColor: "rgb(30, 30, 30)", backgroundOrigin: "padding-box",
			backgroundClip: "border-box", backgroundAttachment: "local",
		};
		copyPreviewPaperBackground({ style: style as unknown as CSSStyleDeclaration }, cs as unknown as CSSStyleDeclaration);
		expect(style).toEqual({
			backgroundImage: cs.backgroundImage, backgroundSize: "28px 28px", backgroundPosition: "3px 4px", backgroundRepeat: "repeat",
			backgroundColor: "rgb(30, 30, 30)", backgroundOrigin: "padding-box", backgroundClip: "border-box",
		});
	});

	const flat = "repeating-linear-gradient(rgba(0, 0, 0, 0) 4px, rgb(54, 54, 54) 31px, rgb(54, 54, 54) 32px)", upright = flat.replace("(", "(to right, "), dots = "radial-gradient(circle, red 1px, transparent 1.5px)";
	it.each([
		["the lines of lined paper", flat, "auto", "0px 0px", null, "no-repeat"],
		["both axes of a grid, the upright one from its own box", flat, "auto", "0px 0px", upright, "no-repeat, no-repeat"],
		["both axes on one box, one size and place for both", `${flat}, ${upright}`, "auto", "0% 0%", null, "no-repeat, no-repeat"],
		["dots", dots, "28px 28px", "0px 0px", null, "repeat"],
		["lines a theme gave a size", flat, "28px 28px", "0px 0px", null, "repeat"],
		["lines a theme moved", flat, "auto", "0px 6px", null, "repeat"],
	] as const)("a layer as large as its box is drawn once, any other repeats: %s", (_label, backgroundImage, backgroundSize, backgroundPosition, second, repeat) => {
		const style: Record<string, string> = {}, cs = { backgroundImage, backgroundSize, backgroundPosition, backgroundRepeat: "repeat" } as unknown as CSSStyleDeclaration;
		copyPreviewPaperBackground({ style: style as unknown as CSSStyleDeclaration }, cs, second ? { ...cs, backgroundImage: second } : null);
		expect(style.backgroundRepeat).toBe(repeat);
	});
});
