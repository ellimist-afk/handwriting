import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright";
import { launch, openFoldOrder, type Browser, type FoldHarness } from "./harness";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const TRAY = ".handwriting-blocks-zone.is-tray";
const PEN_ONLY = '[data-command-id="handwriting:pen-only-toggle"]';
const INSERT = '[data-command-id="handwriting:insert-block"]';
const SPACE = '[data-command-id="handwriting:inline-tool-space"]';

const open = (): Promise<FoldHarness> =>
	openFoldOrder(browser, { realStrip: true, realSettings: true, modalWidth: 640, viewport: 1400, penSeen: true, initialBlocks: "fresh" });

const read = (page: Page) =>
	page.evaluate((traySel) => {
		const tray = document.querySelector(traySel)!;
		return Array.from(document.querySelectorAll<HTMLElement>("button.handwriting-blocks-block"), (el) => {
			const r = el.getBoundingClientRect();
			const s = getComputedStyle(el);
			const words: string[] = [];
			const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			for (let n = walk.nextNode(); n; n = walk.nextNode()) {
				const p = n.parentElement!;
				if (p.closest(".handwriting-blocks-icon, .handwriting-sr-only") || p.getClientRects().length === 0) continue;
				words.push(n.textContent ?? "");
			}
			return {
				id: el.dataset.commandId ?? "",
				off: el.parentElement === tray,
				name: el.getAttribute("aria-label") ?? "",
				titles: el.querySelectorAll("[title]").length + (el.hasAttribute("title") ? 1 : 0),
				words,
				look: {
					width: r.width, height: r.height, padding: s.padding, border: s.border, radius: s.borderRadius,
					background: s.backgroundColor, shadow: s.boxShadow, color: s.color,
				},
			};
		});
	}, TRAY);

const label = (page: Page) =>
	page.evaluate(() => {
		const shown = Array.from(document.querySelectorAll<HTMLElement>(".handwriting-blocks-name")).filter((n) => n.getClientRects().length > 0);
		if (shown.length !== 1) return { count: shown.length, text: "", gap: 0, off: 0 };
		const n = shown[0]!.getBoundingClientRect();
		const b = shown[0]!.closest("button")!.getBoundingClientRect();
		return { count: 1, text: shown[0]!.textContent ?? "", gap: n.top - b.bottom, off: (n.left + n.right) / 2 - (b.left + b.right) / 2 };
	});

describe("a tray button is a toolbar button", () => {
	it.each([false, true])("no words on it, and the box and look of the toolbar's (phone and tablet sizes: %s)", async (mobile) => {
		const h = await open();
		try {
			if (mobile) await h.page.evaluate(() => document.body.classList.add("is-mobile"));
			await h.setWidth(1400);
			const all = await read(h.page);
			const row = all.find((b) => !b.off)!;
			const tray = all.filter((b) => b.off);
			expect(tray).toHaveLength(2);
			expect(row.look.height).toBe(mobile ? 40 : 32);
			for (const b of tray) {
				expect(b.words, b.id).toEqual([]);
				expect(b.look, b.id).toEqual(row.look);
			}
		} finally {
			await h.close();
		}
	}, 120_000);

	it("every button that can be in the tray has a name there, and only the name as its popup", async () => {
		const h = await open();
		try {
			const ids = (await read(h.page)).filter((b) => !b.off).map((b) => b.id);
			for (const id of ids) {
				await h.page.locator(`[data-command-id="${id}"]`).focus();
				await h.page.keyboard.press("ArrowDown");
			}
			const all = await read(h.page);
			expect(all).toHaveLength(ids.length + 2);
			for (const b of all) {
				expect(b.off, b.id).toBe(true);
				expect(b.name, b.id).toMatch(/\S/);
				expect(b.name, b.id).not.toMatch(/Press|not on the toolbar|behind More/);
				expect(b.titles, b.id).toBe(0);
			}
			expect(new Set(all.map((b) => b.name)).size, "each its own name").toBe(all.length);
		} finally {
			await h.close();
		}
	}, 120_000);

	it("with no buttons it is still a row tall, and takes a button dropped into it", async () => {
		const h = await open();
		try {
			const page = h.page;
			for (const sel of [PEN_ONLY, INSERT]) {
				await page.locator(sel).focus();
				await page.keyboard.press("ArrowUp");
			}
			expect((await read(page)).filter((b) => b.off)).toEqual([]);
			const tray = (await page.locator(TRAY).boundingBox())!;
			const from = (await page.locator(SPACE).boundingBox())!;
			expect(tray.height).toBeGreaterThanOrEqual(from.height + 8);
			expect(tray.height).toBeLessThanOrEqual(from.height + 24);
			await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
			await page.mouse.down();
			await page.mouse.move(tray.x + 60, tray.y + tray.height / 2, { steps: 8 });
			await page.mouse.up();
			expect((await read(page)).filter((b) => b.off).map((b) => b.id)).toEqual(["handwriting:inline-tool-space"]);
		} finally {
			await h.close();
		}
	}, 120_000);
});

describe("a button's name shows on hover and on keyboard focus", () => {
	it("hover: the popup Obsidian draws from the button under the pointer says the name, on the tray as on the toolbar", async () => {
		const h = await open();
		try {
			for (const [sel, name] of [[`${TRAY} ${INSERT}`, "Insert handwriting block"], [SPACE, "Insert space"]] as const) {
				const b = (await h.page.locator(sel).boundingBox())!;
				await h.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
				const popup = await h.page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest("[aria-label]")?.getAttribute("aria-label"), [b.x + b.width / 2, b.y + b.height / 2]);
				expect(popup).toBe(name);
				expect((await label(h.page)).count, "one popup, not two").toBe(0);
			}
		} finally {
			await h.close();
		}
	}, 120_000);

	it("keyboard focus: the name under the button, on the tray and on the toolbar; gone when focus leaves", async () => {
		const h = await open();
		try {
			const page = h.page;
			await page.mouse.move(1300, 850);
			await page.locator(PEN_ONLY).focus();
			await page.keyboard.press("Tab");
			const tray = await label(page);
			expect(tray.text).toBe("Insert handwriting block");
			expect(Math.abs(tray.gap - 8)).toBeLessThanOrEqual(1);
			const before = (await read(page)).filter((b) => !b.off).length;
			await page.keyboard.press("ArrowUp");
			expect((await label(page)).text).toBe("Insert handwriting block");
			expect(await page.evaluate(() => document.querySelectorAll(".handwriting-blocks-bar button.handwriting-blocks-block").length)).toBe(before + 1);
			await page.evaluate(() => (document.activeElement as HTMLElement).blur());
			expect((await label(page)).count).toBe(0);
		} finally {
			await h.close();
		}
	}, 120_000);
});
