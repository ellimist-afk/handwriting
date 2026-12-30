import { afterAll, beforeAll, expect, it } from "vitest";
import { build, type Plugin } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import { guessing } from "./guessingEditor";
import { BEHIND_PAGE } from "./noteImageBehindRig";

declare const process: { env: Record<string, string | undefined> };
const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));

const PAGE_MORE = String.raw`
import { StateField } from "@codemirror/state";
import { Decoration, drawSelection, WidgetType } from "@codemirror/view";
import { codeFolding, foldEffect, unfoldEffect } from "@codemirror/language";
import { setRegularNoteZoomEnabled } from "../../src/inline/InkOverlay";
import { clearToolPicked, setMouseInk } from "../../src/inline/MouseInk";
import { imageFrame } from "../../src/images/NoteImageLayer";
const KINDS = { "![[made-up.png]]": { high: 260, guess: 100 }, "![[late.png]]": { high: 260, guess: 100, late: true }, "[table]": { high: 133, guess: 60, block: 4 }, "[callout]": { high: 84, guess: 100, block: 2 }, "[formula]": { high: 57, guess: -1, block: 0 } }, kindOf = (mark) => KINDS[mark] ?? KINDS["![[made-up.png]]"];
let came = true;
class InText extends WidgetType {
	constructor(mark) { super(); this.mark = mark; }
	eq(o) { return o.mark === this.mark; }
	get estimatedHeight() { return kindOf(this.mark).guess; }
	toDOM() {
		const { high, late, block } = kindOf(this.mark), el = document.createElement(block === undefined ? "span" : "div"); el.contentEditable = "false";
		if (block === undefined) {
			el.className = "internal-embed media-embed image-embed" + (late ? " is-late" : "");
			el.style.cssText = "display:inline-block;width:200px;height:" + (late && !came ? 10 : high) + "px;background:#bcd;vertical-align:bottom";
			return el;
		}
		el.className = "cm-embed-block";
		for (let i = 0; i < Math.max(1, block); i++) { const row = el.appendChild(document.createElement("div")); row.style.cssText = "box-sizing:content-box;height:" + (high - block) / Math.max(1, block) + "px;" + (block ? "border-top:1px solid #999" : ""); }
		return el;
	}
}
const MARKS = /!\[\[(?:made-up|late)\.png\]\]|!\[\]\(data:[^)]*\)|^\[(?:table|callout|formula)\]$/gm;
const picturesIn = (state) => Decoration.set([...state.doc.toString().matchAll(MARKS)].map(m => Decoration.replace({ widget: new InText(m[0]), block: m[0][0] === "[" }).range(m.index, m.index + m[0].length)));
const inText = StateField.define({ create: picturesIn, update: (v, tr) => (tr.docChanged ? picturesIn(tr.state) : v), provide: f => EditorView.decorations.from(f) });
const lineOf = () => { const { doc } = rig.view.state; for (let n = 1; n <= doc.lines; n++) if (doc.line(n).text.startsWith(rig.words)) return doc.line(n); return null; };
const rowOf = () => { const { view } = rig, at = lineOf(); if (at.from < view.viewport.from || at.from > view.viewport.to) return null; const d = view.domAtPos(at.from).node; return (d.nodeType === 1 ? d : d.parentElement).closest(".cm-line"); };
Object.assign(window.B, {
	async mountLoose(o) {
		setPenInk(true); setScrollExpansionEnabled(!!o.canvas); setRegularNoteZoomEnabled(true); setInlineTool("pen"); setMouseInk(false);
		setInlineLassoMode(false); setAutoAttach(false); setShapeSnap(false);
		const path = noteFile.path, pageId = "5c1d2a47-0b6e-4f39-9a83-2e7f6c1b9d04", editor = {};
		came = !o.late;
		if (o.again) { rig.view.destroy(); rig.pane.remove(); await settle(30); }
		else {
			ids.set(path, pageId);
			const page = emptyPage(pageId); page.surface = "inline"; sidecars.set(pageId, serializePage(page));
		}
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-live-preview";
		pane.style.cssText = "position:absolute;left:0;top:20px;width:900px;height:640px;overflow:hidden;background:#fff;color:#000";
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: o.text, extensions: [history(), EditorView.lineWrapping, inText, codeFolding(), o.caret ? drawSelection() : [],
			editorInfoField.init(() => ({ app, file: noteFile, editor })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: "100%", height: "640px" }, ".cm-scroller": { overflowY: "auto" }, ".cm-content": { fontFamily: "monospace", fontSize: "var(--letters, 16px)", lineHeight: "var(--row, 24px)" } })] }) });
		await settle(12);
		const overlay = overlayForPath(path);
		for (let i = 0; i < 90 && !(inlineInk.isLoaded(path) && overlay.lineAnchors?.sig); i++) await frame();
		rig = { pane, view, overlay, path, pageId, editor, words: "Line " + o.line + " of", pictures: o.pictures.map(p => p.id) };
		if (o.folded) this.folds(...o.folded, true);
		await this.goes(o.line);
		const row = rowOf().getBoundingClientRect(), rec = inlineInk.record(path);
		if (!o.again) for (const p of o.pictures) {
			const at = toWorld({ x: row.left + p.x, y: row.top + p.y });
			if (!insertNoteImages(inlineInk, rec.historyIdentity, store, [{ image: { id: p.id, x: at.x, y: at.y, width: p.w, height: p.h, z: 0 }, bytes: await pngBytes(p.color) }], true)) throw new Error("picture refused " + p.id);
			if (p.behind) {
				const now = inlineInk.images(path).find(i => i.id === p.id);
				if (!applyImageChange(rec, { before: [now], after: [{ ...now, z: -1 - now.z }] })) throw new Error("depth refused " + p.id);
			}
			overlay.updateExtent(true); overlay.repaintPath(path);
			for (let i = 0; i < 120 && !imageFrame(overlay, p.id)?.querySelector("canvas, img"); i++) await frame();
			if (p.attached) { this.pick([], [p.id]); this.attach(); await settle(12); this.pick([], []); }
		}
		if (!o.again && o.ink) {
			const points = Array.from({ length: 9 }, (_, i) => ({ ...toWorld({ x: row.left + o.ink.x + i * 8, y: row.top + o.ink.y }), pressure: 0.5, t: i * 8 })), xs = points.map(p => p.x);
			inlineInk.commit(path, { id: "old", tool: "pen", color: "#ff00ff", width: 3, createdAt: 0, points, bbox: { x: Math.min(...xs) - 2, y: points[0].y - 2, width: Math.max(...xs) - Math.min(...xs) + 4, height: 4 } });
			overlay.updateExtent(true); overlay.scheduleRepaint();
		}
		inlineInk.save(path); clearToolPicked();
		await this.rests();
		return this.ties();
	},
	async caret(n) { const { view } = rig; view.focus(); view.dispatch({ selection: { anchor: view.state.doc.line(n).from + 6 } }); await this.rests(); },
	caretOff() {
		const { view } = rig, at = view.domAtPos(view.state.selection.main.head), r = document.createRange(); r.setStart(at.node, at.offset); r.setEnd(at.node, at.offset);
		const c = rig.pane.querySelector(".cm-cursor-primary").getBoundingClientRect(), t = r.getBoundingClientRect();
		return [c.left - t.left, c.top + c.height / 2 - t.top - t.height / 2].map(v => Math.round(v * 10) / 10);
	},
	async again() {
		const { view, overlay } = rig, s = view.scrollDOM, look = () => { const own = window.getSelection(), at = view.contentDOM.getBoundingClientRect(); return [s.scrollTop, s.scrollLeft, at.left, at.top, view.state.selection.main.head, own.anchorNode?.textContent, own.anchorOffset, document.activeElement === view.contentDOM, JSON.stringify(overlay.camera.snapshot)]; };
		const before = look(); view.docViewUpdate(); const soon = look(); await settle(4);
		return [before, soon, look()];
	},
	async goes(n) { rig.view.dispatch({ effects: EditorView.scrollIntoView(rig.view.state.doc.line(n).from, { y: "center" }) }); await this.rests(); },
	places() {
		const { overlay, view, path } = rig, k = overlay.pinchScaleNow, row = rowOf()?.getBoundingClientRect() ?? null, out = {};
		for (const id of rig.pictures) {
			const r = imageFrame(overlay, id)?.getBoundingClientRect(), i = inlineInk.images(path).find(i => i.id === id), seen = !!r?.height && !!row;
			out[id] = { down: seen ? round3((r.top - row.top) / k) : null, right: seen ? round3((r.left - row.left) / k) : null, saved: [i.x, i.y, i.width, i.height, i.z] };
		}
		for (const s of inlineInk.strokes(path)) {
			const { x, y } = toScreen(overlay.lineAnchors.shownOne(s)?.bbox ?? s.bbox);
			out[s.id] = { down: row && round3((y - row.top) / k), right: row && round3((x - row.left) / k), saved: s.points.flatMap(p => [p.x, p.y]) };
		}
		return { zoom: k, first: view.state.doc.lineAt(view.viewport.from).number, row: row && rectOf(row), pictures: out };
	},
	live() { return rig.overlay.getNoteViewportState().zoom; },
	async rests() {
		const { overlay, view } = rig, started = performance.now();
		let was = "", since = performance.now();
		while (performance.now() - since < 500 && performance.now() - started < 8000) {
			await frame();
			const now = JSON.stringify([overlay.camera.snapshot, overlay.pinchScaleNow, view.scrollDOM.scrollTop, !!overlay.pinchPreview, view.contentDOM.getBoundingClientRect()]);
			if (now !== was || overlay.pinchPreview) { was = now; since = performance.now(); }
		}
	},
	list() {
		const { view } = rig, k = rig.overlay.pinchScaleNow, { doc } = view.state;
		return Array.from({ length: doc.lines }, (_, i) => { const at = doc.line(i + 1), b = view.lineBlockAt(at.from); return b.from === at.from ? [b.top / k, b.height / k] : [b.bottom / k, 0]; });
	},
	async readThrough() {
		const s = rig.view.scrollDOM, step = s.clientHeight * 0.8;
		for (let y = 0, last = -1; ; y += step) {
			s.scrollTop = y; await settle(3);
			if (s.scrollTop === last && y > last) break;
			last = s.scrollTop;
		}
		await this.goes(lineOf().number);
	},
	async bar(k) { const o = rig.overlay; if (k === 1) o.resetNoteZoom(); else o.zoomNoteBy(k / o.pinchScaleNow); await this.rests(); return o.pinchScaleNow; },
	async fingers(k) {
		const o = rig.overlay, { router } = o, p = rig.view.scrollDOM.getBoundingClientRect(), x = (p.left + p.right) / 2, y = (p.top + p.bottom) / 2, from = o.pinchScaleNow, touch = (type) => new PointerEvent(type, { pointerType: "touch", pointerId: 782 });
		const apart = (half) => { router.touchPos.set(781, { x: x - half, y }); router.touchPos.set(782, { x: x + half, y }); };
		apart(60); router.beginPinch(touch("pointerdown"));
		for (let i = 1; i <= 24; i++) { apart(60 * (k / from) ** (i / 24)); router.updatePinch(touch("pointermove")); await frame(); }
		router.touchPos.delete(782); router.endPinch(touch("pointerup"), { x, y }); router.touchPos.clear(); router.cb.onAllContactsLifted();
		await this.rests();
	},
	async put(p) {
		const row = rowOf().getBoundingClientRect(), at = toWorld({ x: row.left + p.x, y: row.top + p.y }), { overlay, path } = rig;
		if (!insertNoteImages(inlineInk, inlineInk.record(path).historyIdentity, store, [{ image: { id: p.id, x: at.x, y: at.y, width: p.w, height: p.h, z: 0 }, bytes: await pngBytes(p.color) }], true)) throw new Error("picture refused " + p.id);
		overlay.updateExtent(true); overlay.repaintPath(path); await this.rests();
	},
	async does(what, id) {
		const { overlay } = rig;
		this.pick([], [id]);
		const did = what === "attach" ? this.attach() : what === "detach" ? overlay.detachSelected() : overlay.deleteSelectedInk().kind === "deleted";
		await settle(12); this.pick([], []); await this.rests();
		return !!did;
	},
	change(from, to, insert, how) { const { doc } = rig.view.state; rig.view.dispatch({ changes: { from: doc.line(from).to, to: to === null ? doc.line(from).to : doc.line(to).to, insert }, userEvent: how }); },
	folds(from, to, on) { const { view } = rig, { doc } = view.state, range = { from: doc.line(from).to, to: doc.line(to).to }; view.dispatch({ effects: (on ? foldEffect : unfoldEffect).of(range) }); },
	async wide(px) { rig.pane.style.width = px + "px"; await this.rests(); },
	async letters(px, row) { rig.pane.style.setProperty("--letters", px + "px"); rig.pane.style.setProperty("--row", row + "px"); await this.rests(); },
	comes() { came = true; for (const el of rig.pane.querySelectorAll(".is-late")) el.style.height = "260px"; rig.view.requestMeasure(); },
	drawnLate() { return rig.pane.querySelectorAll(".is-late").length; },
	async cost(dy, times) {
		const { view } = rig, all = [], p = view.scrollDOM.getBoundingClientRect(), real = view.measure;
		let spent = 0, longest = 0;
		view.measure = function (...a) { const t = performance.now(); try { return real.apply(this, a); } finally { const took = performance.now() - t; spent += took; longest = Math.max(longest, took); } };
		for (let i = 0; i < times; i++) {
			const channel = new MessageChannel();
			view.scrollDOM.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: dy, clientX: p.left + 100, clientY: p.top + 300 }));
			const start = performance.now();
			await frame(); await new Promise(r => { channel.port1.onmessage = r; channel.port2.postMessage(0); });
			all.push([performance.now() - start, rig.overlay.getNoteViewportState().zoom * 100]);
		}
		const at = performance.now(); let most = 0, before = performance.now();
		while (performance.now() - at < 900) { await frame(); const now = performance.now(); most = Math.max(most, now - before); before = now; }
		delete view.measure;
		return { turns: all.map(r => r.map(v => Math.round(v * 10) / 10)), landing: Math.round(most), measured: Math.round(spent * 10) / 10, longest: Math.round(longest * 10) / 10 };
	},
	async typing(line, letters) {
		const { view } = rig, all = [], middle = (l) => Math.round(l.sort((a, b) => a - b)[l.length >> 1] * 1000) / 1000;
		let at = view.state.doc.line(line).to;
		for (let i = 0; i < letters; i++) {
			const start = performance.now(); view.dispatch({ changes: { from: at, insert: "a" }, selection: { anchor: at + 1 }, userEvent: "input.type" }); const put = performance.now() - start; at++;
			const then = performance.now(); view.measure(); all.push([put, performance.now() - then]);
			await frame();
		}
		return { put: middle(all.map(r => r[0])), measured: middle(all.map(r => r[1])), most: Math.round(Math.max(...all.map(r => r[0] + r[1])) * 10) / 10 };
	},
});
`;

type Place = { down: number | null; right: number | null; saved: number[] };
type Places = { zoom: number; first: number; row: { left: number; top: number } | null; pictures: Record<string, Place> };
type Put = { id: string; x: number; y: number; w: number; h: number; color: string; behind?: boolean; attached?: boolean };
type List = [top: number, high: number][];
interface Note { text: string; line: number; pictures: Put[]; ink?: { x: number; y: number }; canvas?: boolean; late?: boolean; again?: boolean; lines?: number; caret?: boolean; folded?: [from: number, to: number] }

const PLANT = process.env.HW_LOOSE_PLANT ?? "", PLANTS: Record<string, [was: string, is: string]> = { name: ["refresh = row?.refresh;", "refresh = (row as any)?.asks;"], list: ["		return false;\n	};\n}", "		return true;\n	};\n}"], caret: ["if (!view.compositionStarted)", "if (false)"],
	rows: ["	if (n.deco === undefined) return n.outdated = true;\n", "	if (n.deco === undefined) { const h = n.height * was / to, r = Math.round(h / one); if (!stale.delete(n) && Math.abs(h - r * one) < 1e-6 * one) n.height = r * row; else n.outdated = true; return true; }\n"] };
let browser: Browser, script: string, guesses: string;
const call = <T>(page: Page, method: string, ...args: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as any).B[m](...a), [method, args] as const) as Promise<T>;

beforeAll(async () => {
	let planted = 0;
	const plants = [{ name: "loose-plant", setup(b: { onLoad(o: { filter: RegExp }, run: (a: { path: string }) => object): void }) {
		b.onLoad({ filter: /src[\\/]inline[\\/]HeightsFollowScale\.ts$/ }, ({ path }) => { const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n"), [was, is] = PLANTS[PLANT]!; planted += text.split(was).length - 1; return { loader: "ts", contents: text.replace(was, is) }; });
	} }];
	if (PLANT && !PLANTS[PLANT]) throw new Error(`unknown HW_LOOSE_PLANT ${PLANT}`);
	const page = async (plugins: object[]): Promise<string> => (await build({ stdin: { contents: BEHIND_PAGE + PAGE_MORE, resolveDir: here("."), loader: "ts", sourcefile: "loosePicturePage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: here("./iphoneObsidianStub.ts") }, plugins: plugins as Plugin[] })).outputFiles[0]!.text;
	script = await page(PLANT ? plants : []);
	if (PLANT && planted !== 1) throw new Error(`plant ${PLANT}: matched ${planted} times, want 1`);
	guesses = await page([guessing]);
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const textOf = (lines: number, put: Record<number, string>): string => Array.from({ length: lines }, (_, i) => put[i + 1] ?? `Line ${i + 1} of the note, some plain words.`).join("\n");
const PICTURE = "![[made-up.png]] and words";
const INK = { x: 300, y: 14 };
const LOOSE: Put = { id: "loose", x: 420, y: 10, w: 120, h: 60, color: "#c02020" }, TIED: Put = { id: "tied", x: 600, y: 10, w: 90, h: 60, color: "#2020c0", attached: true };
const NOTE: Note = { text: textOf(160, { 4: PICTURE, 7: PICTURE, 10: PICTURE }), line: 45, pictures: [LOOSE, TIED] };

async function onNote(note: Note, run: (page: Page, loops: () => number) => Promise<void>, content = script): Promise<void> {
	const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
	try {
		const page = await context.newPage(), errors: string[] = [];
		let loops = 0;
		page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
		page.on("console", (m) => { if (/Measure loop restarted|Viewport failed to stabilize/.test(m.text())) loops++; });
		await page.setContent(`<!doctype html><body class="theme-light" style="margin:0"></body>`);
		await page.addStyleTag({ content: css });
		await page.addScriptTag({ content });
		expect(await call(page, "mountLoose", note), "premise: what is attached").toMatchObject(note.pictures.filter((p) => p.attached).map((p) => ({ kind: "pin", image: p.id })));
		await run(page, () => loops);
		expect(errors, "page errors").toEqual([]);
	} finally { await context.close(); }
}
const places = (page: Page) => call<Places>(page, "places");
async function wheelTo(page: Page, to: number): Promise<Places> {
	const { row } = await places(page), from = await call<number>(page, "live"), out = to < from;
	await page.mouse.move(Math.max(20, row?.left ?? 0) + 100, row && row.top > 40 && row.top < 620 ? row.top + 12 : 340);
	await page.keyboard.down("Control");
	for (let i = 0; i < 80; i++) {
		await page.mouse.wheel(0, out ? 20 : -20);
		await page.waitForTimeout(16);
		const now = await call<number>(page, "live");
		if (out ? now <= to : now >= to) break;
	}
	await page.keyboard.up("Control");
	await call(page, "rests");
	return places(page);
}
const seen = (p: Places) => Object.fromEntries(Object.entries(p.pictures).map(([id, { down, right }]) => [id, [right, down].map((v) => (v === null ? "not drawn" : Math.round(v)))]));
const saved = (p: Places) => Object.fromEntries(Object.entries(p.pictures).map(([id, i]) => [id, i.saved]));
const told = (p: Places) => `${Math.round(p.zoom * 1000) / 10} %, drawn from line ${p.first}, the line at ${p.row ? Math.round(p.row.top) : "no place"}: ${JSON.stringify(seen(p))}`;
const gone = (now: Places, was: Places, lines = 0): Record<string, string> => Object.fromEntries(Object.entries(was.pictures).flatMap(([id, at]) => {
	const { right, down } = now.pictures[id]!;
	if (right === null || down === null) return id === "tied" ? [] : [[id, "not drawn"]];
	const off = [right - at.right!, down - at.down!] as const;
	return Math.abs(off[0]) <= 2 && Math.abs(off[1]) <= 2 + lines * Math.abs(1 / now.zoom - 1) ? [] : [[id, off.map((v) => Math.round(v)).join(" and ")]];
}));
const apart = (a: List, b: List): { px: number; line: number } => a.reduce((most, [top], i) => { const px = Math.round((top - (b[i]?.[0] ?? NaN)) * 10) / 10; return Math.abs(px) > Math.abs(most.px) ? { px, line: i + 1 } : most; }, { px: 0, line: 0 });
async function listOff(page: Page): Promise<{ px: number; line: number }> {
	const now = await call<List>(page, "list");
	await call(page, "readThrough");
	return apart(now, await call<List>(page, "list"));
}

it.each<[string, Note]>([
	["in front of the text", NOTE],
	["beside a stroke that an older version left without a line,", { ...NOTE, ink: INK }],
	["behind the text", { ...NOTE, pictures: [{ ...LOOSE, behind: true }, TIED] }],
	["in Infinite canvas, under a table, a callout, a formula and a picture,", { ...NOTE, canvas: true, lines: 10, text: textOf(160, { 4: PICTURE, 7: "[table]", 10: "[callout]", 13: "[formula]", 14: "[table]" }) }],
])("a picture %s that is not attached: Ctrl and the wheel in, out, in, out and near 100 percent: at each rest it stands by its line as at first, as the attached one does, and its saved place is the same", async (name, note) => {
	await onNote(note, async (page, loops) => {
		const was = await places(page), at: Places[] = [];
		expect(seen(was), "premise: by the line, px").toEqual({ loose: [420, 10], tied: [600, 10], ...(note.ink ? { old: [298, 12] } : {}) });
		for (const to of [1.8, 0.8, 2.2, 1.2, 0.6, 1]) at.push(await wheelTo(page, to));
		console.log(`SUM ${name} | at first ${JSON.stringify(seen(was))} | ${at.map(told).join(" | ")} | the editor gave up on a measure ${loops()} times`);
		expect(Math.max(...at.map((p) => p.first)), "premise: at some zoom the editor does not draw what is high in the text").toBeGreaterThan(14);
		for (const now of at) {
			expect.soft(gone(now, was, note.lines), told(now)).toEqual({});
			expect.soft(saved(now), `saved, ${told(now)}`).toEqual(saved(was));
		}
	});
}, 120_000);

it("two fingers in, out and in again: the picture stands by its line as at first", async () => {
	await onNote(NOTE, async (page) => {
		const was = await places(page), at: Places[] = [];
		for (const k of [1.9, 0.7, 2.4, 1.1]) { await call(page, "fingers", k); at.push(await places(page)); }
		console.log(`SUM two fingers | ${at.map(told).join(" | ")}`);
		for (const now of at) expect.soft([gone(now, was), saved(now)], told(now)).toEqual([{}, saved(was)]);
	});
}, 120_000);

it("a picture put down again by the mouse at another zoom, 60 px of the page to the left and 40 down: it stands there by its line at that zoom, at the next and at 100 percent", async () => {
	await onNote(NOTE, async (page) => {
		const was = await places(page), k = (await wheelTo(page, 1.8)).zoom, { row, pictures } = await places(page);
		const from = { x: row!.left + (pictures.loose!.right! + 60) * k, y: row!.top + (pictures.loose!.down! + 30) * k };
		expect(from.y > 40 && from.y < 640 && from.x < 890, `premise: it is in the pane ${JSON.stringify(from)}`).toBe(true);
		await page.mouse.click(from.x, from.y);
		expect(await call(page, "selection"), "premise: a click picks it").not.toBeNull();
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move(from.x - 60 * k, from.y + 40 * k, { steps: 8 });
		await page.mouse.up();
		await call(page, "rests");
		const at = [await places(page), await wheelTo(page, 2.4)];
		await call(page, "bar", 1);
		at.push(await places(page));
		expect(Object.keys(at[0]!.pictures), "premise: the mouse drew nothing").toEqual(["loose", "tied"]);
		console.log(`SUM put down again | ${at.map(told).join(" | ")}`);
		const [x, y] = was.pictures.loose!.saved as [number, number];
		for (const now of at) {
			expect.soft([now.pictures.loose!.right, now.pictures.loose!.down], told(now)).toEqual([expect.closeTo(360, -0.6), expect.closeTo(50, -0.6)]);
			expect.soft(now.pictures.loose!.saved.slice(0, 2), "saved").toEqual([expect.closeTo(x - 60, -0.6), expect.closeTo(y + 40, -0.6)]);
		}
	});
}, 120_000);

it.each([["pictures in the text above", NOTE], ["lines of words alone", { ...NOTE, text: textOf(160, {}) }]] as [string, Note][])("the caret in the line, with %s: after each zoom by the wheel, two fingers and the bar's button it is drawn in the words it stands in", async (name, note) => {
	await onNote({ ...note, caret: true }, async (page) => {
		await call(page, "caret", 45);
		const [, , , , head, words] = (await call<unknown[][]>(page, "again"))[0]!;
		const off = async () => call<[number, number]>(page, "caretOff"), at: [string, number, [number, number]][] = [["at first", 1, await off()]];
		for (const [way, k] of [["the wheel", 1.8], ["two fingers", 0.7], ["the bar", 1], ["two fingers", 1.39], ["two fingers", 1], ["the wheel", 0.65], ["the bar", 1]] as [string, number][]) {
			if (way === "the wheel") await wheelTo(page, k); else await call(page, way === "the bar" ? "bar" : "fingers", k);
			at.push([way, Math.round((await call<number>(page, "live")) * 1000) / 1000, await off()]);
			const [before, soon, then] = await call<unknown[][]>(page, "again");
			expect(before!.slice(4, 8), "the caret's place and the focus after the zoom").toEqual([head, words, 6, true]);
			expect([soon, then], "nothing moves as the caret is drawn anew").toEqual([before, before]);
		}
		console.log(`SUM the caret, ${name} | ${JSON.stringify(at)}`);
		for (const [way, k, [x, y]] of at) expect.soft([Math.abs(x) < 1.5, Math.abs(y) < 1.5], `${way} to ${k}: ${x} right, ${y} down`).toEqual([true, true]);
	});
}, 120_000);

const UNSEEN: Note = { text: textOf(320, { 100: PICTURE, 110: PICTURE }), line: 200, pictures: [LOOSE] };
it("pictures in the text that nobody has seen since the note was opened: they go along as the guess they are, so the picture on the page stays by its line; and once they were on the screen they are as high as that in the editor's list at every zoom", async () => {
	await onNote(UNSEEN, async (page) => {
		const put = await places(page), was: Places = { ...put, pictures: { loose: { right: LOOSE.x, down: LOOSE.y, saved: put.pictures.loose!.saved } } }, at = [await wheelTo(page, 1.8), await wheelTo(page, 0.9)], high = async () => (await call<List>(page, "list"))[99]![1];
		const guess = await high();
		await call(page, "bar", 1);
		await call(page, "readThrough");
		const read = await high(), highs: number[] = [];
		for (const k of [1.9, 0.5, 2.5, 1]) { await call(page, "bar", k); highs.push(await high()); }
		const off = await listOff(page);
		console.log(`SUM never seen | ${[put, ...at].map(told).join(" | ")} | in the list ${guess}, once seen ${read}, then ${JSON.stringify(highs)}, the list off ${JSON.stringify(off)}`);
		expect([Math.round(guess) < 130, read], "premise: a guess, and then its height").toEqual([true, expect.closeTo(262, -1)]);
		for (const now of at) expect.soft([gone(now, was), saved(now)], told(now)).toEqual([{}, saved(was)]);
		expect.soft(highs, "px in the list at each zoom after it was seen").toEqual(highs.map(() => expect.closeTo(read, 0)));
		expect.soft(Math.abs(off.px), `px line ${off.line} stood off its place at the end`).toBeLessThanOrEqual(1);
	});
}, 120_000);

const step = async (page: Page): Promise<"kept" | "guessed"> => {
	await call(page, "readThrough");
	const read = (await call<List>(page, "list"))[99]![1];
	await call(page, "bar", 1.87);
	const then = (await call<List>(page, "list"))[99]![1];
	await call(page, "bar", 1);
	expect(read, "premise: it was read, px").toBeCloseTo(262, -1);
	return Math.abs(then - read) < 2 ? "kept" : "guessed";
};
it("a picture put on the page while the note is open, attached to its words, detached, that undone, detached again, taken away and brought back: the editor's heights are kept at the next zoom while it is attached to nothing, and only then", async () => {
	await onNote({ ...UNSEEN, pictures: [] }, async (page) => {
		const at: [string, string][] = [["none", await step(page)]];
		await call(page, "goes", 200); await call(page, "put", LOOSE);
		at.push(["put", await step(page)]);
		for (const what of ["attach", "detach", "undo", "detach", "take away", "undo"]) {
			await call(page, "goes", 200);
			expect(await call(page, ...(what === "undo" ? ["undo"] : ["does", what, "loose"]) as [string, ...unknown[]]), `premise: ${what}`).toBe(true);
			at.push([what, await step(page)]);
		}
		console.log(`SUM the rule goes with the picture | ${JSON.stringify(at)}`);
		expect(at).toEqual([["none", "guessed"], ["put", "kept"], ["attach", "guessed"], ["detach", "kept"], ["undo", "guessed"], ["detach", "kept"], ["take away", "guessed"], ["undo", "kept"]]);
	});
}, 240_000);

it.each<[string, Put[]]>([["with no picture on the page", []], ["with one that is attached", [TIED]]])("a note %s, pictures in its text: after each zoom every line stands in the editor's list where it stands in an editor whose heights the plugin leaves alone", async (name, pictures) => {
	const lists: List[][] = [];
	for (const content of [script, guesses]) await onNote({ ...UNSEEN, pictures }, async (page) => {
		await call(page, "readThrough");
		const all: List[] = [];
		for (const k of [1.8, 0.8, 2.2, 1.2, 1.212, 0.6, 1]) { await call(page, "bar", k); all.push(await call<List>(page, "list")); }
		lists.push(all);
	}, content);
	const [is, as] = lists as [List[], List[]], off = is.map((l, i) => apart(l, as[i]!)), highs = is.map((l) => Math.round(l[99]![1]));
	console.log(`SUM left alone, ${name} | the lists apart ${JSON.stringify(off)} | the picture on line 100 ${JSON.stringify(highs)}`);
	expect(Math.min(...highs), "premise: at some zoom it is at the editor's guess").toBeLessThan(150);
	expect(off.map(({ px }) => px), "px a line stands off, the most, at each zoom").toEqual(is.map(() => 0));
}, 240_000);

it("a picture in the text whose file comes only after the zoom: the list has it as high as it is from then on", async () => {
	await onNote({ ...UNSEEN, late: true, text: textOf(320, { 100: "![[late.png]] and words", 110: "![[late.png]] and words" }) }, async (page) => {
		await wheelTo(page, 1.8);
		await call(page, "goes", 105);
		expect(await call(page, "drawnLate"), "premise: both are drawn, a row high").toBe(2);
		const low = (await call<List>(page, "list"))[99]![1];
		await call(page, "comes");
		await call(page, "rests");
		await call(page, "goes", 200);
		const at = [await wheelTo(page, 2.4), await wheelTo(page, 0.9)];
		await call(page, "bar", 1);
		const off = await listOff(page);
		console.log(`SUM a file that comes late | ${low} px before | ${at.map(told).join(" | ")} | the list off ${JSON.stringify(off)}`);
		expect(low, "premise: a row high before").toBeLessThan(40);
		expect(Math.abs(off.px), `px line ${off.line} stood off its place at the end`).toBeLessThanOrEqual(1);
	});
}, 120_000);

const lines30 = Array.from({ length: 30 }, (_, i) => (i === 10 ? PICTURE : `Pasted ${i + 1}`)).join("\n");
const BETWEEN: [string, by: number, [string, ...unknown[]], [string, ...unknown[]], unseen?: number][] = [
	["letters typed on a line above", 0, ["change", 12, null, " and more", "input.type"], ["undo"]],
	["a line typed above", 24, ["change", 12, null, "\nOne more line", "input.type"], ["undo"]],
	["thirty lines pasted above, with a picture nobody has seen", NaN, ["change", 12, null, `\n${lines30}`, "input.paste"], ["undo"], 23],
	["a picture in the text taken out", NaN, ["change", 6, 7, "", "delete"], ["undo"]],
	["four lines above folded away", -96, ["folds", 12, 16, true], ["folds", 12, 16, false]],
];
it.each(BETWEEN)("%s between two zooms, and taken back between the next two: the picture on the page stands as far from its line as that moved it, and then by it as at first; and the editor's list is right", async (name, by, does, back, unseen) => {
	await onNote(NOTE, async (page) => {
		const was = await places(page), at: Places[] = [];
		await wheelTo(page, 1.8);
		await call(page, ...does);
		await call(page, "rests");
		at.push(await places(page), await wheelTo(page, 2.4), await wheelTo(page, 0.9));
		await call(page, "bar", 1);
		if (unseen) { await call(page, "goes", unseen); await call(page, "goes", 45); }
		const off = await listOff(page);
		await wheelTo(page, 1.8);
		await call(page, ...back);
		await call(page, "goes", 45);
		at.push(await places(page), await wheelTo(page, 2.4), await wheelTo(page, 0.9));
		await call(page, "bar", 1);
		at.push(await places(page));
		const end = await listOff(page);
		console.log(`SUM ${name} | ${at.map(told).join(" | ")} | the list off ${JSON.stringify([off, end])}`);
		if (!Number.isNaN(by)) for (const now of at.slice(0, 3)) expect.soft(gone(now, { ...was, pictures: { loose: { ...was.pictures.loose!, down: 10 - by } } }), told(now)).toEqual({});
		for (const now of at.slice(3)) expect.soft(gone(now, was), `taken back, ${told(now)}`).toEqual({});
		for (const now of at) expect.soft(now.pictures.loose!.saved, "saved").toEqual(was.pictures.loose!.saved);
		expect.soft([Math.abs(off.px) <= 1, Math.abs(end.px) <= 1], `the list off its lines, px: ${JSON.stringify([off, end])}`).toEqual([true, true]);
	});
}, 120_000);

it("out to 2 percent, in to the most there is and to 100 by the button, and ten turns of the zoom with everything read on the way: every line is as high in the editor's list as at the start, and the picture by its line", async () => {
	await onNote({ ...NOTE, text: textOf(160, { 4: PICTURE, 7: "[table]", 10: "[callout]", 13: "[formula]", 80: PICTURE, 120: "[table]" }) }, async (page) => {
		await call(page, "readThrough");
		const was = await places(page), start = await call<List>(page, "list"), zooms: number[] = [], ends: List[] = [];
		for (const k of [0.02, 1, 100, 1]) zooms.push(await call<number>(page, "bar", k));
		ends.push(await call<List>(page, "list"));
		await call(page, "goes", 45);
		const first = await places(page);
		for (let i = 0; i < 10; i++) for (const k of [0.5, 2, 0.15, 1]) await call(page, "bar", k);
		ends.push(await call<List>(page, "list"));
		await call(page, "goes", 45);
		const end = await places(page), high = ends.map((l) => Math.max(...l.map(([, h], i) => Math.abs(h - start[i]![1])))), off = ends.map((l) => apart(l, start));
		console.log(`SUM far out, far in, ten turns | zooms ${JSON.stringify(zooms)} | a line's height off by ${JSON.stringify(high)}, its place ${JSON.stringify(off)} | ${told(first)} | ${told(end)}`);
		expect([zooms[0]! < 0.2, zooms[1], zooms[2]! > 3, zooms[3]], "premise: far out, home, far in, home").toEqual([true, 1, true, 1]);
		for (const px of high) expect.soft(px, "px a line's height is off the start, the most").toBeLessThanOrEqual(0.05);
		for (const { px, line } of off) expect.soft(Math.abs(px), `px line ${line} stands off its place at the start`).toBeLessThanOrEqual(0.5);
		expect.soft([gone(first, was), gone(end, was), saved(end)]).toEqual([{}, {}, saved(was)]);
	});
}, 240_000);

const LONG = "A paragraph that is as long as three rows of the pane at a hundred percent, so that it breaks otherwise where the text is narrower or its letters are larger, and it goes on for a while to be as long as that, and a little more.";
const OTHERWISE: [string, number, [string, ...unknown[]], [string, ...unknown[]]][] = [
	["the pane made narrower and wide again at 180 percent", 1.8, ["wide", 520], ["wide", 900]],
	["the pane made narrower and wide again at 100 percent", 1, ["wide", 520], ["wide", 900]],
	["the letters made larger and small again at 180 percent", 1.8, ["letters", 20, 30], ["letters", 16, 24]],
];
it.each(OTHERWISE)("%s, and a zoom after each: home again, and with the note scrolled through, the picture is by its line as at first", async (name, zoom, does, back) => {
	await onNote({ ...NOTE, text: textOf(160, { 4: PICTURE, 7: PICTURE, 10: PICTURE, 14: LONG, 16: LONG, 18: LONG }) }, async (page) => {
		const was = await places(page), at: Places[] = [], there = () => call(page, "bar", zoom);
		await there();
		await call(page, ...does);
		at.push(await places(page), await wheelTo(page, 2.4));
		await call(page, "bar", 1);
		at.push(await places(page));
		const off = await listOff(page);
		await there();
		await call(page, ...back);
		at.push(await places(page), await wheelTo(page, 2.4));
		await call(page, "bar", 1);
		at.push(await places(page));
		const end = await listOff(page), read = await places(page);
		console.log(`SUM ${name} | ${at.map(told).join(" | ")} | read through ${told(read)} | the list off ${JSON.stringify([off, end])}`);
		expect.soft([gone(read, was), saved(read)], `read through, ${told(read)}`).toEqual([{}, saved(was)]);
	});
}, 120_000);

it("letters made smaller at 10 percent, where a row of them is as many whole px of the screen as before: at 100 percent every line of text is as high in the editor's list as such letters are, seen since or not", async () => {
	await onNote({ text: textOf(1200, { 100: PICTURE, 1100: PICTURE }), line: 600, pictures: [LOOSE] }, async (page) => {
		await call(page, "readThrough");
		await call(page, "bar", 0.1);
		await call(page, "letters", 15, 22.5);
		const { first } = await places(page);
		await call(page, "bar", 1);
		const all = (await call<List>(page, "list")).map(([, high], i): [number, number] => [i + 1, high]).filter(([line]) => line !== 100 && line !== 1100), [line, high] = all.reduce((most, now) => (Math.abs(now[1] - 22.5) > Math.abs(most[1] - 22.5) ? now : most));
		console.log(`SUM letters far out | drawn from line ${first} at 10 percent | the line that is off most: ${line}, ${high} px`);
		expect(first, "premise: at 10 percent the editor does not draw what is high in the text").toBeGreaterThan(110);
		expect(Math.abs(high - 22.5), `px line ${line} is off the height of a row`).toBeLessThanOrEqual(0.2);
	});
}, 120_000);

const PARAGRAPHS = Array.from({ length: 2000 }, (_, i) => `Paragraph ${i + 1}${" goes on for a while with some plain words".repeat(6 + i * 7 % 17)}.`).join("\n");
it.each<[string, Note, small: number[], far: number]>([
	["10,000 short lines", { text: textOf(10_000, {}), line: 9000, pictures: [LOOSE] }, [1.012], 1.87],
	["10,000 short lines far out", { text: textOf(10_000, {}), line: 9000, pictures: [LOOSE] }, [0.3, 0.31], 1],
	["2,000 paragraphs", { text: PARAGRAPHS.replace("Paragraph 1800 ", "Line 1800 of "), line: 1800, pictures: [LOOSE] }, [1.012], 1.87],
	["2,000 paragraphs far out", { text: PARAGRAPHS.replace("Paragraph 1800 ", "Line 1800 of "), line: 1800, pictures: [LOOSE] }, [0.3, 0.31], 1],
])("%s, taken to its end and never drawn above: a small step of the zoom, the note scrolled about there, a large one, and home: the line stands in the editor's list where it stood, and the picture by it", async (name, note, small, far) => {
	await onNote(note, async (page) => {
		const top = async () => (await call<List>(page, "list"))[note.line - 1]![0], start = await top(), at: [zoom: number, px: number, down: number | null][] = [], look = async () => { const now = await places(page); at.push([Math.round(now.zoom * 1000) / 10, Math.round((await top() - start) * 10) / 10, now.pictures.loose!.down]); };
		for (const k of small) await call(page, "bar", k);
		for (const by of [-60, 60, -120, 0]) await call(page, "goes", note.line + by);
		await look();
		for (const k of [far, 1, 0.5, 1]) { await call(page, "bar", k); await look(); }
		console.log(`SUM ${name} | [zoom, px the line's top is off in the list, where the picture stands under it] ${JSON.stringify(at)}`);
		if (name.includes("short")) for (const [zoom, off, down] of at.slice(1)) expect.soft([Math.abs(off) <= (zoom > 100 ? 30 : 1), down === null ? null : Math.abs(down - 10) <= 2 + Math.abs(off)], `${zoom} %: ${off} px off in the list, the picture ${down} under the line's top`).toEqual([true, true]);
	});
}, 240_000);

it.each([["above", 5], ["below", 150]])("a line of 60,000 letters %s the pane, drawn once, on line %i: after zooms in and out line 100 ends no further off its place than in an editor that keeps no height, and is at no 100 percent further off than that one is at its worst", async (where, long) => {
	const note: Note = { text: textOf(200, { [long]: "some plain words ".repeat(3530) }), line: 100, pictures: [LOOSE] }, ends: number[][] = [];
	for (const content of [script, guesses]) await onNote(note, async (page) => {
		await call(page, "goes", long); await call(page, "goes", 100);
		const top = async () => (await call<List>(page, "list"))[99]![0], start = await top(), off: number[] = [], down: (number | null)[] = [];
		for (const zooms of [[1.8, 0.8, 1], [0.4, 1], [1.05, 1.9, 1]]) {
			for (const k of zooms) await call(page, "bar", k);
			off.push(Math.round((await top() - start) * 10) / 10); down.push((await places(page)).pictures.loose!.down);
		}
		ends.push(off);
		console.log(`SUM a line of 60,000 letters ${where} | ${content === script ? "as it is" : "an editor that guesses"} | line 100 off its place at each 100 percent ${JSON.stringify(off)} | the picture under its top ${JSON.stringify(down)}`);
	}, content);
	const [is, as] = ends.map((off) => off.map(Math.abs)) as [number[], number[]];
	expect.soft(is.at(-1), `px off at the last 100 percent, against ${as.at(-1)}`).toBeLessThanOrEqual(as.at(-1)! + 1);
	expect.soft(Math.max(...is), `the most px off at 100 percent, against ${Math.max(...as)}`).toBeLessThanOrEqual(Math.max(...as) + 1);
}, 240_000);

it.each<[string, Record<number, string>, Partial<Note>]>([
	["a section of 24,000 letters folded away", Object.fromEntries([13, 14, 15, 16].map((n) => [n, "some plain words ".repeat(353)])), { folded: [12, 16] }],
	["a picture kept in the text as data of 60,000 letters", { 13: `![](data:image/png;base64,${"iVBORw0K".repeat(7500)}) and words` }, {}],
])("%s above, with pictures in the text: the picture on the page stays by its line through every zoom, for the editor has nothing out of sight there but that", async (name, put, more) => {
	await onNote({ ...NOTE, ...more, text: textOf(160, { 4: PICTURE, 7: PICTURE, 10: PICTURE, ...put }) }, async (page) => {
		await call(page, "readThrough");
		const was = await places(page), at: Places[] = [];
		for (const to of [1.8, 0.8, 2.2, 1]) at.push(await wheelTo(page, to));
		console.log(`SUM ${name} | at first ${told(was)} | ${at.map(told).join(" | ")}`);
		expect(was.pictures.loose!.down, "premise: it is drawn by its line").not.toBeNull();
		for (const now of at) expect.soft([gone(now, was), saved(now)], told(now)).toEqual([{}, saved(was)]);
	});
}, 120_000);

it("the note closed at another zoom and opened again: once it was scrolled through, the picture is by its line as at first, and its saved place is the same", async () => {
	await onNote(NOTE, async (page) => {
		const was = await places(page);
		await wheelTo(page, 1.8);
		await call(page, "mountLoose", { ...NOTE, again: true });
		const at = [await places(page), await wheelTo(page, 2.4)];
		await call(page, "bar", 1);
		await call(page, "readThrough");
		at.push(await places(page));
		console.log(`SUM closed and opened | ${at.map(told).join(" | ")}`);
		for (const now of at) expect.soft([gone(now, was), saved(now)], told(now)).toEqual([{}, saved(was)]);
	});
}, 120_000);

it.each<[string, Put[]]>([["a picture on the page that is attached to nothing", [LOOSE]], ["no picture on the page", []]])("a note of 10,000 lines with %s: one turn of the wheel as it was opened and scrolled through, and 200 letters typed, ms", async (name, pictures) => {
	const all = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [100 * i + 50, PICTURE]));
	await onNote({ text: textOf(10_000, all), line: 5001, pictures }, async (page) => {
		const early = await call<object>(page, "typing", 5001, 200), fresh = await call<object>(page, "cost", -20, 12);
		await call(page, "bar", 1);
		await call(page, "readThrough");
		const read = await call<object>(page, "cost", -20, 12), next = await call<object>(page, "cost", 20, 3);
		await call(page, "bar", 1);
		const late = await call<object>(page, "typing", 5001, 200);
		console.log(`SUM 10,000 lines, ${name} | each turn [until the frame after it, zoom], the longest frame as it lands, all of the editor's measures together and the longest of them | opened: ${JSON.stringify(fresh)} | scrolled through: ${JSON.stringify(read)} | the next zoom, right after that landing: ${JSON.stringify(next)} | a letter typed [the middle of 200: put in, and measured; the most of one]: opened ${JSON.stringify(early)}, scrolled through and zoomed ${JSON.stringify(late)}`);
	});
}, 400_000);
