import { afterAll, beforeAll, expect, it } from "vitest";
import { launch, openFoldOrder, type Browser, type FoldHarness } from "./harness";

let browser: Browser;
const qaDirectory = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.TOOLBAR_QA_DIR;
beforeAll(async () => { browser = await launch(); });
afterAll(async () => { await browser?.close(); });

const settingsHostCss = `.setting-item { display:flex; align-items:center; justify-content:space-between; padding:18px; }
.setting-item-info { flex:1 1 auto; } .setting-item-control { display:flex; flex:1 1 auto; justify-content:flex-end; }
* { box-sizing:border-box; }`;

const phoneSettingsCss = `.is-phone .modal { width:100vw !important; max-width:none !important; padding:0 16px; }
.is-phone .modal .setting-item { gap:16px; padding:18px 20px; }
.is-phone .modal .setting-item:not(:is(.mod-toggle,.mod-navigable,.mod-action,.setting-item-heading)) { flex-direction:column; align-items:flex-start; }
.is-phone .modal .setting-item:not(:is(.mod-toggle,.mod-navigable,.mod-action,.setting-item-heading)) .setting-item-control { width:100%; }`;

const appIconCss = `.handwriting-blocks-decor { width:16px; height:16px; }
.is-mobile .handwriting-blocks-decor { width:20px; height:20px; }`;

async function snapshot(h: FoldHarness) {
	return h.page.evaluate(() => {
		const blocks = Array.from(document.querySelectorAll<HTMLElement>(
			".handwriting-blocks-bar button.handwriting-blocks-block, .handwriting-blocks-zone.is-behind button.handwriting-blocks-block"
		));
		const arranged = window.__fold.savedBlocks();
		if (arranged) {
			const order = [...arranged.middle, ...arranged.end];
			blocks.sort((a, b) => order.indexOf(a.dataset.commandId!) - order.indexOf(b.dataset.commandId!));
		}
		const tray = Array.from(document.querySelectorAll(".handwriting-blocks-zone.is-tray .handwriting-blocks-name"),
			(el) => el.textContent!);
		const names = blocks.map((b) => b.querySelector(".handwriting-blocks-name")!.textContent!);
		const ids = blocks.map((b) => b.dataset.commandId!);
		const saved = window.__fold.savedOrder();
		const priority = [...saved].reverse().flatMap((id) => ids.includes(id) ? [names[ids.indexOf(id)]!] : []);
		const name = (el: Element) => el.getAttribute("data-tip-label") ?? el.getAttribute("aria-label") ?? el.className;
		const strips = [".workspace-leaf", ".handwriting-blocks-measure"].map((selector) => {
			const face = document.querySelector(`${selector} .handwriting-mobile-tools-face`)!;
			return {
				first: Array.from(face.querySelectorAll(":scope > button"), name),
				more: Array.from(face.querySelectorAll(".handwriting-mobile-tools-more > button"), name),
				fixed: Array.from(face.children).filter((el) =>
					!names.includes(name(el)) && !el.classList.contains("handwriting-mobile-tools-more")
				).map(name),
			};
		});
		return { names, tray, ids, priority, saved, blocks: window.__fold.savedBlocks(), strips };
	});
}

type Snapshot = Awaited<ReturnType<typeof snapshot>>;

function checkStrips(s: Snapshot, wide: boolean) {
	expect(s.strips).toHaveLength(2);
	for (const [i, strip] of s.strips.entries()) {
		const which = (i === 0 ? "editor" : "measuring strip") + (wide ? " wide" : " narrow");
		if (wide) expect.soft(strip.more, which).toHaveLength(0);
		else expect.soft(strip.more.length, which).toBeGreaterThan(0);
		expect.soft(strip.more, which).toEqual(s.priority.filter((n) => strip.more.includes(n)));
		expect.soft(strip.first.filter((n) => s.names.includes(n)), which).toEqual(s.names.filter((n) => !strip.more.includes(n)));
	}
}

async function dragRedo(h: FoldHarness, pointerType: string, ending: "drop" | "tap" | "pointercancel" | "Escape") {
	const gesture = await h.page.evaluate(({ pointerType, ending }) => {
		const root = document.querySelector(".handwriting-fold-order")!;
		const button = root.querySelector<HTMLElement>('[data-command-id="editor:redo"]')!;
		const zone = root.querySelector(".handwriting-blocks-zone.is-row")!;
		const start = button.getBoundingClientRect();
		const target = zone.querySelector("button")!.getBoundingClientRect();
		const origin = { clientX: start.left + start.width / 2, clientY: start.top + start.height / 2 };
		const dest = { clientX: target.left + target.width / 4, clientY: target.top + target.height / 2 };
		const pointer = (type: string, point: typeof origin) =>
			new PointerEvent(type, { pointerId: 90, pointerType, button: 0, bubbles: true, cancelable: true, ...point });
		const down = pointer("pointerdown", origin);
		button.dispatchEvent(down);
		const pressed = down.defaultPrevented && document.activeElement === button;
		if (ending !== "tap") document.dispatchEvent(pointer("pointermove", dest));
		const lifted = button.classList.contains("is-dragging") && root.classList.contains("is-dragging");
		const over = zone.classList.contains("is-drop-target");
		let consumed = false;
		if (ending === "Escape") {
			const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
			button.dispatchEvent(escape);
			consumed = escape.defaultPrevented;
		} else if (ending === "pointercancel") {
			document.dispatchEvent(pointer("pointercancel", dest));
		}
		document.dispatchEvent(pointer("pointerup", ending === "tap" ? origin : dest));
		const clear = !root.matches(".is-dragging") && !root.querySelector(".is-dragging, .is-drop-target, .is-landing, .handwriting-blocks-gap, .handwriting-blocks-hold") &&
			!button.style.transform && !button.style.left && !button.style.top &&
			Array.from(root.querySelectorAll<HTMLElement>(".handwriting-blocks-zone")).every((z) => !z.style.width && !z.style.flex);
		return { pressed, lifted, over, consumed, clear };
	}, { pointerType, ending });
	expect(gesture, `${pointerType} ${ending}`).toEqual({
		pressed: true, lifted: ending !== "tap", over: ending !== "tap", consumed: ending === "Escape", clear: true,
	});
}

it("dragging a button in mounted settings updates both strips", async () => {
	const h = await openFoldOrder(browser, {
		realSettings: true, realStrip: true, modalWidth: 1000, modalFluid: true, viewport: 1400, hostCss: [settingsHostCss, phoneSettingsCss, appIconCss],
	});
	try {
		const before = await snapshot(h);
		expect([...before.names, ...before.tray]).not.toContain("Recognize math");
		expect([...before.names, ...before.tray]).not.toContain("Recognize text");
		expect(await h.page.locator(".modal").getAttribute("data-separate-recognition-toggle")).toBe("false");
		await dragRedo(h, "mouse", "drop");
		const after = await snapshot(h);
		expect(after.names[0]).toBe("Redo");
		expect(after.blocks?.middle[0]).toBe("editor:redo");
		expect(after.saved).toEqual(before.saved);
		for (const width of [1400, 350, 390]) {
			await h.page.evaluate((phone) => { document.body.classList.toggle("is-mobile", phone); document.body.classList.toggle("is-phone", phone); }, width === 390);
			await h.setWidth(width);
			const current = await snapshot(h);
			expect(current.names).toEqual(after.names);
			expect(current.saved).toEqual(after.saved);
			expect(current.blocks).toEqual(after.blocks);
			checkStrips(current, width === 1400);
			const boxes = await h.rowWidths();
			const layout = await h.page.locator(".handwriting-fold-order-row").evaluate((row) => {
				const style = getComputedStyle(row);
				return { display: style.display, wrap: style.flexWrap, right: row.closest(".modal")!.getBoundingClientRect().right };
			});
			expect(layout.display).toBe("flex");
			expect(layout.wrap).toBe("wrap");
			expect.soft(Math.abs(boxes.card.left - boxes.rowIn.left), `box left ${boxes.card.left}, row ${boxes.rowIn.left}`).toBeLessThanOrEqual(1);
			expect.soft(Math.abs(boxes.card.right - boxes.rowIn.right), `box right ${boxes.card.right}, row ${boxes.rowIn.right}`).toBeLessThanOrEqual(1);
			expect(boxes.card.right).toBeLessThanOrEqual(layout.right);
			for (const button of boxes.buttons) expect(button.right).toBeLessThanOrEqual(boxes.card.right);
			expect.soft(boxes.bar.height, `bar height at ${width}px`).toBeLessThan(60);
			expect.soft(new Set(boxes.buttons.map((b) => Math.round(b.top))).size, `rows at ${width}px`).toBe(1);
			expect(boxes.tray.top).toBeGreaterThan(boxes.bar.bottom);
			if (width === 390) {
				const p = await h.probe();
				expect.soft(p.arrows.length).toBeGreaterThan(0);
				expect.soft([...p.arrows].sort()).toEqual([...p.previewSecondRow].sort());
			}
			expect(boxes.bar.right).toBeLessThanOrEqual(layout.right);
			if (qaDirectory) await h.page.locator(".modal").screenshot({ path: `${qaDirectory}/toolbar-${width}.png` });
		}
	} finally { await h.close(); }
});

it.each([390, 360, 320])("on a %ipx phone every block is whole, inside the card and over no other, in one row", async (width) => {
	const h = await openFoldOrder(browser, {
		realSettings: true, realStrip: true, modalWidth: 1000, modalFluid: true, viewport: width, penSeen: true,
		hostCss: [settingsHostCss, phoneSettingsCss, appIconCss],
	});
	try {
		await h.page.evaluate(() => document.body.classList.add("is-mobile", "is-phone"));
		await h.setWidth(width);
		const boxes = await h.rowWidths();
		const blocks = [...boxes.buttons, ...boxes.behindButtons];
		expect(blocks, "the default set on a pen device: the fixed four, six, two").toHaveLength(12);
		const least = width === 320 ? 30 : 32;
		expect(blocks.filter((b) => b.width < least - 0.1 || Math.abs(b.width - b.height) > 0.1), `blocks under ${least}px or not square`).toEqual([]);
		expect(blocks.filter((b) => b.left < boxes.cardIn.left - 0.5 || b.right > boxes.cardIn.right + 0.5), "blocks past the card").toEqual([]);
		const over = blocks.flatMap((a, i) => blocks.slice(i + 1).filter((b) =>
			Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5));
		expect(over, "blocks over another").toEqual([]);
		expect(new Set(boxes.buttons.map((b) => Math.round(b.top))).size, `rows at ${width}px`).toBe(1);
		expect(boxes.tray.top).toBeGreaterThan(boxes.bar.bottom);
	} finally { await h.close(); }
});

it.each(["mouse", "touch", "pen"])("%s taps and cancelled button drags preserve saved order", async (pointerType) => {
	const h = await openFoldOrder(browser, { realSettings: true, realStrip: true, modalWidth: 700, viewport: 1400 });
	try {
		const before = await snapshot(h);
		for (const ending of ["tap", "pointercancel", "Escape"] as const) {
			await dragRedo(h, pointerType, ending);
			expect(await snapshot(h)).toEqual(before);
		}
	} finally { await h.close(); }
});

it.each(["top-right", "middle-center", "bottom-right"] as const)("frames readable %s preview controls without changing detected fold width", async (corner) => {
	const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 700, modalFluid: true, viewport: 985, corner });
	try {
		for (const width of [985, 360]) {
			await h.setWidth(width);
			const { buttons, bar } = await h.rowWidths();
			expect((await h.probe()).paneClientWidth).toBe(width);
			const strip = h.page.locator(".handwriting-blocks-measure .handwriting-mobile-tools");
			expect(await strip.evaluate((el) => Array.from(el.classList))).toContain(`handwriting-corner-${corner}`);
			expect(buttons.length).toBeGreaterThan(5);
			for (const button of buttons) {
				expect(button.width).toBeGreaterThanOrEqual(width === 985 ? 24 : 18);
				expect(button.left).toBeGreaterThanOrEqual(bar.left - 1);
				expect(button.right, JSON.stringify({ button, bar })).toBeLessThanOrEqual(bar.right + 1);
				expect(button.top).toBeGreaterThanOrEqual(bar.top - 1);
				expect(button.bottom).toBeLessThanOrEqual(bar.bottom + 1);
			}
		}
	} finally { await h.close(); }
});

it("keyboard order reaches both strips and survives More and reload", async () => {
	let h = await openFoldOrder(browser, { realStrip: true, modalWidth: 700, viewport: 1400, fingerAvailable: true });
	try {
		const original = await snapshot(h);
		await h.page.locator('.is-row > [data-command-id="editor:redo"]').press("ArrowLeft");
		const changed = await snapshot(h);
		expect(changed.names).not.toEqual(original.names);
		expect(changed.names.slice(-2)).toEqual(["Redo", "Undo"]);
		expect(changed.blocks?.end).toEqual(["editor:redo", "editor:undo"]);
		expect(changed.saved).toEqual(original.saved);
		checkStrips(changed, true);
		for (const [i, strip] of changed.strips.entries()) {
			expect(strip.fixed).toEqual(original.strips[i]!.fixed);
		}
		await h.setWidth(350);
		const narrow = await snapshot(h);
		expect(narrow.names).toEqual(changed.names);
		expect(narrow.saved).toEqual(changed.saved);
		expect(narrow.blocks).toEqual(changed.blocks);
		checkStrips(narrow, false);
		await h.setWidth(1400);
		const restored = await snapshot(h);
		expect(restored.strips).toEqual(changed.strips);
		const moves = await h.page.evaluate(async () => {
			let moves = 0;
			const observer = new MutationObserver((records) => {
				moves += records.filter((r) => r.type === "childList").length;
			});
			for (const strip of document.querySelectorAll(".handwriting-mobile-tools")) {
				observer.observe(strip, { childList: true, subtree: true });
			}
			for (let n = 0; n < 5; n++) window.dispatchEvent(new Event("resize"));
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			observer.disconnect();
			return moves;
		});
		expect(moves).toBe(0);
		await h.close();
		h = await openFoldOrder(browser, {
			realStrip: true, modalWidth: 700, viewport: 1400, initialOrder: changed.saved,
			initialBlocks: changed.blocks, fingerAvailable: false,
		});
		const reloaded = await snapshot(h);
		expect(reloaded.saved).toEqual(changed.saved);
		expect(reloaded.blocks).toEqual(changed.blocks);
		expect(reloaded.names).toHaveLength(changed.names.length - 1);
		expect(reloaded.names).toEqual(changed.names.filter((name) => name !== "Keyboard mode (pen input off)"));
		checkStrips(reloaded, true);
	} finally { await h.close(); }
});

it("pointer dragging changes the wide preview and toolbar immediately", async () => {
	const h = await openFoldOrder(browser, { realStrip: true, modalWidth: 700, viewport: 1400 });
	try {
		const before = await snapshot(h);
		await dragRedo(h, "mouse", "drop");
		const after = await snapshot(h);
		expect(after.names[0]).toBe(before.names.at(-1));
		expect(after.blocks?.middle[0]).toBe("editor:redo");
		expect(after.saved).toEqual(before.saved);
		checkStrips(after, true);
		const p = await h.probe();
		expect(p.caption).toBe("Customize the toolbar by dragging buttons on or off.");
		expect(p.arrows).toEqual([]);
	} finally { await h.close(); }
});
