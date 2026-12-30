import { afterAll, beforeAll, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import { launch, openFoldOrder } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const DETECTED = 641;
const EDGE = 0.5;

const hostCss = `.modal { padding:0 20px 24px; }
.setting-item { padding:0.75em 0; }
.setting-item-info { font-size:15px; margin-bottom:4px; }
* { box-sizing:border-box; }`;

type Box = { left: number; right: number; top: number; bottom: number };
const BASE = {
	c240: { card: { left: 20, right: 260 } },
};

async function settle(page: Page): Promise<void> {
	await page.evaluate(
		() =>
			new Promise<void>((done) =>
				requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))
			)
	);
}

async function look(column: number, phone: boolean) {
	const viewport = phone ? column + 40 : 1400;
	const h = await openFoldOrder(browser, {
		realSettings: true,
		realStrip: true,
		penSeen: true,
		modalWidth: column + 40,
		viewport,
		sidebar: phone ? undefined : viewport - DETECTED,
		hostCss,
	});
	try {
		if (!phone) {
			const first = await h.probe();
			if (first.detected !== DETECTED) await h.setWidth(viewport + (DETECTED - first.detected));
		}
		await settle(h.page);
		const probe = await h.probe();
		const boxes = await h.rowWidths();
		const out = { detected: probe.detected, ...boxes };
		console.log(`fold look ${column}${phone ? " phone" : ""}: ${JSON.stringify(out)}`);
		return out;
	} finally {
		await h.close();
	}
}

const near = (a: number, b: number) => Math.abs(a - b) <= EDGE;
function expectEdges(what: string, got: Box, want: Partial<Box>): void {
	for (const [k, v] of Object.entries(want)) {
		const g = got[k as keyof Box];
		expect.soft(near(g, v as number), `${what} ${k}: ${g}, want ${v}`).toBe(true);
	}
}

function checkPreview(l: Awaited<ReturnType<typeof look>>) {
	const { left, right, top } = l.cardIn;
	expectEdges("toolbar", l.bar, { left, right, top });
	expectEdges("More heading", l.more, { top: (l.behind ?? l.bar).bottom + 12 });
	expectEdges("tray", l.tray, { left, right, top: l.more.bottom + 6 });
	expect(l.buttons.length).toBeGreaterThan(5);
	expect(l.trayButtons.length).toBeGreaterThan(0);
	for (const b of [...l.buttons, ...l.behindButtons, ...l.trayButtons]) {
		expect(b.width).toBeGreaterThan(0);
		expect(b.left).toBeGreaterThanOrEqual(left - EDGE);
		expect(b.right).toBeLessThanOrEqual(right + EDGE);
	}
}

for (const column of [560, 700] as const) {
	it(`a ${column} px column: the toolbar and tray fill the card and the card spans the row`, async () => {
		const l = await look(column, false);
		expect(l.detected).toBe(DETECTED);
		expect(l.rowScroll, "row scroll width").toBeLessThanOrEqual(l.rowClient);
		expectEdges("box", l.card, { left: l.rowIn.left, right: l.rowIn.right });
		checkPreview(l);
	}, 60_000);
}

it("a 560 px column: the painted toolbar buttons sit inside the bar's content box", async () => {
	const l = await look(560, false);
	expect(l.buttons.length).toBeGreaterThan(5);
	for (const b of l.buttons) {
		expect(b.width).toBeGreaterThan(0);
		expect(b.height).toBeGreaterThan(0);
		expect(b.left >= l.barIn.left - EDGE && b.right <= l.barIn.right + EDGE, JSON.stringify(b)).toBe(true);
		expect(b.top >= l.barIn.top - EDGE && b.bottom <= l.barIn.bottom + EDGE, JSON.stringify(b)).toBe(true);
	}
}, 60_000);

for (const column of [360, 320] as const) {
	it(`a ${column} px phone column: nothing runs off sideways and the toolbar and tray fill the card`, async () => {
		const l = await look(column, true);
		expect(l.rowScroll, "row scroll width").toBeLessThanOrEqual(l.rowClient);
		expectEdges("box", l.card, { left: l.rowIn.left, right: l.rowIn.right });
		checkPreview(l);
	}, 60_000);
}

it("a 240 px phone column: the card keeps its edges and the toolbar fits inside", async () => {
	const l = await look(240, true);
	expect(l.card.right).toBeLessThanOrEqual(l.row.right + EDGE);
	expect(l.bar.right).toBeLessThanOrEqual(l.row.right + EDGE);
	expectEdges("box", l.card, BASE.c240.card);
	checkPreview(l);
	expect(l.buttons.filter((b) => b.width < 21.5 || Math.abs(b.width - b.height) > 0.1)).toEqual([]);
	l.buttons.slice(1).forEach((b, i) => expect(b.left).toBeGreaterThanOrEqual(l.buttons[i]!.right));
}, 60_000);
