import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PAGE_GUIDES_CSS } from "./pageGuidesCss";

const root = fileURLToPath(new URL("../../", import.meta.url));

const rulesOf = (text: string): string =>
	text
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.split("\n")
		.map((line) => line.trimEnd())
		.filter((line) => line !== "")
		.join("\n");

it("the rig's page guides rules match styles.css, from the box rule through the off rule", () => {
	const css = readFileSync(root + "styles.css", "utf8").replace(/\r\n/g, "\n");
	const box = ".handwriting-page-guides {", off = "body.handwriting-page-guides-off .handwriting-page-guides {";
	expect(css.split(off).length - 1, "the off rule appears once in styles.css").toBe(1);
	const a = css.indexOf(box), b = css.indexOf(off);
	expect(a, "the box rule comes before the off rule").toBeGreaterThanOrEqual(0);
	expect(b, "the off rule comes after the box rule").toBeGreaterThan(a);
	const second = css.indexOf(box, a + 1);
	expect(second < 0 || second > b, "no second box rule between the two").toBe(true);
	expect(PAGE_GUIDES_CSS, "the rig's copy holds a note").not.toMatch(/\/\*/);
	expect(rulesOf(PAGE_GUIDES_CSS)).toBe(rulesOf(css.slice(a, css.indexOf("}", b) + 1)));
	expect(PAGE_GUIDES_CSS).toContain("position: absolute;");
});
