import { beforeEach, describe, expect, it } from "vitest";
import {
	DARK_MAX_LUMINANCE,
	inkColorFor,
	inkThemeAdaptationEnabled,
	inkThemeCacheSize,
	inkThemeOverride,
	isDarkTheme,
	refreshInkTheme,
	relativeLuminance,
	resetInkTheme,
	resolveInkColor,
	setInkThemeAdaptation,
	setInkThemeOverride,
	withRawInk,
} from "./InkTheme";

const LIGHT_INK = "#E6E6E6";

function docWith(theme: "theme-dark" | "theme-light"): Document {
	return {
		body: { classList: { contains: (c: string) => c === theme } },
	} as unknown as Document;
}

beforeEach(() => {
	resetInkTheme();
});

describe("resolveInkColor, dark theme", () => {
	it("lifts the near-blacks a OneNote import actually carries", () => {
		for (const c of ["#000000", "#000", "#111111", "#1F1F1F", "#1f1f1f", "#1c1f26"]) {
			expect(resolveInkColor(c, true)).toBe(LIGHT_INK);
		}
	});

	it("adapts on the dark side of the luminance threshold and not past it", () => {
		expect(relativeLuminance(0x55, 0x55, 0x55)).toBeLessThan(0.1);
		expect(relativeLuminance(0x5a, 0x5a, 0x5a)).toBeGreaterThan(0.1);
		expect(resolveInkColor("#555555", true)).toBe(LIGHT_INK);
		expect(resolveInkColor("#5a5a5a", true)).toBe("#5a5a5a");
	});

	it("keeps graphite and black apart: only one of the two neutral pens moves", () => {
		expect(relativeLuminance(0x5f, 0x66, 0x73)).toBeGreaterThan(0.1);
		expect(resolveInkColor("#5f6673", true)).toBe("#5f6673");
		expect(resolveInkColor("#1c1f26", true)).toBe(LIGHT_INK);
	});

	it("still catches every black a note or an import carries", () => {
		for (const c of ["#000000", "#1c1f26", "#1E1E1E", "#333333", "#333"]) {
			expect(resolveInkColor(c, true)).toBe(LIGHT_INK);
		}
	});

	it("leaves hues alone, however dark they are", () => {
		expect(relativeLuminance(0, 0x4f, 0x8b)).toBeLessThan(0.1);
		for (const c of ["#004F8B", "#E71225", "#008C3A", "#2f6de0", "#cf3040", "#ffd60a"]) {
			expect(resolveInkColor(c, true)).toBe(c);
		}
	});

	it("leaves near-white alone: it is already visible on a dark page", () => {
		expect(resolveInkColor("#ffffff", true)).toBe("#ffffff");
		expect(resolveInkColor("#f4f4f2", true)).toBe("#f4f4f2");
	});
});

describe("resolveInkColor, light theme", () => {
	it("leaves the white pen white, whatever the page under it is", () => {
		expect(resolveInkColor("#f4f4f2", false)).toBe("#f4f4f2");
		expect(resolveInkColor("#f4f4f2", true)).toBe("#f4f4f2");
	});

	it("touches nothing at all: near-white, near-black, grey or hue", () => {
		for (const c of [
			"#ffffff",
			"#fff",
			"#eeeeee",
			"#dddddd",
			"#000000",
			"#1c1f26",
			"#1F1F1F",
			"#5f6673",
			"#004F8B",
			"#E71225",
			"#008C3A",
			"#ffd60a",
			"#ffffffcc",
			"rgba(255, 255, 255, 0.25)",
		]) {
			expect(resolveInkColor(c, false)).toBe(c);
		}
	});
});

describe("colour forms", () => {
	it("preserves an eight-digit hex alpha", () => {
		expect(resolveInkColor("#00000080", true)).toBe("#E6E6E680");
		expect(resolveInkColor("#000000ff", true)).toBe("#E6E6E6ff");
	});

	it("preserves a four-digit hex alpha", () => {
		expect(resolveInkColor("#0008", true)).toBe("#E6E6E688");
	});

	it("reads rgb() and rgba(), comma and slash forms", () => {
		expect(resolveInkColor("rgb(0, 0, 0)", true)).toBe(LIGHT_INK);
		expect(resolveInkColor("rgb(0 0 0)", true)).toBe(LIGHT_INK);
		expect(resolveInkColor("rgb(31, 31, 31)", true)).toBe(LIGHT_INK);
		expect(resolveInkColor("rgb(0, 79, 139)", true)).toBe("rgb(0, 79, 139)");
	});

	it("carries an rgba alpha across into the adapted colour", () => {
		expect(resolveInkColor("rgba(0, 0, 0, 0.5)", true)).toBe("rgba(230, 230, 230, 0.5)");
		expect(resolveInkColor("rgba(0 0 0 / 50%)", true)).toBe("rgba(230, 230, 230, 0.5)");
		expect(resolveInkColor("rgba(0, 0, 0, 1)", true)).toBe(LIGHT_INK);
	});

	it("passes unknown strings through untouched", () => {
		for (const c of ["", "  ", "red", "black", "var(--text-normal)", "#12", "#gggggg", "hsl(0 0% 0%)", "rgb(0%, 0%, 0%)"]) {
			expect(resolveInkColor(c, true)).toBe(c);
			expect(resolveInkColor(c, false)).toBe(c);
		}
	});
});

describe("memoisation", () => {
	it("parses a colour once per theme and answers from the memo after that", () => {
		expect(inkThemeCacheSize()).toEqual({ dark: 0, light: 0 });
		const first = resolveInkColor("#000000", true);
		expect(inkThemeCacheSize()).toEqual({ dark: 1, light: 0 });
		for (let i = 0; i < 100; i++) {
			expect(resolveInkColor("#000000", true)).toBe(first);
		}
		expect(inkThemeCacheSize()).toEqual({ dark: 1, light: 0 });
		resolveInkColor("#000000", false);
		expect(inkThemeCacheSize()).toEqual({ dark: 1, light: 1 });
	});

	it("stops growing at the cap instead of emptying itself", () => {
		const colors = Array.from({ length: 600 }, (_, i) => `rgba(0, 0, 0, ${(i + 1) / 1000})`);
		const first = colors.map((c) => resolveInkColor(c, true));
		expect(inkThemeCacheSize()).toEqual({ dark: 512, light: 0 });

		expect(resolveInkColor(colors[0]!, true)).toBe(first[0]);
		expect(inkThemeCacheSize()).toEqual({ dark: 512, light: 0 });

		for (let i = 512; i < 600; i++) {
			expect(resolveInkColor(colors[i]!, true)).toBe(first[i]);
		}
		expect(inkThemeCacheSize()).toEqual({ dark: 512, light: 0 });
		expect(first[0]).toBe("rgba(230, 230, 230, 0.001)");
		expect(first[599]).toBe("rgba(230, 230, 230, 0.6)");
	});

	it("memoises the pass-through answer too, so a hue is parsed once as well", () => {
		const navy = ["#004", "F8B"].join("");
		expect(resolveInkColor(navy, true)).toBe(navy);
		expect(inkThemeCacheSize()).toEqual({ dark: 1, light: 0 });
		for (let i = 0; i < 100; i++) expect(resolveInkColor(navy, true)).toBe(navy);
		expect(inkThemeCacheSize()).toEqual({ dark: 1, light: 0 });
	});
});

describe("isDarkTheme", () => {
	it("reads the body class Obsidian stamps", () => {
		expect(isDarkTheme(docWith("theme-dark"))).toBe(true);
		expect(isDarkTheme(docWith("theme-light"))).toBe(false);
		expect(isDarkTheme({} as unknown as Document)).toBe(false);
	});
});

describe("inkColorFor", () => {
	it("returns the stored colour under either live theme", () => {
		refreshInkTheme(docWith("theme-dark"));
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
		expect(inkColorFor("#000000")).toBe("#000000");
		refreshInkTheme(docWith("theme-light"));
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
		expect(inkColorFor({ color: "#ffffff" })).toBe("#ffffff");
	});

	it("retains the compatibility setting without letting it recolour live ink", () => {
		refreshInkTheme(docWith("theme-dark"));
		expect(inkThemeAdaptationEnabled()).toBe(true);
		expect(inkColorFor({ color: "#1c1f26" })).toBe("#1c1f26");
		setInkThemeAdaptation(false);
		expect(inkThemeAdaptationEnabled()).toBe(false);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
		expect(inkColorFor("#ffffff")).toBe("#ffffff");
		setInkThemeAdaptation(true);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
	});

	it("returns the stored colour inside an export scope, nesting included", () => {
		refreshInkTheme(docWith("theme-dark"));
		const seen = withRawInk(() => {
			const outer = inkColorFor({ color: "#000000" });
			const inner = withRawInk(() => inkColorFor({ color: "#000000" }));
			const after = inkColorFor({ color: "#000000" });
			return [outer, inner, after];
		});
		expect(seen).toEqual(["#000000", "#000000", "#000000"]);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
	});

	it("unwinds the export scope when the painter throws", () => {
		refreshInkTheme(docWith("theme-dark"));
		expect(() =>
			withRawInk(() => {
				throw new Error("canvas is gone");
			})
		).toThrow("canvas is gone");
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
	});

	it("is byte-for-byte idempotent for live colours", () => {
		refreshInkTheme(docWith("theme-dark"));
		expect(inkColorFor({ color: inkColorFor({ color: "#000000" }) })).toBe("#000000");
		refreshInkTheme(docWith("theme-light"));
		expect(inkColorFor({ color: inkColorFor({ color: "#ffffff" }) })).toBe("#ffffff");
	});
});

describe("setInkThemeOverride", () => {
	it("records a deck override without recolouring live ink", () => {
		refreshInkTheme(docWith("theme-light"));
		expect(isDarkTheme(docWith("theme-light"))).toBe(false);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
		setInkThemeOverride(true);
		expect(inkThemeOverride()).toBe(true);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
		expect(inkColorFor("#000000")).toBe("#000000");
		expect(inkThemeCacheSize()).toEqual({ dark: 0, light: 0 });
	});

	it("clears the compatibility override without changing live colour", () => {
		refreshInkTheme(docWith("theme-light"));
		setInkThemeOverride(true);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
		setInkThemeOverride(null);
		expect(inkThemeOverride()).toBeNull();
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
	});

	it("overrides the other way too: a white deck under a dark workspace", () => {
		refreshInkTheme(docWith("theme-dark"));
		setInkThemeOverride(false);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
		setInkThemeOverride(null);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
	});

	it("survives a css-change: refreshInkTheme re-reads the body and leaves it standing", () => {
		setInkThemeOverride(true);
		refreshInkTheme(docWith("theme-light"));
		expect(inkThemeOverride()).toBe(true);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
		setInkThemeOverride(null);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
	});

	it("is cleared by the test seam, so no deck leaks into the next test", () => {
		setInkThemeOverride(true);
		resetInkTheme();
		expect(inkThemeOverride()).toBeNull();
		refreshInkTheme(docWith("theme-light"));
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
	});

	it("does not outrank stored live colour or a raw scope", () => {
		refreshInkTheme(docWith("theme-light"));
		setInkThemeOverride(true);
		setInkThemeAdaptation(false);
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
		setInkThemeAdaptation(true);
		expect(withRawInk(() => inkColorFor({ color: "#000000" }))).toBe("#000000");
		expect(inkColorFor({ color: "#000000" })).toBe("#000000");
	});
});

describe("DARK_MAX_LUMINANCE, as the slides surface reads it", () => {
	it("separates the presenter's two decks with room on both sides", () => {
		expect(relativeLuminance(0x19, 0x19, 0x19)).toBeLessThan(DARK_MAX_LUMINANCE);
		expect(relativeLuminance(0xff, 0xff, 0xff)).toBeGreaterThan(DARK_MAX_LUMINANCE);
	});
});
