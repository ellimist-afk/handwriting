/** The router's read of a claimed pen in any pane: a pen's claim counts, a finger's or a mouse's does not. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeEl, installFakeWindow, penEvent } from "../../test/routerHarness";
import { InlinePenRouter, type InlinePenCallbacks } from "./InlinePenRouter";

let uninstall: (() => void) | null = null;
const routers: InlinePenRouter[] = [];
beforeEach(() => {
	uninstall = installFakeWindow();
});
afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
	uninstall?.();
	uninstall = null;
});

function pane(): { router: InlinePenRouter; fire: (type: string, t: number) => void } {
	const el = fakeEl();
	const cb: InlinePenCallbacks = {
		onPenDown: () => {},
		onPenHover: () => {},
		onPenLeave: () => {},
		onPinch: () => {},
		onPenRaw: () => {},
		onPenMove: () => {},
		onPenUp: () => {},
		penOff: () => false,
	};
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, cb);
	routers.push(router);
	const fire = (type: string, t: number): void => {
		el.handlers.get(type)!(penEvent(type, t, { buttons: type === "pointerup" ? 0 : 1 }));
	};
	return { router, fire };
}

describe("a claimed pen in any pane", () => {
	it("a pen down in one pane reads true from every pane, and false after its lift", () => {
		const a = pane();
		const b = pane();
		expect(b.router.anyPenClaimed()).toBe(false);
		a.fire("pointerdown", 10);
		expect(a.router.activePenId).not.toBeNull();
		expect(a.router.anyPenClaimed()).toBe(true);
		expect(b.router.anyPenClaimed()).toBe(true);
		a.fire("pointerup", 40);
		expect(b.router.anyPenClaimed()).toBe(false);
	});

	it("a finger or mouse claim reads false, though it is a contact down", () => {
		const a = pane();
		const b = pane();
		b.router.activePenId = 3;
		b.router.activeIsPen = false;
		expect(a.router.anyPenDown()).toBe(true);
		expect(a.router.anyPenClaimed()).toBe(false);
	});
});
