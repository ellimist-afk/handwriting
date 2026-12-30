import { describe, expect, it } from "vitest";
import { chromium } from "playwright";
import css from "../styles.css?raw";
import { codeOnly } from "./CodeOnly";
import { THEME_PLACED_BLOCKS } from "./inline/ContentOrigin";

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
			".cm-editor.handwriting-note-viewport.handwriting-note-viewport-own-lines:not(.handwriting-note-viewport-held-box) .cm-contentContainer.cm-contentContainer > .cm-content > *",
			`.cm-editor.handwriting-note-viewport.handwriting-note-viewport-own-lines.handwriting-note-viewport-held-box .cm-contentContainer.cm-contentContainer > .cm-content > :is(${THEME_PLACED_BLOCKS})`.split(",")[0]!.trim(),
			'.cm-scroller:has(> .handwriting-ink-overlay[data-handwriting-input="writing"]) > .cm-cursorLayer',
			'.cm-scroller:has(> .handwriting-ink-overlay[data-handwriting-input="writing"]) > .cm-sizer > .cm-contentContainer > .cm-content',
		]);
	});

	it("the held box leaves to the theme the blocks paintedColumnMargin reads past, the same list on both own-lines selectors", () => {
		expect(code.split(`.cm-contentContainer.cm-contentContainer > .cm-content > :not(${THEME_PLACED_BLOCKS})`).length - 1).toBe(2);
	});

	it("zoomed in, the held box moves the same blocks left with the text line's start, and nothing else", () => {
		const shifted = rules.filter((r) => r.decls.some((d) => d.startsWith("translate: var(--handwriting-note-block-shift")));
		expect(shifted.map((r) => r.selector)).toEqual([
			`.cm-editor.handwriting-note-viewport.handwriting-note-viewport-own-lines.handwriting-note-viewport-held-box .cm-contentContainer.cm-contentContainer > .cm-content > :is(${THEME_PLACED_BLOCKS})`,
		]);
		expect(shifted[0]!.decls).toEqual(["translate: var(--handwriting-note-block-shift, none)"]);
	});

	it("uses one paper colour for the whole dark PDF, with or without a painted sheet, and names no page", () => {
		const paper = rules.filter(r => /handwriting-dark-export|handwriting-export-paper/.test(r.selector));
		const fills = paper.flatMap(r => r.decls.filter(d => /^background(?:-|:)/.test(d)).map(d => [r.selector, d]));
		expect(fills).toEqual([
			["html.handwriting-dark-export, body.handwriting-dark-export, body.handwriting-dark-export > div.print", "background: var(--handwriting-export-paper) !important"],
			["html.handwriting-dark-export-sheet", "background-color: transparent !important"],
			["html.handwriting-dark-export-sheet > body.handwriting-dark-export > div.print", "background-color: transparent !important"],
		]);
		expect(code).toMatch(/@supports\s*\(page: handwriting-export-paper\)\s*\{\s*html\.handwriting-dark-export-sheet\s*\{\s*background-color: transparent !important;\s*\}\s*html\.handwriting-dark-export-sheet > body\.handwriting-dark-export > div\.print\s*\{\s*background-color: transparent !important;/);
		expect(rules.filter((r) => r.selector.includes("@page") || r.decls.some((d) => /^page\s*:/.test(d))).map((r) => r.selector)).toEqual([]);
	});

	it("`!important` only in these rules", () => {
		const marked = rules.filter((r) => r.decls.some((d) => d.includes("!important")));
		expect(marked.map((r) => first(r.selector))).toEqual([
			"html.handwriting-dark-export",
			"html.handwriting-dark-export-sheet",
			"html.handwriting-dark-export-sheet > body.handwriting-dark-export > div.print",
			"body.handwriting-dark-export > div.print .markdown-preview-view",
			"body.handwriting-dark-export",
			"html body.handwriting-dark-export > div.print",
			".cm-scroller.handwriting-paper-previewing",
			".cm-scroller.handwriting-paper-previewing .handwriting-paper-grid-column",
			".cm-scroller.handwriting-touch-guard *",
			".pdf-viewer-container.handwriting-touch-guard *",
			".cm-editor.handwriting-note-viewport > .cm-scroller > .cm-sizer",
			".cm-editor.handwriting-note-viewport.handwriting-note-viewport-own-lines > .cm-scroller > .cm-sizer",
			".cm-editor.handwriting-note-viewport.handwriting-note-viewport-own-lines:not(.handwriting-note-viewport-held-box) .cm-contentContainer.cm-contentContainer > .cm-content > *",
			".cm-editor.handwriting-note-viewport.handwriting-note-viewport-own-lines > .cm-scroller > .cm-sizer.cm-sizer > .inline-title",
			".cm-editor.handwriting-note-viewport > .cm-scroller > .cm-sizer > .cm-contentContainer",
			":where(.handwriting-gutter-travel .cm-gutters)",
			".markdown-source-view.mod-cm6 .cm-editor:not(.handwriting-note-viewport) .cm-contentContainer.cm-contentContainer > .cm-content > .handwriting-block.is-in-text-column",
		]);
		expect(marked.find(r => r.selector === "html.handwriting-dark-export-sheet > body.handwriting-dark-export > div.print")?.decls).toEqual(["background-color: transparent !important"]);
		expect(marked.reduce((n, r) => n + r.decls.filter((d) => d.includes("!important")).length, 0)).toBe(22);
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
	}, 60_000);

	it("the writing caret: the browser's own caret in the text is see-through while the overlay says writing, the theme's colour once typing", async () => {
		const browser = await chromium.launch({ headless: true });
		try {
			const page = await browser.newPage();
			await page.setContent('<div class="cm-editor"><div class="cm-scroller"><div class="handwriting-ink-overlay" data-handwriting-input="writing"></div><div class="cm-sizer"><div class="cm-contentContainer"><div class="cm-content" contenteditable="true"><div class="cm-line">Book the train for Friday.</div></div></div></div><div class="cm-cursorLayer"></div></div></div>');
			await page.addStyleTag({ content: ".cm-editor .cm-content { caret-color: rgb(1, 2, 3); }" });
			await page.addStyleTag({ content: css });
			const caret = () => page.evaluate(() => getComputedStyle(document.querySelector(".cm-line")!).caretColor);
			expect(await caret(), "writing").toBe("rgba(0, 0, 0, 0)");
			await page.evaluate(() => document.querySelector(".handwriting-ink-overlay")!.setAttribute("data-handwriting-input", "typing"));
			expect(await caret(), "typing").toBe("rgb(1, 2, 3)");
		} finally { await browser.close(); }
	}, 60_000);
});
