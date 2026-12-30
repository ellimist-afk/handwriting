import { afterEach, expect, it, vi } from "vitest";
import { InkOverlayPlugin } from "./InkOverlay";

type Fields = Record<string, unknown>;

afterEach(() => {
	vi.restoreAllMocks();
	delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
});

it("the bounce's last frame asks for the canvas-off land once more", () => {
	let clock = 100_000;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	const queue: Array<{ id: number; cb: (t: number) => void }> = [];
	let nextId = 1;
	const win = {
		requestAnimationFrame: (cb: (t: number) => void): number => { queue.push({ id: nextId, cb }); return nextId++; },
		cancelAnimationFrame: (id: number): void => { const i = queue.findIndex(q => q.id === id); if (i >= 0) queue.splice(i, 1); },
		performance: { now: (): number => clock },
	};
	(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = vi.fn();
	const o = Object.create(InkOverlayPlugin.prototype) as Fields;
	o.view = { dom: { ownerDocument: { defaultView: win } }, scrollDOM: {} };
	o.canvasMode = false;
	o.bounceOffset = { x: 0, y: 0 };
	o.bounceState = null;
	o.bouncedHold = null;
	o.pinchPreview = null;
	o.frame = { locked: false };
	o.boundReadout = { floorX: 0, floorY: 0 };
	o.committedCanvas = null;
	o.previewPaperEl = null;
	o.viewportPan = { x: 0, y: 80 };
	o.writeViewportPan = (): void => {};
	o.syncCamera = (): void => {};
	const land = vi.fn();
	o.scheduleCanvasOffLand = land;
	const started = (o as unknown as { resumeStrandedPan(): boolean }).resumeStrandedPan();
	expect(started, "premise: a bounce started").toBe(true);
	let frames = 0;
	while (queue.length > 0 && frames < 60) {
		clock += 16;
		for (const q of queue.splice(0)) q.cb(clock);
		frames++;
		if (o.bounceState !== null) expect(land, `the land was asked mid-bounce, frame ${frames}`).not.toHaveBeenCalled();
	}
	expect(o.bounceState, "premise: the bounce ran out").toBeNull();
	expect(land, "the bounce's end did not ask for the land").toHaveBeenCalledTimes(1);
});
