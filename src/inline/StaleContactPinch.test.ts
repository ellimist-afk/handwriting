import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { fakeEl, installFakeWindow, penEvent, recorder, winHandlers } from "../../test/routerHarness";

interface Pinch {
	phase: string;
	ratio: number;
}

let undoWindow: () => void;
const routers: InlinePenRouter[] = [];

beforeAll(() => {
	undoWindow = installFakeWindow();
});

afterAll(() => {
	undoWindow();
});

afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
});

function rig(penOff: boolean) {
	resetPenToolsForTest();
	const el = fakeEl();
	Object.assign(el, { scrollWidth: 2000, clientWidth: 800, scrollHeight: 2000, clientHeight: 600 });
	const record = recorder();
	const pinches: Pinch[] = [];
	el.setPointerCapture = () => {};
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		{
			...record.cb,
			fingerInk: () => false,
			penOff: () => penOff,
			onPinch: (phase: string, ratio: number) => pinches.push({ phase, ratio }),
		} as never,
		() => 1,
	);
	routers.push(router);

	function pointer(type: string, id: number, x: number, primary = true): void {
		const ev = penEvent(type, type === "pointerdown" ? 10 : 700, {
			pointerId: id,
			pointerType: "touch",
			x,
			y: 100,
			isPrimary: primary,
			pressure: 0,
			buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
		});
		const handler = el.handlers.get(type);
		if (!handler) throw new Error(`missing handler ${type}`);
		handler(ev);
	}

	function nativeTouch(type: string, id: number, live: number[]): void {
		const handler = winHandlers.get(type);
		if (!handler) throw new Error(`missing window handler ${type}`);
		handler({
			type,
			target: el,
			changedTouches: [{ identifier: id, touchType: "direct", radiusX: 4, radiusY: 4 }],
			touches: live.map(identifier => ({ identifier, touchType: "direct" })),
			preventDefault() {},
			stopPropagation() {},
		} as unknown as Event);
	}

	const zoomed = (): boolean => pinches.some(p => p.phase === "move" && p.ratio !== 1);
	const ratios = (): number[] => pinches.filter(p => p.phase === "move").map(p => p.ratio);
	const trackedContacts = (): number => (router as unknown as { touchPos: Map<number, unknown> }).touchPos.size;

	return { el, router, pointer, nativeTouch, zoomed, ratios, trackedContacts };
}

const STALE_RETIREMENTS = [
	"native-touchend-only",
	"native-touchcancel-only",
	"lostpointercapture",
	"blur",
] as const;

const CLEAN_RETIREMENTS = ["pointerup", "pointercancel"] as const;

function retire(h: ReturnType<typeof rig>, how: string): void {
	if (how === "pointerup" || how === "pointercancel") h.pointer(how, 1, 100);
	if (how === "lostpointercapture") h.pointer("lostpointercapture", 1, 100);
	if (how === "blur") {
		const blur = winHandlers.get("blur");
		if (!blur) throw new Error("missing blur handler");
		blur({ type: "blur" } as Event);
	}
	h.nativeTouch(how === "native-touchcancel-only" ? "touchcancel" : "touchend", 501, []);
}

function oneFingerAfter(how: string, penOff: boolean): ReturnType<typeof rig> {
	const h = rig(penOff);
	h.pointer("pointerdown", 1, 100);
	h.nativeTouch("touchstart", 501, [501]);
	retire(h, how);
	h.pointer("pointerdown", 2, 200, true);
	h.nativeTouch("touchstart", 502, [502]);
	h.pointer("pointermove", 2, 250, true);
	return h;
}

describe("a single finger after a contact the pointer stream never retired", () => {
	for (const penOff of [false, true]) {
		for (const how of STALE_RETIREMENTS) {
			it(`does not zoom after ${how}; penOff=${penOff}`, () => {
				const h = oneFingerAfter(how, penOff);
				expect(h.ratios()).toEqual([]);
				expect(h.zoomed()).toBe(false);
			});
		}

		it(`leaves no contact behind when the browser says none are down; penOff=${penOff}`, () => {
			const h = rig(penOff);
			h.pointer("pointerdown", 1, 100);
			h.nativeTouch("touchstart", 501, [501]);
			h.nativeTouch("touchend", 501, []);
			expect(h.trackedContacts()).toBe(0);
		});
	}
});

describe("controls: green before the fix and after it", () => {
	for (const penOff of [false, true]) {
		it(`a clean single finger never pinches; penOff=${penOff}`, () => {
			const h = rig(penOff);
			h.pointer("pointerdown", 1, 100);
			h.nativeTouch("touchstart", 501, [501]);
			h.pointer("pointermove", 1, 150);
			expect(h.ratios()).toEqual([]);
		});

		it(`a real two-finger pinch still reports 1.5; penOff=${penOff}`, () => {
			const h = rig(penOff);
			h.pointer("pointerdown", 1, 100);
			h.nativeTouch("touchstart", 501, [501]);
			h.pointer("pointerdown", 2, 200, false);
			h.nativeTouch("touchstart", 502, [501, 502]);
			h.pointer("pointermove", 2, 250, false);
			expect(h.ratios()).toContain(1.5);
		});

		for (const how of CLEAN_RETIREMENTS) {
			it(`a contact retired by ${how} already left nothing to pinch with; penOff=${penOff}`, () => {
				const h = oneFingerAfter(how, penOff);
				expect(h.ratios()).toEqual([]);
			});
		}
	}

	it("a touchend with a finger still down retires nothing", () => {
		const h = rig(false);
		h.pointer("pointerdown", 1, 100);
		h.nativeTouch("touchstart", 501, [501]);
		h.pointer("pointerdown", 2, 200, false);
		h.nativeTouch("touchstart", 502, [501, 502]);
		h.nativeTouch("touchend", 502, [501]);
		expect(h.trackedContacts()).toBe(2);
	});
});
