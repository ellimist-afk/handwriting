import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { fakeEl, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";

const ALLOWANCE = 96;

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

interface Pull {
	x: number;
	y: number;
}

function rig(opts: { scale?: number; rangeX?: number; rangeY?: number; infiniteCanvas?: boolean } = {}) {
	const { scale = 1, rangeX = 0, rangeY = 3000, infiniteCanvas = false } = opts;
	resetPenToolsForTest();
	const el: ReturnType<typeof fakeEl> & { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number; scrollTo(o: { left?: number; top?: number }): void } = Object.assign(fakeEl(), { scrollWidth: 0, clientWidth: 0, scrollHeight: 0, clientHeight: 0, scrollTo(o: { left?: number; top?: number }) { if (o.left !== undefined) el.scrollLeft = o.left; if (o.top !== undefined) el.scrollTop = o.top; } });
	Object.assign(el, { scrollWidth: 800 + rangeX, clientWidth: 800, scrollHeight: 600 + rangeY, clientHeight: 600 });
	const record = recorder();
	const pulls: Pull[] = [];
	let releases = 0;
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		{
			...record.cb,
			fingerInk: () => false,
			penOff: () => false,
			overscrollAllowancePx: () => (infiniteCanvas ? 0 : ALLOWANCE),
			onOverscrollPull: (x: number, y: number) => pulls.push({ x, y }),
			onOverscrollRelease: () => void releases++,
		} as never,
		() => scale,
	);
	routers.push(router);

	function pointer(type: string, id: number, x: number, y: number, primary = true): void {
		const ev = penEvent(type, type === "pointerdown" ? 10 : 700, {
			pointerId: id,
			pointerType: "touch",
			x,
			y,
			isPrimary: primary,
			pressure: 0,
			buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
		});
		const handler = el.handlers.get(type);
		if (!handler) throw new Error(`missing handler ${type}`);
		handler(ev);
	}

	return {
		el,
		pointer,
		pulls,
		lastPull: () => pulls.at(-1) ?? { x: 0, y: 0 },
		releaseCount: () => releases,
	};
}

function drag(
	h: ReturnType<typeof rig>,
	axis: "x" | "y",
	stepPx: number,
	steps: number,
	fingers = 1,
): void {
	const at = (i: number): { x: number; y: number } =>
		axis === "y" ? { x: 400, y: 100 + i * stepPx } : { x: 400 + i * stepPx, y: 300 };
	for (let f = 1; f <= fingers; f++) {
		const p = at(0);
		h.pointer("pointerdown", f, p.x + (f - 1) * 60, p.y, f === 1);
	}
	for (let i = 1; i <= steps; i++) {
		const p = at(i);
		for (let f = 1; f <= fingers; f++) h.pointer("pointermove", f, p.x + (f - 1) * 60, p.y, f === 1);
	}
	for (let f = fingers; f >= 1; f--) {
		const p = at(steps);
		h.pointer("pointerup", f, p.x + (f - 1) * 60, p.y, f === 1);
	}
}

describe("the assist pan gives at an end and springs back", () => {
	it("one finger dragged down at the top, 400%: the page gives, capped at the allowance", () => {
		const h = rig({ scale: 4, rangeY: 3000 });
		h.el.scrollTop = 0;
		drag(h, "y", 20, 6);
		expect(h.pulls.length, "the drag reported a pull").toBeGreaterThan(0);
		expect(h.lastPull().y, "the give is downward and capped at A").toBeCloseTo(ALLOWANCE, 5);
		expect(h.el.scrollTop, "and the scroller itself never left the top").toBe(0);
		expect(h.releaseCount(), "the lift released it").toBe(1);
	});

	it("two fingers at the floor-side end: no pan, no give - the gap line 5 still has", () => {
		const h = rig({ scale: 1, rangeX: 0, rangeY: 0 });
		h.el.scrollLeft = 0;
		drag(h, "x", 20, 4, 2);
		expect(h.pulls, "no assist, so nothing was refused and nothing was pulled").toEqual([]);
		expect(h.el.scrollLeft, "and the scroller never moved").toBe(0);
		expect(h.releaseCount(), "nothing to release").toBe(0);
	});

	it("CONTROL: scrolling inside the range is untouched - no pull, and the scroller moves", () => {
		const h = rig({ scale: 1, rangeY: 3000 });
		h.el.scrollTop = 1000;
		drag(h, "y", -20, 6);
		expect(h.pulls, "nothing was refused, so nothing was pulled").toEqual([]);
		expect(h.el.scrollTop, "the scroller took the whole gesture").toBeGreaterThan(1000);
		expect(h.releaseCount(), "and there was nothing to release").toBe(0);
	});

	it("CONTROL: with Infinite Canvas on, an end is not a boundary and nothing is pulled", () => {
		const h = rig({ scale: 4, rangeY: 3000, infiniteCanvas: true });
		h.el.scrollTop = 0;
		drag(h, "y", 20, 6);
		expect(h.pulls, "IC on: no give, the page grows into the room instead").toEqual([]);
		expect(h.el.scrollTop).toBe(0);
		expect(h.releaseCount()).toBe(0);
	});
});
