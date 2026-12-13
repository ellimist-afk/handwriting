/** Pen only's two edge strips under the real stylesheet: where they sit, that a tap goes through them, and that they go when pen only turns off. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { launch, openStrip } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

describe("pen only edge strips, real stylesheet", () => {
	it("both strips show 48 px wide at the pane's edges, under the toolbar, and go when pen only turns off", async () => {
		const h = await openStrip(browser);
		try {
			const r = await h.page.evaluate(() => window.__hw.penOnlyStripProbe());
			expect(r.shown.map((s) => s.side).sort(), "claim: not one strip on each side").toEqual(["left", "right"]);
			for (const s of r.shown) {
				expect(s.width, `claim: the ${s.side} strip is not 48 px wide`).toBe(48);
				expect(s.height, `claim: the ${s.side} strip does not run the pane's height`).toBe(r.pane.height);
				expect(s.position, `claim: the ${s.side} strip is not absolute`).toBe("absolute");
				expect(s.pointerEvents, `claim: the ${s.side} strip takes pointer events`).toBe("none");
				expect(s.hitsStrip, `claim: a tap on the ${s.side} strip lands on the strip`).toBe(false);
				expect(s.aria, `claim: the ${s.side} strip is not hidden from screen readers`).toBe("true");
				expect(Number(s.zIndex), `claim: the ${s.side} strip is not under the toolbar`).toBeLessThan(Number(r.toolbarZ));
			}
			const left = r.shown.find((s) => s.side === "left")!;
			const right = r.shown.find((s) => s.side === "right")!;
			expect(left.left, "claim: the left strip is off the pane's left edge").toBe(r.pane.left);
			expect(right.right, "claim: the right strip is off the pane's right edge").toBe(r.pane.right);
			expect(r.after, "claim: strips left after pen only turned off").toBe(0);
		} finally {
			await h.close();
		}
	});

	it("a note's reading view shows both strips at its edges, they stay while it scrolls, a pen drag on one scrolls it, a pen off them does not", async () => {
		const h = await openStrip(browser);
		try {
			const r = await h.page.evaluate(() => window.__hw.penOnlyReadingProbe());
			expect(r.shown.map((s) => s.side).sort(), "claim: not one strip on each side of the reading view").toEqual(["left", "right"]);
			expect(r.hostPosition, "claim: the reading view is not positioned for its strips").toBe("relative");
			for (const s of r.shown) {
				expect(s.width, `claim: the ${s.side} strip is not 48 px wide`).toBe(48);
				expect(s.top, `claim: the ${s.side} strip does not start at the reading view's top`).toBe(r.view.top);
				expect(s.height, `claim: the ${s.side} strip does not run the reading view's height`).toBe(r.view.height);
				expect(s.position, `claim: the ${s.side} strip is not absolute`).toBe("absolute");
				expect(s.pointerEvents, `claim: the ${s.side} strip takes pointer events`).toBe("none");
				expect(s.hitsStrip, `claim: a tap on the ${s.side} strip lands on the strip`).toBe(false);
				expect(s.aria, `claim: the ${s.side} strip is not hidden from screen readers`).toBe("true");
			}
			expect(r.shown.find((s) => s.side === "left")?.left, "claim: the left strip is off the reading view's left edge").toBe(r.view.left);
			expect(r.shown.find((s) => s.side === "right")?.right, "claim: the right strip is off the reading view's right edge").toBe(r.view.right);
			expect(r.scrolled.map((s) => [s.side, s.left, s.top, s.height]), "claim: the strips moved when the note scrolled").toEqual(r.shown.map((s) => [s.side, s.left, s.top, s.height]));
			expect(r.drag.kept, "claim: a pen step on the left strip reached the page").toEqual(r.drag.kept.map(() => true));
			expect(Math.abs(r.drag.scrollAfter - r.drag.scrollBefore - 200), "claim: a 200 px pen drag on the strip did not scroll about 200").toBeLessThanOrEqual(2);
			expect(r.free.kept, "claim: a pen 56 px in was kept from the page").toEqual(r.free.kept.map(() => false));
			expect(r.free.scrollAfter, "claim: a pen 56 px in scrolled the note").toBe(r.free.scrollBefore);
			expect(r.after, "claim: pen only off left strips, the host class or the position").toEqual({ strips: 0, hostClass: false, hostPosition: "static" });
		} finally {
			await h.close();
		}
	});
});
