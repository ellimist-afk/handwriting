import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import { BEHIND_PAGE } from "./noteImageBehindRig";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const lines = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i + 1} of the note, some plain words to stand beside.`).join("\n");

const PAGE_MORE = String.raw`
import { undoDepth } from "@codemirror/commands";
import { lineNumbers } from "@codemirror/view";
import { setRegularNoteZoomEnabled } from "../../src/inline/InkOverlay";
import { setMouseInk } from "../../src/inline/MouseInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
markPenHardwareSeen();
const PAGE_ID = "5c1d2a47-0b6e-4f39-9a83-2e7f6c1b9d04", rigs = [];
let heard = [], handed = 0;
inlineInk.attachHost({
	readPageId: (p) => ids.get(p) ?? null,
	claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: (key) => store.load(key),
	scheduleSidecar: (key, page) => store.schedule(key, page),
	scheduleSidecarNow: (key, page) => store.saveNow(key, page),
	watchInlineSave: (page, life) => store.watchInlineSave(page, life),
	sidecarLanded: (page) => store.hasLanded(page),
	hasQueuedWrite: (key) => store.hasQueuedWrite(key),
	notify: () => {},
});
const nameOf = (el) => (el?.tagName ? el.tagName.toLowerCase() + [...el.classList].map(c => "." + c).join("") : String(el));
for (const type of ["dragover", "drop"]) window.addEventListener(type, (e) => {
	heard.push({ type, on: nameOf(e.target), inText: rigs.some(r => r.view.contentDOM.contains(e.target)), taken: e.defaultPrevented,
		items: [...e.dataTransfer.items].map(i => i.kind + " " + i.type), files: e.dataTransfer.files.length });
});
Object.assign(window.B, {
	async mountDrop(o) {
		setPenInk(true); setScrollExpansionEnabled(!!o.canvas); setRegularNoteZoomEnabled(true); setInlineTool("pen"); setMouseInk(false);
		setInlineLassoMode(false); setAutoAttach(false); setShapeSnap(false);
		const path = noteFile.path, editor = {}, sidecar = HOME + "/" + PAGE_ID + ".json";
		if (!ids.has(path)) {
			ids.set(path, PAGE_ID);
			const saved = emptyPage(PAGE_ID); saved.surface = "inline";
			files.set(sidecar, serializePage(saved));
		}
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-live-preview is-readable-line-width";
		pane.style.cssText = "position:absolute;left:" + (o.left ?? 20) + "px;top:40px;width:900px;height:640px;overflow:hidden;background:#fff;color:#000";
		const handOn = EditorView.domEventHandlers({ drop(event, view) {
			const info = view.state.field(editorInfoField);
			handed++;
			for (const cb of events.get("editor-drop") ?? []) cb(event, info.editor, info);
			return event.defaultPrevented;
		} });
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: o.text, extensions: [history(), EditorView.lineWrapping, handOn, o.numbers ? lineNumbers() : [],
			EditorState.readOnly.of(!!o.readOnly), editorInfoField.init(() => ({ app, file: noteFile, editor })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: "640px" }, ".cm-scroller": { overflowY: "auto" } })] }) });
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		if (o.wide) {
			pane.classList.add("wide-field");
			for (const el of [sizer, container, view.contentDOM]) Object.assign(el.style, { maxWidth: "none", width: "100%", marginInline: "0" });
			document.head.appendChild(document.createElement("style")).textContent = ".wide-field.wide-field.wide-field.wide-field .cm-content > .cm-line { max-width: 400px !important; margin-inline: auto !important; }";
		}
		const title = document.createElement("div"); title.className = "inline-title"; title.textContent = "behind"; title.style.cssText = "height:40px"; title.contentEditable = "true";
		sizer.insertBefore(title, container);
		if (o.round) {
			const props = document.createElement("div"); props.className = "metadata-container"; props.style.cssText = "height:60px";
			props.innerHTML = '<div class="metadata-property" style="height:30px">tags</div><input type="text" class="metadata-input" style="display:block;width:200px;height:24px">';
			sizer.insertBefore(props, container);
			const links = document.createElement("div"); links.className = "embedded-backlinks"; links.style.cssText = "height:120px";
			links.innerHTML = '<div class="backlink-pane" style="height:120px">Linked mentions</div>';
			sizer.appendChild(links);
		}
		await settle(12);
		let overlay = null;
		for (let i = 0; i < 90 && !overlay; i++) { await frame(); overlay = overlayForActiveEditor(editor, noteFile); }
		if (!overlay) throw new Error("no overlay for " + path);
		for (let i = 0; i < 90 && !(inlineInk.isLoaded(path) && overlay.lineAnchors?.sig); i++) await frame();
		await settle(8);
		rig = { pane, view, overlay, path, pageId: PAGE_ID, editor };
		rigs.push(rig);
		view.focus();
		return this.where();
	},
	use(n) { rig = rigs[n]; return this.where(); },
	where() {
		const { view, overlay } = rig, s = view.scrollDOM, r = s.getBoundingClientRect(), k = r.width / s.offsetWidth, left = r.left + s.clientLeft * k;
		const page = overlay.regularPage ? rectOf(overlay.regularPage.el.getBoundingClientRect()) : null, text = view.contentDOM.getBoundingClientRect();
		const rows = [...view.contentDOM.querySelectorAll(".cm-line")], last = rows.at(-1).getBoundingClientRect();
		return { pane: { left, top: r.top, right: left + s.clientWidth * k, bottom: r.top + s.clientHeight * k }, text: { left: text.left, right: text.right, top: text.top, bottom: last.bottom }, line: rectOf(last),
			page, zoom: overlay.pinchScaleNow, scale: overlay.cssScale * overlay.camera.snapshot.zoom, canvas: overlay.canvasModeOn(),
			moved: [round3(overlay.inkInputPanX()), round3(overlay.inkInputPanY()), round3(s.scrollLeft), round3(s.scrollTop)], bar: r.width - s.clientWidth * k };
	},
	async zoomTo(k) {
		const o = rig.overlay;
		if (Math.abs(o.pinchScaleNow - k) > 1e-6 && !o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error("zoom refused " + k);
		let same = 0, was = "";
		for (let i = 0; i < 240 && same < 12; i++) { await frame(); const now = JSON.stringify([this.where(), !!o.pinchPreview]); same = now === was && !o.pinchPreview ? same + 1 : 0; was = now; }
		return this.where();
	},
	async rest() { return this.zoomTo(rig.overlay.pinchScaleNow); },
	async scrollTo(top) { rig.view.scrollDOM.scrollTop = top; await settle(14); return rig.view.scrollDOM.scrollTop; },
	writing() { rig.overlay.container.setAttribute("data-handwriting-input", "writing"); },
	typing() { rig.overlay.container.removeAttribute("data-handwriting-input"); },
	typingAtTheDrop() { window.addEventListener("drop", () => this.typing(), { capture: true, once: true }); },
	async thing(selector) {
		const el = rig.pane.querySelector(selector);
		for (let i = 0; i < 3; i++) { el.scrollIntoView({ block: "nearest" }); await settle(14); }
		const r = el.getBoundingClientRect();
		return { x: r.left + Math.min(30, r.width / 2), y: (r.top + r.bottom) / 2 };
	},
	pictures() {
		return inlineInk.images(rig.path).map(i => {
			const a = toScreen({ x: i.x, y: i.y }), b = toScreen({ x: i.x + i.width, y: i.y + i.height }), f = frameOf(i.id);
			return { id: i.id, w: i.width, h: i.height, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, drawn: f && f.off < 1.5 ? f.rect : null };
		});
	},
	listen() { heard = []; handed = 0; return inlineInk.images(rig.path).length; },
	async landed(want) {
		for (let i = 0; i < 400 && inlineInk.images(rig.path).length < want; i++) await frame();
		await settle(20);
	},
	heard() { return { over: heard.filter(h => h.type === "dragover").at(-1) ?? null, drop: heard.find(h => h.type === "drop") ?? null, handed, pictures: inlineInk.images(rig.path).length }; },
	steps() { return rigs.map(r => undoDepth(r.view.state)); },
});
`;

type Pt = { x: number; y: number };
type Side = { left: number; right: number; top: number; bottom: number };
type Where = { pane: Side; text: Side; line: Side; page: Side | null; zoom: number; scale: number; canvas: boolean; moved: number[]; bar: number };
type Pic = { id: string; w: number; h: number; mid: Pt; drawn: Side | null };
type Mount = { text: string; canvas?: boolean; left?: number; round?: boolean; readOnly?: boolean; numbers?: boolean; wide?: boolean };
type Heard = { on: string; inText: boolean; taken: boolean; items: string[]; files: number };
type Dropped = { over: Heard | null; drop: Heard | null; handed: number; pictures: number; came: number; went: string | null };
type Load = { files?: string[]; items?: { mimeType: string; data: string }[]; before?: () => Promise<unknown> };

const SMALL = { w: 30, h: 24 };
let browser: Browser, script: string, folder: string, png: string, csv: string;
const call = <T>(page: Page, method: string, ...args: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as any).B[m](...a), [method, args] as const) as Promise<T>;
const pictures = (page: Page) => call<Pic[]>(page, "pictures");

beforeAll(async () => {
	const b = await build({ stdin: { contents: BEHIND_PAGE + PAGE_MORE, resolveDir: here("."), loader: "ts", sourcefile: "pictureDropPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
	const os = (await import("node:os" as string)) as { tmpdir(): string };
	folder = mkdtempSync(join(os.tmpdir(), "picture-drop-"));
	png = join(folder, "small.png");
	csv = join(folder, "table.csv");
	const page = await browser.newPage();
	const bytes = await page.evaluate(({ w, h }) => {
		const c = document.createElement("canvas"); c.width = w; c.height = h;
		const g = c.getContext("2d")!; g.fillStyle = "#c02020"; g.fillRect(0, 0, w, h);
		return c.toDataURL("image/png").split(",")[1]!;
	}, SMALL);
	await page.close();
	writeFileSync(png, Uint8Array.from(atob(bytes), c => c.charCodeAt(0)));
	writeFileSync(csv, "a,b\n1,2\n");
}, 180_000);
afterAll(async () => {
	await browser?.close();
	if (folder) rmSync(folder, { recursive: true, force: true });
});

async function onNote(o: Mount, run: (page: Page, cdp: CDPSession) => Promise<void>, wide = 1200): Promise<void> {
	const context = await browser.newContext({ viewport: { width: wide, height: 800 }, hasTouch: true });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const at100 = await call<Where>(page, "mountDrop", o);
		expect([at100.zoom, at100.canvas], "premise: [zoom, Infinite canvas]").toEqual([1, !!o.canvas]);
		await call(page, "writing");
		await run(page, await context.newCDPSession(page));
		expect(errors, "page errors").toEqual([]);
	} finally { await context.close(); }
}

async function drag(page: Page, cdp: CDPSession, at: Pt, { files = [], items = [], before }: Load): Promise<Dropped> {
	let went: string | null = null;
	const gone = (frame: { url(): string }) => { if (frame === page.mainFrame()) went = frame.url(); };
	page.on("framenavigated", gone);
	try {
		const had = await call<number>(page, "listen"), data = { items, files, dragOperationsMask: 1 };
		const send = (type: "dragEnter" | "dragOver" | "drop", p: Pt) => cdp.send("Input.dispatchDragEvent", { type, x: p.x, y: p.y, data });
		await send("dragEnter", { x: at.x - 8, y: at.y });
		for (const back of [8, 4, 0]) await send("dragOver", { x: at.x - back, y: at.y });
		const { over } = await call<Dropped>(page, "heard");
		await before?.();
		await send("drop", at);
		await page.waitForTimeout(400);
		if (went !== null) return { over, drop: null, handed: 0, pictures: 0, came: 0, went };
		const { drop } = await call<Dropped>(page, "heard");
		if (drop?.taken) await call(page, "landed", had + files.length);
		else await call(page, "settle", 30);
		const now = await call<Dropped>(page, "heard");
		return { ...now, over, came: now.pictures - had, went };
	} finally { page.off("framenavigated", gone); }
}
const said = (d: Dropped) => `the file over ${d.over?.on}, ${d.over?.taken ? "taken there" : "not taken there"}; ${d.drop ? `the drop on ${d.drop.on}, ${d.drop.taken ? "" : "not "}taken` : "no drop sent"}${d.went ? `; the window went to ${d.went.split("/").at(-1)}` : ""}`;
const off = (a: number, b: number) => Math.abs(a - b);
const nearest = (at: number, from: number, to: number, mid: number, low: number, high: number) =>
	at < from ? low >= from - 0.5 && low <= from + 12 : at > to ? high <= to + 0.5 && high >= to - 12 : off(mid, at) <= 1;
function leftAlone(d: Dropped, what: string): void {
	expect([d.over?.taken, d.drop?.taken ?? false, d.came], `${what}: [taken over it, taken as it was let go, pictures that came]: ${said(d)}`).toEqual([false, false, 0]);
}

const middle = (s: Side): Pt => ({ x: (s.left + s.right) / 2, y: (s.top + s.bottom) / 2 });
const beside = (w: Where): Pt => ({ x: w.text.left - 46 * w.scale, y: middle(w.pane).y });
const MODES = [
	{ mode: "an ordinary note at 25 %", canvas: false, zoom: 0.25 },
	{ mode: "an ordinary note at 50 %", canvas: false, zoom: 0.5 },
	{ mode: "an ordinary note at 100 %", canvas: false, zoom: 1 },
	{ mode: "an ordinary note at 200 %", canvas: false, zoom: 2 },
	{ mode: "Infinite canvas at 100 %", canvas: true, zoom: 1 },
];
const PLACES: { place: string; on: number[]; short?: boolean; dark?: boolean; at: (w: Where) => Pt }[] = [
	{ place: "on the text", on: [0.5, 1, 2], at: (w) => middle(w.pane) },
	{ place: "left of the text", on: [0.5, 1, 2], at: beside },
	{ place: "right of the text", on: [0.5, 1], at: (w) => ({ x: w.text.right + 46 * w.scale, y: middle(w.pane).y }) },
	{ place: "just under the last line", on: [0.5, 1, 2], short: true, at: (w) => ({ x: middle(w.pane).x, y: w.text.bottom + 50 * w.scale }) },
	{ place: "at the pane's foot under a short text", on: [1, 2], short: true, at: (w) => ({ x: middle(w.pane).x, y: w.pane.bottom - 45 }) },
	{ place: "on the darker space left of the page", on: [0.5], dark: true, at: (w) => ({ x: w.page!.left - 60, y: middle(w.pane).y }) },
	{ place: "on the darker space right of the page", on: [0.5], dark: true, at: (w) => ({ x: w.page!.right + 60, y: middle(w.pane).y }) },
	{ place: "on the darker space under the page", on: [0.25], short: true, dark: true, at: (w) => ({ x: middle(w.pane).x, y: w.page!.bottom + 60 }) },
	{ place: "on the darker space off the page's corner", on: [0.25], short: true, dark: true, at: (w) => ({ x: w.page!.left - 60, y: w.page!.bottom + 60 }) },
];
const CELLS = MODES.flatMap(m => PLACES.filter(p => p.on.includes(m.zoom)).map(p => [`${m.mode}, a picture dropped ${p.place}`, { ...m, ...p }] as const));

it.each(CELLS)("%s: one comes there, and one Undo takes it back", async (_name, c) => {
	await onNote({ text: lines(c.short ? 6 : 80), canvas: c.canvas }, async (page, cdp) => {
		let w = await call<Where>(page, "zoomTo", c.zoom);
		if (!c.short) await call(page, "scrollTo", 300);
		if (c.zoom > 1 && c.place.startsWith("left")) {
			await page.mouse.move(middle(w.pane).x, middle(w.pane).y);
			await page.mouse.wheel(-4000, 0);
		}
		w = await call<Where>(page, "rest");
		const p = c.at(w), { pane, page: paper } = w;
		expect([p.x > pane.left + 40, p.x < pane.right - 40, p.y > pane.top + 40, p.y < pane.bottom - 40], `premise: in view ${JSON.stringify([p, w])}`).toEqual([true, true, true, true]);
		if (!c.dark && c.zoom < 1) expect(p.x > paper!.left && p.x < paper!.right && p.y < paper!.bottom, `premise: on the page ${JSON.stringify([p, w])}`).toBe(true);
		const d = await drag(page, cdp, p, { files: [png] });
		expect([d.came, d.went], `[pictures that came, where the window went]: ${said(d)}`).toEqual([1, null]);
		const inText = c.place === "on the text" || (c.place.includes("under") && d.drop!.inText);
		expect([d.drop!.inText, d.over!.taken, d.handed], `[on the text, the page said yes, handed on by the editor]: ${said(d)}`).toEqual(inText ? [true, false, 1] : [false, true, 0]);
		const [pic] = await pictures(page) as [Pic];
		expect([pic.w, pic.h, !!pic.drawn], "its own size, and drawn").toEqual([SMALL.w, SMALL.h, true]);
		const lie = JSON.stringify([pic, p, w]);
		const free = c.dark ? paper! : pane, box = pic.drawn!;
		expect([nearest(p.x, free.left, free.right, pic.mid.x, box.left, box.right), nearest(p.y, free.top, free.bottom, pic.mid.y, box.top, box.bottom)],
			`[across, down] under the pointer, or at the page's edge nearest to it ${lie}`).toEqual([true, true]);
		await call(page, "undo");
		expect((await pictures(page)).length, "one Undo takes it back").toBe(0);
	});
}, 120_000);

it.each([
	["left of the lines", (w: Where): Pt => ({ x: w.line.left - 80, y: w.line.top - 30 })],
	["right of the lines", (w: Where): Pt => ({ x: w.line.right + 80, y: w.line.top - 30 })],
	["just under the last line", (w: Where): Pt => ({ x: middle(w.line).x, y: w.line.bottom + 50 })],
])("a theme whose text field is as wide as the pane, its lines narrow in its middle: a picture dropped %s comes once, by the editor's way", async (_name, at) => {
	await onNote({ text: lines(6), wide: true }, async (page, cdp) => {
		const w = await call<Where>(page, "where"), p = at(w);
		expect([off(w.text.left, w.pane.left) <= 2, off(w.text.right, w.pane.right) <= 2, w.line.left - w.text.left > 200, w.text.right - w.line.right > 200], `premise: a wide field, narrow lines ${JSON.stringify(w)}`).toEqual([true, true, true, true]);
		const d = await drag(page, cdp, p, { files: [png] });
		expect([d.drop?.inText, d.over!.taken, d.handed, d.came], `[in the field, the page said yes, handed on by the editor, pictures]: ${said(d)}`).toEqual([true, false, 1, 1]);
		const [pic] = await pictures(page) as [Pic];
		expect([off(pic.mid.x, p.x) <= 1, off(pic.mid.y, p.y) <= 1], `its middle under the pointer ${JSON.stringify([pic, p, w])}`).toEqual([true, true]);
		await call(page, "undo");
		expect((await pictures(page)).length, "one Undo takes it back").toBe(0);
	});
}, 120_000);

it("typing: beside the text a picture is left alone, and taken again once the pen has written", async () => {
	await onNote({ text: lines(80) }, async (page, cdp) => {
		const w = await call<Where>(page, "where"), m = middle(w.pane);
		await page.mouse.click(m.x, m.y);
		leftAlone(await drag(page, cdp, beside(w), { files: [png] }), "typing");
		await call(page, "writing");
		const d = await drag(page, cdp, beside(w), { files: [png] });
		expect(d.came, `CONTROL, writing: ${said(d)}`).toBe(1);
	});
}, 120_000);

it.each([
	["a table", () => ({ files: [csv] }), ["file text/csv"]],
	["a picture and a table", () => ({ files: [png, csv] }), ["file image/png", "file text/csv"]],
	["a table and a picture", () => ({ files: [csv, png] }), ["file text/csv", "file image/png"]],
	["words", () => ({ items: [{ mimeType: "text/plain", data: "some words" }] }), ["string text/plain"]],
	["a file pulled from Obsidian's own list", () => ({ items: [{ mimeType: "text/plain", data: "[[small.png]]" }, { mimeType: "text/uri-list", data: "obsidian://open?file=small.png" }] }), ["string text/plain", "string text/uri-list"]],
] as [string, () => Load, string[]][])("%s over the page beside the text: left alone", async (_name, load, items) => {
	await onNote({ text: lines(80) }, async (page, cdp) => {
		const doc = await call<string>(page, "doc"), d = await drag(page, cdp, beside(await call<Where>(page, "where")), load());
		expect([d.over!.items, d.over!.files], "premise: over the page the browser tells the kinds and types, and no file").toEqual([items, 0]);
		leftAlone(d, "beside the text");
		if (d.went === null) expect(await call(page, "doc"), "the note's words").toBe(doc);
	});
}, 120_000);

it.each([
	["the title", ".inline-title"],
	["a property", ".metadata-property"],
	["a field", ".metadata-input"],
	["the backlinks", ".backlink-pane"],
	["the scrollbar", null],
] as [string, string | null][])("a picture over %s is left alone", async (_name, selector) => {
	await onNote({ text: lines(80), round: true }, async (page, cdp) => {
		const w = await call<Where>(page, "where");
		if (!selector) expect(w.bar, "premise: a scrollbar").toBeGreaterThan(5);
		const d = await drag(page, cdp, selector ? await call<Pt>(page, "thing", selector) : { x: w.pane.right + w.bar / 2, y: middle(w.pane).y }, { files: [png] });
		expect(d.over!.on, "premise: over it").toContain(selector ?? ".cm-scroller");
		leftAlone(d, "over it");
	});
}, 120_000);

it("a picture dropped on the numbers beside the lines comes, level with the pointer", async () => {
	await onNote({ text: lines(80), numbers: true }, async (page, cdp) => {
		const p = await call<Pt>(page, "thing", ".cm-lineNumbers .cm-gutterElement:nth-child(9)"), d = await drag(page, cdp, p, { files: [png] });
		expect(d.over!.on, "premise: over a number").toContain(".cm-gutterElement");
		expect(d.came, said(d)).toBe(1);
		expect(off((await pictures(page))[0]!.mid.y, p.y), "level with the pointer").toBeLessThanOrEqual(1);
	});
}, 120_000);

it("one note in two panes: the drop is the pane's it was let go on, one picture and one step there, and each pane goes by its own last input", async () => {
	await onNote({ text: lines(80) }, async (page, cdp) => {
		await call(page, "mountDrop", { text: lines(80), left: 950 });
		await call(page, "writing");
		const second = await call<Where>(page, "where"), first = await call<Where>(page, "use", 0), p = { x: second.text.right + 46, y: 400 };
		const d = await drag(page, cdp, p, { files: [png] });
		expect([d.came, d.handed], `[pictures, handed on by an editor]: ${said(d)}`).toEqual([1, 0]);
		expect(await call(page, "steps"), "Undo steps, the first pane and the second").toEqual([0, 1]);
		await call(page, "use", 1);
		const [pic] = await pictures(page) as [Pic];
		expect([off(pic.mid.x, p.x) <= 1, off(pic.mid.y, p.y) <= 1], `under the pointer, in the second pane ${JSON.stringify([pic, p])}`).toEqual([true, true]);
		await call(page, "typing");
		leftAlone(await drag(page, cdp, p, { files: [png] }), "the second pane is typing, the first writing");
		const other = await drag(page, cdp, beside(first), { files: [png] });
		expect([other.came, await call(page, "steps")], `the first pane, still writing: ${said(other)}`).toEqual([1, [1, 1]]);
	}, 1900);
}, 120_000);

it("a note that can not be written: nothing comes, and the window does not open the file in the note's place", async () => {
	await onNote({ text: lines(80), readOnly: true }, async (page, cdp) => {
		const d = await drag(page, cdp, beside(await call<Where>(page, "where")), { files: [png] });
		expect([d.over!.taken, d.went, d.drop?.taken, d.came], `[the page said yes, where the window went, the drop was taken, pictures]: ${said(d)}`).toEqual([true, null, true, 0]);
		expect(await call(page, "steps"), "Undo steps").toEqual([0]);
	});
}, 120_000);

it("the note turned to typing in the moment the file is let go: nothing comes, and the window does not open the file", async () => {
	await onNote({ text: lines(80) }, async (page, cdp) => {
		const d = await drag(page, cdp, beside(await call<Where>(page, "where")), { files: [png], before: () => call(page, "typingAtTheDrop") });
		expect([d.over!.taken, d.went, d.drop?.taken, d.came], `[the page said yes, where the window went, the drop was taken, pictures]: ${said(d)}`).toEqual([true, null, true, 0]);
	});
}, 120_000);
