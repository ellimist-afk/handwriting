import { describe, expect, it } from "vitest";

import { InkOverlayPlugin } from "./InkOverlay";
import { SelectionModel } from "../objects/SelectionModel";

function wholePaintWithStandIn(shrinks: boolean) {
	const proto = Object.create(InkOverlayPlugin.prototype) as object;
	const o = new Proxy(proto, {
		set(target, key, value) {
			Object.defineProperty(target, key, { value, writable: true, configurable: true, enumerable: true });
			return true;
		},
	}) as Record<string, unknown>;
	const held = { pen: {}, hl: null, at: { x: 0, y: 0, zoom: 1 }, backing: 1, mark: { stamp: "held" } };
	const copied: unknown[] = [];
	o.selection = new SelectionModel();
	o.filePath = () => null;
	o.committedBacking = 1;
	o.dpr = 1;
	o.extentMayBuild = true;
	o.extentArmAsked = false;
	o.highlightPairDeferred = false;
	o.markCommittedPaint = () => undefined;
	o.usableExtent = () => null;
	o.standIn = held;
	o.extentBuild = null;
	o.armExtentBuild = () => {
		o.extentBuild = {};
		if (shrinks) o.standIn = { ...held, pen: {}, backing: 0.5, mark: null };
	};
	o.dropStandIn = () => { o.standIn = null; };
	o.retryStandInLater = () => undefined;
	o.usableStandIn = () => o.standIn;
	o.inQueuedFrame = true;
	o.standInMarkHolds = () => true;
	o.copyFromStandIn = (stand: unknown) => { copied.push(stand); return true; };
	o.committedCtx = new Proxy({}, { get: () => () => undefined });
	o.heldRaster = null;
	return { overlay: o as unknown as InkOverlayPlugin, held, copied, now: () => o.standIn as typeof held | null };
}

describe("a whole paint whose arm shrinks the stand-in copies the shrunk one", () => {
	it("copies the shrunk stand-in once, not keeping the old one's mark", () => {
		const { overlay, held, copied, now } = wholePaintWithStandIn(true);
		overlay.paintCommittedWork({ x: 0, y: 0, zoom: 1 }, "all", []);
		const shrunk = now();
		expect(shrunk, "the arm replaced the stand-in").not.toBe(held);
		expect(copied, "the shrunk stand-in copied once").toEqual([shrunk]);
		expect(shrunk?.mark ?? null, "the old stand-in's mark not handed on").not.toBe(held.mark);
	});

	it("keeps the stand-in and copies nothing when the arm leaves it alone", () => {
		const { overlay, held, copied, now } = wholePaintWithStandIn(false);
		overlay.paintCommittedWork({ x: 0, y: 0, zoom: 1 }, "all", []);
		expect(now(), "the same stand-in").toBe(held);
		expect(copied, "nothing copied").toEqual([]);
		expect(held.mark, "its mark kept").toEqual({ stamp: "held" });
	});
});
