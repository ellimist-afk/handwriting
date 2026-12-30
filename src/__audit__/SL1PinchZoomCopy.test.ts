import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const source = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

it("#145 README promises pinch to zoom once, for pdfs and notes; the site names Infinite canvas beside its promise", () => {
	const readme = source("README.md").split(/\r?\n/).filter((l) => /^\* pinch to zoom/.test(l));
	const site = source("docs/index.html").split(/\r?\n/).filter((l) => /<li>pinch to zoom/i.test(l));
	expect(readme).toHaveLength(1);
	expect(readme[0]).toMatch(/\bpdfs\b/i);
	expect(readme[0]).toMatch(/\bnotes\b/i);
	for (const line of site) expect(line).toMatch(/infinite canvas/i);
});
