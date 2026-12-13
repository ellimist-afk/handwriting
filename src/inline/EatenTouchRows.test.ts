/**
 * A touch the router eats from the browser's touch stream has no pointer behind its row, so the row's own x and y read
 * 0, 0. Each such row carries each changed touch's id, place and radii in its note instead. Rows only: what is eaten
 * does not change.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePenRouter } from "./InlinePenRouter";
import { resetPenToolsForTest } from "./PenToolsMode";
import { captureInlinePenTrace, clearInlinePenTrace } from "./InlinePenRouterTrace";
import { setDiagnosticsEnabled } from "../diag/DiagSwitch";
import { fakeEl, installFakeWindow, penEvent, recorder, winHandlers } from "../../test/routerHarness";

let undoWindow: () => void;
const routers: InlinePenRouter[] = [];
let clock = 1000;
beforeAll(() => {
	undoWindow = installFakeWindow();
});
afterAll(() => undoWindow());
beforeEach(() => {
	clock = 1000;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	resetPenToolsForTest();
	setDiagnosticsEnabled(true);
	clearInlinePenTrace();
});
afterEach(() => {
	for (const r of routers.splice(0)) r.dispose();
	setDiagnosticsEnabled(false);
	clearInlinePenTrace();
	vi.restoreAllMocks();
});

type T = { id: number; x: number; y: number; rx: number; ry: number; touchType?: string };

function rig() {
	const el = fakeEl();
	Object.assign(el, { scrollWidth: 800, clientWidth: 800, scrollHeight: 6000, clientHeight: 600, scrollTop: 1000 });
	const router = new InlinePenRouter(el as unknown as HTMLElement, el as unknown as HTMLElement, { ...recorder().cb, fingerInk: () => false, penOff: () => false } as never, () => 1);
	routers.push(router);
	const prevented: string[] = [];
	const touch = (t: T) => ({ identifier: t.id, touchType: t.touchType ?? "direct", clientX: t.x, clientY: t.y, radiusX: t.rx, radiusY: t.ry });
	const native = (type: string, changed: T[], all: T[] = changed) => {
		clock += 8;
		winHandlers.get(type)?.({
			type,
			target: el,
			cancelable: true,
			changedTouches: changed.map(touch),
			touches: all.map(touch),
			preventDefault() {
				prevented.push(type);
			},
			stopPropagation() {},
		} as unknown as Event);
	};
	const hoverPen = () => {
		const ev = penEvent("pointermove", (clock += 8), { pointerId: 9, pointerType: "pen", x: 600, y: 200, pressure: 0, buttons: 0 });
		el.handlers.get("pointermove")!(ev as unknown as Event);
	};
	return { native, hoverPen, prevented };
}

const notes = (type: string): string[] => captureInlinePenTrace({}).events.filter((r) => r.type === type).map((r) => r.note);

describe("eaten touch rows carry each touch's place and size", () => {
	it("a palm-sized touch: its id, point and radii", () => {
		const h = rig();
		h.native("touchstart", [{ id: 501, x: 375.5, y: 705, rx: 41.5, ry: 42 }]);
		expect(h.prevented, "eaten as before").toEqual(["touchstart"]);
		expect(notes("touchstart").filter((n) => n.includes("eaten"))).toEqual(["palm-sized touch eaten (keyboard suppression); 501 at 375.5,705 r 41.5x42"]);
	});

	it("a touch the palm gate owns: every changed touch, in order", () => {
		const h = rig();
		h.hoverPen();
		const a = { id: 501, x: 396, y: 362.5, rx: 31.5, ry: 32 };
		const b = { id: 502, x: 375.5, y: 705, rx: 21.5, ry: 42 };
		h.native("touchstart", [a, b]);
		h.native("touchmove", [{ ...a, y: 370 }, b], [{ ...a, y: 370 }, b]);
		expect(h.prevented, "eaten as before").toEqual(["touchstart", "touchmove"]);
		expect(notes("touchmove").filter((n) => n.includes("eaten"))).toEqual([
			"touch eaten: native contact belongs to palm gate; 501 at 396,370 r 31.5x32, 502 at 375.5,705 r 21.5x42",
		]);
	});

	it("a stylus touch: its point, and ? where the platform gives no radius", () => {
		const h = rig();
		h.native("touchstart", [{ id: 7, x: 10.25, y: 20, rx: Number.NaN, ry: 0.5, touchType: "stylus" }]);
		expect(h.prevented, "eaten as before").toEqual(["touchstart"]);
		expect(notes("touchstart").filter((n) => n.includes("eaten"))).toEqual(["stylus touch eaten (webkit text layer); 7 at 10.3,20 r ?x0.5"]);
	});
});
