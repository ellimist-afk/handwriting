import probe from "./probe.cjs";
import { beforeAll, expect, it } from "vitest";

declare const process: { env: { BLOCK_PLACE_OUT?: string; LANE_KIND?: string } };

interface Check {
	id: string;
	step: string;
	actual: unknown;
	expected: unknown;
}

let checks: Check[];
beforeAll(async () => {
	const out = process.env.BLOCK_PLACE_OUT;
	if (process.env.LANE_KIND !== "paint" || !out) throw Error("Set LANE_KIND=paint and BLOCK_PLACE_OUT");
	checks = await probe(out);
	for (const [id, count] of Object.entries({ "3a": 2, "3b": 4, "4a": 2, "4b": 2, "4c": 1, "4d": 1, "4f": 24, "4g": 1, "4h": 1, "3a-point": 4, "3b-point": 4, "4c-point": 2, "4d-point": 2, "4f-point": 4 })) {
		expect(checks.filter((c) => c.id === id), id).toHaveLength(count);
	}
}, 120000);

function compare(id: string) {
	const rows = checks.filter((c) => c.id === id);
	expect(rows.map((c) => [c.step, c.actual])).toEqual(rows.map((c) => [c.step, c.expected]));
}

it("3a The editor counts the full visible height before the first input", () => compare("3a"));
it("3b The editor counts the full height after narrowing and widening", () => compare("3b"));
it("4a Writing in the mounted block leaves the note unchanged", () => compare("4a"));
it("4b The block adds its own height once", () => compare("4b"));
it("4c A click at the end of the paragraph above types there", () => compare("4c"));
it("4d A click at the start of the paragraph below types there", () => compare("4d"));
it("4f Text, gap and typing survive scrolling, resizing and reopening", () => compare("4f"));
it("4g Reading view shows one block and one gap between the paragraphs", () => compare("4g"));
it("4h The block prints once between the paragraphs", () => compare("4h"));

it("3a A block at a line start has its full height before typing", () => compare("3a-point"));
it("3b A block at a line start keeps the right height in both resize directions", () => compare("3b-point"));
it("4c The first click above a block at a line start types there", () => compare("4c-point"));
it("4d The first click below a block at a line start types there", () => compare("4d-point"));
it("4f The first click on either side of a resized block at a line start types there", () => compare("4f-point"));
