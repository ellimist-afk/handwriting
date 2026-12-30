import { describe, expect, it, vi } from "vitest";

import { PdfInkController } from "./PdfInkController";

type Private = { mounted: boolean; schedule(): void; sync(): void; probe(): unknown };

function makeController() {
	const frames: FrameRequestCallback[] = [];
	const win = {
		devicePixelRatio: 1,
		clearTimeout: () => {},
		setTimeout: () => 0,
		requestAnimationFrame: (cb: FrameRequestCallback) => frames.push(cb),
	};
	const controller = new PdfInkController(
		{} as HTMLElement,
		win as unknown as Window,
		() => [],
		() => "doc-1",
		() => []
	);
	return { controller, priv: controller as unknown as Private, frames };
}

describe("the sync gate", () => {
	it("queues nothing before mount", () => {
		const { priv, frames } = makeController();
		priv.schedule();
		expect(frames.length).toBe(0);
	});

	it("queues a frame while mounted", () => {
		const { priv, frames } = makeController();
		priv.mounted = true;
		priv.schedule();
		expect(frames.length).toBe(1);
	});

	it("a frame queued before unmount does not probe or bind after it", () => {
		const { priv, frames } = makeController();
		priv.mounted = true;
		priv.schedule();
		const probe = vi.spyOn(priv, "probe");

		priv.mounted = false;
		frames[0]!(0);
		expect(probe).not.toHaveBeenCalled();
	});

	it("a refresh arriving after unmount queues nothing", () => {
		const { controller, priv, frames } = makeController();
		priv.mounted = true;
		priv.mounted = false;
		controller.refresh();
		expect(frames.length).toBe(0);
	});
});
