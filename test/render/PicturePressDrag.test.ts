import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import { penStroke } from "./cdpPen";
import { BEHIND_PAGE } from "./noteImageBehindRig";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const A = "a1a1a1a1-0000-4000-8000-00000000000a", B = "b2b2b2b2-0000-4000-8000-00000000000b";
const TAP = 8;
const TEXT = Array.from({ length: 60 }, (_, i) => i === 5 ? "CARDTOP source of the card" : i === 6 ? "source of the card" : i === 7 ? "source of the card CARDEND" : `Line ${i + 1} of the note, some plain words on it.`).join("\n");

const PAGE_MORE = String.raw`
import { EditorSelection, StateField } from "@codemirror/state";
import { Decoration, WidgetType, keymap } from "@codemirror/view";
import { undoDepth, redoDepth, undoSelection, redo as historyRedo, defaultKeymap, historyKeymap } from "@codemirror/commands";
import { setMouseInk } from "../../src/inline/MouseInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { setPenOnly } from "../../src/inline/PenOnlyTouch";
import { instances, setRegularNoteZoomEnabled } from "../../src/inline/InkOverlayRegistry";
import { noteInput, noteTyping, noteWriting } from "../../src/images/NoteImageInput";
import { imageFrame } from "../../src/images/NoteImageLayer";
import { attachPinsOf, pinHead } from "../../src/inline/AttachDecoration";
markPenHardwareSeen();
const heard = [], clips = [];
let rigs = [], saves = 0;
const realSave = inlineInk.save.bind(inlineInk);
inlineInk.save = (path) => { saves++; return realSave(path); };
for (const type of ["copy", "cut"]) document.addEventListener(type, (e) => clips.push([type, e.clipboardData ? e.clipboardData.getData("text/plain") : ""]));
class Card extends WidgetType {
	eq() { return true; }
	toDOM() { const el = document.createElement("div"); el.className = "test-card"; el.style.cssText = "height:120px;background:#cde"; return el; }
}
const cardLines = (state) => { const t = state.doc.toString(); return { from: t.indexOf("CARDTOP"), to: t.indexOf("CARDEND") + 7 }; };
const drawCard = (state) => {
	const { from, to } = cardLines(state);
	return state.selection.ranges.some(r => r.from <= to && r.to >= from) ? Decoration.none : Decoration.set(Decoration.replace({ widget: new Card(), block: true }).range(from, to));
};
const card = StateField.define({ create: drawCard, update: (v, tr) => (tr.docChanged || tr.selection ? drawCard(tr.state) : v), provide: (f) => EditorView.decorations.from(f) });
const link = EditorView.decorations.compute(["doc"], (state) => { const at = state.doc.line(3).from; return Decoration.set(Decoration.mark({ class: "test-link" }).range(at, at + 6)); });
class Cell extends WidgetType {
	eq() { return true; }
	toDOM() {
		const wrap = document.createElement("div"), inner = document.createElement("div");
		wrap.className = "table-cell-wrapper"; inner.className = "cm-content"; inner.contentEditable = "true"; inner.tabIndex = 0; inner.textContent = "cell";
		wrap.appendChild(inner);
		return wrap;
	}
}
const cell = StateField.define({ create: (state) => Decoration.set(Decoration.widget({ widget: new Cell(), block: true, side: 1 }).range(state.doc.line(4).to)), update: (v, tr) => v.map(tr.changes), provide: (f) => EditorView.decorations.from(f) });
async function pane(o, left, width) {
	const el = document.body.appendChild(document.createElement("div")), editor = {};
	el.className = "markdown-source-view mod-cm6 is-live-preview";
	el.style.cssText = "position:absolute;left:" + left + "px;top:40px;width:" + width + "px;height:640px;overflow:hidden;background:#fff;color:#000" + (o.scale ? ";transform-origin:0 0;transform:scale(" + o.scale + ")" : "");
	const view = new EditorView({ parent: el, state: EditorState.create({ doc: o.text, extensions: [history(), EditorState.allowMultipleSelections.of(true), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.lineWrapping, card, link,
		...(o.cell ? [cell] : []), ...(o.readOnly ? [EditorState.readOnly.of(true)] : []),
		editorInfoField.init(() => ({ app, file: noteFile, editor })), inkOverlayExtension(),
		EditorView.theme({ "&": { width: "100%", height: "640px" }, ".cm-scroller": { overflow: "auto" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px", padding: "0", caretColor: "#000" } })] }) });
	const sizer = document.createElement("div"), container = document.createElement("div");
	sizer.className = "cm-sizer"; container.className = "cm-contentContainer"; sizer.style.cssText = "width:100%;max-width:520px;margin:0 auto;min-height:100%";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	el.addEventListener("click", (e) => { if (e.target.closest && e.target.closest(".test-link")) heard.push("link"); });
	await settle(12);
	const overlay = [...instances].find(i => i.view === view);
	if (!overlay) throw new Error("no overlay on this pane");
	for (let i = 0; i < 90 && !(inlineInk.isLoaded(noteFile.path) && overlay.lineAnchors?.sig); i++) await frame();
	await settle(6);
	return { pane: el, view, overlay, path: noteFile.path, pageId: ids.get(noteFile.path), editor };
}
Object.assign(window.B, {
	async open(o) {
		setPenInk(true); setPenOnly(!!o.penOnly); setRegularNoteZoomEnabled(!!o.regular); setScrollExpansionEnabled(!!o.canvas); setInlineTool("pen"); setMouseInk(false); setInlineLassoMode(false); setShapeSnap(false); setAutoAttach(false);
		setInkColorHex("pen", "#2f6de0"); setInkSizeMult("pen", 3);
		const path = noteFile.path, pageId = "5c1d2a47-0b6e-4f39-9a83-2e7f6c1b9d04";
		ids.set(path, pageId);
		const page = emptyPage(pageId); page.surface = "inline"; sidecars.set(pageId, serializePage(page));
		rigs = [];
		const two = (o.panes ?? 1) > 1;
		for (let n = 0; n < (o.panes ?? 1); n++) rigs.push(await pane(o, 20 + n * 640, two ? 620 : 900));
		for (const r of rigs) {
			const zoom = () => r.overlay.getNoteViewportState().zoom;
			for (let i = 0; i < 8 && Math.abs(zoom() - o.zoom) > 1e-6; i++) { r.overlay.zoomNoteBy(o.zoom / zoom()); await settle(30); }
			r.view.scrollDOM.scrollLeft = o.sideways ? 150 : 0; r.view.scrollDOM.scrollTop = o.sideways ? 90 : 0;
			await settle(12);
		}
		rig = rigs[0];
		rig.view.focus();
		return rigs.map(r => r.overlay.getNoteViewportState().zoom);
	},
	on(n) { rig = rigs[n]; },
	scale() { return rig.overlay.cssScale; },
	lock() { inlineInk.record(rig.path).duplicateLocked = true; },
	mark(anchor, head, input) { rig.view.dispatch({ selection: { anchor, head }, userEvent: "select" }); (input === "writing" ? noteWriting : noteTyping)(rig.overlay.container); },
	marks(ranges) { rig.view.dispatch({ selection: EditorSelection.create(ranges.map(([a, h]) => EditorSelection.range(a, h)), ranges.length - 1), userEvent: "select" }); },
	async tie() { const done = rig.overlay.attachSelected(); return done && this.tied(); },
	async tied() { for (let i = 0; i < 120 && !this.ties().length; i++) await frame(); await settle(12); return this.ties(); },
	word(text) { return rig.view.state.doc.toString().indexOf(text); },
	at(id) { const f = imageFrame(rig.overlay, id); return f ? rectOf(f.getBoundingClientRect()) : null; },
	inkAt() { const p = this.strokes()[0]; if (!p) return null; const a = toScreen({ x: p.shown.x, y: p.shown.y }); return { x: round3(a.x), y: round3(a.y) }; },
	lines() { return [...rig.view.contentDOM.querySelectorAll(".cm-line")].map(el => [el.textContent.slice(0, 8), round3(el.getBoundingClientRect().top)]); },
	lineTop(text) { const c = rig.view.coordsAtPos(rig.view.state.doc.toString().indexOf(text)); return c ? round3(c.top) : null; },
	grip(x, y) { return rig.overlay.selectionContactAt(toWorld({ x, y }), "mouse"); },
	heldPin() {
		const o = rig.overlay, path = rig.path, pin = attachPinsOf(o, inlineInk.attachments(path), inlineInk.strokes(path), inlineInk.generation(path)).find(p => p.held);
		return pin ? toScreen(pinHead(pin.at, o.camera.snapshot.zoom, o.cssScale)) : null;
	},
	async erase(text) { const at = rig.view.state.doc.toString().indexOf(text); rig.view.dispatch({ changes: { from: at, to: at + text.length }, userEvent: "delete" }); await settle(20); },
	intoCell() { rig.pane.querySelector(".table-cell-wrapper .cm-content").focus(); return document.activeElement.textContent; },
	gone(how) { if (how === "closed") { rig.view.destroy(); rig.pane.remove(); } else rig.pane.style.display = "none"; },
	keysTo(where) {
		if (where === "another pane of the note") rigs[1].view.focus();
		else {
			const title = where === "the title", field = document.createElement(title ? "div" : "input");
			if (title) { field.className = "inline-title"; field.contentEditable = "true"; field.textContent = "Title"; }
			field.style.cssText = title ? "position:absolute;left:4px;top:4px;width:60px;height:20px" : "position:absolute;left:1200px;top:720px;width:60px";
			(title ? rig.pane : document.body).appendChild(field).focus();
		}
		return document.activeElement !== rig.view.contentDOM && document.activeElement !== document.body;
	},
	keysBack() {
		let fields = 0;
		const hear = (e) => { if (e.target !== window) fields++; };
		window.addEventListener("blur", hear, true); rig.view.focus(); window.removeEventListener("blur", hear, true);
		return fields;
	},
	mouseInk(on) { setMouseInk(on); },
	clips() { return clips.splice(0); },
	markBack() { const done = undoSelection(rig.view), m = rig.view.state.selection.main; return { done, mark: [m.anchor, m.head] }; },
	async redo() { const done = historyRedo(rig.view); await settle(8); return done; },
	cut(kind) { if (kind === "blur") window.dispatchEvent(new Event("blur")); else document.dispatchEvent(new PointerEvent("pointercancel", { pointerType: "mouse", bubbles: true })); },
	async read() {
		await settle(6);
		const { view, overlay, path, pageId } = rig, s = view.state, main = s.selection.main;
		return { boxes: Object.fromEntries(inlineInk.images(path).map(i => [i.id, [i.x, i.y, i.width, i.height]])), picked: [...overlay.selection.imageIds], undo: undoDepth(s), redo: redoDepth(s),
			mark: [main.anchor, main.head], marks: s.selection.ranges.length, text: s.doc.toString(), scroll: [view.scrollDOM.scrollLeft, view.scrollDOM.scrollTop], input: noteInput(overlay.container),
			caret: getComputedStyle(view.contentDOM).caretColor, saves, file: sidecars.get(pageId), ties: this.ties(), keys: document.activeElement === view.contentDOM, heard: heard.slice(),
			loop: overlay.lassoActive, strokes: this.strokes().map(k => [k.id, round3(k.shown.x), round3(k.shown.y)]) };
	},
});
`;

type Pt = { x: number; y: number };
type R = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type Box = { x: number; y: number; w: number; h: number };
type Read = { boxes: Record<string, number[]>; picked: string[]; undo: number; redo: number; mark: number[]; marks: number; text: string; scroll: number[]; input: string; caret: string;
	saves: number; file: string; ties: { kind: string; id: string; image?: string; strokes?: string[] }[]; keys: boolean; heard: string[]; loop: boolean; strokes: [string, number, number][] };
type Setup = { canvas?: boolean; regular?: boolean; zoom: number; sideways?: boolean; panes?: number; readOnly?: boolean; cell?: boolean; penOnly?: boolean; scale?: number };

const SETUPS: [string, Setup][] = [
	...[0.5, 1, 2].map((zoom): [string, Setup] => [`Infinite canvas at ${zoom * 100} %`, { canvas: true, zoom, sideways: zoom === 2 }]),
	...[0.5, 1, 2].map((zoom): [string, Setup] => [`a regular note at ${zoom * 100} %`, { regular: true, zoom, sideways: zoom === 2 }]),
	["a regular note without zoom", { zoom: 1 }],
];
const ZOOMS = [0.5, 1, 2];
const PLACE: Box = { x: 560, y: 220, w: 220, h: 130 };
const PULL: Pt = { x: 53, y: 37 };

let browser: Browser, script = "";
const call = <T = any>(page: Page, method: string, ...args: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as any).B[m as string](...(a as unknown[])), [method, args] as const) as Promise<T>;
const read = (page: Page, n = 0) => call(page, "on", n).then(() => call<Read>(page, "read"));
const at = (page: Page, id = A) => call<R | null>(page, "at", id);
const mid = (b: Box): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

beforeAll(async () => {
	const b = await build({ stdin: { contents: BEHIND_PAGE + PAGE_MORE, resolveDir: here("."), loader: "ts", sourcefile: "picturePressDragPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "silent", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Rig = { page: Page; cdp: CDPSession };
async function onNote(setup: Setup, run: (r: Rig) => Promise<void>, pictures: [string, Box, string, number?][] = [[A, PLACE, "#ff0000"]]): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1300, height: 760 }, hasTouch: true });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 300)));
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0;--background-primary:#fff;--text-muted:#888;--background-modifier-border:#888"></body>`);
		await page.addStyleTag({ content: css });
		await page.addScriptTag({ content: script });
		const zooms = await call<number[]>(page, "open", { text: TEXT, ...setup });
		for (const zoom of zooms) expect(zoom, "premise: the zoom").toBeCloseTo(setup.zoom, 6);
		if (setup.sideways) expect((await read(page)).scroll[0], "premise: the page is moved sideways").toBeGreaterThan(50);
		for (const p of pictures) await put(page, ...p);
		await run({ page, cdp: await context.newCDPSession(page) });
		expect(errors, "page errors").toEqual([]);
	} finally { await context.close(); }
}

async function put(page: Page, id: string, box: Box, color: string, z?: number): Promise<void> {
	const a = await call<Pt>(page, "world", { x: box.x, y: box.y }), b = await call<Pt>(page, "world", { x: box.x + box.w, y: box.y + box.h });
	await call(page, "picture", { id, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y, color, z });
	const shown = (await at(page, id))!;
	for (const [is, want] of [[shown.left, box.x], [shown.top, box.y], [shown.width, box.w], [shown.height, box.h]] as const) expect(Math.abs(is - want), "premise: the picture stands where the cell put it").toBeLessThanOrEqual(1);
}

async function press(page: Page, from: Pt, ...to: Pt[]): Promise<void> {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	for (const p of to) await page.mouse.move(p.x, p.y, { steps: 6 });
	await call(page, "settle", 4);
}
async function pull(page: Page, from: Pt, by: Pt): Promise<void> {
	await press(page, from, { x: from.x + by.x, y: from.y + by.y });
	await page.mouse.up();
	await call(page, "settle", 6);
}
async function pen(page: Page, cdp: CDPSession, points: Pt[]): Promise<void> {
	await penStroke(cdp, points);
	await page.waitForTimeout(800);
}
const moved = (a: R, b: R): Pt => ({ x: b.left - a.left, y: b.top - a.top });
function lessTap(by: Pt): Pt {
	const k = 1 - TAP / Math.hypot(by.x, by.y);
	return { x: by.x * k, y: by.y * k };
}
function near(is: Pt, want: Pt, label: string, tol = 1.5): void {
	expect([Math.abs(is.x - want.x) <= tol, Math.abs(is.y - want.y) <= tol], `${label}: ${is.x},${is.y} for ${want.x},${want.y}`).toEqual([true, true]);
}
const savedBox = (r: Read, id = A) => { const i = (JSON.parse(r.file).images as any[] ?? []).find((p) => p.id === id); return i ? [i.x, i.y, i.width, i.height] : null; };
async function markCard(page: Page, back = false, input = "typing"): Promise<{ anchor: number; head: number }> {
	const a = await call<number>(page, "word", "Line 4 of") + 3, b = await call<number>(page, "word", "Line 10 of") + 5, m = back ? { anchor: b, head: a } : { anchor: a, head: b };
	await call(page, "mark", m.anchor, m.head, input);
	await call(page, "settle", 8);
	return m;
}

describe.each(SETUPS)("%s", (name, setup) => {
	it("one press and pull moves a picture that is not picked, from the tap's edge on, and one Undo takes it back", async () => {
		const place: Box = setup.regular && setup.zoom < 1 ? { ...PLACE, x: 400 } : PLACE;
		await onNote(setup, async ({ page }) => {
			const p = mid(place), before = await read(page), stood = (await at(page))!;
			expect(before.picked, "premise: nothing is picked").toEqual([]);
			await press(page, p, { x: p.x + 6, y: p.y + 4 });
			near(moved(stood, (await at(page))!), { x: 0, y: 0 }, "inside a tap's reach the picture stands", 0.01);
			await page.mouse.move(p.x + 9, p.y);
			await call(page, "settle", 4);
			near(moved(stood, (await at(page))!), { x: 1, y: 0 }, "just past it the picture has moved by the rest alone", 1);
			await page.mouse.move(p.x + PULL.x, p.y + PULL.y, { steps: 8 });
			await call(page, "settle", 4);
			const held = await read(page), shown = (await at(page))!;
			near(moved(stood, shown), { x: PULL.x - TAP, y: PULL.y }, "under the held button");
			expect([held.boxes, held.undo, held.saves], "[the note's own record, undo steps, saves] while the button is down").toEqual([before.boxes, before.undo, before.saves]);
			await page.mouse.up();
			const after = await read(page), lies = (await at(page))!;
			near(moved(shown, lies), { x: 0, y: 0 }, "no jump at the lift", 1);
			expect([lies.width, lies.height].map(Math.round), "its size").toEqual([stood.width, stood.height].map(Math.round));
			expect([after.picked, after.undo - before.undo, after.text === before.text, after.scroll], "[picked, undo steps, the text stands, the page stands]").toEqual([[A], 1, true, before.scroll]);
			expect(after.saves, "it is saved").toBeGreaterThan(before.saves);
			await call(page, "undo");
			expect((await read(page)).boxes, "one Undo gives the place back").toEqual(before.boxes);
			await call(page, "redo");
			expect((await read(page)).boxes, "Redo moves it again").toEqual(after.boxes);
		}, [[A, place, "#ff0000"]]);
	}, 120_000);

	it("pulled up and left past the page's edges, a picture the press picked is held where a picked one is", async () => {
		const place: Box = setup.zoom === 2 ? { x: 180, y: 60, w: 715, h: 230 } : { ...PLACE, y: 160 };
		const p = { x: place.x + place.w - 20, y: place.y + place.h - 20 }, by = { x: 5 - p.x, y: 1 - p.y }, less = lessTap(by), ends: { step: Pt; box: number[]; steps: number }[] = [];
		for (const picked of [true, false]) await onNote(setup, async ({ page }) => {
			if (picked) await page.mouse.click(p.x, p.y);
			const before = await read(page), stood = (await at(page))!;
			await pull(page, p, picked ? less : by);
			const after = await read(page);
			ends.push({ step: moved(stood, (await at(page))!), box: after.boxes[A]!, steps: after.undo - before.undo });
		}, [[A, place, "#ff0000"]]);
		const [a, b] = ends as [typeof ends[0], typeof ends[0]];
		console.log(`PRESS walls, ${name}: picked ${JSON.stringify(a)}, pressed ${JSON.stringify(b)}`);
		expect([a.step.x - less.x > 5, a.step.y - less.y > 5], "premise: [the left, the top] holds the picked one").toEqual([true, true]);
		near(b.step, a.step, "the two roads", 1.5);
		expect([b.box[1], b.box[2], b.box[3], b.steps], "[top, width, height, undo steps]").toEqual([a.box[1], a.box[2], a.box[3], 1]);
	}, 120_000);

	it("a shaky click picks and nothing moves; marked words are marked no more, and Delete takes the picture", async () => {
		await onNote(setup, async ({ page }) => {
			const p = mid(PLACE);
			await call(page, "mark", 0, 0, "typing");
			for (const [back, input] of [[false, "typing"], [true, "writing"]] as const) {
				await call(page, "pick", [], []);
				const m = await markCard(page, back, input), before = await read(page), stood = (await at(page))!, lines = await call(page, "lines");
				expect([before.picked, before.mark], "premise: words are marked, no picture is picked").toEqual([[], [m.anchor, m.head]]);
				await press(page, p, { x: p.x + 5, y: p.y + 5 }, { x: p.x - 5, y: p.y + 4 }, { x: p.x + TAP, y: p.y }, { x: p.x + 1, y: p.y });
				const held = await read(page);
				expect([held.picked, held.mark, await call(page, "lines")], "[picked, the mark, the lines] while the button is down").toEqual([[A], before.mark, lines]);
				await page.mouse.up();
				const after = await read(page);
				near(moved(stood, (await at(page))!), { x: 0, y: 0 }, "the picture stands", 0.01);
				expect([after.boxes, after.undo, after.redo, after.saves, after.file], "[its record, undo steps, redo steps, saves, the file]").toEqual([before.boxes, before.undo, before.redo, before.saves, before.file]);
				expect([after.picked, after.mark, after.marks], "[picked, the mark's ends, how many]").toEqual([[A], [m.head, m.head], 1]);
				expect([after.text === before.text, after.scroll, after.input, after.caret, after.keys], "[the text, the page, the last input, the caret's colour, the keys are this note's]").toEqual([true, before.scroll, "writing", "rgba(0, 0, 0, 0)", true]);
			}
			const picked = await read(page);
			await page.keyboard.press("Delete");
			const gone = await read(page);
			expect([gone.boxes, gone.text === picked.text], "[pictures left, the text stands]").toEqual([{}, true]);
			await call(page, "undo");
			expect((await read(page)).boxes, "Undo brings it back").toEqual(picked.boxes);
		});
	}, 120_000);
});

const KINDS = ["plain", "tied to words", "with ink on it", "in a locked note", "in a read only note"] as const;
for (const zoom of ZOOMS) for (const kind of KINDS) {
	it(`a picture ${kind} at ${zoom * 100} %: one press and pull ends as a pull on the picked picture does, less the tap's reach`, async () => {
		const results: { after: Read; step: Pt; ink: Pt | null; back: Read; typed: Pt }[] = [];
		for (const picked of [true, false]) {
			await onNote({ canvas: true, zoom, readOnly: kind === "in a read only note" }, async ({ page, cdp }) => {
				const p = mid(PLACE);
				if (kind === "tied to words") {
					await call(page, "pick", [], [A]);
					expect(await call(page, "tie"), "premise: the tie").toMatchObject([{ kind: "pin", image: A }]);
				}
				if (kind === "with ink on it") {
					await call(page, "autoAttach", true);
					const run = Array.from({ length: 11 }, (_, i) => ({ x: PLACE.x + 60 + i * 9, y: PLACE.y + 30 + i }));
					await pen(page, cdp, run);
					expect(await call(page, "tied"), "premise: the ink rides on it").toMatchObject([{ kind: "ride", image: A }]);
				}
				await call(page, "pick", [], []);
				if (kind === "in a locked note") await call(page, "lock");
				if (picked) await page.mouse.click(p.x, p.y);
				const before = await read(page), stood = (await at(page))!, ink = await call<Pt | null>(page, "inkAt");
				expect(before.picked, "premise").toEqual(picked ? [A] : []);
				const less = lessTap(PULL);
				await pull(page, p, picked ? less : PULL);
				const after = await read(page), there = await at(page), inkNow = await call<Pt | null>(page, "inkAt");
				const step = moved(stood, there!), inkStep = ink && inkNow ? { x: inkNow.x - ink.x, y: inkNow.y - ink.y } : null;
				if (kind !== "in a locked note") near(step, less, picked ? "the picked picture" : "the picture the press picked");
				if (ink) near(inkStep!, step, "its ink goes with it");
				expect(after.picked, "picked").toEqual([A]);
				await call(page, "undo");
				const back = await read(page);
				if (kind !== "in a read only note") {
					expect([back.boxes, back.strokes], "one Undo gives back the picture and its ink").toEqual([before.boxes, before.strokes]);
					near(moved(stood, (await at(page))!), { x: 0, y: 0 }, "and shows them there", 1);
					await call(page, "redo");
				}
				const was = (await at(page))!;
				if (kind === "tied to words") await call(page, "type", 0, "A new line above\n");
				results.push({ after, step, ink: inkStep, back, typed: moved(was, (await at(page))!) });
			});
		}
		const [a, b] = results as [typeof results[0], typeof results[0]];
		near(b.step, a.step, "the two roads", 1.5);
		expect([b.after.undo, b.after.ties.map((t) => t.kind), b.after.strokes.length, b.back.undo, b.after.loop], "[undo steps, ties, strokes, undo steps after Undo, a lasso loop]").toEqual([a.after.undo, a.after.ties.map((t) => t.kind), a.after.strokes.length, a.back.undo, false]);
		expect([savedBox(b.after) === null, b.after.saves > 0], "[no picture in the file, saved]").toEqual([savedBox(a.after) === null, a.after.saves > 0]);
		if (kind === "tied to words") {
			near(a.typed, { x: 0, y: 24 * zoom }, "CONTROL: a line typed above moves the tied picture");
			near(b.typed, a.typed, "a line typed above, the two roads");
		}
	}, 120_000);
}

it.each(ZOOMS)("another picture is picked, at zoom %d: the pressed one comes along at once, the other stands and is let go", async (zoom) => {
	const other: Box = { x: 260, y: 460, w: 160, h: 90 };
	await onNote({ canvas: true, zoom }, async ({ page }) => {
		await page.mouse.click(mid(other).x, mid(other).y);
		const before = await read(page), stood = (await at(page))!;
		expect(before.picked, "premise").toEqual([B]);
		await pull(page, mid(PLACE), PULL);
		const after = await read(page);
		near(moved(stood, (await at(page))!), lessTap(PULL), "the pressed one");
		expect([after.picked, after.boxes[B], after.undo - before.undo], "[picked, the other's place, undo steps]").toEqual([[A], before.boxes[B], 1]);
	}, [[A, PLACE, "#ff0000"], [B, other, "#00a000"]]);
}, 120_000);

it.each(ZOOMS)("two pictures over each other, at zoom %d: the front one comes along, also when the back one is picked", async (zoom) => {
	const front: Box = { x: PLACE.x + 90, y: PLACE.y + 50, w: 200, h: 120 };
	await onNote({ canvas: true, zoom }, async ({ page }) => {
		const p = { x: front.x + 40, y: front.y + 30 };
		for (const first of ["nothing", "the back one"]) {
			if (first === "nothing") await call(page, "pick", [], []);
			else { await page.mouse.click(PLACE.x + 20, PLACE.y + 20); expect((await read(page)).picked, "premise").toEqual([A]); }
			const before = await read(page), stood = (await at(page, B))!;
			await pull(page, p, PULL);
			const after = await read(page);
			near(moved(stood, (await at(page, B))!), lessTap(PULL), `the front one, ${first} picked before`);
			expect([after.picked, after.boxes[A], after.undo - before.undo], "[picked, the back one's place, undo steps]").toEqual([[B], before.boxes[A], 1]);
			await call(page, "undo");
		}
	}, [[A, PLACE, "#ff0000"], [B, front, "#00a000"]]);
}, 120_000);

for (const how of ["blur", "pointercancel"] as const) {
	it.each(ZOOMS)(`a press broken off (${how}) at zoom %d: before the tap's edge nothing moves; after it both roads leave the picture where the pull had got to`, async (zoom) => {
		await onNote({ canvas: true, zoom }, async ({ page, cdp }) => {
			const p = mid(PLACE), less = lessTap(PULL);
			const m = await markCard(page), start = await read(page), stood = (await at(page))!;
			await press(page, p, { x: p.x + 5, y: p.y + 3 });
			await call(page, "cut", how);
			expect((await read(page)).mark, "the mark goes with the press").toEqual([m.head, m.head]);
			await page.mouse.move(p.x + 90, p.y + 60, { steps: 6 });
			const off = await read(page);
			expect([off.picked, off.boxes, off.undo, off.saves, off.file, off.loop], "[picked, its record, undo steps, saves, the file, a loop]").toEqual([[A], start.boxes, start.undo, start.saves, start.file, false]);
			near(moved(stood, (await at(page))!), { x: 0, y: 0 }, "it stands", 0.01);
			const later = await markCard(page, true);
			await pen(page, cdp, [{ x: 330, y: 600 }, { x: 350, y: 604 }, { x: 370, y: 600 }]);
			await page.mouse.up();
			const late = await read(page);
			expect([late.boxes, late.mark], "after the late lift: [the picture, words marked since]").toEqual([start.boxes, [later.anchor, later.head]]);
			for (const picked of [true, false]) {
				if (picked) await page.mouse.click(p.x, p.y);
				else await call(page, "pick", [], []);
				const before = await read(page), by = picked ? less : PULL;
				await press(page, p, { x: p.x + by.x, y: p.y + by.y });
				await call(page, "cut", how);
				await page.mouse.move(p.x + 120, p.y + 90, { steps: 6 });
				await page.mouse.up();
				const after = await read(page), road = picked ? "the picked picture, as before" : "the picture the press picked";
				near(moved(stood, (await at(page))!), less, road);
				expect([after.picked, after.undo - before.undo], `${road}: [picked, undo steps]`).toEqual([[A], 1]);
				await call(page, "undo");
				expect((await read(page)).boxes, `${road}: one Undo`).toEqual(before.boxes);
			}
		});
	}, 120_000);
}

for (const zoom of ZOOMS) for (const where of ["the title", "another pane of the note", "a side panel"] as const) {
	it(`the keys leave ${where} right behind the press, at ${zoom * 100} %: the pull goes on, and marked words are let go at the lift`, async () => {
		const place: Box = { x: 260, y: 220, w: 160, h: 110 }, p = mid(place), less = lessTap(PULL);
		await onNote({ canvas: true, zoom, panes: where === "another pane of the note" ? 2 : 1 }, async ({ page }) => {
			for (const picked of [false, true]) {
				const road = picked ? "the picked picture" : "the picture the press picked", by = picked ? less : PULL;
				if (picked) await page.mouse.click(p.x, p.y);
				else await call(page, "pick", [], []);
				const m = await markCard(page);
				expect(await call(page, "keysTo", where), "premise: the keys are elsewhere").toBe(true);
				const before = await read(page), stood = (await at(page))!;
				await press(page, p);
				expect(await call(page, "keysBack"), "premise: the window hears the field lose them").toBe(1);
				await page.mouse.move(p.x + by.x, p.y + by.y, { steps: 6 });
				await call(page, "settle", 4);
				near(moved(stood, (await at(page))!), less, `${road}, under the held button`);
				expect((await read(page)).mark, `${road}: the mark while the button is down`).toEqual([m.anchor, m.head]);
				await page.mouse.up();
				const after = await read(page);
				near(moved(stood, (await at(page))!), less, `${road}, after the lift`);
				expect([after.mark, after.picked, after.undo - before.undo, after.keys], `${road}: [the mark, picked, undo steps, the keys are the note's]`).toEqual([[m.head, m.head], [A], 1, true]);
				await page.keyboard.press("Control+z");
				expect((await read(page)).boxes, `${road}: one Undo`).toEqual(before.boxes);
			}
		}, [[A, place, "#ff0000"]]);
	}, 120_000);
}

for (const zoom of ZOOMS) for (const how of ["closed", "hidden behind another tab"] as const) {
	it(`the pane is ${how} in the middle of a pull, at ${zoom * 100} %: the picture stays where the pull had got to`, async () => {
		const place: Box = { x: 260, y: 220, w: 160, h: 110 }, p = mid(place), less = lessTap(PULL);
		for (const picked of [true, false]) await onNote({ canvas: true, zoom, panes: 2 }, async ({ page }) => {
			const by = picked ? less : PULL;
			if (picked) await page.mouse.click(p.x, p.y);
			const before = await read(page);
			expect([before.picked, before.keys], "premise: [picked, the keys are this pane's]").toEqual([picked ? [A] : [], true]);
			await press(page, p, { x: p.x + by.x, y: p.y + by.y });
			await call(page, "gone", how);
			await call(page, "settle", 6);
			await page.mouse.move(p.x + 120, p.y + 90, { steps: 4 });
			await page.mouse.up();
			await call(page, "settle", 6);
			const from = before.boxes[A]!, to = (await read(page, 1)).boxes[A]!;
			near({ x: (to[0]! - from[0]!) * zoom, y: (to[1]! - from[1]!) * zoom }, less, picked ? "the picked picture" : "the picture the press picked");
		}, [[A, place, "#ff0000"]]);
	}, 120_000);
}

it("Escape, another selection, or another pane taking the picture, before the pull: the rest of the press moves nothing and draws no loop", async () => {
	await onNote({ canvas: true, zoom: 1 }, async ({ page }) => {
		const p = mid(PLACE), before = await read(page);
		await press(page, p, { x: p.x + 3, y: p.y });
		await page.keyboard.press("Escape");
		await page.mouse.move(p.x + 80, p.y + 50, { steps: 6 });
		const held = await read(page);
		await page.mouse.up();
		const after = await read(page);
		expect([held.picked, held.loop, after.picked, after.loop, after.boxes, after.undo, after.saves], "Escape").toEqual([[], false, [], false, before.boxes, before.undo, before.saves]);
		await press(page, p);
		await call(page, "pick", [], [B]);
		await page.mouse.move(p.x + 80, p.y + 50, { steps: 6 });
		await page.mouse.up();
		const other = await read(page);
		expect([other.picked, other.boxes, other.undo, other.loop], "another selection, which lies there too").toEqual([[B], before.boxes, before.undo, false]);
		await press(page, p);
		await page.keyboard.press("Delete");
		const gone = await read(page);
		await page.mouse.move(p.x + 80, p.y + 50, { steps: 6 });
		await page.mouse.up();
		const end = await read(page);
		expect([Object.keys(gone.boxes), end.boxes, end.loop, end.undo - gone.undo], "taken away").toEqual([[B], gone.boxes, false, 0]);
	}, [[B, { x: PLACE.x - 40, y: PLACE.y - 30, w: 260, h: 170 }, "#00a000"], [A, PLACE, "#ff0000"]]);
}, 120_000);

it.each(ZOOMS)("the wheel turned under the held button, at zoom %d: both roads end at one place", async (zoom) => {
	const boxes: number[][] = [];
	for (const picked of [true, false]) await onNote({ canvas: true, zoom }, async ({ page }) => {
		const p = mid(PLACE), less = lessTap(PULL);
		if (picked) await page.mouse.click(p.x, p.y);
		await press(page, p);
		await page.mouse.wheel(0, 60);
		await call(page, "settle", 40);
		const by = picked ? less : PULL;
		expect((await read(page)).scroll[1], "premise: the page went along").toBeGreaterThan(20);
		await page.mouse.move(p.x + by.x, p.y + by.y, { steps: 8 });
		await page.mouse.up();
		const after = await read(page);
		expect([after.picked, after.undo > 0, after.loop]).toEqual([[A], true, false]);
		boxes.push(after.boxes[A]!);
	});
	near({ x: boxes[1]![0]! * zoom, y: boxes[1]![1]! * zoom }, { x: boxes[0]![0]! * zoom, y: boxes[0]![1]! * zoom }, "the picture, screen px");
}, 120_000);

it.each(ZOOMS)("pressed on its very corner, or where a pin lies over it, at zoom %d: it comes along whole", async (zoom) => {
	await onNote({ canvas: true, zoom }, async ({ page, cdp }) => {
		const word = "Line 5 of the note", c = await call<R>(page, "coords", await call<number>(page, "word", word) + 5);
		await pen(page, cdp, Array.from({ length: 9 }, (_, i) => ({ x: c.left + i * 3, y: (c.top + c.bottom) / 2 + (i % 2) * 2 })));
		await call(page, "settle", 20);
		const ink = (await read(page)).strokes.map((s) => s[0]);
		await call(page, "pick", ink, []);
		expect(await call(page, "tie"), "premise: the ink is tied").toMatchObject([{ kind: "line" }]);
		await call(page, "pick", [], []);
		await call(page, "erase", word + ", some plain words on it.");
		const pin = (await call<Pt | null>(page, "heldPin"))!;
		expect(pin, "premise: a pin shows").not.toBeNull();
		const under = { x: Math.round(pin.x), y: Math.round(pin.y) }, box: Box = { x: under.x - 30, y: under.y - 20, w: 180, h: 110 };
		await put(page, A, box, "#ff0000");
		for (const [name, p, grip] of [["a pin", under, "pin"], ["its corner", { x: box.x, y: box.y }, "handle"]] as const) {
			await page.mouse.click(box.x + 120, box.y + 70);
			expect(await call(page, "grip", p.x, p.y), `premise: with the picture picked ${name} lies there`).toBe(grip);
			await call(page, "pick", [], []);
			const before = await read(page), stood = (await at(page))!;
			await pull(page, p, PULL);
			const after = await read(page), lies = (await at(page))!;
			near(moved(stood, lies), lessTap(PULL), `pressed on ${name}`);
			expect([Math.round(lies.width), Math.round(lies.height), after.picked, after.undo - before.undo, after.loop, after.ties.length], `pressed on ${name}: [width, height, picked, undo steps, a loop, ties]`)
				.toEqual([box.w, box.h, [A], 1, false, before.ties.length]);
			await call(page, "undo");
		}
	}, []);
}, 120_000);

it.each(ZOOMS)("two panes on the note, at zoom %d: the pull in one moves the picture in both, and the other keeps its mark, its page and its cursor", async (zoom) => {
	const place: Box = { x: 860, y: 220, w: 160, h: 110 };
	await onNote({ canvas: true, zoom, panes: 2 }, async ({ page }) => {
		await call(page, "on", 1);
		await put(page, A, place, "#ff0000");
		const right = await markCard(page);
		await call(page, "on", 0);
		const left = await markCard(page, true);
		const l0 = await read(page, 0), sl = (await at(page))!, r0 = await read(page, 1), sr = (await at(page))!;
		expect([l0.mark, r0.mark, r0.picked], "premise: words marked in both, nothing picked").toEqual([[left.anchor, left.head], [right.anchor, right.head], []]);
		await pull(page, mid(place), PULL);
		const l1 = await read(page, 0), nl = (await at(page))!, r1 = await read(page, 1), nr = (await at(page))!;
		near(moved(sr, nr), lessTap(PULL), "in the pressed pane");
		near(moved(sl, nl), lessTap(PULL), "in the other pane");
		expect([r1.mark, r1.picked, r1.keys, r1.undo - r0.undo, r1.scroll], "the pressed pane: [mark, picked, the keys, undo steps, the page]").toEqual([[right.head, right.head], [A], true, 1, r0.scroll]);
		expect([l1.mark, l1.picked, l1.undo, l1.scroll, l1.input], "the other pane: [mark, picked, undo steps, the page, the last input]").toEqual([l0.mark, [], l0.undo, l0.scroll, l0.input]);
		await page.keyboard.press("Control+z");
		expect((await read(page, 1)).boxes, "Ctrl+Z in the pressed pane").toEqual(r0.boxes);
	}, []);
}, 120_000);

it.each(ZOOMS)("words marked over an open card and a picture tied to words under it, at zoom %d: nothing shifts under the held button, and the pull is whole", async (zoom) => {
	const low: Box = { x: 560, y: 540, w: 220, h: 90 };
	await onNote({ canvas: true, zoom }, async ({ page }) => {
		await call(page, "pick", [], [A]);
		expect(await call(page, "tie"), "premise: the tie").toMatchObject([{ kind: "pin", image: A }]);
		await call(page, "pick", [], []);
		const start = await call<number>(page, "word", "Line 1 of"), end = await call<number>(page, "word", "Line 10 of");
		await call(page, "mark", end, start, "typing");
		await call(page, "settle", 20);
		const p = { x: (await at(page))!.left + 60, y: (await at(page))!.top + 50 };
		const stood = (await at(page))!, lines = await call(page, "lines"), line = (await call<number>(page, "lineTop", "Line 12 of"))!;
		await press(page, p, { x: p.x + PULL.x, y: p.y + PULL.y });
		near(moved(stood, (await at(page))!), lessTap(PULL), "under the held button");
		expect(await call(page, "lines"), "the text while the button is down").toEqual(lines);
		await page.mouse.up();
		await call(page, "settle", 30);
		const after = await read(page), shift = (await call<number>(page, "lineTop", "Line 12 of"))! - line, by = moved(stood, (await at(page))!);
		expect([after.mark, Math.abs(shift) > 5 * zoom], "[the mark, the card closed at the lift and moved the lines under it]").toEqual([[start, start], true]);
		near({ x: by.x, y: by.y - shift }, lessTap(PULL), "against its words", 2);
	}, [[A, low, "#ff0000"]]);
}, 120_000);

it("a mark made with the keyboard after the picture was picked goes at the next press on it, and Undo of a pull does not bring a mark back", async () => {
	await onNote({ canvas: true, zoom: 1 }, async ({ page }) => {
		const p = mid(PLACE);
		await page.mouse.click(p.x, p.y);
		const m = await markCard(page), before = await read(page);
		expect([before.picked, before.mark], "premise").toEqual([[A], [m.anchor, m.head]]);
		await page.mouse.click(p.x, p.y);
		const clicked = await read(page);
		expect([clicked.mark, clicked.picked, clicked.undo], "[mark, picked, undo steps]").toEqual([[m.head, m.head], [A], before.undo]);
		expect((await call<{ mark: number[] }>(page, "markBack")).mark, "the editor's own step back through marks does not find it").not.toEqual([m.anchor, m.head]);
		await call(page, "pick", [], []);
		const again = await markCard(page);
		await pull(page, p, PULL);
		expect((await read(page)).mark, "after the pull").toEqual([again.head, again.head]);
		await page.keyboard.press("Control+z");
		const undone = await read(page);
		expect([undone.mark, undone.boxes, undone.text === before.text], "Ctrl+Z: [mark, the picture, the text]").toEqual([[again.head, again.head], before.boxes, true]);
		await page.keyboard.press("Backspace");
		const gone = await read(page);
		expect([gone.boxes, gone.text === before.text], "Backspace: [pictures left, the text stands]").toEqual([{}, true]);
	});
}, 120_000);

it.each(ZOOMS)("the mark's end is off the screen, at zoom %d: it goes and the page stays where it is", async (zoom) => {
	await onNote({ canvas: true, zoom }, async ({ page }) => {
		const a = await call<number>(page, "word", "Line 4 of"), b = await call<number>(page, "word", "Line 58 of");
		await call(page, "mark", a, b, "typing");
		await call(page, "settle", 8);
		const before = await read(page);
		expect(before.mark, "premise: words are marked").toEqual([a, b]);
		await page.mouse.click(mid(PLACE).x, mid(PLACE).y);
		await call(page, "settle", 12);
		const after = await read(page);
		expect([after.mark, after.picked, after.scroll, after.undo, after.saves], "[mark, picked, the page, undo steps, saves]").toEqual([[b, b], [A], before.scroll, before.undo, before.saves]);
	});
}, 120_000);

it.each([0.5, 2])("a pane that is itself shown at %d times its size, as a card on Obsidian's Canvas is: the reach is a tap's on screen, and the picture goes with the pointer", async (scale) => {
	const place: Box = { x: 300, y: 120, w: 100, h: 60 };
	await onNote({ canvas: true, zoom: 1, scale }, async ({ page }) => {
		expect(await call(page, "scale"), "premise: the pane is scaled").toBeCloseTo(scale, 3);
		const p = mid(place), before = await read(page), stood = (await at(page))!;
		await press(page, p, { x: p.x + 6, y: p.y + 4 });
		near(moved(stood, (await at(page))!), { x: 0, y: 0 }, "inside a tap's reach the picture stands", 0.01);
		await page.mouse.move(p.x + PULL.x, p.y + PULL.y, { steps: 1 });
		await call(page, "settle", 4);
		near(moved(stood, (await at(page))!), lessTap(PULL), "under the held button");
		await page.mouse.up();
		const after = await read(page);
		near(moved(stood, (await at(page))!), lessTap(PULL), "after the lift");
		expect([after.picked, after.undo - before.undo], "[picked, undo steps]").toEqual([[A], 1]);
	}, [[A, place, "#ff0000"]]);
}, 120_000);

it("several words marked at once are all let go", async () => {
	await onNote({ canvas: true, zoom: 1 }, async ({ page }) => {
		const a = await call<number>(page, "word", "Line 2 of"), b = await call<number>(page, "word", "Line 4 of");
		for (const last of [b, b + 6]) {
			await call(page, "marks", [[a, a + 6], [b, last]]);
			const before = await read(page);
			expect([before.marks, before.mark], "premise: a mark, and a second one or a cursor").toEqual([2, [b, last]]);
			await page.mouse.click(mid(PLACE).x, mid(PLACE).y);
			const after = await read(page);
			expect([after.marks, after.mark, after.picked], "[cursors, the one left, picked]").toEqual([1, [last, last], [A]]);
		}
	});
}, 120_000);

it("Ctrl+C and Ctrl+X after a click on a picture, with words marked before it and without: what is copied, what is left", async () => {
	await onNote({ canvas: true, zoom: 1 }, async ({ page }) => {
		const p = mid(PLACE), seen: unknown[] = [];
		for (const key of ["Control+c", "Control+x"]) for (const marked of [true, false]) {
			await call(page, "pick", [], []);
			if (marked) await call(page, "mark", 0, 6, "typing");
			else await call(page, "mark", 6, 6, "typing");
			await page.mouse.click(p.x, p.y);
			await call(page, "clips");
			const before = await read(page);
			await page.keyboard.press(key);
			const after = await read(page), row = { key, marked, copied: await call(page, "clips"), textGone: before.text.length - after.text.length, pictures: Object.keys(after.boxes).length, picked: after.picked.length };
			console.log(`PRESS keys ${JSON.stringify(row)}`);
			seen.push([row.copied, row.textGone, row.pictures, row.picked]);
			if (row.textGone) await call(page, "undo");
		}
		expect(seen, "each time [copied, letters gone, pictures left, picked]").toEqual(Array.from({ length: 4 }, () => [[], 0, 1, 1]));
	});
}, 120_000);

it("a link under the picture is not opened by a click, by a pull or by a pull that ends on it, and opens when it is bare", async () => {
	await onNote({ canvas: true, zoom: 1 }, async ({ page }) => {
		const c = await call<R>(page, "coords", await call<number>(page, "word", "Line 3 of") + 2), p = { x: Math.round(c.left), y: Math.round((c.top + c.bottom) / 2) };
		await put(page, A, { x: p.x - 40, y: p.y - 30, w: 200, h: 100 }, "#ff0000");
		await page.mouse.click(p.x, p.y);
		await call(page, "pick", [], []);
		await pull(page, p, { x: 14, y: 2 });
		await call(page, "undo");
		await call(page, "pick", [], []);
		await pull(page, p, { x: 120, y: 90 });
		const moved = await read(page);
		expect([moved.heard, moved.picked, moved.undo > 0], "[the link heard, picked, it moved]").toEqual([[], [A], true]);
		await page.mouse.click(p.x, p.y);
		expect((await read(page)).heard, "CONTROL: the bare link").toEqual(["link"]);
	}, []);
}, 120_000);

it("the keys in an open table cell of this note stay there, and the note's own mark with them", async () => {
	await onNote({ canvas: true, zoom: 1, cell: true }, async ({ page }) => {
		const a = await call<number>(page, "word", "Line 12 of");
		await call(page, "mark", a, a + 5, "typing");
		expect(await call(page, "intoCell"), "premise: the keys are in the cell").toBe("cell");
		await page.mouse.click(mid(PLACE).x, mid(PLACE).y);
		const after = await read(page);
		expect([after.picked, after.keys, after.mark], "[picked, the keys are the note's, the mark]").toEqual([[A], false, [a, a + 5]]);
	});
}, 120_000);

describe.each(ZOOMS)("CONTROL, as before, at zoom %d", (zoom) => {
	it("a corner resizes and the Attach button ties, in one press each, and both leave marked words marked", async () => {
		await onNote({ canvas: true, zoom }, async ({ page }) => {
			const p = mid(PLACE);
			await page.mouse.click(p.x, p.y);
			const m = await markCard(page), before = await read(page), corner = { x: PLACE.x + PLACE.w + 6, y: PLACE.y + PLACE.h + 6 }, stood = (await at(page))!;
			await pull(page, corner, { x: 44, y: 26 });
			const sized = await read(page), big = (await at(page))!;
			expect([big.width > stood.width + 20, sized.mark, sized.undo - before.undo], "the corner: [wider, the mark, undo steps]").toEqual([true, [m.anchor, m.head], 1]);
			const button = { x: (big.left + big.right) / 2, y: big.bottom + 6 + 12 + 14 };
			expect(await call(page, "grip", button.x, button.y), "premise: the button is there").toBe("button");
			await page.mouse.click(button.x, button.y);
			const tied = await read(page);
			expect([tied.ties.map((t) => t.kind), tied.mark], "the button: [ties, the mark]").toEqual([["pin"], [m.anchor, m.head]]);
		});
	}, 120_000);

	it("a press with Ctrl, Shift, Alt or Meta held, or with the right button, picks nothing and moves nothing", async () => {
		await onNote({ canvas: true, zoom }, async ({ page }) => {
			const p = mid(PLACE), start = await read(page);
			for (const key of ["Control", "Shift", "Alt", "Meta"]) {
				await page.keyboard.down(key);
				await pull(page, p, PULL);
				await page.keyboard.up(key);
				const after = await read(page);
				expect([after.picked, after.boxes, after.undo], `${key}: [picked, the picture, undo steps]`).toEqual([[], start.boxes, start.undo]);
			}
			await call(page, "mark", 0, 6, "typing");
			await page.mouse.move(p.x, p.y);
			await page.mouse.down({ button: "right" });
			await page.mouse.move(p.x + PULL.x, p.y + PULL.y, { steps: 6 });
			await page.mouse.up({ button: "right" });
			const right = await read(page);
			console.log(`PRESS right button at zoom ${zoom}: 0 to 6 marked, then ${JSON.stringify(right.mark)}`);
			expect([right.picked, right.boxes, right.undo], "the right button: [picked, the picture, undo steps]").toEqual([[], start.boxes, start.undo]);
		});
	}, 120_000);

	it("a picture behind the text leaves the press to the text", async () => {
		await onNote({ canvas: true, zoom }, async ({ page }) => {
			const c = await call<R>(page, "coords", await call<number>(page, "word", "Line 10 of") + 2), p = { x: c.left, y: (c.top + c.bottom) / 2 };
			await put(page, A, { x: Math.round(p.x) - 30, y: Math.round(p.y) - 40, w: 200, h: 100 }, "#ff0000", -1);
			await call(page, "mark", 0, 6, "typing");
			const before = await read(page);
			await pull(page, p, { x: 60, y: 0 });
			const after = await read(page);
			expect([after.picked, after.boxes, after.undo, after.mark[1]! > after.mark[0]!, after.mark[0]! > before.mark[1]!], "[picked, the picture, undo steps, words marked by the pull, where it was pressed]").toEqual([[], before.boxes, before.undo, true, true]);
		}, []);
	}, 120_000);

	it("the pen draws on a picture, a finger picks none, with Pen only too, and marked words stay marked", async () => {
		for (const penOnly of [false, true]) await onNote({ canvas: true, zoom, penOnly }, async ({ page, cdp }) => {
			const p = mid(PLACE), m = await markCard(page), before = await read(page);
			await pen(page, cdp, Array.from({ length: 9 }, (_, i) => ({ x: p.x - 30 + i * 8, y: p.y + (i % 2) * 6 })));
			const drawn = await read(page);
			expect([drawn.strokes.length, drawn.picked, drawn.boxes, drawn.mark], "the pen: [strokes, picked, the picture, the mark]").toEqual([1, [], before.boxes, [m.anchor, m.head]]);
			await page.touchscreen.tap(p.x, p.y - 30);
			await page.waitForTimeout(500);
			const finger = await read(page);
			expect([finger.picked, finger.boxes, finger.strokes.length], "a finger: [picked, the picture, strokes]").toEqual([[], before.boxes, 1]);
		});
	}, 120_000);

	it("a mouse that draws draws on a picture, and marked words stay marked", async () => {
		await onNote({ canvas: true, zoom }, async ({ page }) => {
			const m = await markCard(page), before = await read(page);
			await call(page, "mouseInk", true);
			await pull(page, mid(PLACE), PULL);
			await call(page, "settle", 20);
			const after = await read(page);
			expect([after.strokes.length, after.picked, after.boxes, after.mark], "[strokes, picked, the picture, the mark]").toEqual([1, [], before.boxes, [m.anchor, m.head]]);
		});
	}, 120_000);
});
