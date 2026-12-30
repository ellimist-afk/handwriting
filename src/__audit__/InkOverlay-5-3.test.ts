import { afterEach, describe, expect, it, vi } from "vitest";

import { InkOverlayPlugin } from "../inline/InkOverlay";

type Fields = Record<string, unknown>;

let mainClock = 0;

function fakeWindow(timeOriginDelayMs: number) {
	const queue: Array<{ id: number; cb: (t: number) => void }> = [];
	let nextId = 1;
	const delivered: number[] = [];
	const win = {
		requestAnimationFrame: (cb: (t: number) => void): number => {
			const id = nextId++;
			queue.push({ id, cb });
			return id;
		},
		cancelAnimationFrame: (id: number): void => {
			const i = queue.findIndex((q) => q.id === id);
			if (i >= 0) queue.splice(i, 1);
		},
		ownNow: (): number => mainClock - timeOriginDelayMs,
		performance: { now: (): number => mainClock - timeOriginDelayMs },
	};
	return {
		win,
		delivered,
		queued: () => queue.length,
		frame(): void {
			mainClock += 16;
			const due = queue.splice(0);
			const ts = win.ownNow();
			for (const q of due) {
				delivered.push(ts);
				q.cb(ts);
			}
		},
	};
}

function makeOverlay(win: object) {
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	o.view = { dom: { ownerDocument: { defaultView: win } }, scrollDOM: {} };
	o.canvasMode = true;
	o.bounceOffset = { x: 0, y: 0 };
	o.bounceState = null;
	o.bouncedHold = null;
	o.pinchPreview = null;
	o.frame = { locked: false };
	o.boundReadout = { floorX: 0, floorY: 0 };
	o.committedCanvas = null;
	o.previewPaperEl = null;
	o.viewportPan = { x: 0, y: 80 };
	const offsets: number[] = [];
	o.writeViewportPan = (): void => { offsets.push((o.bounceOffset as { y: number }).y); };
	return { o, offsets };
}

type Api = {
	resumeStrandedPan(): boolean;
	overscrollBounceReadout(): { active: boolean; y: number; fromY: number; startedAt: number | null };
};

afterEach(() => {
	vi.restoreAllMocks();
});

function run(timeOriginDelayMs: number) {
	mainClock = 200_000;
	vi.spyOn(performance, "now").mockImplementation(() => mainClock);
	const w = fakeWindow(timeOriginDelayMs);
	const globalRaf = vi.fn();
	(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = globalRaf;
	const { o, offsets } = makeOverlay(w.win);
	const api = o as unknown as Api;
	const started = api.resumeStrandedPan();
	const atStart = api.overscrollBounceReadout();
	for (let i = 0; i < 44 && w.queued() > 0; i++) w.frame();
	const after = api.overscrollBounceReadout();
	delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
	return { started, atStart, after, offsets, w, globalRaf, o };
}

describe("InkOverlay-5-3: the overscroll bounce eases home in any window", () => {
	it("control: editor in the main window (same clock) eases to rest within 700 ms", () => {
		const r = run(0);
		expect(r.started).toBe(true);
		expect(r.atStart.active).toBe(true);
		expect(r.atStart.fromY).toBe(80);
		expect(r.globalRaf).not.toHaveBeenCalled();
		expect(r.after.active).toBe(false);
		expect(r.after.y).toBe(0);
	});

	it("popout opened 120 s after launch: the same bounce eases to rest within 700 ms", () => {
		const r = run(120_000);
		expect(r.started).toBe(true);
		expect(r.atStart.active).toBe(true);
		expect(r.atStart.fromY).toBe(80);
		expect(r.globalRaf).not.toHaveBeenCalled();
		expect(r.w.delivered.length).toBeGreaterThan(30);
		expect(r.w.delivered[0]).toBeLessThan(200_000);
		expect({ active: r.after.active, offsetY: r.after.y, lastWrittenOffsetY: r.offsets.at(-1) })
			.toEqual({ active: false, offsetY: 0, lastWrittenOffsetY: 0 });
	});
});
