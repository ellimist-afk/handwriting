// The on-screen readability switch: off paints every stroke as saved; on paints grey pens readable on the theme's page.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as InkTheme from "./InkTheme";
import {
	exportInkColor,
	inkColorFor,
	readableInkColor,
	resetInkTheme,
	setInkThemeAdaptation,
	setInkThemeOverride,
	withInkDestination,
	withRawInk,
} from "./InkTheme";
import { defaultColorsFor } from "./InkColor";
import { EXPORT_PAGE_DARK } from "./InkPdf";
import { inkLookKey } from "../inline/InkOverlayConstants";

const theme = InkTheme as unknown as {
	setInkReadableOnScreen?: (on: boolean) => void;
	inkReadableOnScreenEnabled?: () => boolean;
};

function switchTo(on: boolean): void {
	expect(typeof theme.setInkReadableOnScreen, "the switch has a setter").toBe("function");
	theme.setInkReadableOnScreen!(on);
}

function bodyTheme(dark: boolean): void {
	vi.stubGlobal("document", {
		body: { classList: { contains: (c: string) => c === (dark ? "theme-dark" : "theme-light") } },
	});
}

const WHITE = "#f4f4f2";
const BLACK = "#000000";
const OLD_BLACK = "#1c1f26";
const GRAPHITE = "#5f6673";
const LIGHT_INK = "#E6E6E6";

beforeEach(() => {
	resetInkTheme();
});

afterEach(() => {
	vi.unstubAllGlobals();
	resetInkTheme();
});

describe("switch off", () => {
	it("is off after a reset and every on-screen call returns the stored string", () => {
		expect(theme.inkReadableOnScreenEnabled?.() ?? false).toBe(false);
		for (const dark of [false, true]) {
			bodyTheme(dark);
			for (const tool of ["pen", "highlighter"] as const) {
				for (const c of defaultColorsFor(tool)) {
					expect(inkColorFor({ color: c.hex, tool })).toBe(c.hex);
					expect(inkColorFor({ color: c.hex })).toBe(c.hex);
					expect(inkColorFor(c.hex)).toBe(c.hex);
				}
			}
			for (const c of [OLD_BLACK, "#1c1f2680", "rgba(0, 0, 0, 0.5)", "#fff", "not a colour"]) {
				expect(inkColorFor({ color: c, tool: "pen" })).toBe(c);
			}
		}
	});
});

describe("switch on, light theme", () => {
	it("paints the white pen black", () => {
		bodyTheme(false);
		switchTo(true);
		expect(inkColorFor({ color: WHITE, tool: "pen" })).toBe(BLACK);
		expect(inkColorFor(WHITE)).toBe(BLACK);
	});

	it("leaves black and graphite as saved", () => {
		bodyTheme(false);
		switchTo(true);
		expect(inkColorFor({ color: BLACK, tool: "pen" })).toBe(BLACK);
		expect(inkColorFor({ color: GRAPHITE, tool: "pen" })).toBe(GRAPHITE);
	});
});

describe("switch on, dark theme", () => {
	it("paints the black pen and imported near-black light, whole", () => {
		bodyTheme(true);
		switchTo(true);
		expect(inkColorFor({ color: BLACK, tool: "pen" })).toBe(LIGHT_INK);
		expect(inkColorFor({ color: OLD_BLACK, tool: "pen" })).toBe(LIGHT_INK);
	});

	it("keeps the alpha a stored near-black carries", () => {
		bodyTheme(true);
		switchTo(true);
		expect(inkColorFor({ color: "#00000080", tool: "pen" })).toBe(LIGHT_INK + "80");
	});

	it("does not paint graphite the black pen's colour", () => {
		bodyTheme(true);
		switchTo(true);
		const graphite = inkColorFor({ color: GRAPHITE, tool: "pen" });
		expect(graphite).not.toBe(inkColorFor({ color: BLACK, tool: "pen" }));
		expect(graphite).not.toBe(GRAPHITE);
	});

	it("leaves the white pen as saved", () => {
		bodyTheme(true);
		switchTo(true);
		expect(inkColorFor({ color: WHITE, tool: "pen" })).toBe(WHITE);
	});
});

describe("switch on, what stays as saved", () => {
	it("leaves every coloured pen as saved on both themes", () => {
		switchTo(true);
		for (const dark of [false, true]) {
			bodyTheme(dark);
			for (const c of defaultColorsFor("pen")) {
				if (["black", "graphite", "white"].includes(c.name)) continue;
				expect(inkColorFor({ color: c.hex, tool: "pen" }), `${c.name} on ${dark ? "dark" : "light"}`).toBe(c.hex);
			}
		}
	});

	it("leaves the highlighter as saved, a grey one too", () => {
		switchTo(true);
		for (const dark of [false, true]) {
			bodyTheme(dark);
			for (const c of [...defaultColorsFor("highlighter").map((h) => h.hex), WHITE, BLACK, "#888888"]) {
				expect(inkColorFor({ color: c, tool: "highlighter" })).toBe(c);
			}
		}
	});

	it("paints as saved inside a saved-ink scope", () => {
		switchTo(true);
		bodyTheme(false);
		expect(withRawInk(() => inkColorFor({ color: WHITE, tool: "pen" }))).toBe(WHITE);
		bodyTheme(true);
		expect(withRawInk(() => withRawInk(() => inkColorFor(BLACK)))).toBe(BLACK);
		expect(inkColorFor(BLACK), "the scope ends with its painter").toBe(LIGHT_INK);
	});

	it("leaves an export destination to the export rule", () => {
		switchTo(true);
		bodyTheme(false);
		expect(withInkDestination("#ffffff", () => inkColorFor({ color: BLACK, tool: "pen" }))).toBe(BLACK);
		expect(withInkDestination(EXPORT_PAGE_DARK, () => inkColorFor({ color: WHITE, tool: "pen" }))).toBe(WHITE);
	});
});

describe("switch on, the page it reads", () => {
	it("follows a theme flip with no stale memo", () => {
		switchTo(true);
		bodyTheme(false);
		expect(inkColorFor(WHITE)).toBe(BLACK);
		expect(inkColorFor(BLACK)).toBe(BLACK);
		bodyTheme(true);
		expect(inkColorFor(WHITE)).toBe(WHITE);
		expect(inkColorFor(BLACK)).toBe(LIGHT_INK);
		bodyTheme(false);
		expect(inkColorFor(WHITE)).toBe(BLACK);
		expect(inkColorFor(BLACK)).toBe(BLACK);
	});

	it("takes the slides override over the body", () => {
		switchTo(true);
		bodyTheme(false);
		setInkThemeOverride(true);
		expect(inkColorFor(BLACK)).toBe(LIGHT_INK);
		bodyTheme(true);
		setInkThemeOverride(false);
		expect(inkColorFor(WHITE)).toBe(BLACK);
	});

	it("paints wet ink and the committed stroke the same at pen-up", () => {
		switchTo(true);
		for (const dark of [false, true]) {
			bodyTheme(dark);
			for (const c of [...defaultColorsFor("pen").map((p) => p.hex), OLD_BLACK]) {
				const committed = inkColorFor({ color: c, tool: "pen" });
				expect(inkColorFor({ color: c }), `wet style ${c}`).toBe(committed);
				expect(inkColorFor(c), `predicted tail ${c}`).toBe(committed);
			}
		}
	});

	it("is the export's ink: switch on equals a dark export page and a white export page", () => {
		switchTo(true);
		for (const c of defaultColorsFor("pen")) {
			bodyTheme(true);
			expect(inkColorFor({ color: c.hex, tool: "pen" }), `${c.name} dark`).toBe(
				[BLACK, GRAPHITE, WHITE].includes(c.hex) ? exportInkColor(c.hex, EXPORT_PAGE_DARK, "pen") : c.hex
			);
			bodyTheme(false);
			expect(inkColorFor({ color: c.hex, tool: "pen" }), `${c.name} light`).toBe(
				[BLACK, GRAPHITE, WHITE].includes(c.hex) ? exportInkColor(c.hex, "#ffffff", "pen") : c.hex
			);
		}
	});
});

describe("the old theme key", () => {
	it("does nothing when it is true and the switch is off", () => {
		setInkThemeAdaptation(true);
		for (const dark of [false, true]) {
			bodyTheme(dark);
			expect(inkColorFor({ color: BLACK, tool: "pen" })).toBe(BLACK);
			expect(inkColorFor({ color: WHITE, tool: "pen" })).toBe(WHITE);
		}
		expect(theme.inkReadableOnScreenEnabled?.(), "the old key does not turn the switch on").toBe(false);
	});
});

describe("the look key", () => {
	it("changes when the switch flips, and with the theme only while it is on", () => {
		bodyTheme(false);
		const offLight = inkLookKey();
		bodyTheme(true);
		expect(inkLookKey(), "off: the theme does not change the look").toBe(offLight);
		switchTo(true);
		const onDark = inkLookKey();
		expect(onDark).not.toBe(offLight);
		bodyTheme(false);
		const onLight = inkLookKey();
		expect(onLight).not.toBe(offLight);
		expect(onLight).not.toBe(onDark);
	});
});

describe("export on a dark page", () => {
	it("paints the black pen and imported near-black light, whole", () => {
		expect(readableInkColor(BLACK, EXPORT_PAGE_DARK)).toBe(LIGHT_INK);
		expect(readableInkColor(OLD_BLACK, EXPORT_PAGE_DARK)).toBe(LIGHT_INK);
		expect(exportInkColor(BLACK, EXPORT_PAGE_DARK, "pen")).toBe(LIGHT_INK);
	});

	it("keeps graphite and the black pen two colours", () => {
		const graphite = readableInkColor(GRAPHITE, EXPORT_PAGE_DARK);
		expect(graphite).not.toBe(readableInkColor(BLACK, EXPORT_PAGE_DARK));
		expect(graphite).toBe("#626a77");
	});

	it("leaves a coloured pen on a dark page as it was", () => {
		const was: Record<string, string> = {
			"#2f6de0": "#2f6de0",
			"#cf3040": "#cf3040",
			"#de6b12": "#de6b12",
			"#12873d": "#12873d",
			"#7a4bbd": "#7f52bf",
		};
		for (const [c, out] of Object.entries(was)) expect(readableInkColor(c, EXPORT_PAGE_DARK), c).toBe(out);
	});

	it("leaves a white page export of the palette byte for byte", () => {
		const was: Record<string, string> = {
			"pen #2f6de0": "#2f6de0",
			"pen #000000": "#000000",
			"pen #5f6673": "#5f6673",
			"pen #f4f4f2": "#000000",
			"pen #cf3040": "#cf3040",
			"pen #de6b12": "#de6b12",
			"pen #12873d": "#12873d",
			"pen #7a4bbd": "#7a4bbd",
			"highlighter #ffd60a": "#ffd60a",
			"highlighter #a9e34b": "#a9e34b",
			"highlighter #ff6b9d": "#ff6b9d",
			"highlighter #3bc9db": "#3bc9db",
			"highlighter #ffa94d": "#ffa94d",
		};
		for (const tool of ["pen", "highlighter"] as const) {
			for (const c of defaultColorsFor(tool)) {
				expect(readableInkColor(c.hex, "#ffffff", tool), `${tool} ${c.hex}`).toBe(was[`${tool} ${c.hex}`]);
			}
		}
	});
});
