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

const at = (id: string): string => `.handwriting-fold-order button[data-command-id="${id}"]`;
const SPACE = "handwriting:inline-tool-space";
const DELETE = "handwriting:delete-selected-ink";
const COPY = "handwriting:copy-selected-ink";
const PASTE = "handwriting:paste-ink";
const UNDO = "editor:undo";
const REDO = "editor:redo";
const PAN = "handwriting:inline-tool-pan";
const KEYBOARD = "handwriting:pen-ink-toggle";
const PEN_ONLY = "handwriting:pen-only-toggle";
const INSERT = "handwriting:insert-block";
const DEFAULT = [SPACE, COPY, PASTE, DELETE, KEYBOARD, PAN, UNDO, REDO];

const TABLET = [hostFixture("obsidian-1.13.7-mobile-button.css"), ".modal { padding:0; border:0; } .setting-item { padding:20px; } .is-mobile { --icon-size:20px; } .handwriting-blocks-decor, .handwriting-blocks-more-mark { width:20px; height:20px; }"];

type Screen = "computer" | "tablet" | "phone";
async function open(screen: Screen, more: Partial<FoldOrderOptions> = {}, viewport = { computer: 1400, tablet: 1194, phone: 390 }[screen]): Promise<FoldHarness> {
	const h = await openFoldOrder(browser, {
		realStrip: true, penSeen: true, initialBlocks: "fresh", modalWidth: { computer: 640, tablet: 761, phone: 380 }[screen], viewport,
		...(screen === "tablet" ? { hostCss: TABLET } : {}),
		...more,
	});
	if (screen !== "computer") {
		await h.page.evaluate((cls) => document.body.classList.add("is-mobile", cls), screen === "tablet" ? "is-tablet" : "is-phone");
		await h.setWidth(viewport + 1);
		await h.setWidth(viewport);
	}
	return h;
}

const look = (page: Page) =>
	page.evaluate(() => {
		const shown = (el: Element): boolean => el.getBoundingClientRect().width > 0;
		const bar = document.querySelector<HTMLElement>(".handwriting-blocks-bar")!;
		const row = Array.from(bar.querySelectorAll<HTMLElement>("button.handwriting-blocks-block, .handwriting-blocks-line, .is-landing"))
			.filter((el) => shown(el) && !el.classList.contains("is-dragging"))
			.map((el) => (el.classList.contains("handwriting-blocks-line") ? "|" : el.classList.contains("is-landing") ? "(slot)" : el.dataset.commandId!));
		const ids = (zone: string): string[] => Array.from(document.querySelectorAll<HTMLElement>(`.handwriting-blocks-zone.is-${zone} > button`), (el) => el.dataset.commandId!);
		const accent = getComputedStyle(document.querySelector<HTMLElement>(".handwriting-fold-order")!).getPropertyValue("--interactive-accent").trim();
		const probe = document.body.appendChild(document.createElement("i"));
		probe.style.color = accent;
		const colour = getComputedStyle(probe).color;
		probe.remove();
		const glows = (sel: string): boolean => {
			const s = getComputedStyle(document.querySelector(sel)!);
			return s.boxShadow.includes(colour) && s.borderTopColor === colour;
		};
		return {
			row,
			tools: bar.querySelectorAll(".handwriting-blocks-block.is-fixed").length,
			behind: ids("behind"), tray: ids("tray"),
			places: Array.from(document.querySelectorAll<HTMLElement>(".handwriting-fold-order span, .handwriting-fold-order button"))
				.filter((el) => {
					const o = getComputedStyle(el);
					if (o.opacity === "0") return false;
					return (o.outlineStyle === "dashed" && parseFloat(o.outlineWidth) > 0 && shown(el)) || parseFloat(getComputedStyle(el, "::after").width) > 0;
				}).length,
			glow: [glows(".handwriting-blocks-bar"), glows(".handwriting-blocks-zone.is-tray")],
			saved: window.__fold.savedBlocks(),
		};
	});

const note = (page: Page) =>
	page.evaluate(() =>
		Array.from(document.querySelectorAll<HTMLElement>(".workspace-split.mod-root .handwriting-mobile-tools-face > *"))
			.filter((el) => el.getBoundingClientRect().width > 0)
			.map((el) => (el.classList.contains("handwriting-mobile-tools-divider") ? "|" : (el.dataset.tipLabel ?? el.getAttribute("aria-label") ?? "")))
	);
const boxNames = (page: Page) =>
	page.evaluate(() =>
		Array.from(document.querySelectorAll<HTMLElement>(".handwriting-blocks-bar button.handwriting-blocks-block, .handwriting-blocks-bar .handwriting-blocks-line"))
			.filter((el) => el.getBoundingClientRect().width > 0)
			.map((el) => (el.classList.contains("handwriting-blocks-line") ? "|" : (el.getAttribute("aria-label") ?? "")))
	);

const key = async (page: Page, id: string, name: string): Promise<void> => {
	await page.locator(at(id)).focus();
	await page.keyboard.press(name);
	await page.waitForTimeout(250);
};
const lineAt = (ids: readonly string[]): string[] => (ids.length > 2 ? ["|", ...ids.slice(0, -2), "|", ...ids.slice(-2)] : ids.length > 0 ? ["|", ...ids] : []);

async function hold(page: Page, id: string, x: number, y: number): Promise<void> {
	const b = (await page.locator(at(id)).boundingBox())!;
	await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
	await page.mouse.down();
	await page.mouse.move(x, y, { steps: 20 });
	await page.waitForTimeout(250);
}

describe("one plain row", () => {
	it("a button from under More goes in at any place, the last ones too, and no other leaves the row for it", async () => {
		for (let place = 0; place <= DEFAULT.length; place++) {
			const h = await open("computer");
			try {
				const page = h.page;
				const near = (await page.locator(at(DEFAULT[Math.min(place, DEFAULT.length - 1)]!)).boundingBox())!;
				await hold(page, PEN_ONLY, place < DEFAULT.length ? near.x + 6 : near.x + near.width + 20, near.y + near.height / 2);
				const want = [...DEFAULT.slice(0, place), PEN_ONLY, ...DEFAULT.slice(place)];
				const drawn = await look(page);
				expect(drawn.row, `held at ${place}`).toEqual(lineAt(want).map((id) => (id === PEN_ONLY ? "(slot)" : id)));
				await page.mouse.up();
				await page.waitForTimeout(250);
				const after = await look(page);
				expect(after.row, `dropped at ${place}`).toEqual(lineAt(want));
				expect(after.saved, `saved at ${place}`).toEqual({ middle: want.slice(0, -2), end: want.slice(-2) });
				expect([after.behind, after.tray]).toEqual([[], []]);
			} finally {
				await h.close();
			}
		}
	}, 240_000);

	it("a button of the row goes to where any other stood at the press, slow and fast, the line moving along", async () => {
		for (const [from, aim, half, px] of [[SPACE, REDO, 0.75, 3], [SPACE, REDO, 0.75, 14], [REDO, SPACE, 0.25, 3], [REDO, SPACE, 0.25, 14], [COPY, UNDO, 0.25, 3], [COPY, UNDO, 0.75, 3], [UNDO, PAN, 0.25, 3], [UNDO, REDO, 0.75, 3]] as const) {
			const h = await open("computer");
			try {
				const page = h.page;
				const [a, b] = [(await page.locator(at(from)).boundingBox())!, (await page.locator(at(aim)).boundingBox())!];
				const [x0, x1, y] = [a.x + a.width / 2, b.x + b.width * half, a.y + a.height / 2];
				await page.mouse.move(x0, y);
				await page.mouse.down();
				await page.mouse.move(x1, y, { steps: Math.ceil(Math.abs(x1 - x0) / px) });
				await page.mouse.up();
				await page.waitForTimeout(250);
				const want = DEFAULT.filter((id) => id !== from);
				want.splice(want.indexOf(aim) + (half > 0.5 ? 1 : 0), 0, from);
				expect((await look(page)).row, `${from} onto ${half} of ${aim}, ${px}px a move`).toEqual(lineAt(want));
			} finally {
				await h.close();
			}
		}
	}, 240_000);

	it("every button goes in, no number is a limit, and all of them can come out: the four tools stand alone, with no line", async () => {
		const h = await open("computer", { realSettings: true });
		try {
			const page = h.page;
			for (const id of [PEN_ONLY, INSERT]) await key(page, id, "ArrowUp");
			let now = await look(page);
			expect(now.row.filter((x) => x !== "|")).toHaveLength(10);
			expect([now.behind, now.tray]).toEqual([[], []]);
			while (now.row.length > 0) {
				const last = now.row.at(-1)!;
				await key(page, last, "ArrowDown");
				const next = await look(page);
				expect(next.row, `${last} off`).toEqual(lineAt(now.row.filter((x) => x !== "|" && x !== last)));
				expect((await note(page)).filter((x) => x === "|"), `the note, ${last} off`).toHaveLength(next.row.filter((x) => x === "|").length);
				now = next;
			}
			expect([now.tools, now.tray.length]).toEqual([4, 10]);
			const tools = (await page.locator(".handwriting-blocks-zone.is-fixed").boundingBox())!;
			await hold(page, COPY, tools.x + tools.width + 40, tools.y + tools.height / 2);
			expect((await look(page)).row).toEqual(["|", "(slot)"]);
			await page.mouse.up();
			await page.waitForTimeout(250);
			expect((await look(page)).row).toEqual(["|", COPY]);
		} finally {
			await h.close();
		}
	}, 240_000);

	it("the box and the note show the same buttons and lines, and an order saved before, with one after the line, is shown as it is and not written again", async () => {
		const old = { middle: [SPACE, DELETE, COPY, PASTE, UNDO, REDO], end: [PAN] };
		const h = await open("computer", { initialBlocks: old });
		try {
			const page = h.page;
			expect((await look(page)).row).toEqual(["|", ...old.middle, "|", PAN]);
			const same = async (when: string): Promise<void> => {
				const names = await boxNames(page);
				expect((await note(page)).filter((n) => names.includes(n)), when).toEqual(names);
			};
			await same("as saved");
			const b = (await page.locator(at(COPY)).boundingBox())!;
			await hold(page, COPY, b.x + b.width / 2 + 8, b.y + b.height / 2);
			await page.mouse.up();
			await page.waitForTimeout(250);
			expect((await look(page)).saved).toEqual(old);
			expect((await look(page)).row).toEqual(["|", ...old.middle, "|", PAN]);
			await key(page, SPACE, "ArrowRight");
			expect((await look(page)).saved).toEqual({ middle: [DELETE, SPACE, COPY, PASTE, UNDO], end: [REDO, PAN] });
			await same("after a move");
		} finally {
			await h.close();
		}
	}, 120_000);
});

describe("what is drawn", () => {
	it.each(["computer", "tablet", "phone"] as const)("on a %s: no empty place and no glow at rest; while dragging the row and the tray glow and one slot shows where it lands", async (screen) => {
		const h = await open(screen);
		try {
			const page = h.page;
			const rest = await look(page);
			expect([rest.places, rest.glow]).toEqual([0, [false, false]]);
			const firstId = (await page.locator(".handwriting-blocks-zone.is-row > button").first().getAttribute("data-command-id"))!;
			const first = (await page.locator(at(firstId)).boundingBox())!;
			const from = (await page.locator(at(PEN_ONLY)).boundingBox())!;
			await hold(page, PEN_ONLY, first.x + 6, first.y + first.height / 2);
			for (const [where, x, y, places] of [
				["in the row", first.x + 6, first.y + first.height / 2, 1],
				["under More", from.x + 30, from.y + 14, 1],
				["outside", 4, 880, 0],
				["in the row again", first.x + 6, first.y + first.height / 2, 1],
			] as const) {
				await page.mouse.move(x, y, { steps: 8 });
				await page.waitForTimeout(250);
				const now = await look(page);
				expect([now.places, now.glow], where).toEqual([places, [true, true]]);
			}
			await page.mouse.up();
			await page.waitForTimeout(250);
			const after = await look(page);
			expect([after.places, after.glow]).toEqual([0, [false, false]]);
			const row = [...(after.saved?.middle ?? []), ...(after.saved?.end ?? [])];
			expect(row[row.indexOf(PEN_ONLY) + 1]).toBe(firstId);
			expect(row).toHaveLength(DEFAULT.length + 1);
			await key(page, KEYBOARD, "ArrowDown");
			expect((await look(page)).places, "one taken off").toBe(0);
		} finally {
			await h.close();
		}
	}, 120_000);
});

describe("a button keeps its square", () => {
	const watch = (page: Page) =>
		page.evaluate(() => {
			const seen = { frames: 0, off: new Set<string>() };
			(window as unknown as { __square: typeof seen }).__square = seen;
			const read = (): void => {
				for (const el of Array.from(document.querySelectorAll<HTMLElement>(".handwriting-fold-order .handwriting-blocks-block"))) {
					const r = el.getBoundingClientRect();
					if (Math.abs(r.width - r.height) > 0.1 || r.width < 31.9) seen.off.add(`${el.dataset.commandId ?? el.getAttribute("aria-label")} ${r.width.toFixed(1)} x ${r.height.toFixed(1)}`);
				}
				seen.frames++;
				requestAnimationFrame(read);
			};
			read();
		});

	for (const [name, screen, modalWidth, viewport] of [
		["a phone", "phone", 380, 390],
		["a small phone", "phone", 310, 320],
		["a tablet held upright, 744 px", "tablet", 406, 744],
		["a tablet held upright, 820 px", "tablet", 474, 820],
		["a tablet, 1024 px", "tablet", 627, 1024],
		["a computer, a narrow settings column", "computer", 430, 1400],
		["a computer", "computer", 640, 1400],
	] as const) {
		it(`on ${name}, at rest and in every frame of a drag, from under More, from the row and from behind More`, async () => {
			const h = await open(screen, { modalWidth }, viewport);
			try {
				const page = h.page;
				await watch(page);
				const zone = (z: string) => page.locator(`.handwriting-blocks-zone.is-${z} > button`);
				for (const from of ["tray", "row", "behind"]) {
					if ((await zone(from).count()) === 0) continue;
					const id = (await zone(from).last().getAttribute("data-command-id"))!;
					const [first, last] = [(await zone("row").first().boundingBox())!, (await page.locator(".handwriting-blocks-bar").boundingBox())!];
					await hold(page, id, first.x + 4, first.y + first.height / 2);
					await page.mouse.move(last.x + last.width - 30, first.y + first.height / 2, { steps: 25 });
					await page.mouse.move(first.x + 4, first.y + first.height / 2, { steps: 25 });
					await page.waitForTimeout(200);
					expect((await look(page)).places, `${from}: the place is seen`).toBe(1);
					await page.keyboard.press("Escape");
					await page.mouse.up();
				}
				const seen = await page.evaluate(() => {
					const s = (window as unknown as { __square: { frames: number; off: Set<string> } }).__square;
					return { frames: s.frames, off: [...s.off] };
				});
				expect(seen.off).toEqual([]);
				expect(seen.frames).toBeGreaterThan(20);
			} finally {
				await h.close();
			}
		}, 120_000);
	}
});

describe("right to left", () => {
	it("a drop lands on the side of the pointer, and the left arrow moves a button to the left", async () => {
		for (const [half, want] of [[0.75, [PASTE, SPACE, COPY]], [0.25, [SPACE, PASTE, COPY]]] as const) {
			const h = await open("computer");
			try {
				const page = h.page;
				await page.evaluate(() => (document.documentElement.dir = "rtl"));
				await h.setWidth(1401);
				await h.setWidth(1400);
				const first = (await page.locator(at(SPACE)).boundingBox())!;
				expect(first.x).toBeGreaterThan((await page.locator(at(DELETE)).boundingBox())!.x);
				await hold(page, PASTE, first.x + first.width * half, first.y + first.height / 2);
				expect((await look(page)).places).toBe(1);
				await page.mouse.up();
				await page.waitForTimeout(250);
				expect((await look(page)).saved?.middle.slice(0, 3), `half ${half}`).toEqual(want);
				const was = (await page.locator(at(SPACE)).boundingBox())!.x;
				await key(page, SPACE, "ArrowLeft");
				expect((await page.locator(at(SPACE)).boundingBox())!.x).toBeLessThan(was);
			} finally {
				await h.close();
			}
		}
	}, 120_000);
});
