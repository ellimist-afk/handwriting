// Toolbar buttons setting: at every column width the box and the Preview under it fill the row, same edges.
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

// Settings column padding as Obsidian's modal has it.
const hostCss = `.modal { padding:0 20px 24px; }
.setting-item { padding:0.75em 0; }
.setting-item-info { font-size:15px; margin-bottom:4px; }
* { box-sizing:border-box; }`;

type Box = { left: number; right: number; top: number; bottom: number };
type Look = {
	detected: number;
	row: Box;
	/** The row's content box: where a full-width box must start and end. */
	rowIn: Box;
	card: Box;
	list: Box;
	preview: Box;
	content: Box;
	strip: Box | null;
	rowScroll: number;
	rowClient: number;
};

// Edges as the stylesheet before this change draws them, same pages.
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

async function look(column: number, phone: boolean): Promise<Look> {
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
		const boxes = await h.page.evaluate(() => {
			const box = (el: Element | null | undefined) => {
				if (!el) return null;
				const r = el.getBoundingClientRect();
				return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
			};
			const row = document.querySelector(".handwriting-fold-order-row")!;
			const rs = getComputedStyle(row);
			const rb = row.getBoundingClientRect();
			const rowSide = (side: "Left" | "Right") => parseFloat(rs[`border${side}Width`]) + parseFloat(rs[`padding${side}`]);
			const preview = document.querySelector(".handwriting-fold-preview")!;
			const s = getComputedStyle(preview);
			const p = box(preview)!;
			const inset = (side: "Left" | "Right" | "Top" | "Bottom") =>
				parseFloat(s[`border${side}Width`]) + parseFloat(s[`padding${side}`]);
			return {
				row: box(row)!,
				rowIn: { left: rb.left + rowSide("Left"), right: rb.right - rowSide("Right"), top: rb.top, bottom: rb.bottom },
				card: box(document.querySelector(".handwriting-fold-card"))!,
				list: box(document.querySelector(".handwriting-fold-list"))!,
				preview: p,
				content: {
					left: p.left + inset("Left"),
					right: p.right - inset("Right"),
					top: p.top + inset("Top"),
					bottom: p.bottom - inset("Bottom"),
				},
				strip: box(preview.querySelector(".handwriting-mobile-tools")),
				rowScroll: row.scrollWidth,
				rowClient: row.clientWidth,
			};
		});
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
		expect(near(g, v as number), `${what} ${k}: ${g}, want ${v}`).toBe(true);
	}
}

it("a 560 px column: the box and the Preview 16 px under it both run the row's full width, nothing off sideways", async () => {
	const l = await look(560, false);
	expect(l.detected).toBe(DETECTED);
	expect(l.rowScroll, "row scroll width").toBeLessThanOrEqual(l.rowClient);
	expectEdges("box", l.card, { left: l.rowIn.left, right: l.rowIn.right });
	expectEdges("preview", l.preview, { left: l.rowIn.left, right: l.rowIn.right, top: l.card.bottom + 16 });
}, 60_000);

it("a 560 px column: the painted toolbar sits inside the Preview's content box", async () => {
	const l = await look(560, false);
	expect(l.strip).not.toBeNull();
	const s = l.strip!;
	expect(s.left >= l.content.left - EDGE && s.right <= l.content.right + EDGE, `strip ${JSON.stringify(s)}`).toBe(true);
	expect(s.top >= l.content.top - EDGE && s.bottom <= l.content.bottom + EDGE, `strip ${JSON.stringify(s)}`).toBe(true);
}, 60_000);

it("a 700 px column, once two columns: the box and the Preview 16 px under it both run the row's full width, nothing off sideways", async () => {
	const l = await look(700, false);
	expect(l.detected).toBe(DETECTED);
	expect(l.rowScroll, "row scroll width").toBeLessThanOrEqual(l.rowClient);
	expectEdges("box", l.card, { left: l.rowIn.left, right: l.rowIn.right });
	expectEdges("preview", l.preview, { left: l.rowIn.left, right: l.rowIn.right, top: l.card.bottom + 16 });
}, 60_000);

for (const column of [360, 320] as const) {
	it(`a ${column} px phone column: nothing runs off sideways, the box and the Preview both run the row's full width`, async () => {
		const l = await look(column, true);
		expect(l.rowScroll, "row scroll width").toBeLessThanOrEqual(l.rowClient);
		expectEdges("box", l.card, { left: l.rowIn.left, right: l.rowIn.right });
		expectEdges("preview", l.preview, { left: l.rowIn.left, right: l.rowIn.right });
	}, 60_000);
}

// At 240 px the list was wider than the row before this change too, so only the edges are held there.
it("a 240 px phone column: the box keeps its edges, the Preview has the box's", async () => {
	const l = await look(240, true);
	expect(l.card.right).toBeLessThanOrEqual(l.row.right + EDGE);
	expect(l.preview.right).toBeLessThanOrEqual(l.row.right + EDGE);
	expectEdges("box", l.card, BASE.c240.card);
	expectEdges("preview", l.preview, { left: l.card.left, right: l.card.right });
}, 60_000);
