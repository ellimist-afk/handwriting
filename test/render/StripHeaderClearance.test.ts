import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openLeaf, type Browser, type LeafOptions } from "./harness";

let browser: Browser;

beforeAll(async () => {
	browser = await launch();
}, 120_000);

afterAll(async () => {
	await browser?.close();
});

const PHONE = 420;
const DESKTOP = 1200;

const base: LeafOptions = {
	header: true,
	corner: "top-right",
	collapsed: false,
	width: DESKTOP,
};

async function measure(
	over: Partial<LeafOptions>
): Promise<Awaited<ReturnType<Awaited<ReturnType<typeof openLeaf>>["probe"]>>> {
	const opts = { ...base, ...over };
	const leaf = await openLeaf(browser, opts);
	try {
		return await leaf.probe();
	} finally {
		await leaf.close();
	}
}

describe("the pdf arrangement: the strip mounts on the leaf, header and all", () => {
	it("slides left of the actions row where there is room beside them", async () => {
		const probe = await measure({ width: DESKTOP });
		expect(probe.wouldOverlap, "the defect reproduces without the fix").toBe(true);
		expect(probe.overlaps, "the strip sits on the pane's three-dots").toBe(false);
		expect(probe.strip.right).toBeLessThanOrEqual(probe.actions.left);
		expect(probe.strip.top).toBeCloseTo(probe.undodged.top, 1);
	}, 120_000);

	it("drops below the actions row where there is no room beside them", async () => {
		const probe = await measure({ width: PHONE });
		expect(probe.wouldOverlap).toBe(true);
		expect(probe.overlaps).toBe(false);
		expect(probe.strip.top).toBeGreaterThanOrEqual(probe.actions.bottom);
		expect(probe.strip.left).toBeGreaterThanOrEqual(0);
		expect(probe.strip.right).toBeLessThanOrEqual(PHONE);
	}, 120_000);

	it("moves the collapsed pill, which is what covers the dots while writing", async () => {
		const probe = await measure({ width: PHONE, collapsed: true });
		expect(probe.wouldOverlap, "the pill covers the dots without the fix").toBe(true);
		expect(probe.overlaps).toBe(false);
		expect(probe.strip.right).toBeLessThanOrEqual(probe.actions.left);
	}, 120_000);

	it("clears them from a top-LEFT corner too, when the pane is narrow", async () => {
		const probe = await measure({ width: PHONE, corner: "top-left" });
		expect(probe.wouldOverlap).toBe(true);
		expect(probe.overlaps).toBe(false);
	}, 120_000);

	it("leaves a top-LEFT strip alone on a pane wide enough for both", async () => {
		const probe = await measure({ width: DESKTOP, corner: "top-left" });
		expect(probe.wouldOverlap).toBe(false);
		expect(probe.overlaps).toBe(false);
		expect(probe.transform === "none" || probe.transform === "").toBe(true);
	}, 120_000);

	it("leaves a bottom-right strip alone at any width", async () => {
		for (const width of [PHONE, DESKTOP]) {
			const probe = await measure({ width, corner: "bottom-right" });
			expect(probe.wouldOverlap, `at ${width}px`).toBe(false);
			expect(probe.transform === "none" || probe.transform === "").toBe(true);
		}
	}, 120_000);

	it("does not compound when the clearance runs a second time", async () => {
		const leaf = await openLeaf(browser, { ...base, width: PHONE });
		try {
			const once = await leaf.probe();
			await leaf.reapply();
			const twice = await leaf.probe();
			expect(twice.strip.left).toBeCloseTo(once.strip.left, 1);
			expect(twice.strip.top).toBeCloseTo(once.strip.top, 1);
			expect(twice.overlaps).toBe(false);
		} finally {
			await leaf.close();
		}
	}, 120_000);
});

describe("the note arrangement: the strip mounts inside the content area", () => {
	it("never meets the actions row, at either width, and is not moved", async () => {
		for (const width of [PHONE, DESKTOP]) {
			const probe = await measure({ width, header: false });
			expect(probe.wouldOverlap, `at ${width}px`).toBe(false);
			expect(probe.overlaps).toBe(false);
			expect(probe.strip.top).toBeGreaterThanOrEqual(probe.actions.bottom);
			expect(probe.transform === "none" || probe.transform === "").toBe(true);
		}
	}, 120_000);
});
