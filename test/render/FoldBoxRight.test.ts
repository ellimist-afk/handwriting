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
	inner: Box;
	tray: Box;
	preview: Box;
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
		const card = row.querySelector<HTMLElement>(".handwriting-blocks-card");
		const preview = row.querySelector<HTMLElement>(".handwriting-blocks-bar");
		const select = above.querySelector("select");
		if (!card || !preview || !select) throw new Error("the row is missing a part");
		const box = (el: Element) => {
			const b = el.getBoundingClientRect();
			return { left: b.left, right: b.right, width: b.width, top: b.top, bottom: b.bottom };
		};
		const cs = getComputedStyle(card);
		const inner = box(card);
		inner.left += parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
		inner.right -= parseFloat(cs.paddingRight) + parseFloat(cs.borderRightWidth);
		const tray = box(row.querySelector(".handwriting-blocks-zone.is-tray")!);
		const now = { card: box(card), inner, tray, preview: box(preview) };
		const pin = document.createElement("style");
		pin.textContent = ".handwriting-fold-order { margin-inline-end: auto !important; flex-basis: 100% !important; max-width: none !important; }";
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
	it("a 560 px row, one column: the box's left edge is the row's and its right edge the dropdowns', the toolbar fills the card above the tray", async () => {
		const h = await open(560);
		try {
			const p = await read(h);
			await shot(h, "one-column-560");
			expect(p.tray.top, "the tray sits below the toolbar").toBeGreaterThanOrEqual(p.preview.bottom - 1);
			expect(Math.abs(p.dropRight - p.rowRight), "the dropdown does not end at the row's right edge").toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.card.left - p.rowLeft), `box left ${p.card.left.toFixed(1)}, row left ${p.rowLeft.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect.soft(Math.abs(p.card.right - p.dropRight), `box right ${p.card.right.toFixed(1)}, dropdown right ${p.dropRight.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.preview.left - p.inner.left), `Preview left ${p.preview.left.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.preview.right - p.inner.right), `Preview right ${p.preview.right.toFixed(1)}`).toBeLessThanOrEqual(0.5);
		} finally {
			await h.close();
		}
	});

	it("each button takes a press in a 32 px square, a toolbar button's, while the surrounding row allows vertical panning", async () => {
		const h = await open(560);
		try {
			const g = await h.page.evaluate(() => {
				const buttons = Array.from(document.querySelectorAll<HTMLElement>("button.handwriting-blocks-block"));
				const misses: string[] = [];
				for (const [i, button] of buttons.entries()) {
					const b = button.getBoundingClientRect();
					const cx = b.left + b.width / 2;
					const cy = b.top + b.height / 2;
					for (const dx of [-15.75, 0, 15.75]) {
						for (const dy of [-15.75, 0, 15.75]) {
							const hit = document.elementFromPoint(cx + dx, cy + dy);
							if (hit?.closest("button.handwriting-blocks-block") !== button) misses.push(`button ${i} at ${dx},${dy}: ${hit?.className ?? "nothing"}`);
						}
					}
				}
				const row = document.querySelector(".handwriting-blocks-bar");
				return {
					count: buttons.length,
					misses,
					rowTouch: row ? getComputedStyle(row).touchAction : "",
					buttonTouch: buttons.map((el) => getComputedStyle(el).touchAction),
				};
			});
			expect(g.count, "movable toolbar buttons").toBeGreaterThan(1);
			expect.soft(g.misses).toEqual([]);
			expect(g.rowTouch.split(" ")).toEqual(expect.arrayContaining([expect.stringMatching(/^(auto|pan-y|manipulation)$/)]));
			expect(new Set(g.buttonTouch)).toEqual(new Set(["none"]));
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

	it("a 700 px row, once wide enough for two columns: still one column, the box on the row's edges, the toolbar fills the card above the tray", async () => {
		const h = await open(700);
		try {
			const p = await read(h);
			await shot(h, "one-column-700");
			expect(p.tray.top, "the tray sits below the toolbar").toBeGreaterThanOrEqual(p.preview.bottom - 1);
			expect(Math.abs(p.dropRight - p.rowRight), "the dropdown does not end at the row's right edge").toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.card.left - p.rowLeft), `box left ${p.card.left.toFixed(1)}, row left ${p.rowLeft.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect.soft(Math.abs(p.card.right - p.dropRight), `box right ${p.card.right.toFixed(1)}, dropdown right ${p.dropRight.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.preview.left - p.inner.left), `Preview left ${p.preview.left.toFixed(1)}`).toBeLessThanOrEqual(0.5);
			expect(Math.abs(p.preview.right - p.inner.right), `Preview right ${p.preview.right.toFixed(1)}`).toBeLessThanOrEqual(0.5);
		} finally {
			await h.close();
		}
	});
});
