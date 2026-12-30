import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, openMobileChrome, type Browser } from "./harness";

let browser: Browser;

beforeAll(async () => {
	browser = await launch();
}, 120_000);

afterAll(async () => {
	await browser?.close();
});

describe("the mobile toolbar has a usable row between host chrome", () => {
	it("reproduces both extremes, then keeps all three middle anchors clear", async () => {
		const mobile = await openMobileChrome(browser);
		try {
			const top = await mobile.probe("top-right");
			expect(top.viewport).toEqual({ width: 360, height: 780, dpr: 3 });
			expect(top.hitsHeader, "the top collision control is inert").toBe(true);
			expect(top.hitsBottomNav).toBe(false);

			const bottom = await mobile.probe("bottom-right");
			expect(bottom.hitsHeader).toBe(false);
			expect(bottom.hitsBottomNav, "the bottom collision control is inert").toBe(true);

			for (const corner of ["middle-left", "middle-center", "middle-right"] as const) {
				const probe = await mobile.probe(corner);
				expect(probe.hitsHeader, corner).toBe(false);
				expect(probe.hitsBottomNav, corner).toBe(false);
				expect(probe.pane.right - probe.pane.left, `${corner} pane width`).toBeCloseTo(360, 1);
				expect(probe.strip.right - probe.strip.left, `${corner} strip width`).toBeCloseTo(
					218,
					1
				);
				if (corner === "middle-left") {
					expect(probe.strip.left, corner).toBeCloseTo(probe.pane.left + 8, 1);
				} else if (corner === "middle-center") {
					expect((probe.strip.left + probe.strip.right) / 2, corner).toBeCloseTo(
						(probe.pane.left + probe.pane.right) / 2,
						1
					);
				} else {
					expect(probe.strip.right, corner).toBeCloseTo(probe.pane.right - 8, 1);
				}
				expect(probe.strip.left, corner).toBeGreaterThanOrEqual(probe.pane.left);
				expect(probe.strip.right, corner).toBeLessThanOrEqual(probe.pane.right);
				expect(probe.strip.top, corner).toBeGreaterThanOrEqual(probe.pane.top);
				expect(probe.strip.bottom, corner).toBeLessThanOrEqual(probe.pane.bottom);
				expect((probe.strip.top + probe.strip.bottom) / 2, corner).toBeCloseTo(
					(probe.pane.top + probe.pane.bottom) / 2,
					1
				);
			}

			for (const corner of ["middle-left", "middle-center", "middle-right"] as const) {
				const probe = await mobile.probe(corner, true);
				expect(probe.hitsHeader, `${corner} pill`).toBe(false);
				expect(probe.hitsBottomNav, `${corner} pill`).toBe(false);
				expect(probe.strip.right - probe.strip.left, `${corner} pill width`).toBeCloseTo(34, 1);
				expect(probe.strip.bottom - probe.strip.top, `${corner} pill height`).toBeCloseTo(34, 1);
				if (corner === "middle-left") {
					expect(probe.strip.left, `${corner} pill`).toBeCloseTo(probe.pane.left + 15, 1);
				} else if (corner === "middle-center") {
					expect((probe.strip.left + probe.strip.right) / 2, `${corner} pill`).toBeCloseTo(
						(probe.pane.left + probe.pane.right) / 2,
						1
					);
				} else {
					expect(probe.strip.right, `${corner} pill`).toBeCloseTo(probe.pane.right - 15, 1);
				}
				expect(probe.strip.left, `${corner} pill`).toBeGreaterThanOrEqual(probe.pane.left);
				expect(probe.strip.right, `${corner} pill`).toBeLessThanOrEqual(probe.pane.right);
				expect(probe.strip.top, `${corner} pill`).toBeGreaterThanOrEqual(probe.pane.top);
				expect(probe.strip.bottom, `${corner} pill`).toBeLessThanOrEqual(probe.pane.bottom);
				expect((probe.strip.top + probe.strip.bottom) / 2, `${corner} pill`).toBeCloseTo(
					(probe.pane.top + probe.pane.bottom) / 2,
					1
				);
			}
		} finally {
			await mobile.close();
		}
	}, 120_000);
});
