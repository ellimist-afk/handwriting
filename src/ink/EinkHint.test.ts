import { beforeEach, describe, expect, it } from "vitest";
import { noteLag, resetEinkHint, resetEinkHintProgress } from "./EinkHint";

describe("EinkHint", () => {
	beforeEach(() => resetEinkHint());

	it("undefined never fires", () => {
		expect(noteLag(undefined)).toBe(false);
		expect(noteLag(undefined)).toBe(false);
		expect(noteLag(undefined)).toBe(false);
	});

	it("undefined resets a partial run", () => {
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(undefined)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(true);
	});

	it("a median below the threshold never fires", () => {
		expect(noteLag(10)).toBe(false);
		expect(noteLag(10)).toBe(false);
		expect(noteLag(10)).toBe(false);
		expect(noteLag(10)).toBe(false);
	});

	it("three consecutive fresh batches at/above threshold fire exactly once, then latch", () => {
		expect(noteLag(40)).toBe(false);
		expect(noteLag(40)).toBe(false);
		expect(noteLag(40)).toBe(true);
		expect(noteLag(100)).toBe(false);
		expect(noteLag(100)).toBe(false);
	});

	it("equal medians from distinct batches still count", () => {
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(true);
	});

	it("a run broken by a low batch starts over", () => {
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(10)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(true);
	});

	it("boundary: exactly 40 fires, 39.9 does not", () => {
		expect(noteLag(39.9)).toBe(false);
		expect(noteLag(39.9)).toBe(false);
		expect(noteLag(39.9)).toBe(false);
		resetEinkHint();
		expect(noteLag(40)).toBe(false);
		expect(noteLag(40)).toBe(false);
		expect(noteLag(40)).toBe(true);
	});

	it("resetEinkHintProgress clears a partial run", () => {
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		resetEinkHintProgress();
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(true);
	});

	it("resetEinkHintProgress does NOT reopen the latch", () => {
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(true);
		resetEinkHintProgress();
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
	});

	it("resetEinkHint clears the latch as well, so the suite can start clean", () => {
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(true);
		resetEinkHint();
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(false);
		expect(noteLag(50)).toBe(true);
	});
});
