/**
 * THE ALWAYS-SHOWN BUTTONS IN SETTINGS ARE ONE ROW IN A PILL.
 *
 * Settings > Toolbar buttons draws the six buttons that never fold (pen,
 * highlighter, eraser, lasso, trash, undo) as a copy of the toolbar. The
 * toolbar's row, fill, border and rounding live on its inner face, so a copy
 * that puts its buttons straight into the outer element gets a block: the six
 * stack in one column on a bare background. The unit suite has no layout, so
 * whether they sit side by side is only a real engine's answer.
 *
 * Read: each button's box, and the computed look of the box around them.
 */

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

describe("the always-shown buttons in settings", () => {
	it("sit side by side in one row, inside an opaque pill with no shadow", async () => {
		const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 700, viewport: 1400 });
		try {
			const p = await h.page.evaluate(() => {
				const btns = Array.from(document.querySelectorAll<HTMLElement>(".handwriting-fold-fixed-btn"));
				const holder = btns[0]?.parentElement ?? null;
				const cs = holder ? getComputedStyle(holder) : null;
				return {
					boxes: btns.map((b) => {
						const r = b.getBoundingClientRect();
						return { x: r.left, y: r.top + r.height / 2, w: r.width };
					}),
					holderClass: holder?.className ?? "",
					display: cs?.display ?? "",
					background: cs?.backgroundColor ?? "",
					radius: cs?.borderTopLeftRadius ?? "",
					opacity: cs?.opacity ?? "",
					shadow: cs?.boxShadow ?? "",
				};
			});
			// eslint-disable-next-line no-console
			console.log(`fixed bar: ${JSON.stringify(p)}`);
			expect(p.boxes, "premise: six always-shown buttons").toHaveLength(6);
			expect(p.boxes.every((b) => b.w > 0), "premise: every button has a width").toBe(true);

			const ys = p.boxes.map((b) => b.y);
			expect(Math.max(...ys) - Math.min(...ys), "all six centres on one line").toBeLessThanOrEqual(1);
			for (let i = 1; i < p.boxes.length; i++) {
				expect(p.boxes[i]!.x, `button ${i + 1} sits right of button ${i}`).toBeGreaterThan(p.boxes[i - 1]!.x);
			}

			expect(p.display, "the box around the buttons lays out a row").toBe("flex");
			expect(p.background, "the pill has a fill").not.toBe("rgba(0, 0, 0, 0)");
			expect(p.radius, "the pill is rounded").not.toBe("0px");
			expect(p.opacity, "the settings copy is fully opaque").toBe("1");
			expect(p.shadow, "the settings copy has no shadow").toBe("none");
		} finally {
			await h.close();
		}
	});

	// A 320px settings column at the phone's 40px button size, in a phone's window and in a tablet's, where the
	// window is wide and only the column is narrow. Obsidian 1.13 pads a settings row 16px.
	for (const [device, viewport] of [["a tablet", 900], ["a phone", 320]] as const) {
		it(`stay inside their card, every one in sight, in a 320px column on ${device}`, async () => {
			const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 320, viewport, hostCss: ".setting-item { padding: 16px; }" });
			try {
				await h.page.evaluate(() => document.body.classList.add("is-mobile"));
				await h.page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
				const p = await h.page.evaluate(() => {
					const card = document.querySelector<HTMLElement>(".handwriting-fold-card")!;
					const row = document.querySelector<HTMLElement>(".handwriting-fold-fixed-row")!;
					const cs = getComputedStyle(card);
					const cr = card.getBoundingClientRect();
					const rr = row.getBoundingClientRect();
					return {
						innerLeft: cr.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft),
						innerRight: cr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight),
						rowRight: rr.right,
						rowScroll: row.scrollWidth,
						rowClient: row.clientWidth,
						cardScroll: card.scrollWidth,
						cardClient: card.clientWidth,
						buttons: Array.from(document.querySelectorAll<HTMLElement>(".handwriting-fold-fixed-btn")).map((b) => {
							const r = b.getBoundingClientRect();
							return { left: r.left, right: r.right, w: r.width };
						}),
					};
				});
				// eslint-disable-next-line no-console
				console.log(`fixed bar, 320px column on ${device}: ${JSON.stringify(p)}`);
				expect(p.buttons, "premise: six always-shown buttons").toHaveLength(6);
				expect(p.buttons.every((b) => b.w >= 39.5), "premise: the phone's 40px buttons").toBe(true);
				p.buttons.forEach((b, i) => {
					expect(b.left, `button ${i + 1} left ${b.left}, card inner left ${p.innerLeft}`).toBeGreaterThanOrEqual(p.innerLeft - 0.5);
					expect(b.right, `button ${i + 1} right ${b.right}, card inner right ${p.innerRight}`).toBeLessThanOrEqual(p.innerRight + 0.5);
					expect(b.right, `button ${i + 1} right ${b.right}, its row's right ${p.rowRight}`).toBeLessThanOrEqual(p.rowRight + 0.5);
				});
				expect(p.rowScroll, "no button scrolled out of sight").toBeLessThanOrEqual(p.rowClient);
				expect(p.cardScroll, "nothing spills the card").toBeLessThanOrEqual(p.cardClient);
			} finally {
				await h.close();
			}
		}, 60_000);
	}
});
