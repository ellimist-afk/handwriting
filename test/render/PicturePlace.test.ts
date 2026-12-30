import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import { linePoints, penStroke } from "./cdpPen";
import { BEHIND_PAGE } from "./noteImageBehindRig";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const COLUMN = 700;
const lines = (n: number, words = "of the note, some plain words to stand beside.") => Array.from({ length: n }, (_, i) => `Line ${i + 1} ${words}`).join("\n");

const PAGE_MORE = String.raw`
import { undoDepth } from "@codemirror/commands";
import { setRegularNoteZoomEnabled } from "../../src/inline/InkOverlay";
import { renameOpenNote } from "../../src/inline/InkOverlayReload";
import { handlePoints, HANDLE_DRAW_PX } from "../../src/inline/LassoTransform";
import { setMouseInk } from "../../src/inline/MouseInk";
import { markPenHardwareSeen } from "../../src/inline/PenToolsMode";
import { surfaceExtents } from "../../src/inline/SurfaceExtent";
markPenHardwareSeen();
const PAGE_ID = "5c1d2a47-0b6e-4f39-9a83-2e7f6c1b9d04", rigs = [];
let onClaim = null, reportLate = 0, linesLate = false, asked = false;
inlineInk.attachHost({
	readPageId: (p) => ids.get(p) ?? null,
	claimId: async (p, id) => {
		const tell = () => { ids.set(p, id); }, write = () => { if (onClaim) onClaim(id); };
		asked = true;
		if (!reportLate) { tell(); write(); }
		else { if (!linesLate) write(); setTimeout(() => { tell(); if (linesLate) write(); }, reportLate); }
		return { pageId: id };
	},
	loadSidecar: (key) => store.load(key),
	scheduleSidecar: (key, page) => store.schedule(key, page),
	scheduleSidecarNow: (key, page) => store.saveNow(key, page),
	watchInlineSave: (page, life) => store.watchInlineSave(page, life),
	sidecarLanded: (page) => store.hasLanded(page),
	hasQueuedWrite: (key) => store.hasQueuedWrite(key),
	notify: () => {},
});
async function transfer(list) {
	const data = new DataTransfer();
	for (const p of list) data.items.add(new File([await pngBytes(p.color ?? "#c02020", p.w, p.h)], "image.png", { type: "image/png" }));
	return data;
}
async function landed(want) {
	for (let i = 0; i < 400 && inlineInk.images(rig.path).length < want; i++) await frame();
	await settle(12);
}
const shots = new Map();
Object.assign(app.vault, {
	getFileByPath: (p) => (p === noteFile.path ? noteFile : shots.get(p)?.file ?? null),
	getResourcePath: (f) => "app://0a1b2c/C:/My%20vault/" + encodeURI(f.path) + "?1766980000000",
	readBinary: async (f) => shots.get(f.path).bytes.slice(0),
});
app.metadataCache.getFirstLinkpathDest = (link) => shots.get(link)?.file ?? [...shots.values()].find((s) => s.file.name === link)?.file ?? null;
Object.assign(window.B, {
	async shot(path, w, h) {
		const name = path.split("/").pop();
		shots.set(path, { file: Object.assign(new TFile(), { path, name, extension: name.split(".").pop() }), bytes: await pngBytes("#2080c0", w, h) });
	},
	async pasteWords(text, html, want) {
		const data = new DataTransfer(), had = inlineInk.images(rig.path).length;
		if (text) data.setData("text/plain", text);
		if (html) data.setData("text/html", html);
		rig.view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
		if (want) await landed(had + want); else await settle(60);
		return rig.overlay.container.getAttribute("data-handwriting-input") ?? "typing";
	},
	async mountPlace(o) {
		setPenInk(true); setScrollExpansionEnabled(!!o.canvas); setRegularNoteZoomEnabled(o.zoomable !== false); setInlineTool("pen"); setMouseInk(false);
		setInlineLassoMode(false); setAutoAttach(false); setShapeSnap(false);
		const path = noteFile.path, editor = {}, sidecar = HOME + "/" + PAGE_ID + ".json";
		if (!o.fresh && !ids.has(path)) {
			ids.set(path, PAGE_ID);
			const saved = emptyPage(PAGE_ID); saved.surface = "inline";
			if (o.inkTo) saved.strokes = [{ id: "far-right", tool: "pen", color: "#111111", width: 2, createdAt: 0, bbox: { x: o.inkTo - 40, y: 500, width: 40, height: 10 },
				points: [{ x: o.inkTo - 40, y: 500, pressure: 0.5, t: 0 }, { x: o.inkTo, y: 510, pressure: 0.5, t: 8 }] }];
			files.set(sidecar, serializePage(saved));
		}
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-live-preview is-readable-line-width";
		pane.style.cssText = "position:absolute;left:" + (o.left ?? 20) + "px;top:40px;width:" + (o.width ?? 900) + "px;height:" + (o.height ?? 640) + "px;overflow:hidden;background:#fff;color:#000";
		if (o.rtl) pane.dir = "rtl";
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: o.text, extensions: [history(), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app, file: noteFile, editor })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: (o.height ?? 640) + "px" }, ".cm-scroller": { overflowY: "auto" } })] }) });
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		const title = document.createElement("div"); title.className = "inline-title"; title.textContent = "behind"; title.style.cssText = "height:40px";
		sizer.insertBefore(title, container);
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
	use(n) { rig = rigs[n]; rig.view.focus(); return this.where(); },
	where() {
		const { view, overlay } = rig, s = view.scrollDOM, r = s.getBoundingClientRect(), k = r.width / s.offsetWidth, left = r.left + s.clientLeft * k;
		const page = overlay.regularPage ? rectOf(overlay.regularPage.el.getBoundingClientRect()) : null, first = view.contentDOM.getBoundingClientRect();
		return { pane: { left, top: r.top, right: left + s.clientWidth * k, bottom: r.top + s.clientHeight * k }, text: { left: first.left, right: first.right, top: first.top },
			page, zoom: overlay.pinchScaleNow, scale: overlay.cssScale * overlay.camera.snapshot.zoom, canvas: overlay.canvasModeOn(),
			moved: [round3(overlay.inkInputPanX()), round3(overlay.inkInputPanY()), round3(s.scrollLeft), round3(s.scrollTop)], sideways: s.scrollWidth - s.clientWidth, bar: r.width - s.clientWidth * k, k };
	},
	async zoomTo(k) {
		const o = rig.overlay;
		if (Math.abs(o.pinchScaleNow - k) > 1e-6 && !o.zoomNoteBy(k / o.pinchScaleNow)) throw new Error("zoom refused " + k);
		let same = 0, was = "";
		for (let i = 0; i < 240 && same < 12; i++) { await frame(); const now = JSON.stringify([this.where(), !!o.pinchPreview]); same = now === was && !o.pinchPreview ? same + 1 : 0; was = now; }
		return this.where();
	},
	async rest() { await this.zoomTo(rig.overlay.pinchScaleNow); return this.where(); },
	async scrollTo(top) { rig.view.scrollDOM.scrollTop = top; await settle(14); return rig.view.scrollDOM.scrollTop; },
	writing() { rig.overlay.container.setAttribute("data-handwriting-input", "writing"); },
	pictures() {
		const o = rig.overlay, half = HANDLE_DRAW_PX / 2;
		return inlineInk.images(rig.path).map(i => {
			const a = toScreen({ x: i.x, y: i.y }), b = toScreen({ x: i.x + i.width, y: i.y + i.height }), f = frameOf(i.id);
			const hp = handlePoints(i, o.camera.snapshot.zoom, o.cssScale), p = toScreen(hp.nw), q = toScreen(hp.se);
			return { id: i.id, x: i.x, y: i.y, w: i.width, h: i.height, z: i.z, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, drawn: f && f.off < 1.5 ? f.rect : null,
				grips: { left: p.x - half, top: p.y - half, right: q.x + half, bottom: q.y + half } };
		});
	},
	async paste(list, wait = true) {
		const data = await transfer(list), had = inlineInk.images(rig.path).length;
		const e = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
		rig.view.contentDOM.dispatchEvent(e);
		if (wait) await landed(had + list.length); else await settle(60);
		return e.defaultPrevented;
	},
	async pasteFast(lists) {
		const data = await Promise.all(lists.map(transfer)), had = inlineInk.images(rig.path).length;
		for (const clipboardData of data) rig.view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
		await landed(had + lists.flat().length);
	},
	openMenu() {
		const i = info(), rows = new Map();
		const menu = { addItem(add) { let title = ""; add({ setTitle(v) { title = v; return this; }, setIcon() { return this; }, onClick(fn) { rows.set(title, fn); return this; } }); return this; } };
		for (const cb of events.get("editor-menu") ?? []) cb(menu, i.editor, i);
		rig.rows = rows;
	},
	pickRow(title) { rig.rows.get(title)(); },
	async drop(list, x, y) {
		const data = await transfer(list), had = inlineInk.images(rig.path).length, i = info();
		const e = new DragEvent("drop", { clientX: x, clientY: y, dataTransfer: data, bubbles: true, cancelable: true });
		for (const cb of events.get("editor-drop") ?? []) cb(e, i.editor, i);
		if (e.defaultPrevented) await landed(had + list.length); else await settle(60);
		return e.defaultPrevented;
	},
	landed,
	reportLate(ms, withLines = false) { reportLate = ms; linesLate = withLines; },
	async idAsked() { for (let i = 0; i < 300 && !asked; i++) await frame(); return asked; },
	reported() { return ids.has(rig.path); },
	steps() { return undoDepth(rig.view.state); },
	idLinesOnClaim() {
		const { view } = rig;
		onClaim = (id) => view.dispatch({ changes: { from: 0, insert: "---\nhandwriting-page-id: " + id + "\n---\n" } });
	},
	lay(kind, x, y, w, h) {
		const el = document.createElement("div"), host = kind === "toolbar" ? rig.view.dom.parentElement : document.body;
		const from = kind === "toolbar" ? host.getBoundingClientRect() : { left: 0, top: 0 };
		el.style.cssText = "position:absolute;z-index:50;background:#8888;left:" + (x - from.left) + "px;top:" + (y - from.top) + "px;width:" + w + "px;height:" + h + "px";
		host.appendChild(el);
	},
	async rename(to) {
		const from = noteFile.path;
		Object.assign(noteFile, { path: to, name: to, basename: to.replace(/\.md$/, "") });
		ids.set(to, ids.get(from));
		inlineInk.handleRename(from, to); surfaceExtents.handleRename(from, to); renameOpenNote(from, to);
		for (const r of rigs) r.path = to;
		await settle(12);
	},
	strokeCount() { return inlineInk.strokes(rig.path).length; },
});
`;

type Pt = { x: number; y: number };
type Side = { left: number; right: number; top: number; bottom: number };
type Where = { pane: Side; text: { left: number; right: number; top: number }; page: Side | null; zoom: number; scale: number; canvas: boolean; moved: number[]; sideways: number; bar: number; k: number };
type Pic = { id: string; x: number; y: number; w: number; h: number; z: number; mid: Pt; drawn: Side | null; grips: Side };
type Size = { w: number; h: number };
type Mount = { text: string; canvas?: boolean; zoomable?: boolean; fresh?: boolean; rtl?: boolean; left?: number; width?: number; height?: number; inkTo?: number; dots?: number };

let browser: Browser, script: string;
const call = <T>(page: Page, method: string, ...args: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as any).B[m](...a), [method, args] as const) as Promise<T>;
const pictures = (page: Page) => call<Pic[]>(page, "pictures");
const where = (page: Page) => call<Where>(page, "where");
const world = (page: Page, p: Pt) => call<Pt>(page, "world", p);
const screen = (page: Page, w: Pt) => call<Pt>(page, "screen", w);
const SMALL: Size = { w: 30, h: 24 };

beforeAll(async () => {
	const b = await build({ stdin: { contents: BEHIND_PAGE + PAGE_MORE, resolveDir: here("."), loader: "ts", sourcefile: "picturePlacePage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: here("./iphoneObsidianStub.ts") } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
}, 180_000);
afterAll(async () => { await browser?.close(); });

async function onNote(o: Mount, run: (page: Page, at100: Where, cdp: CDPSession) => Promise<void>): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, hasTouch: true, deviceScaleFactor: o.dots ?? 1 });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0"></body>`);
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
		await page.addScriptTag({ content: script });
		const at100 = await call<Where>(page, "mountPlace", o);
		expect([at100.zoom, at100.canvas], "premise: [zoom, Infinite canvas]").toEqual([1, !!o.canvas]);
		await call(page, "writing");
		await run(page, at100, await context.newCDPSession(page));
		expect(errors, "page errors").toEqual([]);
	} finally { await context.close(); }
}

async function only(page: Page, what: string): Promise<Pic> {
	const all = await pictures(page);
	expect(all.length, `${what}: pictures on the note`).toBe(1);
	expect(all[0]!.drawn, `${what}: drawn at its place`).not.toBeNull();
	await call(page, "undo");
	expect((await pictures(page)).length, `${what}: one Undo takes it back`).toBe(0);
	return all[0]!;
}
function near(got: Pt, want: Pt, what: string, by = 1): void {
	expect([Math.abs(got.x - want.x) <= by, Math.abs(got.y - want.y) <= by], `${what}: middle at ${JSON.stringify(got)}, pointer at ${JSON.stringify(want)}`).toEqual([true, true]);
}
function whole(pic: Pic, pane: Side, what: string): void {
	const g = pic.grips;
	expect([g.left >= pane.left - 0.5, g.top >= pane.top - 0.5, g.right <= pane.right + 0.5, g.bottom <= pane.bottom + 0.5],
		`${what}: its corner squares ${JSON.stringify(g)} in the pane ${JSON.stringify(pane)} [left, top, right, bottom]`).toEqual([true, true, true, true]);
}
const middle = (s: Side): Pt => ({ x: (s.left + s.right) / 2, y: (s.top + s.bottom) / 2 });
async function sideways(page: Page, w: Where, dx: number): Promise<Where> {
	const m = middle(w.pane);
	await page.mouse.move(m.x, m.y);
	await page.mouse.wheel(dx, 0);
	return call<Where>(page, "rest");
}

const MODES = [
	{ name: "an ordinary note, its zoom off, at 100 %", canvas: false, zoomable: false, zoom: 1 },
	{ name: "an ordinary note at 50 %", canvas: false, zoomable: true, zoom: 0.5 },
	{ name: "an ordinary note at 100 %", canvas: false, zoomable: true, zoom: 1 },
	{ name: "an ordinary note at 200 %", canvas: false, zoomable: true, zoom: 2 },
	{ name: "Infinite canvas at 50 %", canvas: true, zoomable: true, zoom: 0.5 },
	{ name: "Infinite canvas at 100 %", canvas: true, zoomable: true, zoom: 1 },
	{ name: "Infinite canvas at 200 %", canvas: true, zoomable: true, zoom: 2 },
];

it.each(MODES)("$name: dropped or pasted left and right of the text, a picture's middle is under the pointer", async (m) => {
	await onNote({ text: lines(80), canvas: m.canvas, zoomable: m.zoomable }, async (page) => {
		let w = await call<Where>(page, "zoomTo", m.zoom);
		await call(page, "scrollTo", 300);
		for (const side of ["left", "right"] as const) {
			if (m.zoom > 1) w = await sideways(page, w, side === "left" ? -4000 : m.canvas ? 400 : 4000);
			w = await where(page);
			if (m.zoom > 1 && side === (m.canvas ? "left" : "right")) {
				expect(Math.abs(w.text[side] - w.pane[side]), `the pane ends at the text's ${side} edge ${JSON.stringify(w)}`).toBeLessThan(3);
				continue;
			}
			const y = (await world(page, middle(w.pane))).y, p = await screen(page, { x: side === "left" ? -46 : COLUMN + 46, y });
			const reach = SMALL.w / 2 * w.scale + 12.5;
			expect([p.x > w.pane.left + reach, p.x < w.pane.right - reach, side === "left" ? p.x < w.text.left : p.x > w.text.right], `premise: ${side} of the text and in view ${JSON.stringify([p, w])}`).toEqual([true, true, true]);
			expect(await call(page, "drop", [SMALL], p.x, p.y), "the drop is the page's").toBe(true);
			const dropped = await only(page, `drop ${side}`);
			near(dropped.mid, p, `drop ${side}`);
			expect([dropped.w, dropped.h], "its own size").toEqual([SMALL.w, SMALL.h]);
			await page.mouse.move(p.x - 30, p.y - 20);
			await page.mouse.move(p.x, p.y);
			expect(await call(page, "paste", [SMALL]), "the paste is the page's").toBe(true);
			near((await only(page, `paste ${side}`)).mid, p, `paste ${side}`);
		}
	});
}, 120_000);

it.each(MODES.filter(m => m.canvas || m.zoom > 1))("$name: with the page moved sideways a picture lands under the pointer", async (m) => {
	await onNote({ text: lines(80), canvas: m.canvas, zoomable: m.zoomable }, async (page) => {
		const before = await call<Where>(page, "zoomTo", m.zoom);
		await call(page, "scrollTo", 300);
		const w = await sideways(page, before, 260);
		expect(Math.abs(w.text.left - before.text.left) > 60, `premise: the page moved ${JSON.stringify([before.text, w.text, w.moved])}`).toBe(true);
		const m0 = middle(w.pane), p = { x: m0.x - 70, y: m0.y + 40 };
		await call(page, "drop", [SMALL], p.x, p.y);
		near((await only(page, "drop")).mid, p, "drop");
		await page.mouse.move(p.x, p.y);
		await call(page, "paste", [SMALL]);
		near((await only(page, "paste")).mid, p, "paste");
	});
}, 120_000);

it.each(MODES)("$name: a picture has its own size, made smaller only to half the pane or 320 px, and until all of it is in view and fits the page", async (m) => {
	await onNote({ text: lines(80), canvas: m.canvas, zoomable: m.zoomable }, async (page, at100) => {
		await call(page, "zoomTo", m.zoom);
		await call(page, "scrollTo", 300);
		const w = await where(page), pageWide = at100.pane.right - at100.pane.left, p = middle(w.pane);
		await page.mouse.move(p.x, p.y);
		const sizes: [string, Size][] = [["very wide", { w: 4000, h: 500 }], ["very tall", { w: 300, h: 4000 }], ["tiny", { w: 3, h: 2 }], ["wider than the text", { w: 800, h: 60 }]];
		for (const [name, own] of sizes) {
			await call(page, "paste", [own]);
			const pic = await only(page, name);
			expect(pic.w / pic.h / (own.w / own.h), `${name}: its proportions`).toBeCloseTo(1, name === "tiny" ? 1 : 2);
			whole(pic, w.pane, name);
			if (!m.canvas) expect(pic.w, `${name}: no wider than the page`).toBeLessThanOrEqual(pageWide);
			const room = { w: m.canvas ? w.pane.right - w.pane.left : Math.min(w.pane.right - w.pane.left, pageWide * w.scale), h: w.pane.bottom - w.pane.top };
			const most = { w: Math.max((w.pane.right - w.pane.left) / 2, 320), h: Math.max((w.pane.bottom - w.pane.top) / 2, 320) }, on = { w: pic.w * w.scale, h: pic.h * w.scale };
			expect([on.w <= most.w + 1, on.h <= most.h + 1], `${name}: at most half the pane, or 320 px ${JSON.stringify([on, most])}`).toEqual([true, true]);
			const full = Math.abs(pic.w - own.w) < 0.02 || on.w > most.w - 1 || on.h > most.h - 1 || pic.grips.right - pic.grips.left > room.w - 6 || pic.grips.bottom - pic.grips.top > room.h - 6;
			expect(full, `${name}: no smaller than it has to be ${JSON.stringify([pic, room, most])}`).toBe(true);
			expect(pic.w, `${name}: never larger than its own size`).toBeLessThanOrEqual(own.w);
		}
	});
}, 120_000);

it.each([1, 1.5, 2])("the screen scaled by %f: one dot of a small picture is one dot of the screen, pasted or dropped", async (dots) => {
	await onNote({ text: lines(80), dots }, async (page) => {
		await call(page, "scrollTo", 300);
		const own = { w: 300, h: 210 };
		await call(page, "paste", [own]);
		const pasted = await only(page, "paste");
		await call(page, "drop", [own], 300, 300);
		const dropped = await only(page, "drop");
		for (const pic of [pasted, dropped]) {
			expect([pic.w * dots, pic.h * dots].map(v => Math.round(v * 10) / 10), "its dots on the screen").toEqual([300, 210]);
			expect(Math.abs((pic.drawn!.right - pic.drawn!.left) * dots - 300), "as it is drawn").toBeLessThan(1);
		}
	});
}, 120_000);

const NAME = "05 as 1.5.5 drew it.png", SHOT = "160 checks/" + NAME, OTHER_SHOT = "my shots/cat & dog.png";
const LINK = `![[${NAME}]]`, VAULT = "app://0a1b2c/C:/My%20vault/", ADDRESS = VAULT + "160%20checks/05%20as%201.5.5%20drew%20it.png?1766980000000";
const copied = (body: string) => `<!-- obsidian --><p>${body}</p>`;
const NAMED = `<span class="internal-embed" src="${NAME}" alt="${NAME}">${NAME}</span>`;
async function withShots(page: Page): Promise<string> {
	await call(page, "shot", SHOT, 120, 80);
	await call(page, "shot", OTHER_SHOT, 90, 60);
	await call(page, "shot", "160 checks/ink.block-1.svg", 90, 60);
	await call(page, "scrollTo", 300);
	await page.mouse.move(300, 260);
	return call<string>(page, "doc");
}

it.each<[string, string, string, [number, number][]]>([
	["a click on a picture in the note and Ctrl+C", LINK, "", [[120, 80]]],
	["a picture in the note selected as text and Ctrl+C", LINK, copied(NAMED), [[120, 80]]],
	["two pictures selected as text and Ctrl+C", LINK + LINK, copied(NAMED + NAMED), [[120, 80], [120, 80]]],
	["Ctrl+C on a picture written the other way", "![](05%20as%201.5.5%20drew%20it.png)", "", [[120, 80]]],
	["the same selected as text", "![](05%20as%201.5.5%20drew%20it.png)", copied(`<span class="internal-embed" src="${NAME}"></span>`), [[120, 80]]],
	["Ctrl+C on a picture with a width", `![[${NAME}|300]]`, "", [[120, 80]]],
	["the same selected as text", `![[${NAME}|300]]`, copied(`<span class="internal-embed" src="${NAME}" alt="${NAME}" width="300">300</span>`), [[120, 80]]],
	["html alone, the picture's address in the vault", "", `<img src="${ADDRESS}">`, [[120, 80]]],
	["html alone, with words for the picture and a style sheet", "", `<meta charset="utf-8"><style>p { margin: 0; }</style><p><img alt="a bill for two cats" src="${ADDRESS}"></p>`, [[120, 80]]],
	["html beside the address as text", ADDRESS, `<img src="${ADDRESS}">`, [[120, 80]]],
	["html with two pictures of the vault", "", `<p><img src="${ADDRESS}"></p><p><img src="${VAULT}my%20shots/cat%20&amp;%20dog.png?1"></p>`, [[120, 80], [90, 60]]],
])("%s, pasted after a stroke: the page has the picture, under the mouse, and the note has no link", async (_name, text, html, sizes) => {
	await onNote({ text: lines(80) }, async (page) => {
		const doc = await withShots(page), steps = await call<number>(page, "steps");
		expect(await call(page, "pasteWords", text, html, sizes.length), "the note's last input").toBe("writing");
		const all = await pictures(page);
		expect(all.map(pic => [pic.w, pic.h])).toEqual(sizes);
		expect(all.every(pic => pic.drawn), "each drawn at its place").toBe(true);
		near(all[0]!.mid, { x: 300, y: 260 }, "the first");
		expect([await call(page, "doc") === doc, await call<number>(page, "steps") - steps], "[the note's text as before, undo steps]").toEqual([true, 1]);
		await call(page, "undo");
		expect((await pictures(page)).length, "one Undo takes back all of the paste").toBe(0);
	});
}, 120_000);

it.each([
	["a picture and the word behind it", LINK + "bright", copied(NAMED + "bright")],
	["a whole line with a picture in it", `By eight the market is loud ${LINK} in thin lines.`, copied(`By eight the market is loud ${NAMED} in thin lines.`)],
	["html with a word and a picture", "", `<p>My cat <img src="${ADDRESS}"></p>`],
	["html with a picture alone, and words as text", "My cat", `<img src="${ADDRESS}">`],
	["html with a picture on the web", "", "<img src=\"https://example.com/160%20checks/05%20as%201.5.5%20drew%20it.png\">"],
	["html with one of the vault and one on the web", "", `<img src="${ADDRESS}"><img src="https://example.com/cat.png">`],
	["html with a picture of another vault", "", `<img src="${ADDRESS.replace("My%20vault", "Other%20vault")}">`],
	["html with a picture that is gone", "", `<img src="${VAULT}160%20checks/gone.png?1">`],
	["html with a block's own picture", "", `<img src="${VAULT}160%20checks/ink.block-1.svg?1">`],
	["html with a picture and a film", "", `<img src="${ADDRESS}"><video src="${VAULT}cat.mp4"></video>`],
	["html with a broken address", "", `<img src="${VAULT}160%checks.png">`],
])("%s, pasted after a stroke: Obsidian's, and typing", async (_name, text, html) => {
	await onNote({ text: lines(80) }, async (page) => {
		const doc = await withShots(page);
		expect(await call(page, "pasteWords", text, html, 0), "the note's last input").toBe("typing");
		expect([(await pictures(page)).length, await call(page, "doc")], "[pictures, the note's text]").toEqual([0, text + doc]);
	});
}, 120_000);

it("while typing: a picture's link goes in the text, and html with its address is Obsidian's", async () => {
	await onNote({ text: lines(80) }, async (page) => {
		const doc = await withShots(page);
		await page.mouse.click(300, 260);
		expect([await call(page, "pasteWords", LINK, "", 0), await call(page, "pasteWords", "", `<img src="${ADDRESS}">`, 0)]).toEqual(["typing", "typing"]);
		const now = await call<string>(page, "doc");
		expect([(await pictures(page)).length, now.length - doc.length, now.includes(LINK)], "[pictures, letters more, the link]").toEqual([0, LINK.length, true]);
	});
}, 120_000);

it.each(MODES)("$name: no farther left than the pane shows at 100 %, on an ordinary note no farther right than the page", async (m) => {
	await onNote({ text: lines(80), canvas: m.canvas, zoomable: m.zoomable }, async (page, at100) => {
		const y0 = middle(at100.pane).y, left = (await world(page, { x: at100.pane.left, y: y0 })).x, right = (await world(page, { x: at100.pane.right, y: y0 })).x;
		expect(left, "premise: blank page left of the text").toBeLessThan(-60);
		await call(page, "zoomTo", m.zoom);
		await call(page, "scrollTo", 300);
		for (const side of ["left", "right"] as const) {
			let w = await where(page);
			if (m.zoom > 1) w = await sideways(page, w, side === "left" ? -4000 : 4000);
			const p = { x: side === "left" ? w.pane.left + 3 : w.pane.right - 3, y: middle(w.pane).y };
			await call(page, "drop", [SMALL], p.x, p.y);
			const pic = await only(page, side);
			whole(pic, w.pane, side);
			expect(Math.abs(pic.mid.y - p.y) <= 1, "level with the pointer").toBe(true);
			const reach = 14, atPane = side === "left" ? Math.abs(pic.grips.left - w.pane.left) <= 4 : Math.abs(pic.grips.right - w.pane.right) <= 4;
			if (side === "left") {
				expect(pic.x, "not left of the pane's edge at 100 %").toBeGreaterThanOrEqual(left - 0.1);
				expect(atPane || pic.x <= left + reach, `the nearest place on the page ${JSON.stringify([pic, left])}`).toBe(true);
			} else if (!m.canvas) {
				expect(pic.x + pic.w, "not right of the page").toBeLessThanOrEqual(right + 0.1);
				expect(atPane || pic.x + pic.w >= right - reach, `the nearest place on the page ${JSON.stringify([pic, right])}`).toBe(true);
			} else expect(atPane, `no right edge on Infinite canvas ${JSON.stringify([pic, w.pane])}`).toBe(true);
		}
	});
}, 120_000);

it("a wide picture and a mixed batch pasted at 50 % never make an ordinary note scroll sideways at 100 %", async () => {
	await onNote({ text: lines(80) }, async (page, at100) => {
		expect(at100.sideways, "premise").toBeLessThanOrEqual(1);
		const w = await call<Where>(page, "zoomTo", 0.5);
		await call(page, "paste", [{ w: 4000, h: 500 }]);
		await call(page, "drop", [SMALL, { w: 2600, h: 300 }], w.pane.right - 20, middle(w.pane).y);
		const all = await pictures(page);
		expect([all.length, all[1]!.x === all[2]!.x], "[pictures, the batch has one left edge]").toEqual([3, true]);
		const back = await call<Where>(page, "zoomTo", 1);
		expect(back.sideways, "sideways room at 100 %").toBeLessThanOrEqual(1);
		await call(page, "scrollTo", 0);
		for (const pic of await pictures(page)) expect([pic.grips.left >= at100.pane.left - 0.5, pic.grips.right <= at100.pane.right + 0.5], `its corner squares at 100 % ${JSON.stringify(pic.grips)}`).toEqual([true, true]);
	});
}, 120_000);

it("a page made wider by old ink far right: a picture is still no wider than the page at 100 %, and the ink stays", async () => {
	await onNote({ text: lines(80), inkTo: 1200 }, async (page, at100) => {
		const ink = await call<string>(page, "strokesJson");
		expect(await call(page, "strokeCount"), "premise: the ink is on the note").toBe(1);
		const w = await call<Where>(page, "zoomTo", 0.5), wide = at100.pane.right - at100.pane.left;
		expect(w.page && w.page.right - w.page.left > wide / 2 + 60, `premise: a wider page ${JSON.stringify(w)}`).toBe(true);
		await call(page, "paste", [{ w: 4000, h: 500 }]);
		const [pic] = await pictures(page) as [Pic];
		expect([pic.w <= wide - 20, pic.w > wide - 40], `as wide as the page at 100 % takes ${JSON.stringify([pic, wide])}`).toEqual([true, true]);
		expect(await call(page, "strokesJson")).toBe(ink);
	});
}, 120_000);

it("a drop under the foot of a short, zoomed-out page lands on the page", async () => {
	await onNote({ text: lines(6) }, async (page) => {
		const w = await call<Where>(page, "zoomTo", 0.25);
		expect(w.page && w.page.bottom < w.pane.bottom - 60, `premise: darker space under the page ${JSON.stringify(w)}`).toBe(true);
		await call(page, "drop", [SMALL], middle(w.pane).x, w.pane.bottom - 8);
		const pic = await only(page, "drop");
		expect([pic.drawn!.bottom <= w.page!.bottom + 0.5, pic.drawn!.bottom >= w.page!.bottom - 12], `at the page's foot ${JSON.stringify([pic.drawn, w.page])}`).toEqual([true, true]);
		for (let i = 0; i < 3; i++) await call(page, "drop", [SMALL], middle(w.pane).x, w.pane.bottom - 8);
		let after = await call<Where>(page, "rest"), all = await pictures(page);
		const lie = () => JSON.stringify(all.map(one => [one.x - all[0]!.x, one.y - all[0]!.y].map(v => Math.round(v * 10) / 10)));
		for (const [i, one] of all.slice(1).entries()) expect(one.y - all[i]!.y, `an equal one is under the one before it, [right, down] of the first ${lie()}`).toBeGreaterThanOrEqual(15.9);
		expect(after.page!.bottom, "the page grew under the last one").toBeGreaterThanOrEqual(all[2]!.drawn!.bottom - 0.5);
		for (let i = 0; i < 2; i++) await call(page, "drop", [SMALL], middle(w.pane).x, w.pane.bottom - 8);
		after = await call<Where>(page, "rest");
		all = await pictures(page);
		const close = all.flatMap((a, i) => all.slice(i + 1).filter(b => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) < 15.4));
		expect([all.length, close.length], `[pictures, pairs nearer than a step], [right, down] of the first ${lie()}`).toEqual([5, 0]);
		expect(after.page!.bottom, "the page grew under all of them").toBeGreaterThanOrEqual(Math.max(...all.map(one => one.drawn!.bottom)) - 0.5);
	});
}, 120_000);

it.each([1, 0.5])("a drop on the title stands at the first line, never above it, at zoom %f", async (zoom) => {
	await onNote({ text: lines(80) }, async (page) => {
		const w = await call<Where>(page, "zoomTo", zoom), p = { x: middle(w.pane).x, y: w.text.top - 10 * zoom };
		expect(p.y > w.pane.top, "premise: the title is in view").toBe(true);
		await call(page, "drop", [SMALL], p.x, p.y);
		const pic = await only(page, "drop");
		expect([pic.y, Math.abs(pic.mid.x - p.x) <= 1], "[its top, under the pointer across]").toEqual([0, true]);
	});
}, 120_000);

const AT: Pt = { x: 300, y: 260 }, OTHER: Pt = { x: 620, y: 420 }, AWAY: Pt = { x: 1100, y: 740 };
async function pen(page: Page, cdp: CDPSession, p: Pt): Promise<void> {
	await penStroke(cdp, linePoints(p, { x: p.x + 1, y: p.y }, 2));
	await page.waitForTimeout(450);
	await call(page, "settle", 6);
}
type Act = (page: Page, cdp: CDPSession) => Promise<void>;
const POINTERS: [string, "middle" | Pt, Act][] = [
	["the mouse never moved since the note opened", "middle", async () => {}],
	["the mouse over the page", AT, async (page) => { await page.mouse.move(AT.x, AT.y); }],
	["the mouse went on to a sidebar", "middle", async (page) => { await page.mouse.move(AT.x, AT.y); await page.mouse.move(AWAY.x, AWAY.y); }],
	["the mouse over the toolbar", "middle", async (page) => { await call(page, "lay", "toolbar", AT.x - 50, AT.y - 20, 100, 40); await page.mouse.move(OTHER.x, OTHER.y); await page.mouse.move(AT.x, AT.y); }],
	["a window came over the page under a mouse that did not move", "middle", async (page) => { await page.mouse.move(AT.x, AT.y); await call(page, "lay", "window", 100, 100, 600, 400); }],
	["the mouse on the scrollbar", "middle", async (page) => { const w = await where(page); expect(w.bar, "premise: a scrollbar").toBeGreaterThan(5); await page.mouse.move(AT.x, AT.y); await page.mouse.move(w.pane.right + w.bar / 2, AT.y); }],
	["the pen wrote, no mouse", AT, async (page, cdp) => { await pen(page, cdp, AT); }],
	["the pen drew a long line, no mouse: where it ended", AT, async (page, cdp) => { await penStroke(cdp, linePoints({ x: OTHER.x, y: AT.y }, AT, 12)); await page.waitForTimeout(450); await call(page, "settle", 6); }],
	["the pen wrote after the mouse stood elsewhere on the page", AT, async (page, cdp) => { await page.mouse.move(OTHER.x, OTHER.y); await pen(page, cdp, AT); }],
	["the pen only hovered", "middle", async (page, cdp) => { for (const p of linePoints(OTHER, AT, 5)) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, button: "none", buttons: 0, pointerType: "pen", force: 0 }); }],
	["the pen wrote, then the mouse went to the toolbar", AT, async (page, cdp) => { await pen(page, cdp, AT); await call(page, "lay", "toolbar", OTHER.x - 50, OTHER.y - 20, 100, 40); await page.mouse.move(OTHER.x, OTHER.y); }],
	["a finger touched the page", AT, async (page) => { await page.touchscreen.tap(AT.x, AT.y); await page.waitForTimeout(400); }],
	["a click on the page, then the mouse left it", AT, async (page) => { await page.mouse.click(AT.x, AT.y); await page.mouse.move(AWAY.x, AWAY.y); }],
	["a finger touched, then the page scrolled 100 px", { x: AT.x, y: AT.y - 100 }, async (page) => { await page.touchscreen.tap(AT.x, AT.y); await page.waitForTimeout(400); await call(page, "scrollTo", 400); }],
	["a finger touched a place that scrolled out of view", "middle", async (page) => { await page.touchscreen.tap(AT.x, AT.y); await page.waitForTimeout(400); await call(page, "scrollTo", 1100); }],
	["the note was renamed under the mouse", "middle", async (page) => { await page.mouse.move(AT.x, AT.y); await call(page, "rename", "renamed.md"); }],
];
it.each(POINTERS)("a paste, %s", async (_name, want, act) => {
	await onNote({ text: lines(80) }, async (page, _at100, cdp) => {
		await call(page, "scrollTo", 300);
		await act(page, cdp);
		await call(page, "writing");
		expect(await call(page, "paste", [SMALL])).toBe(true);
		near((await only(page, "paste")).mid, want === "middle" ? middle((await where(page)).pane) : want, "paste", 1.5);
	});
}, 120_000);

it("typing: a pasted or dropped picture stays Obsidian's", async () => {
	await onNote({ text: lines(80) }, async (page) => {
		await page.mouse.click(AT.x, AT.y);
		await call(page, "paste", [SMALL], false);
		expect(await call(page, "drop", [SMALL], AT.x, AT.y), "the drop is left alone").toBe(false);
		expect((await pictures(page)).length).toBe(0);
	});
}, 120_000);

it("Insert image from the right-click menu lands at the right-click, from the command as a paste; the right-click still finds a picture to send behind", async () => {
	await onNote({ text: lines(80) }, async (page) => {
		const choose = async (open: () => Promise<unknown>, then: () => Promise<void>) => {
			const [chooser] = await Promise.all([page.waitForEvent("filechooser"), open()]);
			await then();
			await chooser.element().evaluate(async (el) => {
				const c = document.createElement("canvas"); c.width = 60; c.height = 40; c.getContext("2d")!.fillRect(0, 0, 60, 40);
				const png = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png")), data = new DataTransfer();
				data.items.add(new File([png!], "image.png", { type: "image/png" }));
				(el as HTMLInputElement).files = data.files;
				el.dispatchEvent(new Event("change"));
			});
			await call(page, "landed", 1);
		};
		const spot = { x: 80, y: 300 };
		await page.mouse.click(spot.x, spot.y, { button: "right" });
		await call(page, "openMenu");
		await page.mouse.move(OTHER.x, OTHER.y);
		await choose(() => call(page, "pickRow", "Insert image"), () => page.mouse.move(AT.x, AT.y));
		near((await only(page, "menu")).mid, spot, "menu");
		await page.mouse.move(AT.x, AT.y);
		await choose(() => call(page, "command", "insert-picture", true), () => page.mouse.move(OTHER.x, OTHER.y));
		const [pic] = await pictures(page);
		near(pic!.mid, AT, "command");
		await page.mouse.click(OTHER.x, OTHER.y, { button: "right" });
		expect((await call<{ rows: string[] }>(page, "menu")).rows, "a right-click beside it").not.toContain("Send image behind text");
		await page.mouse.click(AT.x, AT.y, { button: "right" });
		expect((await call<{ ran: boolean }>(page, "menu", "Send image behind text")).ran, "a right-click on it").toBe(true);
		expect((await pictures(page)).map(i => [i.id === pic!.id, i.z < 0])).toEqual([[true, true]]);
	});
}, 120_000);

it("three small ones dropped near the foot: all in view, one under the other at one left edge, one Undo for all", async () => {
	await onNote({ text: lines(80) }, async (page, at100) => {
		await call(page, "scrollTo", 300);
		const steps = await call<number>(page, "steps");
		await call(page, "drop", [{ w: 60, h: 40 }, { w: 90, h: 50 }, { w: 40, h: 30 }], 400, at100.pane.bottom - 6);
		const all = await pictures(page), [a, b, c] = all as [Pic, Pic, Pic];
		expect(all.length).toBe(3);
		for (const pic of all) whole(pic, at100.pane, `one of three ${pic.w}`);
		expect([Math.abs(a.mid.x - 400) <= 1, a.x === b.x, b.x === c.x], "[under the pointer across, one left edge]").toEqual([true, true, true]);
		expect([b.y - a.y, c.y - b.y].map(v => Math.round(v * 10) / 10), "steps down").toEqual([56, 66]);
		expect(c.grips.bottom, "no farther up than it has to be").toBeGreaterThan(at100.pane.bottom - 6);
		expect(await call<number>(page, "steps") - steps, "undo steps").toBe(1);
		await call(page, "undo");
		expect((await pictures(page)).length).toBe(0);
	});
}, 120_000);

it("four that do not fit in the pane together: the first in view under the pointer, the others under it, none on another", async () => {
	await onNote({ text: lines(80), height: 600 }, async (page, at100) => {
		await call(page, "scrollTo", 300);
		expect(Math.round(at100.pane.bottom - at100.pane.top), "premise: the pane's height").toBe(600);
		const p = { x: 420, y: at100.pane.bottom - 160 }, own = { w: 300, h: 200 };
		await call(page, "drop", [own, own, own, own], p.x, p.y);
		const all = await pictures(page);
		expect(all.map(i => [i.w, i.h]), "each its own size").toEqual([[300, 200], [300, 200], [300, 200], [300, 200]]);
		whole(all[0]!, at100.pane, "the first");
		near(all[0]!.mid, p, "the first");
		expect(all.slice(1).map((pic, i) => [pic.x === all[0]!.x, Math.round((pic.y - all[i]!.y) * 10) / 10]), "[one left edge, 16 px apart]").toEqual([[true, 216], [true, 216], [true, 216]]);
	});
}, 120_000);

it.each([1, 0.5])("a right-to-left note, at zoom %f: a drop left and right of the text lands under the pointer", async (zoom) => {
	const hebrew = lines(60, "\u05e9\u05d5\u05e8\u05d4 \u05e9\u05dc \u05d4\u05e4\u05ea\u05e7 \u05e2\u05dd \u05de\u05dc\u05d9\u05dd");
	await onNote({ text: hebrew, rtl: true }, async (page) => {
		await call(page, "zoomTo", zoom);
		const w = await where(page), y = middle(w.pane).y;
		for (const p of [{ x: w.text.left - 46 * zoom, y }, { x: w.text.right + 46 * zoom, y }]) {
			expect([p.x > w.pane.left + 25, p.x < w.pane.right - 25], `premise: in view ${JSON.stringify([p, w])}`).toEqual([true, true]);
			await call(page, "drop", [SMALL], p.x, p.y);
			near((await only(page, "drop")).mid, p, "drop");
		}
	});
}, 120_000);

it("one note in two panes of different widths: the picture goes by the pane it was pasted in", async () => {
	await onNote({ text: lines(80), left: 0, width: 760 }, async (page) => {
		const narrow = await call<Where>(page, "mountPlace", { text: lines(80), left: 780, width: 400 }), wideAt = { x: 300, y: 300 }, narrowAt = { x: 900, y: 300 };
		await call(page, "writing");
		await page.mouse.move(narrowAt.x, narrowAt.y);
		await call(page, "paste", [SMALL]);
		near((await only(page, "the mouse over this pane")).mid, narrowAt, "the mouse over this pane");
		await call(page, "paste", [{ w: 2000, h: 200 }]);
		const pic = await only(page, "wide, in the narrow pane");
		whole(pic, narrow.pane, "wide, in the narrow pane");
		expect(pic.w, "320 px, more than half of the narrow pane and less than half of the other").toBeCloseTo(320, 1);
		await page.mouse.move(wideAt.x, wideAt.y);
		await call(page, "paste", [SMALL]);
		near((await only(page, "the mouse over the other pane")).mid, middle(narrow.pane), "the mouse over the other pane", 1.5);
		await call(page, "use", 0);
		await call(page, "writing");
		await call(page, "paste", [SMALL]);
		near((await only(page, "back in the first pane")).mid, wideAt, "back in the first pane");
	});
}, 120_000);

it.each([["a saved note", false], ["a note with no page ID yet", true]] as const)("%s: the same picture pasted three times fast, the mouse still: all three come, 16 px right and down of each other, each its own Undo step", async (_name, fresh) => {
	await onNote({ text: lines(80), fresh }, async (page) => {
		await call(page, "scrollTo", 300);
		if (fresh) await call(page, "idLinesOnClaim");
		await page.mouse.move(AT.x, AT.y);
		const steps = await call<number>(page, "steps");
		await call(page, "pasteFast", [[SMALL], [SMALL], [SMALL]]);
		const all = await pictures(page);
		expect(all.length, "pictures on the note").toBe(3);
		near(all[0]!.mid, AT, "the first");
		expect(all.slice(1).map((pic, i) => [pic.x - all[i]!.x, pic.y - all[i]!.y].map(v => Math.round(v * 10) / 10)), "steps right and down").toEqual([[16, 16], [16, 16]]);
		expect(all.every(pic => pic.drawn), "each drawn at its place").toBe(true);
		if (!fresh) expect(await call<number>(page, "steps") - steps, "undo steps").toBe(3);
		for (const left of [2, 1, 0]) {
			await call(page, "undo");
			expect((await pictures(page)).length, "one Undo takes back one paste").toBe(left);
		}
	});
}, 120_000);

it("the pen's first stroke of a note and a paste at once: the picture waits for the page ID and comes where the pen lifted, the stroke stays", async () => {
	await onNote({ text: lines(80), fresh: true }, async (page, _at100, cdp) => {
		await call(page, "scrollTo", 300);
		await call(page, "idLinesOnClaim");
		await call(page, "reportLate", 3000, true);
		await penStroke(cdp, linePoints({ x: AT.x + 60, y: AT.y }, AT, 6));
		expect(await call(page, "idAsked"), "premise: the pen asked for the ID").toBe(true);
		const before = await world(page, AT);
		expect([await call(page, "reported"), await call(page, "strokeCount")], "premise: [the ID is reported, strokes]").toEqual([false, 1]);
		await call(page, "paste", [SMALL]);
		const after = await world(page, AT), [pic] = await pictures(page);
		expect([await call(page, "reported"), await call(page, "strokeCount"), (await pictures(page)).length], "[the ID is reported, strokes, pictures]").toEqual([true, 1, 1]);
		expect(Math.abs(after.y - before.y), `premise: the page moved under it ${JSON.stringify([before, after])}`).toBeGreaterThan(20);
		near(pic!.mid, AT, "paste", 1.5);
		await call(page, "undo");
		expect([(await pictures(page)).length, await call(page, "strokeCount")], "one Undo takes back the picture alone").toEqual([0, 1]);
	});
}, 120_000);

it.each(MODES)("$name: equal pictures dropped in the bottom right corner lie 16 px under each other, never exactly on another, and the page grows below for them", async (m) => {
	await onNote({ text: lines(6), canvas: m.canvas, zoomable: m.zoomable }, async (page) => {
		let w = await call<Where>(page, "zoomTo", m.zoom);
		if (m.zoom > 1) w = await sideways(page, w, 4000);
		const p = { x: w.pane.right - 3, y: w.pane.bottom - 3 };
		for (let i = 0; i < 3; i++) await call(page, "drop", [SMALL], p.x, p.y);
		const all = await pictures(page);
		expect(all.map((pic, i) => [Math.round((pic.x - all[0]!.x) * 10) / 10, Math.round((pic.y - all[0]!.y) * 10) / 10, i]), "[right, down] of the first").toEqual([[0, 0, 0], [0, 16, 1], [0, 32, 2]]);
		const foot = await screen(page, { x: all[2]!.x, y: all[2]!.y + SMALL.h }), now = await where(page);
		await call(page, "scrollTo", now.moved[3]! + (foot.y - middle(now.pane).y) / now.k);
		w = await call<Where>(page, "rest");
		const last = (await pictures(page))[2]!;
		whole(last, w.pane, "the last one, scrolled down to");
		if (w.page) expect(w.page.bottom, "the page's foot is under it").toBeGreaterThanOrEqual(last.drawn!.bottom - 0.5);
	});
}, 120_000);

it("a note with no page ID yet, Obsidian slow to report the new one: a second picture pasted as soon as the first is there comes too, under its own pointer", async () => {
	await onNote({ text: lines(80), fresh: true }, async (page) => {
		await call(page, "scrollTo", 300);
		await call(page, "idLinesOnClaim");
		await call(page, "reportLate", 15_000);
		await page.mouse.move(AT.x, AT.y);
		await call(page, "paste", [SMALL]);
		expect([(await pictures(page)).length, await call(page, "reported")], "premise: [pictures, the ID is reported]").toEqual([1, false]);
		await page.mouse.move(OTHER.x, OTHER.y);
		await call(page, "paste", [SMALL]);
		const all = await pictures(page);
		expect([all.length, await call(page, "reported")], "[pictures, the ID is reported]").toEqual([2, false]);
		near(all[0]!.mid, AT, "the first");
		near(all[1]!.mid, OTHER, "the second");
		await call(page, "undo");
		expect((await pictures(page)).map(pic => pic.id), "one Undo takes back the second alone").toEqual([all[0]!.id]);
	});
}, 120_000);

it("the first picture of a note: its page ID's lines come in above the text, and the picture is still under the pointer", async () => {
	await onNote({ text: lines(80), fresh: true }, async (page) => {
		await call(page, "scrollTo", 300);
		await call(page, "idLinesOnClaim");
		await page.mouse.move(AT.x, AT.y);
		const before = await world(page, AT);
		await call(page, "paste", [SMALL]);
		expect(((await call<string>(page, "doc")).match(/handwriting-page-id/g) ?? []).length, "the note got its page ID").toBe(1);
		const after = await world(page, AT), [pic] = await pictures(page);
		expect(Math.abs(after.y - before.y), `premise: the page moved under the pointer ${JSON.stringify([before, after])}`).toBeGreaterThan(20);
		near(pic!.mid, AT, "paste");
	});
}, 120_000);
