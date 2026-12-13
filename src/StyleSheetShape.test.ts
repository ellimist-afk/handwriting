// styles.css: no property twice in one rule, `:has(` and `!important` only where listed, and the computed values they set.
import { describe, expect, it } from "vitest";
import { chromium } from "playwright";
import css from "../styles.css?raw";
import { codeOnly } from "./CodeOnly";

const code = codeOnly(css.replace(/\r\n/g, "\n"));
const rules = [...code.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
	selector: m[1]!.trim().replace(/\s+/g, " "),
	decls: m[2]!.split(/;(?![^(]*\))/).map((d) => d.trim()).filter((d) => d.includes(":")),
}));
const first = (selector: string) => selector.split(",")[0]!.trim();

describe("styles.css shape", () => {
	it("reads every rule, comments dropped", () => {
		expect(rules.length).toBeGreaterThan(300);
		expect(codeOnly("/* a !important b :has( c */ .x { color: red; }")).not.toMatch(/!important|:has\(/);
		expect(codeOnly(".x:has(.y) { color: red !important; }")).toMatch(/!important/);
	});

	it("no property written twice in one rule", () => {
		const twice = rules.flatMap((r) => {
			const names = r.decls.map((d) => d.slice(0, d.indexOf(":")).trim().toLowerCase());
			return names.filter((n, i) => names.indexOf(n) !== i).map((n) => `${first(r.selector)} ${n}`);
		});
		expect(twice).toEqual([]);
	});

	it("`:has(` in one rule only", () => {
		expect(rules.filter((r) => r.selector.includes(":has(")).map((r) => first(r.selector))).toEqual([
			".metadata-container.handwriting-metadata-id-only:not(:has(.metadata-property:not([data-property-key])",
		]);
	});

	it("`!important` only in these rules", () => {
		const marked = rules.filter((r) => r.decls.some((d) => d.includes("!important")));
		expect(marked.map((r) => first(r.selector))).toEqual([
			"html.handwriting-dark-export",
			"body.handwriting-dark-export > div.print .markdown-preview-view",
			"body.handwriting-dark-export",
			"html body.handwriting-dark-export > div.print",
			".cm-scroller.handwriting-paper-previewing",
			".cm-scroller.handwriting-paper-previewing .handwriting-paper-grid-column",
			".cm-scroller.handwriting-touch-guard *",
			".pdf-viewer-container.handwriting-touch-guard *",
			".cm-editor.handwriting-note-viewport > .cm-scroller > .cm-sizer",
			".cm-editor.handwriting-note-viewport.handwriting-note-viewport-own-lines > .cm-scroller > .cm-sizer",
			".cm-editor.handwriting-note-viewport.handwriting-note-viewport-own-lines .cm-contentContainer.cm-contentContainer > .cm-content > *",
			".cm-editor.handwriting-note-viewport.handwriting-note-viewport-own-lines > .cm-scroller > .cm-sizer.cm-sizer > .inline-title",
			".cm-editor.handwriting-note-viewport > .cm-scroller > .cm-sizer > .cm-contentContainer",
			":where(.handwriting-gutter-travel .cm-gutters)",
		]);
		expect(marked.reduce((n, r) => n + r.decls.filter((d) => d.includes("!important")).length, 0)).toBe(18);
	});
});

describe("computed values", () => {
	it("the viewport pane clips, screen and print; the page guides box is gone in print", async () => {
		const browser = await chromium.launch({ headless: true });
		try {
			const page = await browser.newPage();
			await page.setContent('<div class="handwriting-note-viewport-pane"></div><div class="handwriting-page-guides"></div><div class="handwriting-page-guides handwriting-page-guides-previewing"></div>');
			await page.addStyleTag({ content: css });
			const read = () => page.evaluate(() => {
				const [pane, guides, previewing] = [...document.body.children] as HTMLElement[];
				return { overflow: getComputedStyle(pane!).overflow, display: getComputedStyle(guides!).display, preview: getComputedStyle(previewing!).backgroundImage };
			});
			expect(await read()).toEqual({ overflow: "clip", display: "block", preview: "none" });
			await page.emulateMedia({ media: "print" });
			expect(await read()).toEqual({ overflow: "clip", display: "none", preview: "none" });
		} finally { await browser.close(); }
	}, 30_000);
});
