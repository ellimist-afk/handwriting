import { describe, it, expect } from "vitest";
import {
	MAX_RUNGS, RUNG_SPACING, cameraOriginYLayout, impliedDocumentTop, ladderShape, rungIndexFor,
} from "./DocumentAnchor";

const shipped = (overlayTop: number, documentTop: number, panY: number, cssScale: number) =>
	(overlayTop - documentTop + panY) / cssScale;

const PAD = 4 * 0.15;

describe("cameraOriginYLayout", () => {
	it("agrees with the document-top form it replaces", () => {
		const cssScale = 0.15, panY = 37, documentTop = -17218.2;
		const rungTop = 56 * RUNG_SPACING;
		const rungRectTop = documentTop - PAD + rungTop * cssScale;
		expect(cameraOriginYLayout(rungTop, 940, rungRectTop, panY, cssScale, PAD)!)
			.toBeCloseTo(shipped(940, documentTop, panY, cssScale), 6);
	});

	it("gives the same camera from every rung, which is why picking one reseeds nothing", () => {
		const cssScale = 0.1, panY = -12, overlayTop = 880, documentTop = -22960.8;
		const pad = 4 * cssScale;
		const at = (k: number) => {
			const rungTop = k * RUNG_SPACING;
			return cameraOriginYLayout(rungTop, overlayTop, documentTop - pad + rungTop * cssScale, panY, cssScale, pad)!;
		};
		const base = at(0);
		for (const k of [1, 56, 112, 225, 1023]) expect(at(k)).toBeCloseTo(base, 6);
	});

	it("carries only the residual through the believed scale", () => {
		const truth = 0.15, believed = 0.15 * 1.01, panY = 0, overlayTop = 900;
		const documentTop = -17218.2;
		const rungTop = 56 * RUNG_SPACING;
		const rungRectTop = documentTop - PAD + rungTop * truth;
		const wrongE = cameraOriginYLayout(rungTop, overlayTop, rungRectTop, panY, believed, PAD)!;
		const rightE = cameraOriginYLayout(rungTop, overlayTop, rungRectTop, panY, truth, PAD)!;
		const wrongShipped = shipped(overlayTop, documentTop, panY, believed);
		const rightShipped = shipped(overlayTop, documentTop, panY, truth);
		const residual = overlayTop - rungRectTop + panY - PAD;
		const whole = overlayTop - documentTop + panY;
		expect(Math.abs(wrongE - rightE) / Math.abs(wrongShipped - rightShipped))
			.toBeCloseTo(Math.abs(residual) / Math.abs(whole), 6);
		expect(Math.abs(wrongE - rightE)).toBeLessThan(Math.abs(wrongShipped - rightShipped) / 10);
	});

	it("refuses rather than guesses on unusable input", () => {
		expect(cameraOriginYLayout(0, NaN, 0, 0, 0.15, 0)).toBeNull();
		expect(cameraOriginYLayout(0, 0, NaN, 0, 0.15, 0)).toBeNull();
		expect(cameraOriginYLayout(0, 0, 0, 0, 0, 0)).toBeNull();
		expect(cameraOriginYLayout(0, 0, 0, 0, -1, 0)).toBeNull();
		expect(cameraOriginYLayout(NaN, 0, 0, 0, 1, 0)).toBeNull();
		expect(cameraOriginYLayout(0, 0, 0, 0, 1, NaN)).toBeNull();
	});
});

describe("impliedDocumentTop", () => {
	it("reconstructs the document top the anchor stands for", () => {
		const rungTop = 56 * RUNG_SPACING;
		expect(impliedDocumentTop(rungTop, -17218.2 - PAD + rungTop * 0.15, 0.15, PAD)).toBeCloseTo(-17218.2, 6);
	});
});

describe("rungIndexFor", () => {
	it("picks the nearest rung to where the camera was left", () => {
		expect(rungIndexFor(0, RUNG_SPACING, 100)).toBe(0);
		expect(rungIndexFor(RUNG_SPACING * 0.49, RUNG_SPACING, 100)).toBe(0);
		expect(rungIndexFor(RUNG_SPACING * 0.51, RUNG_SPACING, 100)).toBe(1);
		expect(rungIndexFor(114822, RUNG_SPACING, 100)).toBe(56);
	});
	it("clamps instead of reading a rung that is not there", () => {
		expect(rungIndexFor(1e9, RUNG_SPACING, 10)).toBe(9);
		expect(rungIndexFor(-1e9, RUNG_SPACING, 10)).toBe(0);
	});
	it("answers 0 rather than NaN on unusable input, because rung 0 always exists", () => {
		expect(rungIndexFor(NaN, RUNG_SPACING, 10)).toBe(0);
		expect(rungIndexFor(1000, 0, 10)).toBe(0);
		expect(rungIndexFor(1000, RUNG_SPACING, 0)).toBe(0);
	});
	it("the worst residual is half a spacing, which is E's precision claim", () => {
		for (const y of [0, 1, 1023, 1025, 114822, 306186, 1_000_000]) {
			const k = rungIndexFor(y, RUNG_SPACING, MAX_RUNGS);
			if (k > 0 && k < MAX_RUNGS - 1) expect(Math.abs(y - k * RUNG_SPACING)).toBeLessThanOrEqual(RUNG_SPACING / 2);
		}
	});
});

describe("ladderShape", () => {
	it("covers the extent and no more", () => {
		expect(ladderShape(0)).toEqual({ count: 1, spacing: RUNG_SPACING });
		expect(ladderShape(114822)).toEqual({ count: 57, spacing: RUNG_SPACING });
		expect(ladderShape(114822 * 4)).toEqual({ count: 225, spacing: RUNG_SPACING });
	});
	it("doubles the spacing rather than passing the cap", () => {
		const huge = ladderShape(RUNG_SPACING * MAX_RUNGS * 3);
		expect(huge.count).toBeLessThanOrEqual(MAX_RUNGS);
		expect(huge.spacing).toBe(RUNG_SPACING * 4);
	});
	it("treats a missing or negative extent as no extent", () => {
		expect(ladderShape(NaN).count).toBe(1);
		expect(ladderShape(-5).count).toBe(1);
	});
});
