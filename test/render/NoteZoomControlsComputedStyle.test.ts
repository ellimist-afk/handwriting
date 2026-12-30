import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { launch, openNoteZoomStrip, type NoteZoomHarness } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

describe("note zoom controls, computed style", () => {
	let h: NoteZoomHarness;
	beforeEach(async () => {
		h = await openNoteZoomStrip(browser);
	});
	afterEach(async () => {
		await h?.close();
	});

	it("the group exists when noteViewport is set", async () => {
		const r = await h.probe({ mode: "auto", inking: false });
		expect(r.exists).toBe(true);
		expect(r.buttonCount).toBe(4);
		expect(r.firstButtonFocusable).toBe(true);
	});

	it("auto + inking resolves to opacity 0 and pointer-events none, visibility untouched", async () => {
		const at_rest = await h.probe({ mode: "auto", inking: false });
		expect(at_rest.opacity).toBe("1");
		expect(at_rest.visibility).toBe("visible");
		const inking = await h.probe({ mode: "auto", inking: true });
		expect(inking.opacity).toBe("0");
		expect(inking.visibility).toBe("visible");
		const pe = await h.page.evaluate(() =>
			getComputedStyle(document.querySelector(".handwriting-note-viewport-controls")!).pointerEvents);
		expect(pe).toBe("none");
	});

	it("a lift leaves the controls unhittable for 160ms, then hittable", async () => {
		await h.probe({ mode: "auto", inking: true });
		const during = await h.page.evaluate(() => {
			const pane = (window as unknown as { __pane: HTMLElement }).__pane;
			window.__hw.noteZoomVisibilityProbe(pane, { mode: "auto", inking: false });
			const bar = document.querySelector<HTMLElement>(".handwriting-note-viewport-controls")!;
			const r = bar.getBoundingClientRect();
			const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
			return { w: r.width, h: r.height, inBar: !!hit && bar.contains(hit), t: performance.now() };
		});
		expect(during.w, "controls laid out").toBeGreaterThan(0);
		expect(during.inBar, "inside the return delay the pen misses the controls").toBe(false);
		const after = await h.page.evaluate(async (t0) => {
			await new Promise((res) => setTimeout(res, Math.max(0, t0 + 250 - performance.now())));
			const bar = document.querySelector<HTMLElement>(".handwriting-note-viewport-controls")!;
			const r = bar.getBoundingClientRect();
			const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
			return !!hit && bar.contains(hit);
		}, during.t);
		expect(after, "after the delay the pen reaches the controls").toBe(true);
	});

	it("show never steps aside, even while inking", async () => {
		const r = await h.probe({ mode: "show", inking: true });
		expect(r.opacity).toBe("1");
		expect(r.visibility).toBe("visible");
	});

	it("hide is display:none and no zoom button can take focus", async () => {
		const r = await h.probe({ mode: "hide", inking: false });
		expect(r.display).toBe("none");
		expect(r.buttonCount).toBe(4);
		expect(r.firstButtonFocusable).toBe(false);
	});
});
