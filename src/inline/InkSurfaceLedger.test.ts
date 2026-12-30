import { describe, expect, it } from "vitest";
import { treeHasNotes } from "../treeNotes.testutil";

const ALL_TS = import.meta.glob("/src/**/*.ts", {
	query: "?raw",
	eager: true,
	import: "default",
}) as Record<string, string>;

const LEDGER = "/src/inline/InkSurfaceRules.test.ts";

const prose = (ALL_TS[LEDGER] ?? "")
	.replace(/\r\n/g, "\n")
	.replace(/^[ \t]*(?:\*|\/\/)[ \t]?/gm, "")
	.replace(/\s+/g, " ");

const annotated = treeHasNotes;

describe("the ink-surface divergence ledger numbers each one once", () => {
	it("reads the ledger at all", () => {
		expect(prose, `${LEDGER} is not in the source scan`).not.toBe("");
	});

	it("gives every numbered divergence its own ordinal", () => {
		const claimed = [...prose.matchAll(/THE ([A-Z]+) one-surface divergence/g)].map(
			(m) => m[1]!
		);
		if (annotated) expect(claimed.length, "a numbered row lost its number").toBeGreaterThanOrEqual(3);
		else expect(claimed, "a ledger with no notes still claims a divergence").toEqual([]);
		expect(
			new Set(claimed).size,
			`two rows claim the same divergence: ${claimed.join(", ")}`
		).toBe(claimed.length);
	});

	it("counts the ones the registry was standing for the same way", () => {
		const standing = [...prose.matchAll(/and the ([a-z]+) this registry was standing/g)].map(
			(m) => m[1]!
		);
		if (annotated) expect(standing.length, "a row stopped saying where it falls").toBeGreaterThanOrEqual(3);
		else expect(standing, "a ledger with no notes still says where a row falls").toEqual([]);
		expect(
			new Set(standing).size,
			`two rows claim the same place in the registry's own run: ${standing.join(", ")}`
		).toBe(standing.length);
	});
});
