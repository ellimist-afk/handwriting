import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { installFakeWindow, fakeEl, penEvent } from "../../test/routerHarness";
import { InlinePenRouter, type InlinePenCallbacks } from "./InlinePenRouter";

let uninstall: (() => void) | null = null;
beforeEach(() => { uninstall = installFakeWindow(); });
afterEach(() => { uninstall?.(); uninstall = null; });

function tracked(type: string, t: number, pointerId: number, x = 200, y = 300) {
	const ev = penEvent(type, t, { pointerId, x, y }) as unknown as Record<string, unknown>;
	const seen = { prevented: false };
	ev.preventDefault = () => { seen.prevented = true; };
	return { ev: ev as unknown as PointerEvent, seen };
}

function rig(penOff: () => boolean) {
	const el = fakeEl();
	let downs = 0;
	let ups = 0;
	const cb: InlinePenCallbacks = {
		onPenDown: () => void downs++,
		onPenHover: () => {},
		onPenLeave: () => {},
		onPinch: () => {},
		onPenRaw: () => {},
		onPenMove: () => {},
		onPenUp: () => void ups++,
		penOff,
	};
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, cb);
	const fire = (ev: PointerEvent) => {
		const h = el.handlers.get(ev.type);
		if (!h) throw new Error(`router registered no handler for ${ev.type}`);
		h(ev);
	};
	return { router, fire, get downs() { return downs; }, get ups() { return ups; } };
}

describe("a pen tap the router hands back reaches the editor", () => {
	it("pen off: the tap is handed back uncancelled, which the keyboard mode depends on", () => {
		const r = rig(() => true);
		const down = tracked("pointerdown", performance.now(), 7);
		r.fire(down.ev);
		expect(down.seen.prevented, "a pen-off tap was cancelled, so it cannot place the caret").toBe(false);
		expect(r.downs, "a pen-off tap started a stroke").toBe(0);
	});

	it("pen on: an ordinary tap is claimed", () => {
		const r = rig(() => false);
		const down = tracked("pointerdown", performance.now(), 7);
		r.fire(down.ev);
		expect(down.seen.prevented, "an ordinary pen tap was not cancelled").toBe(true);
		expect(r.downs).toBe(1);
	});

	it("known gap: after a stroke whose end was lost, the next contact with the same pointer id is ignored and handed to the editor", () => {
		const r = rig(() => false);
		const t = performance.now();
		const first = tracked("pointerdown", t, 7);
		r.fire(first.ev);
		expect(first.seen.prevented, "premise: the first contact was claimed").toBe(true);
		const next = tracked("pointerdown", t + 400, 7, 260, 340);
		r.fire(next.ev);
		expect(next.seen.prevented, "the ignored contact is now cancelled: restate this cell").toBe(false);
		expect(r.ups, "the lost stroke is now ended by the next contact: restate this cell").toBe(0);
		expect(r.downs, "the next contact now starts a stroke: restate this cell").toBe(1);
	});
});
