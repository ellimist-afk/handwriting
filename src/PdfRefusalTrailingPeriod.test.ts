import { describe, expect, it } from "vitest";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

const PERIOD = ".";

const REFUSALS: ReadonlyArray<{ name: string; body: string }> = [
	{
		name: "PDF_INK_NOT_READY",
		body: "Handwriting: this PDF's ink storage is not ready. nothing was deleted",
	},
	{
		name: "PDF_INK_CHANGED_DURING_BACKUP",
		body:
			"Handwriting: the ink changed while its backup was being made. nothing was deleted. " +
			"run Delete all ink again if you still want to remove it",
	},
];

function shipped(): Array<[string, string]> {
	return Object.entries(ALL_TS).filter(([path]) => !path.endsWith(".test.ts"));
}

describe("the PDF delete-all refusals carry their trailing period", () => {
	it("CONTROL: the sweep reads real files and the needles are the shipped text", () => {
		const files = shipped();
		expect(files.length).toBeGreaterThan(100);
		expect(files.some(([p]) => p.endsWith("/src/main.ts"))).toBe(true);

		for (const { name, body } of REFUSALS) {
			const found = files.filter(([p, src]) => !p.endsWith("/src/i18n/en.ts") && src.includes(body + PERIOD));
			expect(found.length, `${name}: the punctuated sentence is not in any shipped file`).toBe(1);
		}
	});

	it.each(REFUSALS)("$name ends with a period where it ships", ({ body }) => {
		const carriers = shipped()
			.filter(([, src]) => src.includes(body + PERIOD))
			.map(([path]) => path);
		expect(carriers, "the punctuated sentence ships nowhere").not.toEqual([]);
	});

	it.each(REFUSALS)("$name never ships unpunctuated", ({ body }) => {
		const offenders = shipped()
			.filter(([, src]) => src.includes(body + '"'))
			.map(([path]) => path);
		expect(offenders, `the trailing period is missing in: ${offenders.join(", ")}`).toEqual([]);
	});
});
