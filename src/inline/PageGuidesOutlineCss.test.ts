/**
 * The page guides' dashed outline as styles.css writes it on the box the overlay places (PageGuides.test.ts holds the
 * box's place and size; test/render/PageGuidesOutline.test.ts reads the same from the computed style and the screen).
 */
import { describe, expect, it } from "vitest";
import css from "../../styles.css?raw";

const text = css.replace(/\r\n/g, "\n");
/** The body of the first rule whose selector is exactly `selector` at a line start, comments dropped, whitespace folded. */
function rule(selector: string): string {
	const at = text.indexOf(`\n${selector} {`);
	expect(at, `${selector}: rule present`).toBeGreaterThanOrEqual(0);
	const open = text.indexOf("{", at), close = text.indexOf("\n}", open);
	return text.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
}
/** Declarations split at top-level semicolons. */
function decls(body: string): Map<string, string> {
	const m = new Map<string, string>();
	for (const d of body.split(/;(?![^(]*\))/)) { const i = d.indexOf(":"); if (i > 0) m.set(d.slice(0, i).trim(), d.slice(i + 1).trim()); }
	return m;
}
const BOX = ".handwriting-page-guides";
const box = () => decls(rule(BOX));

describe("the line style, one place", () => {
	it("ink: the faint text token; dash 4 px; gap 4 px", () => {
		const d = box();
		expect(d.get("--handwriting-page-guide-ink")).toBe("var(--text-faint)");
		expect(d.get("--handwriting-page-guide-dash")).toBe("4px");
		expect(d.get("--handwriting-page-guide-gap")).toBe("4px");
		expect(rule(BOX).match(/\d+%/g), "no strength in the box rule, only the side lines' full height").toEqual(["100%", "100%"]);
	});
	it("a side line: dashed from its top, a dash then a gap, in the guides' ink", () => {
		expect(box().get("--handwriting-page-guide-side")).toBe("repeating-linear-gradient(to bottom, var(--handwriting-page-guide-ink) 0px, var(--handwriting-page-guide-ink) var(--handwriting-page-guide-dash), transparent var(--handwriting-page-guide-dash), transparent calc(var(--handwriting-page-guide-dash) + var(--handwriting-page-guide-gap)))");
	});
});

describe("the outline's three layers", () => {
	/** A layer list split at its top-level commas. */
	const layers = (v: string | undefined): string[] => {
		const out: string[] = [];
		let depth = 0, from = 0;
		const s = v ?? "";
		for (let i = 0; i < s.length; i++) {
			if (s[i] === "(") depth++;
			else if (s[i] === ")") depth--;
			else if (s[i] === "," && depth === 0) { out.push(s.slice(from, i).trim()); from = i + 1; }
		}
		out.push(s.slice(from).trim());
		return out;
	};
	it("side lines: the first two layers, at the box's left and right edges, the paper's rule wide, once each, from the top", () => {
		const d = box();
		const img = d.get("background-image") ?? "";
		expect(img.startsWith("var(--handwriting-page-guide-side), var(--handwriting-page-guide-right), "), img).toBe(true);
		expect(d.get("--handwriting-page-guide-right"), "the right line is drawn").toBe("var(--handwriting-page-guide-side)");
		expect(layers(d.get("background-size")).slice(0, 2)).toEqual(["var(--handwriting-paper-rule, 1px) 100%", "var(--handwriting-paper-rule, 1px) 100%"]);
		expect(layers(d.get("background-position")).slice(0, 2), "starting at the top, at each edge").toEqual(["left top", "right top"]);
		expect(layers(d.get("background-repeat")).slice(0, 2)).toEqual(["no-repeat", "no-repeat"]);
		expect(d.has("border-style") || d.has("border") || d.has("border-width"), "no border").toBe(false);
	});
	it("the top and the page ends: the overlay's line list after the side lines, one layer a line, no tile, dashed from the left", () => {
		const d = box();
		expect(layers(d.get("background-image")).slice(2), "the line list and nothing else: no tile").toEqual(["var(--handwriting-page-guide-lines-image, none)"]);
		expect(layers(d.get("background-size")).slice(2), "each line its own size, from the list").toEqual(["var(--handwriting-page-guide-lines-size, auto)"]);
		expect(layers(d.get("background-position")).slice(2), "each line's place, from the list").toEqual(["var(--handwriting-page-guide-lines-position, left top)"]);
		expect(layers(d.get("background-repeat")).every(r => r === "no-repeat"), `each line once ${d.get("background-repeat")}`).toBe(true);
		expect(rule(BOX), "no page-end tile").not.toContain("conic-gradient");
		expect(d.get("--handwriting-page-guide-end"), "a line's dash: from the left, a dash then a gap, in the guides' ink").toBe("repeating-linear-gradient(to right, var(--handwriting-page-guide-ink) 0px, var(--handwriting-page-guide-ink) var(--handwriting-page-guide-dash), transparent var(--handwriting-page-guide-dash), transparent calc(var(--handwriting-page-guide-dash) + var(--handwriting-page-guide-gap)))");
	});
	it("the cut class drops the right line and nothing else", () => {
		expect([...decls(rule(`${BOX}.handwriting-page-guides-open`)).entries()]).toEqual([["--handwriting-page-guide-right", "none"]]);
	});
});

describe("pins: a preview's own look, nothing with the setting off", () => {
	it("a preview paints the overlay's lines, one layer each, no tile; nothing without them", () => {
		expect([...decls(rule(`${BOX}.handwriting-page-guides-previewing`)).entries()]).toEqual([
			["background-image", "var(--handwriting-page-guide-preview-image, none)"],
			["background-size", "var(--handwriting-page-guide-preview-size, auto)"],
			["background-position", "var(--handwriting-page-guide-preview-position, left top)"],
			["background-repeat", "no-repeat"],
		]);
	});
	it("the setting off hides the box", () => {
		expect(decls(rule(`body.handwriting-page-guides-off ${BOX}`)).get("display")).toBe("none");
	});
});
