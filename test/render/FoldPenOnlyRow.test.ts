// Toolbar buttons setting on a device that has held a pen: pen only is a normal row, the list's bottom row sits under
// the one More line and is on no toolbar. Three states, each the box and its preview: the default, pen only dragged to
// row 5 with Pan at the bottom, and a narrow window where the toolbar folds. PICTURE_SHOTS=<folder> saves each.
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
/** Alan's picture, state 2, as a fold order (first leaves first): the list reads Space, Copy, Paste, Keyboard, pen only, Redo, Pan. */
const STATE_2 = [PAN, REDO, PEN_ONLY, KEYS, PASTE, COPY, SPACE];
const OFF = "Drag to order. Buttons below this line are not on the toolbar.";
const FOLDS = "Drag to order. Buttons below this line will collapse when window narrows.";

// A dark settings page: the modal's own white is painted over, the theme's colours as a dark vault has them.
const hostCss = `:root { --background-primary: #262626; --background-secondary: #212121; --background-modifier-border: #363636;
	--background-modifier-hover: #303030; --interactive-normal: #363636; --interactive-accent: #7992a0; --text-accent: #7992a0;
	--text-normal: #dadada; --text-muted: #b3b3b3; --text-faint: #666666; --font-ui-small: 13px; --font-ui-smaller: 12px; }
body { font-family: "Segoe UI", system-ui, sans-serif; color: var(--text-normal); }
.modal { padding: 0 20px 24px; background: var(--background-primary) !important; color: var(--text-normal); }
.setting-item { padding: 0.75em 0; }
.setting-item-info { font-size: 15px; margin-bottom: 4px; }
* { box-sizing: border-box; }`;

type Look = {
	heads: string[];
	switches: number;
	lines: number;
	word: string;
	caption: string;
	saysHidden: boolean;
	rows: { id: string; n: string }[];
	/** The rows whose top is under the line, in list order. */
	under: string[];
	/** The preview's first row and its second (behind More), by button label. */
	toolbar: string[];
	behindMore: string[];
	more: boolean;
};

async function settle(page: Page): Promise<void> {
	await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

async function look(page: Page): Promise<Look> {
	return page.evaluate(() => {
		const root = document.querySelector(".handwriting-fold-order")!;
		const card = root.querySelector(".handwriting-fold-card")!;
		const list = card.querySelector(".handwriting-fold-list")!;
		const line = list.querySelector(".handwriting-fold-line")!;
		const lineTop = line.getBoundingClientRect().top;
		const rows = Array.from(list.querySelectorAll<HTMLElement>(".handwriting-fold-row"));
		const pane = root.querySelector(".handwriting-fold-preview-pane")!;
		// The strip moves each button's name from aria-label to its tooltip's data-tip-label.
		const named = (el: Element): string => el.getAttribute("aria-label") || (el as HTMLElement).dataset.tipLabel || "";
		const shown = (el: Element): boolean => (el as HTMLElement).offsetWidth > 0;
		const more = pane.querySelector(".handwriting-tools-more") ?? undefined;
		// The tool buttons only: not More, not Collapse.
		const tools = Array.from(pane.querySelectorAll(".handwriting-mobile-tool:not(.handwriting-tools-more):not(.handwriting-tools-collapse)")).filter(shown);
		const second = pane.querySelector(".handwriting-mobile-tools-more");
		return {
			heads: Array.from(card.querySelectorAll(".handwriting-fold-head")).map((h) => h.textContent ?? ""),
			switches: card.querySelectorAll('.handwriting-fold-switch, [role="switch"]').length,
			lines: list.querySelectorAll(".handwriting-fold-line").length,
			word: getComputedStyle(line, "::after").content.replace(/^"|"$/g, ""),
			caption: card.querySelector(".handwriting-fold-cap")?.textContent ?? "",
			saysHidden: (card.textContent ?? "").includes("Hidden"),
			rows: rows.map((r) => ({ id: r.dataset.commandId ?? "", n: r.querySelector(".handwriting-fold-index")?.textContent ?? "" })),
			under: rows.filter((r) => r.getBoundingClientRect().top > lineTop).map((r) => r.dataset.commandId ?? ""),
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

it("default: one More line with pen only as row 7 under it and the new caption; the preview is 1.5.4's, no pen only button", async () => {
	const h = await openFoldOrder(browser, { viewport: 1100, realSettings: true, realStrip: true, modalWidth: 620, penSeen: true, hostCss });
	try {
		await h.page.emulateMedia({ reducedMotion: "reduce" });
		await settle(h.page);
		const box = await look(h.page);
		await shoot(h.page, "1-default");
		expect(box.heads, "the base's two heads").toEqual(["Always shown", "Keep on the toolbar"]);
		expect({ switches: box.switches, lines: box.lines, word: box.word, hidden: box.saysHidden }).toEqual({ switches: 0, lines: 1, word: "More", hidden: false });
		expect(box.rows.map((r) => r.id)).toEqual([SPACE, COPY, PASTE, KEYS, PAN, REDO, PEN_ONLY]);
		expect(box.rows.map((r) => r.n)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
		expect(box.under, "pen only alone under the line").toEqual([PEN_ONLY]);
		expect(box.caption).toBe(OFF);
		expect({ penOnly: box.toolbar.includes(PEN_ONLY_NAME), pan: box.toolbar.includes(PAN_NAME), count: box.toolbar.length, more: box.more }, `the preview: ${JSON.stringify(box.toolbar)}`).toEqual({ penOnly: false, pan: true, count: 12, more: false });
	} finally {
		await h.close();
	}
});

it("pen only dragged to row 5 and Pan to the bottom: Pan under the line, pen only on the toolbar in Pan's place, the same length", async () => {
	const h = await openFoldOrder(browser, { viewport: 1100, realSettings: true, realStrip: true, modalWidth: 620, penSeen: true, hostCss, initialOrder: STATE_2 });
	try {
		await h.page.emulateMedia({ reducedMotion: "reduce" });
		await settle(h.page);
		const box = await look(h.page);
		await shoot(h.page, "2-pen-only-up");
		expect(box.rows.map((r) => r.id)).toEqual([SPACE, COPY, PASTE, KEYS, PEN_ONLY, REDO, PAN]);
		expect(box.under, "Pan alone under the line").toEqual([PAN]);
		expect(box.caption).toBe(OFF);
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

it("a narrow window: the fold's caption, the folded rows and then pen only under the line, and the toolbar with its More button", async () => {
	const h = await openFoldOrder(browser, { viewport: 1100, realSettings: true, realStrip: true, modalWidth: 620, penSeen: true, hostCss });
	try {
		await h.page.emulateMedia({ reducedMotion: "reduce" });
		await h.setWidth(480);
		await settle(h.page);
		const box = await look(h.page);
		await shoot(h.page, "3-narrow");
		expect(box.caption).toBe(FOLDS);
		expect(box.under.length, "at least two folded rows, then pen only").toBeGreaterThanOrEqual(3);
		expect(box.under[box.under.length - 1], "pen only last under the line").toBe(PEN_ONLY);
		expect(box.more, "the toolbar shows its More button").toBe(true);
		expect(box.behindMore.length, "one button behind More for each folded row").toBe(box.under.length - 1);
		const all = [...box.toolbar, ...box.behindMore];
		expect(all.every((n) => n !== ""), `every button named: ${JSON.stringify(all)}`).toBe(true);
		expect(all.length, "the same twelve buttons, some behind More").toBe(12);
		expect(all, "pen only is on no toolbar: not on the row, not behind More").not.toContain(PEN_ONLY_NAME);
	} finally {
		await h.close();
	}
});
