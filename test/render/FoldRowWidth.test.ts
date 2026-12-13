/**
 * HOW WIDE A REORDER ROW IS: every row runs the settings box's full width, at
 * every pane width, with a floor so the drag target never becomes a sliver.
 *
 * Edge against edge in a real browser: each row against the list, the list
 * against the box's content box. The unit suite measures zero for everything,
 * and `FoldOrderControl` builds its preview fold from measured widths.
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

/** A row's own trailing chrome (10px padding-right, 1px border) plus 2px for sub-pixel text. */
const TRAILING = 13;

/** The floor the ruling asks for, so the drop zone never becomes a sliver. */
const FLOOR = 200;

describe("a reorder row runs the box's full width", () => {
	it("runs the box's full width, from its inner left edge to its inner right edge", async () => {
		const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 700, viewport: 1400 });
		try {
			const p = await h.rowWidths();
			// PRECONDITIONS. Rows exist, they are all one width (the list is a
			// column, so a row that shrank on its own would make "the widest
			// row" meaningless), and the card really is offering more room than
			// the content needs - without that last one, a row filling the card
			// and a row fitting its content are the same picture.
			expect(p.rows.length, "no rows were built").toBeGreaterThanOrEqual(5);
			const widths = new Set(p.rows.map((r) => Math.round(r.width)));
			expect(widths.size, `rows have different widths: ${[...widths].join(", ")}`).toBe(1);
			expect(p.cardInnerWidth).toBeGreaterThanOrEqual(FLOOR);

			const inner = await h.page.evaluate(() => {
				const card = document.querySelector(".handwriting-fold-card")!;
				const s = getComputedStyle(card);
				const r = card.getBoundingClientRect();
				return { left: r.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft), right: r.right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight) };
			});
			const ink = Math.max(...p.rows.map((r) => r.textRight));
			expect(inner.right - ink, `longest label ends at ${ink}, box inner right ${inner.right}`).toBeGreaterThan(TRAILING);

			// THE RULING. The list spans the box's content box, and every row spans the list.
			const listRight = p.listLeft + p.listWidth;
			expect(Math.abs(p.listLeft - inner.left), `list left ${p.listLeft}, box inner left ${inner.left}`).toBeLessThanOrEqual(1);
			expect(Math.abs(listRight - inner.right), `list right ${listRight}, box inner right ${inner.right}`).toBeLessThanOrEqual(1);
			for (const row of p.rows) {
				expect(Math.abs(row.left - p.listLeft), `${row.label} left ${row.left}, list left ${p.listLeft}`).toBeLessThanOrEqual(1);
				expect(Math.abs(row.right - listRight), `${row.label} right ${row.right}, list right ${listRight}`).toBeLessThanOrEqual(1);
			}

			// And the box runs the settings row's own edges.
			const edges = await h.page.evaluate(() => {
				const row = document.querySelector(".handwriting-fold-order-row")!;
				const s = getComputedStyle(row);
				const r = row.getBoundingClientRect();
				const card = document.querySelector(".handwriting-fold-card")!.getBoundingClientRect();
				return { rowLeft: r.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft), rowRight: r.right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight), cardLeft: card.left, cardRight: card.right };
			});
			expect(Math.abs(edges.cardLeft - edges.rowLeft), `box left ${edges.cardLeft}, settings row ${edges.rowLeft}`).toBeLessThanOrEqual(1);
			expect(Math.abs(edges.cardRight - edges.rowRight), `box right ${edges.cardRight}, settings row ${edges.rowRight}`).toBeLessThanOrEqual(1);
		} finally {
			await h.close();
		}
	});

	it("keeps a comfortable minimum under the shortest labels", async () => {
		const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 700, viewport: 1400 });
		try {
			const p = await h.rowWidths();
			// A row is a drag handle and a drop zone before it is a label, so
			// the floor is not allowed to follow the text all the way down.
			for (const row of p.rows) {
				expect(row.width, `${row.label} is ${Math.round(row.width)}px wide`).toBeGreaterThanOrEqual(FLOOR);
			}
		} finally {
			await h.close();
		}
	});

	it("keeps the dashed line and the rows agreeing", async () => {
		// The line spans the list and carries the "More" label at its right
		// end, so a list that shrank away from its rows - or rows that shrank
		// away from the line - would put the split mark somewhere it does not
		// belong. Same left edge, same width, whatever that width is.
		const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 700, viewport: 1400 });
		try {
			const p = await h.rowWidths();
			const row = p.rows[0]!;
			expect(Math.abs(p.lineLeft - row.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(p.lineWidth - row.width)).toBeLessThanOrEqual(1);
			expect(Math.abs(p.listWidth - row.width)).toBeLessThanOrEqual(1);
		} finally {
			await h.close();
		}
	});

	it("does not change width when a row is picked up", async () => {
		// The one thing sizing a list to its content can break that a fixed
		// width could not: the dragged row wears a 2px border where the others
		// have 1, and a list measured from its rows' border boxes would grow by
		// two pixels the instant a grip goes down - moving the dashed line, the
		// "More" label and every right edge under the hand that is dragging.
		const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 700, viewport: 1400 });
		try {
			const p = await h.pickUpWidth();
			expect(p.dragging, `${p.idle}px at rest, ${p.dragging}px dragging`).toBe(p.idle);
		} finally {
			await h.close();
		}
	});

	it("still fits when the settings pane is narrower than the rows want", async () => {
		// The floor is a floor, not a width: a pane too narrow for it must
		// still not push the list out through the side of its own card.
		const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 280, viewport: 900 });
		try {
			const p = await h.rowWidths();
			expect(p.cardInnerWidth).toBeLessThan(FLOOR + 60);
			expect(
				p.listWidth,
				`the list is ${Math.round(p.listWidth)}px inside a ${Math.round(p.cardInnerWidth)}px card`
			).toBeLessThanOrEqual(p.cardInnerWidth + 1);
		} finally {
			await h.close();
		}
	});
});
