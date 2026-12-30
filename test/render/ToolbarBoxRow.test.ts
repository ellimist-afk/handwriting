import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright";
import { hostFixture, launch, openFoldOrder, type Browser, type FoldHarness } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const SETTING_WIDTH = 611;
const hostCss = `.modal { padding:0; border:0; }
.setting-item { padding:20px; }
.handwriting-blocks-decor { width:16px; height:16px; }
* { box-sizing:border-box; }`;

const read = (page: Page) =>
	page.evaluate(() => {
		const nameOf = (el: Element): string =>
			el.querySelector(".handwriting-blocks-name")?.textContent ?? el.getAttribute("aria-label") ?? "";
		const bar = document.querySelector<HTMLElement>(".handwriting-blocks-bar")!;
		const row = Array.from(bar.querySelectorAll<HTMLElement>(".handwriting-blocks-block"));
		const behind = Array.from(document.querySelectorAll(".handwriting-blocks-zone.is-behind .handwriting-blocks-block"));
		const face = document.querySelector(".workspace-split.mod-root .handwriting-mobile-tools-face")!;
		const tip = (el: Element): string => (el as HTMLElement).dataset.tipLabel ?? el.getAttribute("aria-label") ?? "";
		const tops = row.map((el) => Math.round(el.getBoundingClientRect().top));
		return {
			row: row.map(nameOf),
			widths: row.map((el) => el.getBoundingClientRect().width),
			heights: row.map((el) => el.getBoundingClientRect().height),
			more: behind.map(nameOf),
			toolbarRow: Array.from(face.querySelectorAll(":scope > button"), tip),
			toolbarMore: Array.from(face.querySelectorAll(".handwriting-mobile-tools-more > button"), tip),
			lines: new Set(tops).size,
			scrolls: bar.scrollWidth > bar.clientWidth + 0.5,
		};
	});

describe("the toolbar preview is one row", () => {
	it("at default, in the default settings window, every default button shares one line", async () => {
		const h = await openFoldOrder(browser, {
			realStrip: true,
			penSeen: true,
			initialBlocks: "fresh",
			modalWidth: SETTING_WIDTH,
			viewport: 1400,
			hostCss,
		});
		try {
			const p = await read(h.page);
			expect(p.row).toHaveLength(12);
			expect(p.more).toEqual([]);
			expect(p.lines).toBe(1);
			expect(p.scrolls).toBe(false);
			expect(p.widths.filter((w) => Math.abs(w - 32) > 0.5), "blocks not 32px").toEqual([]);
		} finally {
			await h.close();
		}
	}, 120_000);

	it("on a narrow window the row and More hold what the note's toolbar holds, live as the window resizes", async () => {
		const h = await openFoldOrder(browser, {
			realStrip: true,
			penSeen: true,
			initialBlocks: "fresh",
			modalWidth: SETTING_WIDTH,
			viewport: 1000,
			sidebar: 600,
			hostCss,
		});
		try {
			const narrow = await read(h.page);
			expect(narrow.toolbarMore.length).toBeGreaterThan(0);
			const known = new Set([...narrow.row, ...narrow.more]);
			expect(narrow.row).toEqual(narrow.toolbarRow.filter((n) => known.has(n)));
			expect([...narrow.more].sort()).toEqual([...narrow.toolbarMore].sort());
			expect(narrow.lines).toBe(1);
			expect(narrow.scrolls).toBe(false);

			await h.setWidth(1400);
			await h.page.waitForTimeout(100);
			const wide = await read(h.page);
			expect(wide.toolbarMore).toEqual([]);
			expect(wide.more).toEqual([]);
			expect(wide.row).toHaveLength(12);
			expect(wide.lines).toBe(1);
		} finally {
			await h.close();
		}
	}, 120_000);

	async function openTablet(viewport: number): Promise<FoldHarness> {
		const settings = Math.min(1100, viewport * 0.9);
		const h = await openFoldOrder(browser, {
			realStrip: true,
			penSeen: true,
			initialBlocks: "fresh",
			modalWidth: Math.round(settings - Math.min(250, Math.max(200, settings / 4)) - 64),
			viewport,
			hostCss: [hostFixture("obsidian-1.13.7-mobile-button.css"), hostCss],
		});
		const padding = await h.page.evaluate(() => {
			document.body.classList.add("is-mobile", "is-tablet");
			const plain = document.body.appendChild(document.createElement("button"));
			const left = getComputedStyle(plain).paddingLeft;
			plain.remove();
			return left;
		});
		expect(padding, "the app's tablet rule is on the page").toBe("20px");
		await h.setWidth(viewport + 1);
		await h.setWidth(viewport);
		return h;
	}

	it("on a tablet 1024 px wide nothing is behind More, as on the note's toolbar", async () => {
		const h = await openTablet(1024);
		try {
			const p = await read(h.page);
			expect(p.toolbarMore).toEqual([]);
			expect(p.more).toEqual([]);
			expect(p.row).toHaveLength(12);
			expect(p.lines).toBe(1);
			expect(p.scrolls).toBe(false);
		} finally {
			await h.close();
		}
	}, 120_000);

	it("on a tablet held upright, 820 px wide, the buttons stay square, and what has no room beside them waits behind More", async () => {
		const h = await openTablet(820);
		try {
			const p = await read(h.page);
			expect(p.toolbarMore).toEqual([]);
			expect(p.widths.every((w, i) => w >= 32 && Math.abs(w - p.heights[i]!) <= 0.1), JSON.stringify([p.widths, p.heights])).toBe(true);
			expect(p.row.length).toBeGreaterThanOrEqual(8);
			expect([...p.row, ...p.more].sort()).toEqual(p.toolbarRow.filter((n) => p.row.includes(n) || p.more.includes(n)).sort());
			expect(p.row.length + p.more.length).toBe(12);
			expect([p.lines, p.scrolls]).toEqual([1, false]);
		} finally {
			await h.close();
		}
	}, 120_000);

	it("on a tablet a button is 40px a side under More and lifted", async () => {
		const h = await openTablet(1024);
		try {
			const page = h.page;
			const tray = (await page.locator('.handwriting-blocks-zone.is-tray [data-command-id="handwriting:pen-only-toggle"]').boundingBox())!;
			const [x, y] = [tray.x + tray.width / 2, tray.y + tray.height / 2];
			await page.mouse.move(x, y);
			await page.mouse.down();
			await page.mouse.move(x + 10, y);
			const lifted = (await page.locator(".handwriting-blocks-block.is-dragging").boundingBox())!;
			await page.mouse.up();
			const size = { tray: [tray.width, tray.height].map(Math.round), lifted: [lifted.width, lifted.height].map(Math.round) };
			expect(size).toEqual({ tray: [40, 40], lifted: [40, 40] });
		} finally {
			await h.close();
		}
	}, 120_000);
});
