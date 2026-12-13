// Toolbar buttons setting at 320, 560, 700 and 1000 px: the box and the Preview under it take the row's edges, nothing runs off sideways.
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Browser } from "playwright";
import { launch, openFoldOrder } from "./harness";

declare const process: { env: Record<string, string | undefined> };

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const EDGE = 0.5;

// Settings column padding as Obsidian's modal has it.
const hostCss = `.modal { padding:0 20px 24px; }
.setting-item { padding:0.75em 0; }
.setting-item-info { font-size:15px; margin-bottom:4px; }
* { box-sizing:border-box; }`;

type Box = { left: number; right: number; top: number; bottom: number };
type Look = { rowIn: Box; card: Box; preview: Box; rowScroll: number; rowClient: number; pageScroll: number; pageClient: number };

async function look(column: number): Promise<Look> {
	const phone = column < 400;
	const h = await openFoldOrder(browser, {
		realSettings: true,
		realStrip: true,
		penSeen: true,
		modalWidth: column + 40,
		viewport: phone ? column + 40 : 1400,
		hostCss,
	});
	try {
		const out = await h.page.evaluate(() => {
			const box = (el: Element) => {
				const r = el.getBoundingClientRect();
				return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
			};
			const row = document.querySelector(".handwriting-fold-order-row")!;
			const rs = getComputedStyle(row);
			const rb = row.getBoundingClientRect();
			const side = (s: "Left" | "Right") => parseFloat(rs[`border${s}Width`]) + parseFloat(rs[`padding${s}`]);
			return {
				rowIn: { left: rb.left + side("Left"), right: rb.right - side("Right"), top: rb.top, bottom: rb.bottom },
				card: box(document.querySelector(".handwriting-fold-card")!),
				preview: box(document.querySelector(".handwriting-fold-preview")!),
				rowScroll: row.scrollWidth,
				rowClient: row.clientWidth,
				pageScroll: document.documentElement.scrollWidth,
				pageClient: document.documentElement.clientWidth,
			};
		});
		console.log(`fresh edges ${column}: ${JSON.stringify(out)}`);
		const shots = process.env.FRESH_EDGE_SHOTS;
		if (shots) await h.page.locator(".modal").screenshot({ path: `${shots}/toolbar-box-${column}.png` });
		return out;
	} finally {
		await h.close();
	}
}

const near = (a: number, b: number) => Math.abs(a - b) <= EDGE;

for (const column of [320, 560, 700, 1000] as const) {
	it(`a ${column} px column: the box and the Preview under it share the row's left and right edges, nothing off sideways`, async () => {
		const l = await look(column);
		expect(l.rowScroll, "row scroll width").toBeLessThanOrEqual(l.rowClient);
		expect(l.pageScroll, "page scroll width").toBeLessThanOrEqual(l.pageClient);
		for (const [what, b] of [["box", l.card], ["preview", l.preview]] as const) {
			expect(near(b.left, l.rowIn.left), `${what} left ${b.left}, row ${l.rowIn.left}`).toBe(true);
			expect(near(b.right, l.rowIn.right), `${what} right ${b.right}, row ${l.rowIn.right}`).toBe(true);
		}
		expect(l.preview.top, "the Preview sits under the box").toBeGreaterThanOrEqual(l.card.bottom);
	}, 60_000);
}
