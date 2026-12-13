// The Toolbar buttons box runs its settings row's full width: left on the row's left, right where the dropdowns above it end.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";
import { launch, openFoldOrder, type FoldHarness } from "./harness";

declare const process: { env: Record<string, string | undefined> };

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

// A settings row shaped like Obsidian's: name on the left, control on the right, no side padding.
const hostCss = `.setting-item { display:flex; align-items:center; padding:0.75em 0; border-top:1px solid #ddd; }
.setting-item-info { flex:1 1 auto; } .setting-item-control { flex:1 1 auto; display:flex; justify-content:flex-end; align-items:center; }
* { box-sizing:border-box; }`;

interface Box {
	left: number;
	right: number;
	width: number;
	top: number;
	bottom: number;
}

interface BoxRead {
	rowLeft: number;
	rowRight: number;
	dropRight: number;
	card: Box;
	preview: Box;
	/** The same boxes with the box pinned to the row's left, as it sat before. */
	ref: { card: Box; preview: Box };
}

async function open(modalWidth: number): Promise<FoldHarness> {
	return openFoldOrder(browser, { realSettings: true, realStrip: true, modalWidth, viewport: 900, hostCss });
}

function read(h: FoldHarness): Promise<BoxRead> {
	return h.page.evaluate(() => {
		const row = document.querySelector<HTMLElement>(".handwriting-fold-order-row");
		if (!row || !row.parentElement) throw new Error("no Toolbar buttons row");
		let above = document.getElementById("fold-box-above");
		if (!above) {
			above = document.createElement("div");
			above.id = "fold-box-above";
			above.className = "setting-item";
			above.innerHTML =
				'<div class="setting-item-info">Toolbar placement</div>' +
				'<div class="setting-item-control"><select class="dropdown"><option>Top right</option></select></div>';
			row.parentElement.insertBefore(above, row);
		}
		const card = row.querySelector<HTMLElement>(".handwriting-fold-card");
		const preview = row.querySelector<HTMLElement>(".handwriting-fold-preview");
		const select = above.querySelector("select");
		if (!card || !preview || !select) throw new Error("the row is missing a part");
		const box = (el: Element) => {
			const b = el.getBoundingClientRect();
			return { left: b.left, right: b.right, width: b.width, top: b.top, bottom: b.bottom };
		};
		const now = { card: box(card), preview: box(preview) };
		const pin = document.createElement("style");
		pin.textContent = ".handwriting-fold-card { justify-self: start !important; }";
		document.head.appendChild(pin);
		const ref = { card: box(card), preview: box(preview) };
		pin.remove();
		const rs = getComputedStyle(row);
		const rr = row.getBoundingClientRect();
		return {
			rowLeft: rr.left + parseFloat(rs.borderLeftWidth) + parseFloat(rs.paddingLeft),
			rowRight: rr.right - parseFloat(rs.borderRightWidth) - parseFloat(rs.paddingRight),
			dropRight: select.getBoundingClientRect().right,
			...now,
			ref,
		};
	});
}

async function shot(h: FoldHarness, name: string): Promise<void> {
	const dir = process.env.FOLD_BOX_SHOTS;
	if (dir) await h.page.screenshot({ path: `${dir}/${name}.png` });
}

describe("the Toolbar buttons box fills its row", () => {
	it("a 560 px row, one column: the box's left edge is the row's and its right edge the dropdowns', the Preview under it with the same edges", async () => {
		const h = await open(560);
		try {
			const p = await read(h);
			await shot(h, "one-column-560");
			expect(p.preview.top, "the preview is not under the box").toBeGreaterThanOrEqual(p.card.bottom - 1);
			expect(Math.abs(p.dropRight - p.rowRight), "the dropdown does not end at the row's right edge").toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.card.left - p.rowLeft), `box left ${p.card.left.toFixed(1)}, row left ${p.rowLeft.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.card.right - p.dropRight), `box right ${p.card.right.toFixed(1)}, dropdown right ${p.dropRight.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.preview.left - p.card.left), `Preview left ${p.preview.left.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.preview.right - p.card.right), `Preview right ${p.preview.right.toFixed(1)}`).toBeLessThanOrEqual(0.5);
		} finally {
			await h.close();
		}
	});

	it("each grip takes a press anywhere in a 36 px square around it; a row pans under a finger, its grip does not", async () => {
		const h = await open(560);
		try {
			const g = await h.page.evaluate(() => {
				const grips = Array.from(document.querySelectorAll<HTMLElement>(".handwriting-fold-list .handwriting-fold-grip"));
				const misses: string[] = [];
				for (const [i, grip] of grips.entries()) {
					const b = grip.getBoundingClientRect();
					const cx = b.left + b.width / 2;
					const cy = b.top + b.height / 2;
					// Corners and edge middles of a 35.5 px square: inside a 36 px one with a quarter pixel to spare.
					for (const dx of [-17.75, 0, 17.75]) {
						for (const dy of [-17.75, 0, 17.75]) {
							const hit = document.elementFromPoint(cx + dx, cy + dy);
							if (hit?.closest(".handwriting-fold-grip") !== grip) misses.push(`grip ${i} at ${dx},${dy}: ${hit?.className ?? "nothing"}`);
						}
					}
				}
				const row = document.querySelector(".handwriting-fold-list .handwriting-fold-row");
				return {
					count: grips.length,
					misses,
					rowTouch: row ? getComputedStyle(row).touchAction : "",
					gripTouch: grips[0] ? getComputedStyle(grips[0]).touchAction : "",
				};
			});
			expect(g.count, "grips on the list").toBeGreaterThan(1);
			expect(g.misses).toEqual([]);
			expect(g.rowTouch).toBe("pan-y");
			expect(g.gripTouch).toBe("none");
		} finally {
			await h.close();
		}
	});

	it("a row the box already fills: place and width as before", async () => {
		const h = await open(240);
		try {
			const p = await read(h);
			await shot(h, "narrow-240");
			expect(p.ref.card.width).toBeGreaterThanOrEqual(p.rowRight - p.rowLeft - 1);
			expect(Math.abs(p.card.left - p.ref.card.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(p.card.width - p.ref.card.width)).toBeLessThanOrEqual(1);
			expect(Math.abs(p.preview.left - p.ref.preview.left)).toBeLessThanOrEqual(1);
		} finally {
			await h.close();
		}
	});

	it("a 700 px row, once wide enough for two columns: still one column, the box on the row's edges, the Preview under it with the same edges", async () => {
		const h = await open(700);
		try {
			const p = await read(h);
			await shot(h, "one-column-700");
			expect(p.preview.top, "the preview is not under the box").toBeGreaterThanOrEqual(p.card.bottom - 1);
			expect(Math.abs(p.dropRight - p.rowRight), "the dropdown does not end at the row's right edge").toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.card.left - p.rowLeft), `box left ${p.card.left.toFixed(1)}, row left ${p.rowLeft.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.card.right - p.dropRight), `box right ${p.card.right.toFixed(1)}, dropdown right ${p.dropRight.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.preview.left - p.card.left), `Preview left ${p.preview.left.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.preview.right - p.card.right), `Preview right ${p.preview.right.toFixed(1)}`).toBeLessThanOrEqual(0.5);
		} finally {
			await h.close();
		}
	});
});
