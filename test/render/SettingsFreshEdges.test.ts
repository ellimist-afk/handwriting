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

const hostCss = `.modal { padding:0 20px 24px; }
.setting-item { padding:0.75em 0; }
.setting-item-info { font-size:15px; margin-bottom:4px; }
* { box-sizing:border-box; }`;

async function look(column: number) {
	const phone = column < 400;
	const h = await openFoldOrder(browser, {
		realSettings: true,
		initialBlocks: "fresh",
		realStrip: true,
		penSeen: true,
		modalWidth: column + 40,
		viewport: phone ? column + 40 : 1400,
		hostCss,
	});
	try {
		const out = await h.rowWidths();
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
	it(`a ${column} px column: the fresh box, toolbar and tray take the available width without overflow`, async () => {
		const l = await look(column);
		expect(l.rowScroll, "row scroll width").toBeLessThanOrEqual(l.rowClient);
		expect(l.pageScroll, "page scroll width").toBeLessThanOrEqual(l.pageClient);
		for (const [what, b, frame] of [["box", l.card, l.rowIn], ["toolbar", l.bar, l.cardIn], ["tray", l.tray, l.cardIn]] as const) {
			expect.soft(near(b.left, frame.left), `${what} left ${b.left}, frame ${frame.left}`).toBe(true);
			expect.soft(near(b.right, frame.right), `${what} right ${b.right}, frame ${frame.right}`).toBe(true);
		}
		expect(l.tray.top, "More sits below the toolbar").toBeGreaterThanOrEqual(l.bar.bottom);
	}, 60_000);
}
