import { afterAll, beforeAll, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import { launch, openFoldOrder } from "./harness";

declare const process: { env: Record<string, string | undefined> };

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const PEN_ONLY = "handwriting:pen-only-toggle";
const PAN = "handwriting:inline-tool-pan";
const REDO = "editor:redo";
const KEYS = "handwriting:pen-ink-toggle";
const SPACE = "handwriting:inline-tool-space";
const COPY = "handwriting:copy-selected-ink";
const PASTE = "handwriting:paste-ink";
const STATE_2 = [PAN, REDO, PEN_ONLY, KEYS, PASTE, COPY, SPACE];
const DELETE = "handwriting:delete-selected-ink";
const UNDO = "editor:undo";
const INSERT = "handwriting:insert-block";
const CAPTION = "Customize the toolbar by dragging buttons on or off.";

const hostCss = `:root { --background-primary: #262626; --background-secondary: #212121; --background-modifier-border: #363636;
	--background-modifier-hover: #303030; --interactive-normal: #363636; --interactive-accent: #7992a0; --text-accent: #7992a0;
	--text-normal: #dadada; --text-muted: #b3b3b3; --text-faint: #666666; --font-ui-small: 13px; --font-ui-smaller: 12px; }
body { font-family: "Segoe UI", system-ui, sans-serif; color: var(--text-normal); }
.modal { padding: 0 20px 24px; background: var(--background-primary) !important; color: var(--text-normal); }
.setting-item { padding: 0.75em 0; }
.setting-item-info { font-size: 15px; margin-bottom: 4px; }
* { box-sizing: border-box; }`;

async function settle(page: Page): Promise<void> {
	await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

async function look(page: Page) {
	return page.evaluate(() => {
		const root = document.querySelector(".handwriting-fold-order")!;
		const card = root.querySelector(".handwriting-blocks-card")!;
		const bar = card.querySelector(".handwriting-blocks-bar")!;
		const tray = card.querySelector(".handwriting-blocks-zone.is-tray")!;
		const heading = card.querySelector(".handwriting-blocks-tray-head")!;
		const ids = (zone: string) => Array.from(card.querySelectorAll<HTMLElement>(
			`.handwriting-blocks-zone.is-${zone} > button`
		), (button) => button.dataset.commandId);
		const pane = root.querySelector(".handwriting-blocks-measure")!;
		const named = (el: Element): string => el.getAttribute("aria-label") || (el as HTMLElement).dataset.tipLabel || "";
		const shown = (el: Element): boolean => (el as HTMLElement).offsetWidth > 0;
		const more = pane.querySelector(".handwriting-tools-more") ?? undefined;
		const tools = Array.from(pane.querySelectorAll(".handwriting-mobile-tool:not(.handwriting-tools-more):not(.handwriting-tools-collapse)")).filter(shown);
		const second = pane.querySelector(".handwriting-mobile-tools-more");
		return {
			heads: [heading.textContent, tray.getAttribute("aria-label")],
			switches: card.querySelectorAll('.handwriting-fold-switch, [role="switch"]').length,
			lines: Array.from(bar.querySelectorAll(".handwriting-blocks-line"), (line) => line.classList.contains("is-second")),
			caption: card.querySelector(".handwriting-blocks-caption")?.textContent,
			saysHidden: (card.textContent ?? "").includes("Hidden"),
			row: ids("row"), behind: ids("behind"), tray: ids("tray"),
			trayFolds: tray.querySelectorAll(".is-folding").length,
			under: Array.from(card.querySelectorAll<HTMLElement>("button.handwriting-blocks-block"))
				.filter((button) => button.getBoundingClientRect().top > heading.getBoundingClientRect().bottom)
				.map((button) => button.dataset.commandId),
			saved: window.__fold.savedBlocks(),
			toolbar: tools.filter((t) => !second?.contains(t)).map(named),
			behindMore: second ? Array.from(second.querySelectorAll(".handwriting-mobile-tool:not(.handwriting-tools-more):not(.handwriting-tools-collapse)")).map(named) : [],
			more: more !== undefined && shown(more),
		};
	});
}

async function shoot(page: Page, name: string): Promise<void> {
	const shots = process.env.PICTURE_SHOTS;
	if (!shots) return;
	await page.locator(".handwriting-fold-order").screenshot({ path: `${shots}/${name}.png` });
}

const PEN_ONLY_NAME = "Pen only mode (touch off)";
const PAN_NAME = "Pan";
const REDO_NAME = "Redo";

function checkBox(box: Awaited<ReturnType<typeof look>>, off: string, replacement: string) {
	expect(box.heads).toEqual(["More", "More"]);
	expect(box.switches).toBe(0);
	expect(box.lines).toEqual([false, true]);
	expect(box.saysHidden).toBe(false);
	const inRow = (id: string) => !box.behind.includes(id);
	expect(box.row).toEqual([SPACE, COPY, PASTE, DELETE, KEYS, replacement, UNDO, REDO].filter(inRow));
	expect(box.behind, "the box's own More holds as many as the toolbar's").toHaveLength(box.behindMore.length);
	expect(box.tray).toEqual([off, INSERT]);
	expect(box.under, "only the two tray buttons below More").toEqual([off, INSERT]);
	expect(box.trayFolds).toBe(0);
	expect(box.caption).toBe(CAPTION);
	expect(box.saved, "opening the box must not save a layout").toBeNull();
}

it("default fold order: Pen only and Insert handwriting block are in the tray and the preview keeps the original twelve buttons", async () => {
	const h = await openFoldOrder(browser, { viewport: 1100, realSettings: true, realStrip: true, modalWidth: 620, penSeen: true, hostCss });
	try {
		await h.page.emulateMedia({ reducedMotion: "reduce" });
		await settle(h.page);
		const box = await look(h.page);
		await shoot(h.page, "1-default");
		checkBox(box, PEN_ONLY, PAN);
		expect({ penOnly: box.toolbar.includes(PEN_ONLY_NAME), pan: box.toolbar.includes(PAN_NAME), count: box.toolbar.length, more: box.more }, `the preview: ${JSON.stringify(box.toolbar)}`).toEqual({ penOnly: false, pan: true, count: 12, more: false });
	} finally {
		await h.close();
	}
});

it("a saved Pan-first fold order leaves Pan in the tray beside Insert handwriting block, and Pen only in its place on the toolbar", async () => {
	const h = await openFoldOrder(browser, { viewport: 1100, realSettings: true, realStrip: true, modalWidth: 620, penSeen: true, hostCss, initialOrder: STATE_2 });
	try {
		await h.page.emulateMedia({ reducedMotion: "reduce" });
		await settle(h.page);
		const box = await look(h.page);
		await shoot(h.page, "2-pen-only-up");
		checkBox(box, PAN, PEN_ONLY);
		const at = box.toolbar.indexOf(PEN_ONLY_NAME);
		expect({ pan: box.toolbar.includes(PAN_NAME), afterKeyboard: box.toolbar[at - 1], redo: box.toolbar.includes(REDO_NAME), count: box.toolbar.length }, `the preview: ${JSON.stringify(box.toolbar)}`).toEqual({
			pan: false,
			afterKeyboard: "Keyboard mode (pen input off)",
			redo: true,
			count: 12,
		});
	} finally {
		await h.close();
	}
});

it("a narrow window: the folded buttons sit behind More, Pen only stays in the tray and the toolbar has More", async () => {
	const h = await openFoldOrder(browser, { viewport: 1100, realSettings: true, realStrip: true, modalWidth: 620, penSeen: true, hostCss });
	try {
		await h.page.emulateMedia({ reducedMotion: "reduce" });
		await h.setWidth(480);
		await settle(h.page);
		const box = await look(h.page);
		await shoot(h.page, "3-narrow");
		checkBox(box, PEN_ONLY, PAN);
		const { arrows, spoken } = await h.probe();
		expect(arrows.length, "at least two folded buttons above the tray").toBeGreaterThanOrEqual(2);
		expect(spoken).toEqual(arrows);
		expect(box.more, "the toolbar shows its More button").toBe(true);
		expect(box.behindMore).toHaveLength(arrows.length);
		expect([...box.behindMore].sort()).toEqual([...arrows].sort());
		const all = [...box.toolbar, ...box.behindMore];
		expect(all.every((n) => n !== ""), `every button named: ${JSON.stringify(all)}`).toBe(true);
		expect(all.length, "the same twelve buttons, some behind More").toBe(12);
		expect(all, "pen only is on no toolbar: not on the row, not behind More").not.toContain(PEN_ONLY_NAME);
	} finally {
		await h.close();
	}
});
