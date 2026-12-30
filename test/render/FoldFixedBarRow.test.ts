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

const neverFolding = [
	".handwriting-blocks-block.is-fixed",
	'[data-command-id="handwriting:delete-selected-ink"]',
	'[data-command-id="editor:undo"]',
].map((selector) => `.handwriting-blocks-bar ${selector}`).join(", ");

describe("the always-shown buttons in settings", () => {
	it("sit side by side in one row, inside an opaque pill with no shadow", async () => {
		const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 700, viewport: 1400 });
		try {
			const p = await h.page.evaluate((selector) => {
				const btns = Array.from(document.querySelectorAll<HTMLElement>(selector));
				const holder = btns[0]?.closest(".handwriting-blocks-bar") ?? null;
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
			}, neverFolding);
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

	for (const [device, viewport] of [["a tablet", 900], ["a phone", 320]] as const) {
		it(`stay inside their card, every one in sight, in a 320px column on ${device}`, async () => {
			const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 320, viewport, hostCss: ".setting-item { padding: 16px; }" });
			try {
				await h.page.evaluate(() => document.body.classList.add("is-mobile"));
				await h.page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
				const p = await h.page.evaluate((selector) => {
					const card = document.querySelector<HTMLElement>(".handwriting-blocks-card")!;
					const row = document.querySelector<HTMLElement>(".handwriting-blocks-bar")!;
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
						buttons: Array.from(document.querySelectorAll<HTMLElement>(selector)).map((b) => {
							const r = b.getBoundingClientRect();
							return { left: r.left, right: r.right, w: r.width };
						}),
					};
				}, neverFolding);
				// eslint-disable-next-line no-console
				console.log(`fixed bar, 320px column on ${device}: ${JSON.stringify(p)}`);
				expect(p.buttons, "premise: six always-shown buttons").toHaveLength(6);
				expect.soft(p.buttons.every((b) => b.w >= 21.5), "premise: every button keeps its icon's room").toBe(true);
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
