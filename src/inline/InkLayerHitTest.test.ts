/** The ink layer's one hit-test writer on its own: its constants, its writes, and a pane that moves window mid-hover. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOVER_HIT_END_MS, InkLayerHitTest } from "./InkLayerHitTest";
import { HOVER_GHOST_MS } from "./PenCursor";

(globalThis as { window?: unknown }).window = globalThis;

/** A window whose timers run on the test clock until it is closed; a closed window's timers never fire. */
function fakeWin(): { win: Window; close: () => void } {
	let open = true;
	const win = {
		setTimeout: (fn: () => void, ms?: number) => globalThis.setTimeout(() => open && fn(), ms),
		clearTimeout: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
	} as unknown as Window;
	return { win, close: () => (open = false) };
}

function rig(): { hit: InkLayerHitTest; style: Record<string, string>; writes: () => number; moveTo: (w: Window) => void; first: ReturnType<typeof fakeWin> } {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
	const first = fakeWin();
	let current = first.win;
	const style: Record<string, string> = { pointerEvents: "none" };
	let n = 0;
	const layer = { setCssStyles: (s: Record<string, string>) => (n++, Object.assign(style, s)) } as unknown as HTMLElement;
	const hit = new InkLayerHitTest(layer, { win: () => current, anyPenDown: () => false });
	return { hit, style, writes: () => n, moveTo: (w) => (current = w), first };
}

describe("the ink layer's hit-test writer", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("the hover end is its own 250 ms, and the ring's second stays", () => {
		expect(HOVER_HIT_END_MS).toBe(250);
		expect(HOVER_GHOST_MS).toBe(1000);
	});

	it("writes only when the answer changes", () => {
		const { hit, writes } = rig();
		hit.hovered("pen");
		hit.hovered("pen");
		hit.claimed(true);
		hit.claimed(false);
		expect(writes()).toBe(1);
		hit.ended();
		hit.ended();
		expect(writes()).toBe(2);
	});

	it("a pane moved to another window mid-hover, whose old window then closes, still ends 250 ms after the last pen sample", () => {
		const { hit, style, moveTo, first } = rig();
		hit.hovered("pen");
		const second = fakeWin();
		moveTo(second.win);
		vi.advanceTimersByTime(100);
		first.close();
		hit.hovered("pen");
		vi.advanceTimersByTime(249);
		expect(style.pointerEvents).toBe("auto");
		vi.advanceTimersByTime(1);
		expect(style.pointerEvents).toBe("none");
	});

	it("a pane moved to another window mid-hover, whose old window then closes with no pen sample after, still ends 250 ms after the last pen sample", () => {
		const { hit, style, moveTo, first } = rig();
		hit.hovered("pen");
		moveTo(fakeWin().win);
		vi.advanceTimersByTime(100);
		first.close();
		vi.advanceTimersByTime(149);
		expect(style.pointerEvents).toBe("auto");
		vi.advanceTimersByTime(1);
		expect(style.pointerEvents).toBe("none");
	});

	it("a down runs with the layer off; after it the layer reads what claim and hover say then, so a hover that ended inside stays ended", () => {
		const { hit, style } = rig();
		hit.hovered("pen");
		const inside: (string | undefined)[] = [];
		hit.offDuring(() => {
			inside.push(style.pointerEvents);
			hit.ended();
		});
		expect(inside).toEqual(["none"]);
		expect(style.pointerEvents).toBe("none");
		hit.offDuring(() => hit.claimed(true));
		expect(style.pointerEvents).toBe("auto");
	});
});
