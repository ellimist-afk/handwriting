import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openStrip, type Browser, type Harness } from "./harness";
import type { StripGridProbe } from "./stripPage";

let browser: Browser;
let strip: Harness;
beforeAll(async () => {
	browser = await launch();
	strip = await openStrip(browser);
}, 120_000);
afterAll(async () => {
	await strip?.close();
	await browser?.close();
});

const ROOMY = 480;
const WRAPPED = 300;
const STACK = 120;

const full = (p: StripGridProbe): StripGridProbe["lines"] => p.lines.slice(0, -1);

describe("a strip with room for its row", () => {
	it("is one flex line, and its group dividers are drawn", async () => {
		const p = await strip.grid({ width: ROOMY });
		expect(p.wrapped).toBe(false);
		expect(p.display).toBe("flex");
		expect(p.lines).toHaveLength(1);
		expect(p.dividerDisplays).toEqual(["block", "block"]);
		expect(p.dividerWidths).toEqual([9, 9]);
		expect(p.dividerPlaces, "the lines sit after the fixed four and before the last two").toMatchObject([
			{ buttonsBefore: 4 },
			{ buttonsAfter: 2 },
		]);
	});
});

describe("a strip too narrow for its row even folded", () => {
	it("says so, in a class, and lays itself out as a grid", async () => {
		const p = await strip.grid({ width: WRAPPED });
		expect(p.wrapped).toBe(true);
		expect(p.display).toBe("grid");
		expect(p.lines.length).toBeGreaterThan(1);
	});

	it("draws no group dividers at all", async () => {
		const p = await strip.grid({ width: WRAPPED });
		expect(p.dividerDisplays).toEqual(["none", "none"]);
		expect(p.dividerWidths).toEqual([0, 0]);
		expect(p.dividerPlaces, "the same two lines, hidden").toMatchObject([{ buttonsBefore: 4 }, { buttonsAfter: 2 }]);
	});

	it("gives every line the same left edge and the same width bar the last", async () => {
		const p = await strip.grid({ width: WRAPPED });
		const lefts = new Set(p.lines.map((l) => l.left));
		expect([...lefts]).toHaveLength(1);
		const widths = new Set(full(p).map((l) => l.width));
		expect([...widths]).toHaveLength(1);
		const first = p.lines[0];
		if (!first) throw new Error("a wrapped strip with no lines");
		for (const line of p.lines) expect(line.width).toBeLessThanOrEqual(first.width);
	});

	it("spreads its cells evenly rather than stranding the remainder", async () => {
		const p = await strip.grid({ width: WRAPPED });
		const counts = p.lines.map((l) => l.count);
		const cols = counts[0];
		if (cols === undefined) throw new Error("a wrapped strip with no lines");
		for (const c of counts.slice(0, -1)) expect(c).toBe(cols);
		const last = counts[counts.length - 1];
		if (last === undefined) throw new Error("a wrapped strip with no lines");
		expect(last).toBeGreaterThan(0);
		expect(cols - last).toBeLessThan(counts.length);
	});
});

describe("opening the fold on a wrapped strip", () => {
	it("gives the folded row the whole grid rather than a column of it", async () => {
		const p = await strip.grid({ width: WRAPPED, open: true });
		expect(p.wrapped).toBe(true);
		expect(p.moreRow).not.toBeNull();
		expect(p.moreRow?.open).toBe(true);
		expect(p.moreRow?.count).toBeGreaterThan(0);
		expect(p.moreRow?.width).toBe(p.content.width);
	});

	it("leaves the lines above it as even as they were", async () => {
		const shut = await strip.grid({ width: WRAPPED });
		const open = await strip.grid({ width: WRAPPED, open: true });
		expect(open.lines.map((l) => l.count)).toEqual(shut.lines.map((l) => l.count));
		expect(open.lines.map((l) => l.width)).toEqual(shut.lines.map((l) => l.width));
	});
});

describe("the narrow pane from the screenshot", () => {
	it("comes out as an even two-wide stack, dividers and all gone", async () => {
		const p = await strip.grid({ width: STACK });
		expect(p.wrapped).toBe(true);
		expect(p.display).toBe("grid");
		expect(p.dividerDisplays).toEqual(["none", "none"]);
		expect(p.dividerPlaces, "the same two lines in the stack").toMatchObject([{ buttonsBefore: 4 }, { buttonsAfter: 2 }]);
		const counts = p.lines.map((l) => l.count);
		expect(counts.slice(0, -1).every((c) => c === 2)).toBe(true);
		expect(counts[counts.length - 1]).toBeLessThanOrEqual(2);
		const lefts = new Set(p.lines.map((l) => l.left));
		expect([...lefts]).toHaveLength(1);
	});
});
