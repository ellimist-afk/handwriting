import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import { BEHIND_PAGE } from "./noteImageBehindRig";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";
import { OURS, TABLE_CELL_AND_MENU, type Over } from "./tableCellAndMenu";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const PIC = "a1a1a1a1-0000-4000-8000-00000000000a", COLUMN = 700;
const TEXT = Array.from({ length: 90 }, (_, i) => `Line ${i + 1} of the note, some plain words to press on.`).join("\n");

const PAGE_MORE = TABLE_CELL_AND_MENU + String.raw`
import { RangeSetBuilder, StateField } from "@codemirror/state";
import { Decoration, WidgetType, keymap } from "@codemirror/view";
import { undoDepth, defaultKeymap, historyKeymap } from "@codemirror/commands";
import { setMouseInk } from "../../src/inline/MouseInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { renameOpenNote } from "../../src/inline/InkOverlayReload";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
import { noteCameras } from "../../src/inline/NoteCamera";
markPenHardwareSeen();
const heard = [], keys = keymap.of([...defaultKeymap, ...historyKeymap]);
let other = null;
function titleOf(name) {
	const el = document.createElement("div");
	el.className = "inline-title"; el.contentEditable = "true"; el.textContent = name; el.style.cssText = "height:40px;outline:none";
	el.addEventListener("blur", () => setTimeout(() => {
		const from = noteFile.path, to = el.textContent + ".md";
		if (from === to) return;
		Object.assign(noteFile, { path: to, name: to, basename: el.textContent });
		ids.set(to, ids.get(from));
		inlineInk.handleRename(from, to); surfaceExtents.handleRename(from, to); noteCameras.handleRename(from, to); renameOpenNote(from, to);
		rig.path = to;
	}, 20));
	return el;
}
class Callout extends WidgetType {
	toDOM() {
		const el = document.createElement("div");
		el.className = "test-callout";
		el.style.cssText = "height:160px;background:#335";
		for (const type of ["mousedown", "click", "contextmenu"]) el.addEventListener(type, (e) => heard.push(type + " " + e.button));
		return el;
	}
}
const callout = StateField.define({
	create: (state) => { const b = new RangeSetBuilder(), at = state.doc.line(12).from; b.add(at, at, Decoration.widget({ widget: new Callout(), block: true, side: -1 })); return b.finish(); },
	update: (v, tr) => v.map(tr.changes), provide: (f) => EditorView.decorations.from(f),
});
Object.assign(window.B, {
	async mountColumn(text, title) {
		setPenInk(true); setScrollExpansionEnabled(false); setInlineTool("pen"); setMouseInk(false); setInlineLassoMode(false); setAutoAttach(false);
		const path = noteFile.path, pageId = "5c1d2a47-0b6e-4f39-9a83-2e7f6c1b9d04", editor = {};
		ids.set(path, pageId);
		const saved = emptyPage(pageId); saved.surface = "inline"; sidecars.set(pageId, serializePage(saved));
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-live-preview is-readable-line-width";
		pane.style.cssText = "position:absolute;left:20px;top:40px;width:900px;height:640px;overflow:hidden;background:#fff;color:#000";
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: text, extensions: [history(), keys, EditorView.lineWrapping, callout,
			editorInfoField.init(() => ({ app, file: noteFile, editor })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: "640px" }, ".cm-scroller": { overflowY: "auto" } })] }) });
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		if (title) sizer.insertBefore(titleOf(title), container);
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw new Error("no overlay for " + path);
		for (let i = 0; i < 90 && !(inlineInk.isLoaded(path) && overlay.lineAnchors?.sig); i++) await frame();
		await settle(6);
		rig = { pane, view, overlay, path, pageId, editor };
		view.focus();
	},
	async other(text) {
		const host = document.body.appendChild(document.createElement("div"));
		host.style.cssText = "position:absolute;left:940px;top:40px;width:240px;height:200px;background:#fff;color:#000";
		other = new EditorView({ parent: host, state: EditorState.create({ doc: text, selection: { anchor: text.length }, extensions: [history(), keys] }) });
		other.focus();
		await settle(4);
	},
	keys() {
		const a = document.activeElement, title = document.querySelector(".inline-title");
		return { at: a === rig.view.contentDOM ? "the picture's note" : other && a === other.contentDOM ? "the other note" : a === title ? "the title" : a.tagName,
			other: other ? other.state.doc.toString() : null, title: title ? title.textContent : null, name: noteFile.path };
	},
	tableUnder() { tableCell(document.querySelector(".test-callout")); },
	openMenu() { openMenu(); },
	over() { return { ...over }; },
	offerSnap(x, y) {
		const o = rig.overlay, r = o.container.getBoundingClientRect();
		o.snapChip.offer({ parent: o.container, guardRoot: rig.view.dom, scroller: rig.view.scrollDOM, keyRoot: document, pane: o.visibleBandArea(o.container), clock: window },
			x - r.left, y - r.top, () => heard.push("snapped"));
		return rectOf(document.querySelector(".handwriting-snap-chip").getBoundingClientRect());
	},
	async barLeft() { Object.assign(rig.view.scrollDOM.style, { direction: "rtl" }); rig.view.contentDOM.style.direction = "ltr"; await settle(12); },
	async scrollTo(top) { rig.view.scrollDOM.scrollTop = top; await settle(12); return rig.view.scrollDOM.scrollTop; },
	column() { return rectOf(rig.view.contentDOM.getBoundingClientRect()); },
	callout() { return rectOf(document.querySelector(".test-callout").getBoundingClientRect()); },
	bar() { const s = rig.view.scrollDOM, r = s.getBoundingClientRect(), w = r.width - s.clientWidth, left = s.clientLeft > 0 ? r.left : r.right - w; return { left, right: left + w, top: r.top }; },
	under(x, y) { const e = document.elementFromPoint(x, y); return { text: rig.view.contentDOM.contains(e), callout: e.className === "test-callout", scroller: e === rig.view.scrollDOM }; },
	idle() { const r = rig.overlay.router; return r.activePenId == null && r.touchPos.size === 0 && !r.anyGateBlocksNewTouch(performance.now()); },
	async read() {
		await settle(6);
		const image = inlineInk.images(rig.path)[0], sel = rig.view.state.selection.main;
		return { box: image ? [image.x, image.y, image.width, image.height].map(round3) : null, picked: this.selection().images, undo: undoDepth(rig.view.state), caret: [sel.anchor, sel.head],
			text: this.doc(), heard: heard.slice(), scroll: rig.view.scrollDOM.scrollTop };
	},
});
`;

type Pt = { x: number; y: number };
type R = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type Keys = { at: string; other: string | null; title: string | null; name: string };
type Read = { box: number[] | null; picked: string[]; undo: number; caret: number[]; text: string; heard: string[]; scroll: number };

let browser: Browser, script: string;
const call = <T>(page: Page, method: string, ...args: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as any).B[m](...a), [method, args] as const) as Promise<T>;
const read = (page: Page) => call<Read>(page, "read");
const keys = (page: Page) => call<Keys>(page, "keys");
const over = (page: Page) => call<Over>(page, "over");

beforeAll(async () => {
	const b = await build({ stdin: { contents: BEHIND_PAGE + PAGE_MORE, resolveDir: here("."), loader: "ts", sourcefile: "pictureMouseReachPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function onNote(at: (column: R, callout: R) => { x: number; y: number; w: number; h: number }, run: (page: Page, box: { x: number; y: number; w: number; h: number }) => Promise<void>, scroll = 0, title = "", barLeft = false): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, hasTouch: true });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		await call(page, "mountColumn", TEXT, title);
		if (barLeft) await call(page, "barLeft");
		expect(await call<number>(page, "scrollTo", scroll), "premise: the note scrolled").toBe(scroll);
		const column = await call<R>(page, "column");
		expect(column.width, "premise: the text is the readable column").toBe(COLUMN);
		const box = at(column, await call<R>(page, "callout"));
		const a = await call<Pt>(page, "world", { x: box.x, y: box.y }), b = await call<Pt>(page, "world", { x: box.x + box.w, y: box.y + box.h });
		await call(page, "picture", { id: PIC, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y, color: "#ff0000" });
		expect((await read(page)).picked, "premise: nothing picked").toEqual([]);
		await run(page, box);
		expect(errors, "page errors").toEqual([]);
	} finally { await context.close(); }
}

async function pull(page: Page, from: Pt, to: Pt): Promise<void> {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps: 5 });
	await page.mouse.up();
}

it.each([0, 700])("a picture as wide as the text, picked, is made smaller by a pull on its corner square in the margin, the note scrolled %i px", async (scroll) => {
	await onNote((column) => ({ x: column.left, y: column.top + scroll + 100, w: COLUMN, h: 180 }), async (page, box) => {
		await page.mouse.click(box.x + 300, box.y + 100);
		const before = await read(page), corner = { x: box.x - 6, y: box.y - 6 };
		expect(before.picked, "premise: a click on it picks it").toEqual([PIC]);
		expect((await call<{ text: boolean }>(page, "under", corner.x, corner.y)).text, "premise: the corner square stands outside the text").toBe(false);
		await pull(page, corner, { x: corner.x + 100, y: corner.y + 26 });
		const after = await read(page);
		expect(Math.round(after.box![2]!), "its width").toBeLessThan(620);
		expect(after.box![2]! / after.box![3]!, "its shape").toBeCloseTo(COLUMN / 180, 2);
		expect([after.undo - before.undo, after.text === before.text], "[undo steps, the text stands]").toEqual([1, true]);
		await call(page, "undo");
		expect((await read(page)).box, "one undo gives the size back").toEqual(before.box);
	}, scroll);
}, 120_000);

it("a picture over a callout is picked and dragged there, and the callout hears nothing", async () => {
	await onNote((_, callout) => ({ x: callout.left + 200, y: callout.top + 30, w: 200, h: 90 }), async (page, box) => {
		const mid = { x: box.x + 100, y: box.y + 45 };
		expect((await call<{ callout: boolean }>(page, "under", mid.x, mid.y)).callout, "premise: the callout is under the picture").toBe(true);
		const before = await read(page);
		await page.mouse.click(mid.x, mid.y);
		const picked = await read(page);
		expect([picked.picked, picked.heard, picked.caret], "[picked, the callout heard, caret]").toEqual([[PIC], [], before.caret]);
		await pull(page, mid, { x: mid.x + 40, y: mid.y + 20 });
		const after = await read(page);
		expect(after.box!.map((v, i) => Math.round(v - before.box![i]!)), "moved by the pull").toEqual([40, 20, 0, 0]);
		expect([after.heard, after.undo - before.undo], "[the callout heard, undo steps]").toEqual([[], 1]);
	});
}, 120_000);

it("a picture over a table cell: the cell hears no press, an open menu closes, the keys stay with the picture's note, and the next click in the text is the text's", async () => {
	await onNote((_, callout) => ({ x: callout.left + 200, y: callout.top + 30, w: 200, h: 90 }), async (page, box) => {
		const mid = { x: box.x + 100, y: box.y + 45 }, corner = { x: box.x - 6, y: box.y - 6 };
		await call(page, "tableUnder");
		const acts: [string, () => Promise<void>][] = [["a click", () => page.mouse.click(mid.x, mid.y)], ["a pull on a corner", () => pull(page, corner, { x: corner.x + 20, y: corner.y + 9 })],
			["a drag", () => pull(page, mid, { x: mid.x + 40, y: mid.y + 20 })]];
		for (const [name, act] of acts) {
			await call(page, "openMenu");
			await act();
			await page.waitForTimeout(60);
			expect([await over(page), (await keys(page)).at, (await read(page)).picked], `after ${name}: [the cell and the menu, the keys go to, picked]`).toEqual([OURS, "the picture's note", [PIC]]);
		}
		const word = TEXT.indexOf("Line 4 of"), r = await call<R>(page, "coords", word);
		await page.mouse.click(r.left + 1, (r.top + r.bottom) / 2);
		expect([(await read(page)).caret, await over(page)], "the next click in the text").toEqual([[word, word], OURS]);
		await page.mouse.click(box.x - 100, box.y + 45);
		await page.waitForTimeout(60);
		expect([(await over(page)).cell, (await keys(page)).at], "CONTROL: beside the picture the cell takes the press and the keys").toEqual([1, "DIV"]);
	});
}, 120_000);

it("the Snap button over a picture snaps, and the picture is not picked", async () => {
	await onNote((column) => ({ x: column.left + 200, y: column.top + 100, w: 200, h: 90 }), async (page, box) => {
		await page.mouse.click(box.x - 100, box.y + 45);
		const chip = await call<R>(page, "offerSnap", box.x + 60, box.y + 20), at = { x: (chip.left + chip.right) / 2, y: (chip.top + chip.bottom) / 2 };
		expect([at.x > box.x && at.x < box.x + box.w, at.y > box.y && at.y < box.y + box.h], "premise: the button stands over the picture").toEqual([true, true]);
		await page.mouse.click(at.x, at.y);
		const after = await read(page);
		expect([after.heard, after.picked], "[the button, picked]").toEqual([["snapped"], []]);
	});
}, 120_000);

it.each([0, 700])("the cursor in another note: after a click on a picture Backspace takes the picture, not that note's letter, the note scrolled %i px", async (scroll) => {
	await onNote((column) => ({ x: column.left + 200, y: column.top + scroll + 100, w: 200, h: 90 }), async (page, box) => {
		await call(page, "other", "Another note");
		expect((await keys(page)).at, "premise").toBe("the other note");
		const before = await read(page);
		await page.mouse.click(box.x + 100, box.y + 45);
		const picked = await read(page);
		expect([(await keys(page)).at, picked.picked, picked.scroll, picked.caret], "[the keys go to, picked, the page stays, the caret]").toEqual(["the picture's note", [PIC], scroll, before.caret]);
		await page.keyboard.press("Backspace");
		const after = await read(page);
		expect([(await keys(page)).other, after.box, after.text === before.text], "[the other note, the picture, the text stands]").toEqual(["Another note", null, true]);
	}, scroll);
}, 120_000);

it("the cursor in another note: undo after a drag of a picked picture takes back the drag, not that note's typing", async () => {
	await onNote((column) => ({ x: column.left + 200, y: column.top + 100, w: 200, h: 90 }), async (page, box) => {
		const mid = { x: box.x + 100, y: box.y + 45 };
		await page.mouse.click(mid.x, mid.y);
		await call(page, "other", "Another note");
		await page.keyboard.type("s");
		const before = await read(page);
		expect([await keys(page), before.picked], "premise").toMatchObject([{ at: "the other note", other: "Another notes" }, [PIC]]);
		await page.mouse.move(mid.x, mid.y);
		await page.mouse.down();
		await page.mouse.move(mid.x + 40, mid.y + 20, { steps: 5 });
		expect((await keys(page)).at, "the keys while the button is down").toBe("the other note");
		await page.mouse.up();
		const after = await read(page);
		expect((await keys(page)).at, "the keys go to").toBe("the picture's note");
		expect(after.box!.map((v, i) => Math.round(v - before.box![i]!)), "moved by the pull").toEqual([40, 20, 0, 0]);
		await page.keyboard.press("Control+z");
		expect([(await keys(page)).other, (await read(page)).box], "[the other note, the picture]").toEqual(["Another notes", before.box]);
	});
}, 120_000);

it("the cursor in the title: after a click on a picture Backspace takes the picture, not the title's letter", async () => {
	await onNote((column) => ({ x: column.left + 200, y: column.top + 100, w: 200, h: 90 }), async (page, box) => {
		await page.locator(".inline-title").click({ position: { x: 300, y: 10 } });
		await page.keyboard.type("s");
		expect(await keys(page), "premise").toMatchObject({ at: "the title", title: "behinds", name: "behind.md" });
		await page.mouse.click(box.x + 100, box.y + 45);
		expect([(await keys(page)).at, (await read(page)).picked], "[the keys go to, picked]").toEqual(["the picture's note", [PIC]]);
		await page.waitForFunction(() => (window as any).B.keys().name === "behinds.md", undefined, { timeout: 5000 });
		await page.keyboard.press("Backspace");
		expect([(await keys(page)).title, (await read(page)).box], "[the title, the picture]").toEqual(["behinds", null]);
	}, 0, "behind");
}, 120_000);

it("the cursor in a title just typed: a drag of the picked picture is whole, and the note gets that name after it", async () => {
	await onNote((column) => ({ x: column.left + 200, y: column.top + 100, w: 200, h: 90 }), async (page, box) => {
		const mid = { x: box.x + 100, y: box.y + 45 };
		await page.mouse.click(mid.x, mid.y);
		await page.locator(".inline-title").click({ position: { x: 300, y: 10 } });
		await page.keyboard.type("s");
		const before = await read(page);
		expect([await keys(page), before.picked], "premise").toMatchObject([{ at: "the title", title: "behinds" }, [PIC]]);
		await page.mouse.move(mid.x, mid.y);
		await page.mouse.down();
		await page.mouse.move(mid.x + 10, mid.y + 5, { steps: 2 });
		await page.waitForTimeout(150);
		expect(await keys(page), "while the button is down").toMatchObject({ at: "the title", name: "behind.md" });
		await page.mouse.move(mid.x + 40, mid.y + 20, { steps: 5 });
		await page.mouse.up();
		await page.waitForFunction(() => (window as any).B.keys().name === "behinds.md", undefined, { timeout: 5000 });
		const after = await read(page);
		expect(after.box!.map((v, i) => Math.round(v - before.box![i]!)), "moved by the pull").toEqual([40, 20, 0, 0]);
		expect([await keys(page), after.undo - before.undo], "[the keys and the name, undo steps]").toMatchObject([{ at: "the picture's note", name: "behinds.md" }, 1]);
	}, 0, "behind");
}, 120_000);

it("CONTROL: a press on no picture is as before: the caret, words selected, the callout's own click", async () => {
	await onNote((_, callout) => ({ x: callout.left + 200, y: callout.top + 30, w: 200, h: 90 }), async (page, box) => {
		const word = TEXT.indexOf("Line 4 of"), at = async (pos: number) => { const r = await call<R>(page, "coords", pos); return { x: r.left + 1, y: (r.top + r.bottom) / 2 }; };
		await page.mouse.click(box.x - 100, box.y + 45);
		expect((await read(page)).heard, "beside the picture, on the callout").toEqual(["mousedown 0", "click 0"]);
		const a = await at(word), b = await at(word + 6);
		await page.mouse.click(a.x, a.y);
		expect((await read(page)).caret, "a click in the text").toEqual([word, word]);
		await page.waitForTimeout(600);
		await pull(page, a, b);
		const after = await read(page);
		expect([after.caret, after.picked], "[words selected with a drag, picked]").toEqual([[word, word + 6], []]);
	});
}, 120_000);

it("CONTROL: the right button and a finger on a picture over a callout go to the callout, as before", async () => {
	await onNote((_, callout) => ({ x: callout.left + 200, y: callout.top + 30, w: 200, h: 90 }), async (page, box) => {
		const mid = { x: box.x + 100, y: box.y + 45 };
		await page.mouse.click(mid.x, mid.y, { button: "right" });
		const right = await read(page);
		expect([right.heard, right.picked], "the right button").toEqual([["mousedown 2", "contextmenu 2"], []]);
		await page.waitForFunction(() => (window as any).B.idle(), undefined, { timeout: 8000 });
		await page.touchscreen.tap(mid.x, mid.y);
		await page.waitForTimeout(700);
		const finger = await read(page);
		expect([finger.heard.slice(2), finger.picked], "a finger").toEqual([["mousedown 0", "click 0"], []]);
	});
}, 120_000);

it.each(["right", "left"])("CONTROL on the right: the scrollbar, on the %s, scrolls, also where a picture lies under it", async (side) => {
	await onNote((column) => ({ x: side === "left" ? column.left - 140 : column.right - 200, y: column.top + 10, w: 340, h: 300 }), async (page, box) => {
		const bar = await call<{ left: number; right: number; top: number }>(page, "bar"), x = (bar.left + bar.right) / 2, y = bar.top + 60;
		expect([bar.right - bar.left > 5, bar.left < box.x + 100], "premise: a scrollbar with a width, on that side").toEqual([true, side === "left"]);
		expect([x > box.x && x < box.x + box.w, y > box.y && y < box.y + box.h], "premise: the picture's box is under it").toEqual([true, true]);
		await pull(page, { x, y }, { x, y: y + 120 });
		const after = await read(page);
		expect([after.scroll > 50, after.picked], "[scrolled, picked]").toEqual([true, []]);
	}, 0, "", side === "left");
}, 120_000);
