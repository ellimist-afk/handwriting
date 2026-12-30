import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright";
import { hostFixture, launch, openFoldOrder, type Browser, type FoldHarness } from "./harness";
import type { FoldOrderOptions } from "./foldOrderPage";

let browser: Browser;
beforeAll(async () => {
	browser = await launch();
});
afterAll(async () => {
	await browser?.close();
});

const PAN = '[data-command-id="handwriting:inline-tool-pan"]';
const INSERT = `.handwriting-blocks-zone.is-tray ${PAN}`;
const COPY = '[data-command-id="handwriting:copy-selected-ink"]';
const SPACE = '[data-command-id="handwriting:inline-tool-space"]';
const UNDO = '[data-command-id="editor:undo"]';
const KEYBOARD = '[data-command-id="handwriting:pen-ink-toggle"]';
const PEN_ONLY = '[data-command-id="handwriting:pen-only-toggle"]';
const ROW = ".handwriting-blocks-zone.is-row";
const TRAY = ".handwriting-blocks-zone.is-tray";
const idOf = (selector: string): string => /"([^"]+)"/.exec(selector)![1]!;

async function open(): Promise<FoldHarness> {
	const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 640, viewport: 1400, penSeen: true, initialBlocks: "fresh" });
	await h.page.locator(PAN).focus();
	await h.page.keyboard.press("ArrowDown");
	await h.page.locator(INSERT).waitFor();
	return h;
}

type Box = { x: number; y: number; width: number; height: number };
const boxOf = async (page: Page, selector: string): Promise<Box> => {
	const box = await page.locator(selector).first().boundingBox();
	if (!box) throw new Error(`no ${selector}`);
	return box;
};
const centre = (b: Box): [number, number] => [b.x + b.width / 2, b.y + b.height / 2];

const look = (page: Page) =>
	page.evaluate(() => {
		const lifted = document.querySelector<HTMLElement>(".handwriting-blocks-block.is-dragging");
		const gaps = Array.from(document.querySelectorAll<HTMLElement>(".handwriting-blocks-gap.is-open"));
		const middle = document.querySelector(".handwriting-blocks-zone.is-row")!;
		const shown = Array.from(middle.children).flatMap((el) => {
			const h = el as HTMLElement;
			if (h.classList.contains("handwriting-blocks-gap")) return h.classList.contains("is-landing") ? ["(slot)"] : [];
			if (h.classList.contains("is-dragging")) return [];
			return h.dataset.commandId ? [h.dataset.commandId] : [];
		});
		const name = lifted?.querySelector<HTMLElement>(".handwriting-blocks-name");
		return {
			lifted: lifted ? { width: lifted.getBoundingClientRect().width, height: lifted.getBoundingClientRect().height } : null,
			nameShown: name ? name.offsetWidth > 0 : false,
			landing: Array.from(document.querySelectorAll(".is-landing"), (g) => g.getBoundingClientRect().width),
			gapTransition: gaps[0] ? getComputedStyle(gaps[0]).transitionDuration : "",
			shown,
		};
	});

async function dragToward(page: Page, from: Box, to: [number, number], steps = 10) {
	const [x0, y0] = centre(from);
	await page.mouse.move(x0, y0);
	await page.mouse.down();
	const seen: Array<Awaited<ReturnType<typeof look>>> = [];
	for (let i = 1; i <= steps; i++) {
		await page.mouse.move(x0 + ((to[0] - x0) * i) / steps, y0 + ((to[1] - y0) * i) / steps);
		if (i > 1) seen.push(await look(page));
	}
	return seen;
}

describe("a dragged button is a toolbar button's size", () => {
	it("from the off-toolbar list: the lifted button is a toolbar button's size, its name hidden, at every step", async () => {
		const h = await open();
		try {
			const row = await boxOf(h.page, SPACE);
			const tray = await boxOf(h.page, INSERT);
			const copy = await boxOf(h.page, COPY);
			const seen = await dragToward(h.page, tray, [copy.x + 4, copy.y + copy.height / 2]);
			for (const s of seen) {
				expect(s.lifted).not.toBeNull();
				expect(Math.abs(s.lifted!.width - row.width), `width ${s.lifted!.width} vs ${row.width}`).toBeLessThanOrEqual(0.5);
				expect(Math.abs(s.lifted!.height - row.height), `height ${s.lifted!.height} vs ${row.height}`).toBeLessThanOrEqual(0.5);
				expect(s.nameShown).toBe(false);
			}
			await h.page.mouse.up();
		} finally {
			await h.close();
		}
	}, 120_000);

	it("over the toolbar row the slot it will land in is one toolbar button wide", async () => {
		const h = await open();
		try {
			const row = await boxOf(h.page, SPACE);
			const copy = await boxOf(h.page, COPY);
			await dragToward(h.page, await boxOf(h.page, INSERT), [copy.x + 4, copy.y + copy.height / 2]);
			await h.page.waitForTimeout(400);
			const s = await look(h.page);
			expect(s.landing).toHaveLength(1);
			expect(Math.abs(s.landing[0]! - row.width), `slot ${s.landing[0]} vs ${row.width}`).toBeLessThanOrEqual(0.5);
			await h.page.mouse.up();
		} finally {
			await h.close();
		}
	}, 120_000);
});

const openFull = (blocks: FoldOrderOptions["initialBlocks"] = "fresh"): Promise<FoldHarness> =>
	openFoldOrder(browser, { realStrip: true, modalWidth: 640, viewport: 1400, penSeen: true, initialBlocks: blocks });

const saved = (page: Page) => page.evaluate(() => window.__fold.savedBlocks());

const travel = (page: Page, from: [number, number], to: [number, number], px: number): Promise<void> =>
	page.mouse.move(to[0], to[1], { steps: Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / px)) });

const marked = (page: Page) =>
	page.evaluate(() =>
		Array.from(document.querySelectorAll<HTMLElement>(".handwriting-fold-order span, .handwriting-fold-order button"))
			.filter((el) => {
				const s = getComputedStyle(el);
				if (s.opacity === "0") return false;
				return (s.outlineStyle === "dashed" && parseFloat(s.outlineWidth) > 0 && el.getBoundingClientRect().width > 0) || parseFloat(getComputedStyle(el, "::after").width) > 0;
			})
			.map((el) => el.dataset.commandId ?? "(slot)")
	);

describe("the row shows a slot where the button will land", () => {
	it("the marked slot follows the pointer along the row, goes off it, the drop keeps the order shown, and the note's toolbar takes it", async () => {
		const h = await open();
		try {
			const page = h.page;
			const copy = await boxOf(page, COPY);
			await dragToward(page, await boxOf(page, INSERT), [copy.x + 4, copy.y + copy.height / 2]);
			await page.waitForTimeout(400);
			const atCopy = await look(page);
			expect(atCopy.shown.indexOf("(slot)")).toBe(atCopy.shown.indexOf("handwriting:copy-selected-ink") - 1);
			const space = await boxOf(page, SPACE);
			for (let i = 1; i <= 6; i++) await page.mouse.move(copy.x + 4 + ((space.x + 4 - copy.x - 4) * i) / 6, space.y + space.height / 2);
			await page.waitForTimeout(400);
			const atSpace = await look(page);
			expect(atSpace.shown[0]).toBe("(slot)");
			expect(atSpace.landing).toHaveLength(1);
			const card = await boxOf(page, ".handwriting-blocks-card");
			await page.mouse.move(card.x + card.width / 2, card.y + card.height + 60);
			await page.waitForTimeout(400);
			expect((await look(page)).landing).toHaveLength(0);
			await page.mouse.move(copy.x + 4, copy.y + copy.height / 2);
			await page.waitForTimeout(400);
			const shown = (await look(page)).shown.map((id) => (id === "(slot)" ? "handwriting:inline-tool-pan" : id));
			expect(shown).toContain("handwriting:inline-tool-pan");
			await page.mouse.up();
			await page.waitForTimeout(400);
			const after = await page.evaluate(() => ({
				saved: window.__fold.savedBlocks(),
				note: Array.from(
					document.querySelectorAll<HTMLElement>(".workspace-leaf .handwriting-mobile-tools-face > button"),
					(el) => el.dataset.tipLabel ?? el.getAttribute("aria-label") ?? ""
				),
				block: document.querySelector<HTMLElement>('.handwriting-blocks-zone.is-row [data-command-id="handwriting:inline-tool-pan"]')!.getBoundingClientRect().width,
			}));
			expect([...(after.saved?.middle ?? []), ...(after.saved?.end ?? [])]).toEqual(shown);
			const at = after.note.indexOf("Pan");
			expect(at).toBeGreaterThan(0);
			expect(after.note[at + 1]).toBe("Lasso: copy selection");
			expect(Math.abs(after.block - space.width)).toBeLessThanOrEqual(0.5);
		} finally {
			await h.close();
		}
	}, 120_000);

	it("the drop is the one drawn at the last move, though the row has moved under the pointer since", async () => {
		const h = await openFull();
		try {
			const page = h.page;
			const [start, pan] = [centre(await boxOf(page, COPY)), await boxOf(page, PAN)];
			await page.mouse.move(...start);
			await page.mouse.down();
			await travel(page, start, [pan.x + 6, start[1]], 6);
			await page.waitForTimeout(300);
			expect(await marked(page)).toEqual(["(slot)"]);
			await page.evaluate((row) => (document.querySelector<HTMLElement>(row)!.style.marginInlineStart = "90px"), ROW);
			await page.mouse.up();
			expect(await saved(page)).toEqual({ middle: [SPACE, "\"handwriting:paste-ink\"", "\"handwriting:delete-selected-ink\"", KEYBOARD, COPY, PAN].map(idOf), end: [UNDO, "\"editor:redo\""].map(idOf) });
		} finally {
			await h.close();
		}
	}, 120_000);

	it("over the fixed tools and off the box nothing is marked, the button's own place stays open for it, and a drop changes nothing", async () => {
		const h = await openFull();
		try {
			const page = h.page;
			const before = await saved(page);
			const lefts = () => page.evaluate((row) => Array.from(document.querySelectorAll<HTMLElement>(`${row} > button:not(.is-dragging)`), (b) => Math.round(b.getBoundingClientRect().left)), ROW);
			const stood = (await page.evaluate((row) => Array.from(document.querySelectorAll<HTMLElement>(`${row} > button`), (b) => [b.dataset.commandId!, Math.round(b.getBoundingClientRect().left)] as const), ROW))
				.filter(([id]) => id !== idOf(COPY)).map(([, left]) => left);
			for (const [x, y] of [centre(await boxOf(page, ".handwriting-blocks-zone.is-fixed > .handwriting-blocks-block")), [4, 880] as [number, number]]) {
				const [start, pan] = [centre(await boxOf(page, COPY)), centre(await boxOf(page, PAN))];
				await page.mouse.move(...start);
				await page.mouse.down();
				await travel(page, start, pan, 6);
				await page.waitForTimeout(300);
				expect(await marked(page), "over Pan").toEqual(["(slot)"]);
				await page.mouse.move(x, y);
				await page.waitForTimeout(400);
				expect(await marked(page)).toEqual([]);
				expect(await lefts(), "the others where they stood").toEqual(stood);
				await page.mouse.up();
				expect(await saved(page)).toEqual(before);
			}
		} finally {
			await h.close();
		}
	}, 120_000);

	it("dropped under More it lands on the slot shown there", async () => {
		const h = await openFull();
		try {
			const page = h.page;
			const [start, tray] = [centre(await boxOf(page, COPY)), await boxOf(page, TRAY)];
			await page.mouse.move(...start);
			await page.mouse.down();
			await page.mouse.move(tray.x + tray.width - 12, tray.y + tray.height / 2, { steps: 10 });
			await page.waitForTimeout(300);
			const slot = await boxOf(page, `${TRAY} > .is-landing`);
			await page.mouse.up();
			const there = await boxOf(page, `${TRAY} > ${COPY}`);
			expect([there.x - slot.x, there.y - slot.y, there.width - slot.width].every((d) => Math.abs(d) <= 0.5), JSON.stringify({ slot, there })).toBe(true);
		} finally {
			await h.close();
		}
	}, 120_000);

	async function openTablet(viewport: number, blocks: FoldOrderOptions["initialBlocks"] = "fresh"): Promise<FoldHarness> {
		const settings = Math.min(1100, viewport * 0.9);
		const h = await openFoldOrder(browser, {
			realStrip: true,
			penSeen: true,
			initialBlocks: blocks,
			modalWidth: Math.round(settings - Math.min(250, Math.max(200, settings / 4)) - 64),
			viewport,
			hostCss: [hostFixture("obsidian-1.13.7-mobile-button.css"), ".modal { padding:0; border:0; } .setting-item { padding:20px; } .is-mobile { --icon-size:20px; } .handwriting-blocks-decor, .handwriting-blocks-more-mark { width:20px; height:20px; }"],
		});
		await h.page.evaluate(() => document.body.classList.add("is-mobile", "is-tablet"));
		await h.setWidth(viewport + 1);
		await h.setWidth(viewport);
		return h;
	}

	async function openUpright(viewport: number, blocks: FoldOrderOptions["initialBlocks"] = "fresh"): Promise<FoldHarness> {
		const h = await openTablet(viewport, blocks);
		const [room, block] = await h.page.evaluate((row) => {
			const last = Array.from(document.querySelectorAll(`${row} > button`)).at(-1)!.getBoundingClientRect();
			return [document.querySelector(row)!.getBoundingClientRect().right - last.right, last.width] as const;
		}, ROW);
		expect(room, "no room to spare").toBeLessThan(block + 14);
		return h;
	}

	it.each([744, 768, 820])("in a full row, on a tablet %i px wide, from under More: the four tools never move, and none goes behind More before the drop", async (viewport) => {
		const h = await openUpright(viewport);
		try {
			const page = h.page;
			const behind = page.locator(".handwriting-blocks-zone.is-behind > button");
			const tools = () => page.evaluate(() => Array.from(document.querySelectorAll(".handwriting-blocks-zone.is-fixed > *"), (el) => Math.round(el.getBoundingClientRect().left * 2) / 2));
			const [before, stood] = [await behind.count(), await tools()];
			const [start, over] = [centre(await boxOf(page, PEN_ONLY)), centre(await boxOf(page, COPY))];
			await page.mouse.move(...start);
			await page.mouse.down();
			await travel(page, start, over, 6);
			await page.waitForTimeout(300);
			expect(await tools()).toEqual(stood);
			expect(await behind.count()).toBe(before);
			await page.mouse.up();
		} finally {
			await h.close();
		}
	}, 120_000);

	it.each([744, 768, 820])("in a full row, on a tablet %i px wide, from under More: the buttons stand still, a bar between two of them shows the place, and the drop lands there", async (viewport) => {
		const h = await openUpright(viewport, { middle: [SPACE, "\"handwriting:delete-selected-ink\"", COPY, "\"handwriting:paste-ink\"", UNDO, "\"editor:redo\""].map(idOf), end: [PAN, KEYBOARD].map(idOf) });
		try {
			const page = h.page;
			const lefts = () => page.evaluate((row) => Array.from(document.querySelectorAll(`${row} > *:not(.handwriting-blocks-gap)`), (b) => b.getBoundingClientRect().left), ROW);
			const stood = await lefts();
			const aim = `${ROW} > button:nth-of-type(2)`;
			const [start, over] = [centre(await boxOf(page, PEN_ONLY)), centre(await boxOf(page, aim))];
			await page.mouse.move(...start);
			await page.mouse.down();
			await travel(page, start, over, 6);
			await page.waitForTimeout(300);
			expect(await lefts()).toEqual(stood);
			expect(await marked(page)).toEqual(["(slot)"]);
			const place = await page.evaluate(() => {
				const slot = document.querySelector<HTMLElement>(".handwriting-blocks-zone.is-row > .is-landing")!;
				const beside = (step: "previousElementSibling" | "nextElementSibling"): HTMLElement => {
					let el = slot[step] as HTMLElement;
					while (!el.dataset.commandId) el = el[step] as HTMLElement;
					return el;
				};
				const [prev, next, r] = [beside("previousElementSibling"), beside("nextElementSibling"), slot.getBoundingClientRect()];
				const bar = getComputedStyle(slot, "::after");
				return {
					slot: r.width,
					bar: parseFloat(bar.width) || 0,
					tall: [parseFloat(bar.height), prev.getBoundingClientRect().height],
					at: r.left + parseFloat(bar.left) + parseFloat(bar.width) / 2,
					from: prev.getBoundingClientRect().right,
					to: next.getBoundingClientRect().left,
					prev: prev.dataset.commandId!,
					next: next.dataset.commandId!,
				};
			});
			const dump = JSON.stringify(place);
			expect([place.slot, place.bar], dump).toEqual([0, 4]);
			expect(Math.abs(place.tall[0]! - place.tall[1]!), dump).toBeLessThanOrEqual(0.5);
			expect(Math.abs(place.at - (place.from + place.to) / 2), dump).toBeLessThanOrEqual(0.5);
			await page.mouse.up();
			const now = await saved(page);
			const order = [...(now?.middle ?? []), ...(now?.end ?? [])];
			expect(order[order.indexOf(idOf(PEN_ONLY)) + 1], dump).toBe(place.next);
		} finally {
			await h.close();
		}
	}, 120_000);

	it("nothing of the drag stays after Escape or a drop", async () => {
		const h = await openFull();
		try {
			const page = h.page;
			const left = () =>
				page.evaluate(() => ({
					held: Array.from(document.querySelectorAll<HTMLElement>(".handwriting-blocks-zone")).filter((z) => z.style.width !== "" || z.style.flex !== "").length,
					slots: document.querySelectorAll(".handwriting-blocks-gap, .handwriting-blocks-hold").length,
					marks: document.querySelectorAll(".is-dragging, .is-drop-target, .is-landing").length,
				}));
			for (const ending of ["Escape", "drop"]) {
				const [start, first] = [centre(await boxOf(page, COPY)), await boxOf(page, `${ROW} > .handwriting-blocks-block`)];
				await page.mouse.move(...start);
				await page.mouse.down();
				await travel(page, start, [first.x + 6, start[1]], 6);
				await page.waitForTimeout(300);
				expect(await left(), ending).toMatchObject({ held: 1, slots: 1 });
				if (ending === "Escape") await page.keyboard.press("Escape");
				await page.mouse.up();
				expect(await left(), `after ${ending}`).toEqual({ held: 0, slots: 0, marks: 0 });
			}
			expect((await saved(page))?.middle[0]).toBe(idOf(COPY));
		} finally {
			await h.close();
		}
	}, 120_000);

	it("the slide is a short ease, and none when the user asks for reduced motion", async () => {
		for (const reduced of [false, true]) {
			const h = await open();
			try {
				if (reduced) await h.page.emulateMedia({ reducedMotion: "reduce" });
				const copy = await boxOf(h.page, COPY);
				await dragToward(h.page, await boxOf(h.page, INSERT), [copy.x + 4, copy.y + copy.height / 2]);
				const s = await look(h.page);
				expect(s.gapTransition, `reduced ${reduced}`).toMatch(reduced ? /^0s/ : /^0\.15s/);
				await h.page.mouse.up();
			} finally {
				await h.close();
			}
		}
	}, 120_000);
});
