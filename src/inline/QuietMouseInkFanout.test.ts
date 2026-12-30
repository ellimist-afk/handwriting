import { beforeEach, describe, expect, it, vi } from "vitest";

import { addStripSurface, releaseMouseInkQuietlyEverywhere } from "./InkOverlay";
import { markPenHardwareSeen, penHardwareSeen, resetPenToolsForTest } from "./PenToolsMode";
import { armMouseInkQuietly, mouseInkEnabled, setMouseInk } from "./MouseInk";
import * as MouseInk from "./MouseInk";

describe("releaseMouseInkQuietlyEverywhere: a mouse put-down repaints every open strip", () => {
	beforeEach(() => resetPenToolsForTest());

	it("reaches a registered (PDF-like) strip surface, not just the caller's own strip", () => {
		markPenHardwareSeen();
		armMouseInkQuietly();
		const refresh = vi.fn();
		const undo = addStripSurface(refresh);
		try {
			refresh.mockClear();

			releaseMouseInkQuietlyEverywhere();

			expect(refresh).toHaveBeenCalledTimes(1);
		} finally {
			undo();
		}
	});

	it("still does the release itself - mouse ink off and the hardware light cleared", () => {
		markPenHardwareSeen();
		armMouseInkQuietly();
		expect(mouseInkEnabled()).toBe(true);
		expect(penHardwareSeen()).toBe(true);

		releaseMouseInkQuietlyEverywhere();

		expect(mouseInkEnabled()).toBe(false);
		expect(penHardwareSeen()).toBe(false);
	});

	it("reaches the registered surface even with nothing to release (idempotent, not a crash)", () => {
		const refresh = vi.fn();
		const undo = addStripSurface(refresh);
		try {
			refresh.mockClear();

			releaseMouseInkQuietlyEverywhere();

			expect(refresh).toHaveBeenCalledTimes(1);
		} finally {
			undo();
		}
	});
});

describe("mouse ink: a quiet arm and a quiet put-down never reach the saved setting", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		setMouseInk(false);
	});

	it("MouseInk has no persistence writer left for a quiet path to call", () => {
		expect(Object.keys(MouseInk)).not.toContain("setPersistMouseInk");
		expect(Object.keys(MouseInk).filter((k) => /persist/i.test(k))).toEqual([]);
		expect(Object.keys(MouseInk)).toContain("armMouseInkQuietly");
	});

	it("the load line puts a quietly armed session back to the saved off", () => {
		const saved = { mouseInk: false };
		setMouseInk(saved.mouseInk);

		armMouseInkQuietly();

		expect(mouseInkEnabled()).toBe(true);
		expect(saved.mouseInk).toBe(false);

		setMouseInk(saved.mouseInk);

		expect(mouseInkEnabled()).toBe(false);
	});

	it("the load line brings an explicit ON back after a quiet put-down", () => {
		const saved = { mouseInk: true };
		setMouseInk(saved.mouseInk);

		releaseMouseInkQuietlyEverywhere();

		expect(mouseInkEnabled()).toBe(false);
		expect(saved.mouseInk).toBe(true);

		setMouseInk(saved.mouseInk);

		expect(mouseInkEnabled()).toBe(true);
	});
});
