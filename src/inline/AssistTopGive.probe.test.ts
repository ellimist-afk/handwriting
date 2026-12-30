import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { fakeEl, installFakeWindow, penEvent, recorder } from "../../test/routerHarness";

let undoWindow: () => void;
const routers: InlinePenRouter[] = [];
const report: Record<string, unknown>[] = [];

beforeAll(() => {
	undoWindow = installFakeWindow();
});

afterAll(() => {
	undoWindow();
	console.log("ASSIST-TOP-GIVE " + JSON.stringify(report, null, 1));
});

afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
});

function rig(scale: number, range: number, momentumDisabled: boolean) {
	resetPenToolsForTest();
	const el: ReturnType<typeof fakeEl> & { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number; scrollTo(o: { left?: number; top?: number }): void } = Object.assign(fakeEl(), { scrollWidth: 0, clientWidth: 0, scrollHeight: 0, clientHeight: 0, scrollTo(o: { left?: number; top?: number }) { if (o.left !== undefined) el.scrollLeft = o.left; if (o.top !== undefined) el.scrollTop = o.top; } });
	Object.assign(el, { scrollWidth: 800, clientWidth: 800, scrollHeight: 600 + range, clientHeight: 600 });
	const record = recorder();
	const router = new InlinePenRouter(
		el as unknown as HTMLElement,
		el as unknown as HTMLElement,
		{ ...record.cb, fingerInk: () => false, penOff: () => false } as never,
		() => scale,
	);
	routers.push(router);
	if (momentumDisabled) router.setCanvasMomentumDisabled(true);

	function pointer(type: string, y: number): void {
		const ev = penEvent(type, type === "pointerdown" ? 10 : 700, {
			pointerId: 1,
			pointerType: "touch",
			x: 400,
			y,
			isPrimary: true,
			pressure: 0,
			buttons: type === "pointerup" ? 0 : 1,
		});
		const handler = el.handlers.get(type);
		if (!handler) throw new Error(`missing handler ${type}`);
		handler(ev);
	}

	return { el, router, pointer };
}

function dragDownAtTop(scale: number, range: number, momentumDisabled: boolean) {
	const h = rig(scale, range, momentumDisabled);
	h.el.scrollTop = 0;
	h.pointer("pointerdown", 100);
	for (let i = 1; i <= 6; i++) h.pointer("pointermove", 100 + i * 20);
	const duringDrag = {
		scrollTop: h.el.scrollTop,
		touchAction: h.el.style.touchAction,
		noMomentumClass: h.el.classList.contains("handwriting-no-momentum"),
		assistEngaged: (h.router as unknown as { assistEngaged: boolean }).assistEngaged,
		assistOwns: (h.router as unknown as { assistPointerId: number | null }).assistPointerId !== null,
		range: h.el.scrollHeight - h.el.clientHeight,
	};
	h.pointer("pointerup", 220);
	return { ...duringDrag, scrollTopAfterLift: h.el.scrollTop };
}

describe("a downward drag at the top of the note, per scroll regime", () => {
	for (const [name, scale, range] of [
		["72% zoom, note fits the pane (no inner range)", 0.72, 0],
		["400% zoom, note far taller than the pane", 4, 3000],
	] as const) {
		for (const momentumDisabled of [false, true]) {
			it(`${name}; Infinite Canvas ${momentumDisabled ? "ON" : "OFF"}`, () => {
				const seen = dragDownAtTop(scale, range, momentumDisabled);
				report.push({ regime: name, scale, momentumDisabled, ...seen });
				expect(seen.scrollTop, "the scroller did not move during the drag").toBe(0);
				expect(seen.scrollTopAfterLift, "and is still at the top after the lift").toBe(0);
			});
		}
	}
});
