import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { launch, openFoldOrder } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

describe("the width of the toolbar blocks", () => {
	it("does not change width when a button is picked up", async () => {
		const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 700, viewport: 1400, penSeen: true });
		try {
			const p = await h.pickUpWidth();
			expect(p.dragging, `${p.idle}px at rest, ${p.dragging}px dragging`).toBe(p.idle);
		} finally {
			await h.close();
		}
	});

	it("still fits when the settings pane is narrower than the toolbar", async () => {
		const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 280, viewport: 900, penSeen: true });
		try {
			const p = await h.rowWidths();
			expect(p.cardIn.width).toBeLessThan(260);
			expect(p.buttons.length).toBeGreaterThanOrEqual(5);
			expect(p.trayButtons.length).toBeGreaterThan(0);
			for (const box of [p.bar, p.tray, ...p.buttons, ...p.trayButtons]) {
				expect(box.width).toBeLessThanOrEqual(p.cardIn.width + 1);
				expect(box.left).toBeGreaterThanOrEqual(p.cardIn.left - 1);
				expect(box.right).toBeLessThanOrEqual(p.cardIn.right + 1);
			}
		} finally {
			await h.close();
		}
	});
});
