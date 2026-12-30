import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("BUGREPORT-PHONE-ROW-01: wrap the buttons so Upload to developer is not clipped on a phone", () => {
	const css = readFileSync("styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
	const rows = [...css.matchAll(/\.handwriting-diagnostic-text-controls\s*\{([^}]*)\}/g)];
	expect(rows).toHaveLength(1);
	const row = rows[0]![1]!;
	expect(row).toMatch(/display:\s*flex\s*;/);
	expect(row).toMatch(/justify-content:\s*flex-end\s*;/);
	expect(row).toMatch(/margin-top:\s*var\(--size-4-3\)\s*;/);
	expect(row).not.toMatch(/(?:^|;)\s*(?:column-)?gap\s*:/);
	expect.soft(row).toMatch(/flex-wrap:\s*wrap\s*;/);
	expect.soft(row).toMatch(/row-gap:\s*var\(--size-4-2\)\s*;/);
});
