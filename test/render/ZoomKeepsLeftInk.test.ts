import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const OUT = ".lane-out/zoom-left";
const APP_CSS = `
body { --file-margins: 32px 32px; --file-folding-offset: 24px; --font-text-size: 16px; --font-ui-smaller: 12px; margin: 0; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins);overflow-y:auto;overflow-x:hidden}
.markdown-source-view.mod-cm6 .cm-editor{height:100%;font-size:var(--font-text-size)}
.markdown-source-view.mod-cm6 .cm-gutters{flex:0 0 auto;border-right:none!important;margin-inline-end:var(--file-folding-offset);font-size:var(--font-ui-smaller);z-index:1}
`;
const PANE = { left: 60, top: 40, width: 1400, height: 800 }, VIEW = { width: 1600, height: 900 };
const BITS = 16, SQUARE = 10;

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { history, historyKeymap, defaultKeymap } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, setInkSizeMult, setInlineTool, setScrollExpansionEnabled } from "../../src/inline/InkOverlay";
import * as Ink from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { setPenToolsMode } from "../../src/inline/PenToolsMode";
import { setNoteZoomControlsMode } from "../../src/inline/NoteZoomControlsMode";
import { insertNoteImages } from "../../src/images/NoteImageStore";
import { setCanvasNoteOverrideForTest } from "../../src/inline/CanvasNoteOverride";
import { PageStore } from "../../src/persistence/PageStore";
import { parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
const PATH = "note.md", ids = new Map(), files = new Map();
const keep = (id, page) => { files.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (files.has(id) ? parsePage(files.get(id), id) : null), scheduleSidecar: keep, scheduleSidecarNow: async (id, page) => keep(id, page), notify: () => {} });
const overrides = new Map(), listeners = new Set();
setCanvasNoteOverrideForTest({ canvasForNote: (path, all) => (path !== null && overrides.has(path) ? overrides.get(path) : all), onChanged: l => { listeners.add(l); return () => { listeners.delete(l); }; } });
const disk = new Map(), dirs = new Set([".handwriting"]), get = p => { if (!disk.has(p)) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return disk.get(p); };
const adapter = { exists: async p => disk.has(p) || dirs.has(p), read: async p => get(p), readBinary: async p => get(p).slice(0), write: async (p, s) => { disk.set(p, s); }, appendBinary: async (p, s) => { disk.set(p, s.slice(0)); },
	rename: async (p, q) => { disk.set(q, get(p)); disk.delete(p); }, mkdir: async p => { dirs.add(p); }, stat: async p => (disk.has(p) || dirs.has(p) ? { mtime: 123 } : null),
	list: async p => { const child = s => s.slice(0, s.lastIndexOf("/")) === p; return { files: [...disk.keys()].filter(child), folders: [...dirs].filter(child) }; } };
const app = { commands: { executeCommandById: () => false }, vault: { adapter, getConfig: k => (k === "readableLineLength" ? true : undefined), getFileByPath: () => null, getAbstractFileByPath: () => null }, workspace: { on: () => ({}) }, metadataCache: { on() {} } };
const store = new PageStore(app);
window.activeWindow = window; window.activeDocument = document;
const frame = () => new Promise(r => requestAnimationFrame(() => r())), frames = async n => { for (let i = 0; i < n; i++) await frame(); };
const SAY = ["By eight the market is loud. Crates come up the steps two at a time, somebody counts them aloud, and the ice under the fish has already begun to run down the stones.",
	"A school class crosses the bridge in pairs. The teacher stops halfway to show them the tide marks on the pillar, and one boy writes the numbers down in his book.",
	"At noon the wind drops and the flags hang straight down. The old men move their chairs into the shade of the net store, where the talk is slow and nobody hurries."];
const TEXT = Array.from({ length: 15 }, (_, i) => (i % 2 ? "" : SAY[(i / 2) % 3])).join("\\n");
let view, pane, own, n = 0, due = null, held = null;
const rows = [], squares = [];
const sliding = share => new Promise((go, no) => {
	const next = window.requestAnimationFrame.bind(window), clock = performance.now.bind(performance);
	performance.now = () => held ?? clock();
	window.requestAnimationFrame = f => next(t => { if (due && own.bounceState) held ??= own.bounceState.startedAt; f(held ?? t); });
	due = { share, go };
	setTimeout(() => no(new Error("PREMISE: the page slides home after the lift")), 30000);
});
const fifth = () => [...view.contentDOM.querySelectorAll(".cm-line")].find(e => e.textContent.startsWith(SAY[2].slice(0, 24)))?.getBoundingClientRect() ?? null;
function row() {
	const o = own, s = view.scrollDOM, l = fifth(), page = s.querySelector(".handwriting-regular-page")?.getBoundingClientRect(), ink = o.committedCanvas?.getBoundingClientRect();
	return { n, t: performance.now(), k: o.pinchScaleNow, live: !!o.pinchPreview, left: l?.left ?? NaN, top: l?.top ?? NaN, width: l?.width ?? NaN, page: page?.left ?? null, right: page?.right ?? null, scroll: s.scrollLeft, room: s.scrollWidth - s.clientWidth,
		pan: o.viewportPan ? o.viewportPan.x : 0, down: o.viewportPan ? o.viewportPan.y : 0, slide: o.bounceState ? o.bounceOffset.x : 0, raster: ink ? [ink.left, ink.right] : null };
}
function number() {
	const bar = document.body.appendChild(document.createElement("div")), pulse = document.body.appendChild(document.createElement("div"));
	bar.style.cssText = "position:fixed;left:0;top:0;height:${SQUARE}px;width:${2 * BITS * SQUARE}px;background:#fff;z-index:9";
	pulse.style.cssText = "position:fixed;right:0;bottom:0;height:1px;width:1px";
	for (let i = 0; i < ${2 * BITS}; i++) { const q = bar.appendChild(document.createElement("div")); q.style.cssText = "position:absolute;top:0;width:${SQUARE}px;height:${SQUARE}px;left:" + i * ${SQUARE} + "px"; squares.push(q); }
	new ResizeObserver(() => {
		n++;
		for (let i = 0; i < ${BITS}; i++) { const on = (n >> i) & 1; squares[i].style.background = on ? "#000" : "#fff"; squares[i + ${BITS}].style.background = on ? "#fff" : "#000"; }
		rows.push(row());
		if (rows.length > 4000) rows.splice(0, 2000);
		if (held !== null) held += 1000 / 60;
		if (due && own.bounceState && rows.at(-1).slide < own.bounceState.fromX * due.share) { const c = new MessageChannel(); c.port1.onmessage = due.go; due = null; c.port2.postMessage(0); }
	}).observe(pulse);
	let wide = false;
	const beat = () => { wide = !wide; pulse.style.width = (wide ? 2 : 1) + "px"; requestAnimationFrame(beat); };
	requestAnimationFrame(beat);
}
function open(m) {
	const leaf = document.body.appendChild(document.createElement("div")), content = leaf.appendChild(document.createElement("div"));
	leaf.className = "workspace-leaf-content"; content.className = "view-content";
	const pane = content.appendChild(document.createElement("div"));
	pane.className = "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview is-readable-line-width";
	if (m.dir) pane.dir = m.dir;
	pane.style.cssText = "position:absolute;left:" + m.left + "px;top:" + m.top + "px;width:" + m.width + "px;height:" + m.height + "px;overflow:hidden;display:flex;flex-direction:column";
	const view = new EditorView({ parent: pane });
	const sizer = document.createElement("div"), inner = document.createElement("div"), native = view.scrollDOM.insertBefore.bind(view.scrollDOM);
	sizer.className = "cm-sizer"; inner.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.append(inner); inner.append(view.contentDOM);
	view.scrollDOM.insertBefore = (e, before) => e.classList?.contains("cm-gutters") ? inner.insertBefore(e, view.contentDOM) : native(e, before);
	view.setState(EditorState.create({ doc: TEXT, extensions: [history(), keymap.of([...historyKeymap, ...defaultKeymap]), EditorView.lineWrapping, lineNumbers(), inkOverlayExtension(),
		editorInfoField.init(() => ({ app, file: { path: PATH }, editor: {} }))] }));
	return { pane, view };
}
window.zkl = {
	async mount(m) {
		setPenInk(true); setScrollExpansionEnabled(!!m.canvas); Ink.setRegularNoteZoomEnabled?.(true); setInlineTool("pen"); setInkSizeMult("pen", 3);
		setAutoAttach(!!m.attach); setPenToolsMode("hide"); setNoteZoomControlsMode("hide");
		if (m.file) { ids.set(PATH, "p1"); files.set("p1", m.file); }
		({ pane, view } = open(m));
		for (let i = 0; i < 120 && !(overlayForPath(PATH) && inlineInk.isLoaded(PATH)); i++) await frame();
		own = overlayForPath(PATH);
		number();
		await frames(60);
		return row();
	},
	row,
	since(from) { return rows.filter(r => r.n >= from); },
	async pen(color, points) {
		setInkColorHex("pen", color);
		const send = (type, p, buttons) => (document.elementFromPoint(p[0], p[1]) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: p[0], clientY: p[1], buttons, pressure: buttons ? 0.5 : 0 }));
		const was = inlineInk.strokes(PATH).length;
		send("pointermove", points[0], 0); await frame(); send("pointerdown", points[0], 1); held = null; await frame();
		for (const p of points.slice(1)) { send("pointermove", p, 1); await frame(); }
		send("pointerup", points.at(-1), 0); await frames(4);
		return inlineInk.strokes(PATH).length - was;
	},
	async picture(x, y, width, height, color) {
		const c = document.createElement("canvas"); c.width = width; c.height = height; const g = c.getContext("2d"); g.fillStyle = color; g.fillRect(0, 0, width, height);
		const bytes = await (await new Promise(r => c.toBlob(r, "image/png"))).arrayBuffer(), at = fifth(), o = own;
		const put = insertNoteImages(inlineInk, inlineInk.record(PATH).historyIdentity, store, [{ image: { id: "picture", x: x - at.left, y: y - view.documentTop, width, height, z: 0 }, bytes }], true);
		o.updateExtent(true); o.scheduleRepaint(); o.repaintPath(PATH);
		const drawn = () => !!view.dom.querySelector(".handwriting-note-image:not(.is-missing) canvas, .handwriting-note-image:not(.is-missing) img");
		for (let i = 0; i < 120 && !drawn(); i++) await frame();
		await frames(6);
		return !!put && drawn();
	},
	attach(on) { setAutoAttach(on); },
	async linesAbove(count) { view.dispatch({ changes: { from: 0, insert: "\\n".repeat(count) }, userEvent: "input.type" }); await frames(40); return row(); },
	async scrollDown(by) { view.scrollDOM.scrollTop += by; await frames(30); return row(); },
	async canvas(on) { overrides.set(PATH, on); for (const l of listeners) l(PATH); await frames(40); return row(); },
	async pane(left, width) { pane.style.left = left + "px"; pane.style.width = width + "px"; await frames(40); return row(); },
	async sideways(to) { view.scrollDOM.scrollLeft = to; await frames(30); return view.scrollDOM.scrollLeft; },
	async second(m, to) { const two = open(m); await frames(60); two.view.scrollDOM.scrollLeft = to; await frames(30); return two.view.scrollDOM.scrollLeft; },
	file: () => files.get(ids.get(PATH)) ?? null,
	moved(file, color, dx) {
		const { data } = parsePage(file, "p1");
		for (const s of data.strokes) if (s.color === color) { for (const p of s.points) p.x += dx; s.bbox.x += dx; }
		return serializePage(data);
	},
	attached: () => inlineInk.attachments(PATH).length,
	bar(step) {
		const o = own;
		if (!o.noteZoomControls) o.ensurePenTools();
		o.noteZoomControls.refresh();
		o.noteZoomControls.element.querySelectorAll("button")[step].click();
		return n;
	},
	async barOnSlide(step) { await sliding(0.4); held = null; return this.bar(step); },
	async penOnSlide(color, left) {
		await sliding(0.6);
		const now = row(), x = left ?? now.left + 60, y = now.top + 200;
		return [now, await this.pen(color, Array.from({ length: 16 }, (_, i) => [x + i * 3, y + (i % 4 < 2 ? 0 : 10)]))];
	},
};
`;

type Row = { n: number; t: number; k: number; live: boolean; left: number; top: number; width: number; page: number | null; right: number | null; scroll: number; room: number; pan: number; down: number; slide: number; raster: [number, number] | null };
type Box = { x0: number; y0: number; x1: number; y1: number };
const COLORS = { far: "#0000ff", near: "#ff0000", text: "#00a000", ring: "#ff00ff", picture: "#00a0a0" } as const;
type Name = keyof typeof COLORS;
type Picture = { n: number; seen: Record<Name, Box | null>; png: string };
type Act = { name: string; rows: Row[]; held: Row | null; after: Row[]; rest: Row; pictures: Picture[] };

let script = "", browser: Browser, eyes: Page;
beforeAll(async () => {
	script = (await build({ stdin: { contents: PAGE, resolveDir: here("."), loader: "js" }, bundle: true, write: false, format: "iife", platform: "browser", logLevel: "error", alias: { obsidian: here("./iphoneObsidianStub.ts") } })).outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
	eyes = await browser.newPage();
	mkdirSync(OUT, { recursive: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

const read = (png: string): Promise<Picture | null> => eyes.evaluate(async ([png, wide, bits, square]) => {
	const bytes = Uint8Array.from(atob(png as string), c => c.charCodeAt(0)), bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
	const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext("2d", { willReadFrequently: true })!;
	g.drawImage(bmp, 0, 0);
	const W = bmp.width, px = W / (wide as number), d = g.getImageData(0, 0, W, bmp.height).data, B = bits as number, S = square as number;
	const dark = (i: number): boolean => d[4 * (Math.floor((i + 0.5) * S * px) + W * Math.floor(S * px / 2))]! < 128;
	let n = 0;
	for (let i = 0; i < B; i++) { if (dark(i) === dark(i + B)) return null; if (dark(i)) n |= 1 << i; }
	const is: Record<string, (r: number, g: number, b: number) => boolean> = {
		far: (r, g, b) => b - r > 110 && b - g > 110, near: (r, g, b) => r - g > 110 && r - b > 110, text: (r, g, b) => g - r > 60 && g - b > 60,
		ring: (r, g, b) => r - g > 110 && b - g > 110, picture: (r, g, b) => g - r > 80 && b - r > 80 && Math.abs(g - b) < 40,
	};
	const seen: Record<string, any> = {};
	for (const [name, hit] of Object.entries(is)) {
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, count = 0;
		for (let i = 4 * W * Math.ceil((S + 2) * px); i < d.length; i += 4) if (hit(d[i]!, d[i + 1]!, d[i + 2]!)) {
			const p = i / 4, x = p % W, y = (p - x) / W;
			count++; if (x < x0) x0 = x; if (x >= x1) x1 = x + 1; if (y < y0) y0 = y; if (y >= y1) y1 = y + 1;
		}
		seen[name] = count > 8 ? { x0: x0 / px, y0: y0 / px, x1: x1 / px, y1: y1 / px } : null;
	}
	return { n, seen, png };
}, [png, VIEW.width, BITS, SQUARE] as const) as Promise<Picture | null>;

const r1 = (v: number | null | undefined) => (v === null || v === undefined || Number.isNaN(v) ? "-" : (Math.round(v * 10) / 10).toString());

class Note {
	known = new Map<Name, Box>();
	said: string[] = [];
	acts: Act[] = [];
	private frames: string[] = [];
	private room = { lo: 0, hi: 0, top: 0, foot: 0 };
	constructor(readonly name: string, readonly context: BrowserContext, readonly page: Page, readonly cdp: CDPSession, readonly at: { left: number; top: number; width: number; height: number }) {
		this.sized();
		page.on("pageerror", e => this.said.push(`page error: ${String(e)}`));
	}
	private sized(): void { const { at } = this; this.room = { lo: at.left, hi: at.left + at.width, top: at.top, foot: at.top + at.height }; }
	scrollBar(k: number): number { return 15 * Math.max(1, k); }
	async pane(left: number, width: number): Promise<Row> { this.at.left = left; this.at.width = width; this.sized(); return this.ask<Row>("pane", left, width); }
	ask<T>(m: string, ...a: unknown[]): Promise<T> { return this.page.evaluate(([m, a]) => (window as any).zkl[m as string](...(a as unknown[])), [m, a] as const) as Promise<T>; }
	row(): Promise<Row> { return this.ask<Row>("row"); }
	gap(k: number): number { return Math.min(64, (this.at.width - 15) / 12) * Math.min(1, (k - 1) * 4); }
	stand(r: Row): number { return r.pan - r.scroll * r.k; }
	place(name: Name, r: Row): Box { const b = this.known.get(name)!; return { x0: r.left + b.x0 * r.k, x1: r.left + b.x1 * r.k, y0: r.top + b.y0 * r.k, y1: r.top + b.y1 * r.k }; }
	inPane(name: Name, r: Row, least = 8): Box | null {
		const b = this.place(name, r), bar = this.scrollBar(r.k), { lo, hi, top, foot } = this.room, c = { x0: Math.max(lo, b.x0), x1: Math.min(hi - bar, b.x1), y0: Math.max(top, b.y0), y1: Math.min(foot - bar, b.y1) };
		return c.x1 - c.x0 >= least && c.y1 - c.y0 >= Math.min(4, least) ? c : null;
	}
	wrong(p: Picture, r: Row): string[] {
		const out: string[] = [];
		for (const name of this.known.keys()) {
			const want = this.inPane(name, r), whole = this.place(name, r), got = p.seen[name];
			if (!want) continue;
			if (!got) { out.push(`${name} belongs at ${r1(want.x0)}..${r1(want.x1)}, none painted`); continue; }
			const left = got.x0 - want.x0, right = got.x1 - want.x1, wave = name === "picture" ? 0 : 12 * r.k, up = whole.y0 >= this.room.top && want.x1 - want.x0 >= wave ? got.y0 - want.y0 : 0;
			if (Math.abs(left) > 7 || Math.abs(right) > 7 || Math.abs(up) > 9) out.push(`${name} belongs at ${r1(want.x0)}..${r1(want.x1)}, painted ${r1(got.x0)}..${r1(got.x1)}${Math.abs(up) > 9 ? `, ${r1(up)} px off in height` : ""}`);
		}
		return out;
	}
	async learn(...names: Name[]): Promise<void> {
		await this.page.waitForTimeout(150);
		const p = await read((await this.page.screenshot({ clip: { x: 0, y: 0, ...VIEW } })).toString("base64")), r = p && (await this.ask<Row[]>("since", p.n))[0];
		expect(r, "PREMISE: the still picture's frame number reads").toBeTruthy();
		for (const name of names) {
			const b = p!.seen[name];
			expect(b, `PREMISE: the ${name} one is painted`).toBeTruthy();
			this.known.set(name, { x0: (b!.x0 - r!.left) / r!.k, x1: (b!.x1 - r!.left) / r!.k, y0: (b!.y0 - r!.top) / r!.k, y1: (b!.y1 - r!.top) / r!.k });
		}
	}
	async write(name: Name, x: number, y: number, step = 3, wait = 200): Promise<void> {
		expect(await this.ask<number>("pen", COLORS[name], Array.from({ length: 16 }, (_, i) => [x + i * step, y + (i % 4 < 2 ? 0 : 10)])), `PREMISE: the ${name} stroke is written`).toBe(1);
		if (wait) await this.page.waitForTimeout(wait);
	}
	private take = (e: { data: string; sessionId: number }) => {
		this.frames.push(e.data);
		void this.cdp.send("Page.screencastFrameAck", { sessionId: e.sessionId }).catch(() => {});
	};
	blind = false;
	async film(): Promise<void> {
		if (this.blind) return;
		this.frames = [];
		this.cdp.on("Page.screencastFrame", this.take as never);
		await this.cdp.send("Page.startScreencast", { format: "png", maxWidth: VIEW.width, maxHeight: VIEW.height, everyNthFrame: 1 });
	}
	async cut(): Promise<void> {
		if (this.blind) return;
		await this.cdp.send("Page.stopScreencast");
		this.cdp.off("Page.screencastFrame", this.take as never);
	}
	async filmed(name: string, from: number): Promise<Act> {
		await this.cut();
		const rows = await this.ask<Row[]>("since", from), last = rows.map(r => r.live).lastIndexOf(true), pictures: Picture[] = [];
		for (const png of this.frames) { const p = await read(png); if (p) pictures.push(p); }
		const act: Act = { name, rows, held: last < 0 ? null : rows[last]!, after: rows.slice(last + 1), rest: rows.at(-1)!, pictures };
		this.acts.push(act);
		return act;
	}
	touch(type: "touchStart" | "touchMove" | "touchEnd", points: [number, number][] = []) {
		return this.cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], i) => ({ id: i + 1, x, y, radiusX: 10, radiusY: 10, force: 0.5 })) } as never);
	}
	canvas = false;
	async canvasTo(on: boolean): Promise<void> { this.canvas = on; await this.ask("canvas", on); }
	async fingers(to: number, at: [number, number], o: { dx?: number; still?: number } = {}): Promise<number> {
		const l = await this.row(), [x, y] = at, q = (to / l.k) * (!this.canvas && Math.abs(l.k - 1) < 1e-3 ? (to < 1 ? 0.92 : 1.08) : 1), most = Math.min(560, 2 * (y - this.at.top - 8), 2 * (this.at.top + this.at.height - 8 - y));
		const s0 = q < 1 ? most : most / q, steps = 24, two = (i: number): [number, number][] => { const s = s0 * (1 + (q - 1) * i / steps), c = x + (o.dx ?? 0) * i / steps; return [[c, y - s / 2], [c, y + s / 2]]; };
		await this.touch("touchStart", two(0));
		for (let i = 1; i <= steps; i++) { await this.page.waitForTimeout(16); await this.touch("touchMove", two(i)); }
		await this.film();
		await this.page.waitForTimeout(o.still ?? 150);
		await this.touch("touchEnd");
		return l.n;
	}
	async pinch(to: number, at: [number, number], o: { dx?: number; still?: number } = {}): Promise<Act> {
		const from = await this.fingers(to, at, o);
		await this.page.waitForTimeout(1100);
		const act = await this.filmed(`fingers round ${at.map(Math.round)} to ${to * 100}`, from);
		expect(Math.abs(act.rest.k / to - 1), `PREMISE: ${act.name} came to ${act.rest.k}`).toBeLessThan(0.07);
		expect(act.held, "PREMISE: the fingers zoomed it").not.toBeNull();
		return act;
	}
	async wheel(to: number, at: [number, number]): Promise<Act> {
		const l = await this.row();
		await this.film();
		for (let i = 0; i < 80; i++) {
			const { k } = await this.row();
			if (to < l.k ? k <= to * 1.02 : k >= to * 0.98) break;
			await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at[0], y: at[1], deltaX: 0, deltaY: to < l.k ? 60 : -60, modifiers: 2 } as never);
			await this.page.waitForTimeout(30);
		}
		await this.page.waitForTimeout(1400);
		return this.filmed(`ctrl and the wheel at ${at.map(Math.round)} to ${to * 100}`, l.n);
	}
	async drag(at: [number, number], dx: number): Promise<Act> {
		const from = await this.row();
		await this.touch("touchStart", [at]);
		for (let i = 1; i <= 20; i++) { await this.page.waitForTimeout(16); await this.touch("touchMove", [[at[0] + dx * i / 20, at[1]]]); }
		await this.film();
		await this.page.waitForTimeout(150);
		await this.touch("touchEnd");
		await this.page.waitForTimeout(1100);
		return this.filmed(`one finger ${dx} px sideways`, from.n);
	}
	async bar(step: 0 | 1 | 2 | 3): Promise<Act> {
		await this.film();
		const from = await this.ask<number>("bar", step);
		await this.page.waitForTimeout(1300);
		return this.filmed(`the zoom bar's ${["minus", "100", "plus", "Fit"][step]}`, from);
	}
	async barOnSlide(to: number, at: [number, number], step: 0 | 1 | 2 | 3): Promise<Act> {
		const [from] = await Promise.all([this.ask<number>("barOnSlide", step), this.fingers(to, at, { still: 0 })]);
		await this.page.waitForTimeout(1300);
		return this.filmed(`the zoom bar's ${["minus", "100", "plus", "Fit"][step]} while the page slides`, from);
	}
	async penOnSlide(to: number, at: [number, number], name: Name, x: number | null): Promise<Row> {
		const [[now, written]] = await Promise.all([this.ask<[Row, number]>("penOnSlide", COLORS[name], x), this.fingers(to, at, { still: 0 })]);
		expect(written, `PREMISE: the ${name} stroke is written`).toBe(1);
		await this.cut();
		return now;
	}
	async wait(ms: number): Promise<Act> {
		const { n } = await this.row();
		await this.film();
		await this.page.waitForTimeout(ms);
		return this.filmed(`${ms} ms`, n);
	}
	async done(): Promise<void> {
		const text = this.acts.map((a, i) => {
			const by = new Map(a.rows.map(r => [r.n, r])), line = (r: Row) => `${r.live ? "held " : ""}k ${r1(r.k * 100)} text ${r1(r.left)},${r1(r.top)} page ${r1(r.page)}..${r1(r.right)} scroll ${r1(r.scroll)} of ${r1(r.room)} pan ${r1(r.pan)} slide ${r1(r.slide)} raster ${r.raster ? r.raster.map(r1).join("..") : "-"}`;
			const rows = [a.held, ...a.after].filter(r => r !== null), t0 = rows[0]?.t ?? 0, lines: string[] = [];
			for (const r of rows) { const say = line(r); if (!lines.length || !lines.at(-1)!.endsWith(say)) lines.push(`${r.n} +${Math.round(r.t - t0)} ms ${say}`); }
			const seen = a.pictures.map(p => { const r = by.get(p.n); return r ? `${p.n} +${Math.round(r.t - t0)} ms${r.live ? " held" : ""} ${[...this.known.keys()].map(n => `${n} ${p.seen[n] ? `${r1(p.seen[n]!.x0)}..${r1(p.seen[n]!.x1)}` : "none"}`).join(", ")}${this.wrong(p, r).map(w => ` WRONG ${w}`).join("")}` : `${p.n} no frame`; });
			const keep = [a.pictures.filter(p => by.get(p.n)?.live).at(-1), a.pictures.find(p => by.get(p.n)?.live === false && by.get(p.n)!.t > t0), a.pictures.at(-1)];
			for (const [j, p] of keep.entries()) if (p) writeFileSync(`${OUT}/${this.name}-${i + 1}-${["held", "first", "rest"][j]}.png`, Uint8Array.from(atob(p.png), c => c.charCodeAt(0)));
			return `${i + 1} ${a.name}\n${lines.slice(0, 60).join("\n")}\npictures\n${seen.join("\n")}`;
		}).join("\n\n");
		writeFileSync(`${OUT}/${this.name}.txt`, `${this.name}\n${[...this.known].map(([n, b]) => `${n} ${r1(b.x0)}..${r1(b.x1)}, ${r1(b.y0)}..${r1(b.y1)} from the fifth line`).join("\n")}\n${this.said.join("\n")}\n\n${text}\n`);
		await this.context.close();
	}
}

type Mount = { width?: number; attach?: boolean; canvas?: boolean; file?: string; dir?: "rtl"; minimal?: boolean };
const cell = (group: string, name: string, m: Mount, steps: (r: Note, l: Row) => Promise<void>) => it(name, async () => {
	const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2, hasTouch: true }), page = await context.newPage(), cdp = await context.newCDPSession(page), at = { ...PANE, width: m.width ?? PANE.width };
	await page.setContent('<!doctype html><body class="theme-light mod-windows"></body>');
	for (const content of [APP_CSS, css + REAL_OBSIDIAN_CSS, ...(m.minimal ? [readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8")] : [])]) await page.addStyleTag({ content });
	await page.addScriptTag({ content: script });
	const r = new Note(`${group}-${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 70)}`, context, page, cdp, at);
	try {
		const l = await r.ask<Row>("mount", { ...at, attach: !!m.attach, canvas: !!m.canvas, file: m.file, dir: m.dir });
		r.canvas = !!m.canvas;
		expect(l.left - at.left, "PREMISE: the text stands in the pane with room at its left").toBeGreaterThan(50);
		await steps(r, l);
		expect(r.said, "nothing was thrown").toEqual([]);
	} finally { await r.done(); }
}, 120_000);

const far = async (r: Note, l: Row, wait?: number): Promise<void> => { await r.write("far", r.at.left + 14, l.top + 90, 3, wait); await r.learn("far"); };
const near = async (r: Note, l: Row): Promise<void> => { await r.write("near", l.left - 75, l.top + 90); await r.learn("near"); };
const middle = (b: Box): [number, number] => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
const picture = async (r: Note, l: Row, x: number): Promise<void> => {
	expect(await r.ask<boolean>("picture", x, l.top + 60, 90, 60, COLORS.picture), "PREMISE: the picture is on the note and drawn").toBe(true);
	await r.learn("picture");
	expect(Math.abs(r.known.get("picture")!.x0 - (x - l.left)), "PREMISE: the picture stands where it was put").toBeLessThan(2);
};
const allRound = async (r: Note, l: Row, loose: readonly Name[]): Promise<void> => {
	const at: [Name, number, number][] = [["far", r.at.left + 14, l.top + 90], ["near", l.left - 75, l.top + 90], ["ring", l.left - 8, l.top + 4], ["text", l.left + l.width + 60, l.top + 90]];
	for (const [name, x, y] of at) {
		await r.ask("attach", !loose.includes(name));
		await r.write(name, x, y, 3, loose.length === 4 ? 200 : 2600);
	}
	expect(await r.ask<number>("attached"), "PREMISE: how many of the four strokes are attached").toBe(4 - loose.length);
	await r.learn("far", "near", "ring", "text");
};
const NOTES: [string, readonly Name[]][] = [["every stroke attached", []], ["every stroke loose", ["far", "near", "ring", "text"]], ["the stroke by the pane's edge loose, the others attached", ["far"]], ["the stroke beside the text loose, the others attached", ["near"]]];

function painted(r: Note, a: Act): void {
	const by = new Map(a.after.map(f => [f.n, f])), shown = a.pictures.filter(p => by.has(p.n));
	expect(shown.length, "PREMISE: the browser's own pictures after the hand left").toBeGreaterThan(2);
	expect(shown.flatMap(p => r.wrong(p, by.get(p.n)!).map(w => `+${Math.round(by.get(p.n)!.t - (a.held ?? a.rows[0]!).t)} ms: ${w}`)), "ink or a picture in the pane that is not painted, picture by picture").toEqual([]);
}
function restsByHand(r: Note, a: Act): void {
	const held = a.held!, over = held.page === null ? 0 : Math.max(0, held.page - r.at.left - r.gap(a.rest.k)), want = held.left - over;
	expect(Math.abs(a.rest.left - want), `the text's left at rest, ${r1(a.rest.left)}, where the hand left it ${r1(want)}`).toBeLessThan(3);
	const lo = Math.min(want, held.left) - 3, hi = Math.max(want, held.left) + 3;
	expect(a.after.filter(f => f.left < lo || f.left > hi).map(f => `+${Math.round(f.t - held.t)} ms ${r1(f.left)}`), "frames after the lift in which the text stood elsewhere").toEqual([]);
}
function goesToTheMiddle(r: Note, a: Act): void {
	expect(Math.abs(r.stand(a.rest) - r.gap(a.rest.k)), `the page at rest ${r1(r.stand(a.rest))} past its left end, its middle place ${r1(r.gap(a.rest.k))}`).toBeLessThan(1);
	if (!a.held) return;
	expect(a.held.left - a.rest.left, "PREMISE: the hand left the text right of the middle").toBeGreaterThan(40);
	expect(a.after.filter(f => f.left < a.rest.left - 2 || f.left > a.held!.left + 2).map(f => r1(f.left)), "frames outside of the way home").toEqual([]);
}

describe("A: fingers, ink or a picture at the left in view", () => {
	for (const [what, loose] of NOTES) cell("A", `a note written on all round its text, ${what}, fingers on the ink by the pane's left edge, to 150: the page rests where the hand left it`, {}, async (r, l) => {
		await allRound(r, l, loose);
		const a = await r.pinch(1.5, middle(r.place("far", l)));
		expect(r.inPane("far", a.rest, 30), "the ink stands in the pane at rest").not.toBeNull();
		restsByHand(r, a); painted(r, a);
	});
	for (const to of [1.25, 1.5, 2]) cell("A", `fingers on ink by the pane's left edge, to ${to * 100}: the page rests where the hand left it and the ink stands under the fingers`, {}, async (r, l) => {
		await far(r, l);
		const a = await r.pinch(to, middle(r.place("far", l)));
		expect(r.inPane("far", a.held!, 30), "PREMISE: the ink stands in the pane under the fingers").not.toBeNull();
		expect(r.inPane("far", a.rest, 30), "the ink stands in the pane at rest").not.toBeNull();
		restsByHand(r, a); painted(r, a);
	});
	cell("A", "fingers on ink beside the text, to 150: the page rests where the hand left it", {}, async (r, l) => {
		await near(r, l);
		const a = await r.pinch(1.5, middle(r.place("near", l)));
		restsByHand(r, a); painted(r, a);
	});
	cell("A", "fingers on ink attached to its line, by the pane's left edge, to 150: the page rests where the hand left it", { attach: true }, async (r, l) => {
		await far(r, l, 2600);
		expect(await r.ask<number>("attached"), "PREMISE: the ink is attached").toBe(1);
		const a = await r.pinch(1.5, middle(r.place("far", l)));
		restsByHand(r, a); painted(r, a);
	});
	cell("A", "fingers on a picture by the pane's left edge, to 150: the page rests where the hand left it", {}, async (r, l) => {
		await picture(r, l, r.at.left + 20);
		const a = await r.pinch(1.5, middle(r.place("picture", l)));
		expect(r.inPane("picture", a.rest, 40), "the picture stands in the pane at rest").not.toBeNull();
		restsByHand(r, a); painted(r, a);
	});
	cell("A", "fingers on the text, the ink beside it in view, to 150: the page rests where the hand left it", {}, async (r, l) => {
		await near(r, l);
		const a = await r.pinch(1.5, [l.left + 60, l.top + 60]);
		expect(r.inPane("near", a.held!, 30), "PREMISE: the ink stands in the pane under the fingers").not.toBeNull();
		restsByHand(r, a); painted(r, a);
	});
	cell("A", "from 50 to 150 with the fingers on the ink: the page rests inside its limits, the ink in the pane", {}, async (r, l) => {
		await far(r, l);
		const out = await r.pinch(0.5, [r.at.left + r.at.width / 2, l.top + 60]);
		const a = await r.pinch(1.5, middle(r.place("far", out.rest)));
		expect(r.inPane("far", a.rest, 30), "the ink stands in the pane at rest").not.toBeNull();
		restsByHand(r, a); painted(r, a);
	});
	cell("A", "in to 200 on the ink, out to 150, to 100 and to 50: it rests by the hand above 100, and in the middle from there on", {}, async (r, l) => {
		await far(r, l);
		restsByHand(r, await r.pinch(2, middle(r.place("far", l))));
		const b = await r.pinch(1.5, middle(r.place("far", await r.row())));
		expect(r.inPane("far", b.rest, 30), "the ink stands in the pane at 150").not.toBeNull();
		restsByHand(r, b); painted(r, b);
		const c = await r.pinch(1, middle(r.place("far", await r.row())));
		expect(Math.abs(c.rest.left - l.left), "the text at 100 stands where it stood").toBeLessThan(1);
		const d = await r.pinch(0.5, [r.at.left + r.at.width / 2, l.top + 60]);
		expect(Math.abs(d.rest.left + d.rest.width / 2 - (l.left + l.width / 2)), "the text at 50 stands in the middle").toBeLessThan(30);
	});
	cell("A", "a second pinch right behind the first, 125 then 200, both on the ink: no frame moves the page but the fingers", {}, async (r, l) => {
		await far(r, l);
		const from = await r.fingers(1.25, middle(r.place("far", l)), { still: 0 });
		await r.page.waitForTimeout(60);
		const one = await r.filmed("fingers to 125 and lifted", from), a = await r.pinch(2, middle(r.place("far", one.held!)));
		expect(r.inPane("far", a.rest, 30), "the ink stands in the pane at rest").not.toBeNull();
		restsByHand(r, a); painted(r, a);
	});
});

describe("B: nothing at the left in view", () => {
	cell("B", "fingers on the text, the only ink by the pane's left edge and out of the pane by the zoom, to 150: the text goes to the middle", {}, async (r, l) => {
		await far(r, l);
		const a = await r.pinch(1.5, [l.left + 10, l.top + 60]);
		expect(r.inPane("far", a.held!, 1), "PREMISE: the ink is out of the pane under the fingers").toBeNull();
		goesToTheMiddle(r, a);
	});
	cell("B", "it rested by the ink at 150, and a zoom to 200 further right takes the ink out of the pane: the text goes to the middle", {}, async (r, l) => {
		await far(r, l);
		await r.pinch(1.5, middle(r.place("far", l)));
		const now = await r.row(), a = await r.pinch(2, [r.at.left + 440, now.top + 60]);
		expect(r.inPane("far", a.held!, 1), "PREMISE: the ink is out of the pane under the fingers").toBeNull();
		expect(Math.abs(r.stand(a.rest) - r.gap(a.rest.k)), "the page at rest stands in its middle place").toBeLessThan(1);
	});
	cell("B", "fingers at the right of the text, ink at the left and out of the pane, to 200: the page rests where the hand left it", {}, async (r, l) => {
		await far(r, l);
		const a = await r.pinch(2, [l.left + 650, l.top + 60]);
		restsByHand(r, a);
	});
	cell("B", "no ink at the left, ink on the text, fingers in the blank left of the text, to 125, 150 and 200: the text goes to the middle", {}, async (r, l) => {
		await r.write("text", l.left + 40, l.top + 90); await r.learn("text");
		for (const to of [1.25, 1.5, 2]) {
			const a = await r.pinch(to, [r.at.left + 100, l.top + 60]);
			goesToTheMiddle(r, a); painted(r, a);
			await r.pinch(1, [r.at.left + 100, l.top + 60]);
		}
	});
	cell("B", "no ink at the left, ctrl and the wheel in the blank left of the text, to 150: the text goes to the middle", {}, async (r, l) => {
		await r.write("text", l.left + 40, l.top + 90); await r.learn("text");
		const a = await r.wheel(1.5, [r.at.left + 100, l.top + 60]);
		goesToTheMiddle(r, a); painted(r, a);
	});
	cell("B", "a ring round the first word hangs a few px left of the text, to 150: it is the text's own, and the text goes to the middle", {}, async (r, l) => {
		await r.write("ring", l.left - 8, l.top + 4); await r.learn("ring");
		const a = await r.pinch(1.5, [r.at.left + 100, l.top + 60]);
		expect(r.inPane("ring", a.held!, 30), "PREMISE: the ring stands in the pane under the fingers").not.toBeNull();
		goesToTheMiddle(r, a); painted(r, a);
	});
});

describe("E: what counts as left of the text, and ink that stands elsewhere than where it was written", () => {
	for (const [out, stays] of [[20, false], [29, true]] as const) {
		cell("E", `ink from ${out} px left of the text into it, a line is 24 px, to 150: ${stays ? "the page rests where the hand left it" : "the text goes to the middle"}`, {}, async (r, l) => {
			await r.write("ring", l.left - out, l.top + 90); await r.learn("ring");
			const a = await r.pinch(1.5, [r.at.left + 100, l.top + 60]);
			expect(r.inPane("ring", a.held!, 20), "PREMISE: the ink stands in the pane under the fingers").not.toBeNull();
			if (stays) restsByHand(r, a); else goesToTheMiddle(r, a);
			painted(r, a);
		});
		cell("E", `a picture from ${out} px left of the text into it, a line is 24 px, to 150: ${stays ? "the page rests where the hand left it" : "the text goes to the middle"}`, {}, async (r, l) => {
			await picture(r, l, l.left - out);
			const a = await r.pinch(1.5, [r.at.left + 100, l.top + 60]);
			if (stays) restsByHand(r, a); else goesToTheMiddle(r, a);
			painted(r, a);
		});
	}
	cell("E", "a ring round the first word and ink by the pane's left edge, to 150: the middle with that ink out of the pane, by the hand with it in view", {}, async (r, l) => {
		await far(r, l);
		await r.write("ring", l.left - 8, l.top + 4); await r.learn("ring");
		const out = await r.pinch(1.5, [l.left + 10, l.top + 60]);
		expect(r.inPane("far", out.held!, 1), "PREMISE: the ink is out of the pane under the fingers").toBeNull();
		expect(r.inPane("ring", out.held!, 30), "PREMISE: the ring stands in the pane under the fingers").not.toBeNull();
		goesToTheMiddle(r, out);
		await r.pinch(1, [l.left + 150, l.top + 60]);
		const a = await r.pinch(1.5, middle(r.place("far", await r.row())));
		restsByHand(r, a); painted(r, a);
	});
	for (const minimal of [false, true]) cell("E", `ink 43 px left of the letters, ${minimal ? "the Minimal theme" : "the default theme"}, fingers on it, to 200: the page rests where the hand left it`, { minimal }, async (r, l) => {
		await r.write("near", l.left - 43, l.top + 90, 1); await r.learn("near");
		const a = await r.pinch(2, middle(r.place("near", l)));
		expect(r.stand(a.held!) - r.gap(a.rest.k), "PREMISE: the hand left the text right of the middle").toBeGreaterThan(15);
		restsByHand(r, a); painted(r, a);
	});
	cell("E", "attached ink left of the text goes down with its line: where it was written it holds nothing, where it stands now the page rests by the hand", { attach: true }, async (r, l) => {
		await far(r, l, 2600);
		expect(await r.ask<number>("attached"), "PREMISE: the ink is attached").toBe(1);
		const was = r.place("far", l), down = await r.ask<Row>("linesAbove", 34);
		expect(down.top - l.top, "PREMISE: the line went down by more than the pane shows below it").toBeGreaterThan(780);
		const out = await r.pinch(1.5, middle(was));
		expect(r.inPane("far", out.held!, 1), "PREMISE: the ink stands below the pane").toBeNull();
		goesToTheMiddle(r, out);
		await r.pinch(1, [r.at.left + r.at.width / 2, l.top + 60]);
		const now = await r.ask<Row>("scrollDown", 700);
		await r.learn("far");
		const a = await r.pinch(1.5, middle(r.place("far", now)));
		expect(r.inPane("far", a.rest, 30), "the ink stands in the pane at rest").not.toBeNull();
		restsByHand(r, a); painted(r, a);
	});
});

describe("F: Infinite canvas on, nothing in the pane goes missing behind the lift", () => {
	for (const [what, loose] of NOTES.slice(0, 2)) cell("F", `Infinite canvas on, a note written on all round its text, ${what}, in to 150 and to 200, out to 150 and to 50, and from 50 to 150`, { canvas: true }, async (r, l) => {
		await allRound(r, l, loose);
		for (const to of [1.5, 2, 1.5, 0.5, 1.5]) {
			const now = await r.row(), at = middle(r.place("far", now));
			painted(r, await r.pinch(to, [Math.max(r.at.left + 40, at[0]), at[1]]));
		}
	});
});

describe("C: the wheel, the zoom bar and the slide after writing", () => {
	cell("C", "ctrl and the wheel on the ink, to 150: the page rests where the wheel left it", {}, async (r, l) => {
		await far(r, l);
		const a = await r.wheel(1.5, middle(r.place("far", l)));
		expect(r.inPane("far", a.rest, 30), "the ink stands in the pane at rest").not.toBeNull();
		restsByHand(r, a); painted(r, a);
	});
	cell("C", "ctrl and the wheel on the text, the ink out of the pane, to 150: the text goes to the middle", {}, async (r, l) => {
		await far(r, l);
		const a = await r.wheel(1.5, [l.left + 150, l.top + 60]);
		expect(r.inPane("far", a.held!, 1), "PREMISE: the ink is out of the pane at the wheel's last frame").toBeNull();
		goesToTheMiddle(r, a);
	});
	cell("C", "the zoom bar's plus with ink beside the text in view: the ink is whole in the pane at rest", {}, async (r, l) => {
		await near(r, l);
		await r.pinch(1.3, middle(r.place("near", l)));
		const was = await r.row(), a = await r.bar(2);
		expect(a.rest.k, "PREMISE: the bar zoomed in").toBeGreaterThan(was.k * 1.05);
		const b = r.place("near", a.rest);
		expect(b.x0, "the ink's left at rest is in the pane").toBeGreaterThan(r.at.left);
		expect(r.stand(a.rest) - r.gap(a.rest.k), "the page stands right of its middle place").toBeGreaterThan(40);
		painted(r, a);
	});
	cell("C", "the zoom bar's plus takes the ink by the pane's left edge out of the pane: the text goes to the middle", {}, async (r, l) => {
		await far(r, l);
		await r.pinch(1.3, middle(r.place("far", l)));
		const was = await r.row(), a = await r.bar(2);
		expect(a.rest.k, "PREMISE: the bar zoomed in").toBeGreaterThan(was.k * 1.05);
		expect(Math.abs(r.stand(a.rest) - r.gap(a.rest.k)), "the page at rest stands in its middle place").toBeLessThan(1);
	});
	const writes = async (r: Note, l: Row, name: Name, x: number | null): Promise<Act> => {
		await r.write("text", l.left + 40, l.top + 90); await r.learn("text");
		const now = await r.penOnSlide(1.5, [r.at.left + 100, l.top + 60], name, x);
		expect(r.stand(now) + now.slide - r.gap(now.k), "PREMISE: the page still stands right of its middle place, its slide counted").toBeGreaterThan(40);
		const a = await r.wait(5300);
		await r.learn(name);
		return a;
	};
	cell("C", "written left of the text right after a zoom: the page stands as the pen left it, five seconds on too", {}, async (r, l) => {
		const a = await writes(r, l, "near", r.at.left + 60), first = a.rows[0]!;
		expect(first.left - r.place("near", first).x1, "PREMISE: the ink stands left of the text").toBeGreaterThan(40);
		expect(a.rows.filter(f => Math.abs(f.left - first.left) > 3).map(f => `+${Math.round(f.t - first.t)} ms ${r1(f.left)}`).slice(0, 12), `frames in which the text did not stand at ${r1(first.left)}`).toEqual([]);
		painted(r, a);
	});
	cell("C", "written on the text right after a zoom, nothing at the left: the page slides to the middle once the pen has rested", {}, async (r, l) => {
		const a = await writes(r, l, "ring", null);
		expect(a.rows[0]!.left - a.rest.left, "the text slid left").toBeGreaterThan(40);
		expect(Math.abs(r.stand(a.rest) - r.gap(a.rest.k)), "the page at rest stands in its middle place").toBeLessThan(1);
		painted(r, a);
	});
});

describe("D: other panes, and ink past the page's left edge", () => {
	cell("D", "the Minimal theme, fingers on the ink, to 150 and to 200: the page rests where the hand left it", { minimal: true }, async (r, l) => {
		await far(r, l);
		for (const to of [1.5, 2]) {
			const a = await r.pinch(to, middle(r.place("far", await r.row())));
			restsByHand(r, a); painted(r, a);
			await r.pinch(1, [r.at.left + 100, l.top + 60]);
		}
	});
	cell("D", "a pane 900 wide, fingers on the ink, to 150: the page rests where the hand left it", { width: 900 }, async (r, l) => {
		await far(r, l);
		const a = await r.pinch(1.5, middle(r.place("far", l)));
		expect(r.inPane("far", a.rest, 30), "the ink stands in the pane at rest").not.toBeNull();
		restsByHand(r, a); painted(r, a);
	});
	cell("D", "a note written from right to left, fingers at its left, to 150: the text goes where it goes without ink there", { dir: "rtl" }, async (r, l) => {
		const at: [number, number] = [r.at.left + 36, l.top + 95], without = await r.pinch(1.5, at);
		await r.pinch(1, [r.at.left + r.at.width / 2, at[1]]);
		await far(r, await r.row());
		const a = await r.pinch(1.5, at);
		expect(r.inPane("far", a.held!, 30), "PREMISE: the ink stands in the pane under the fingers").not.toBeNull();
		expect(Math.abs(a.rest.left - without.rest.left), `the text's left, ${r1(without.rest.left)} without the ink and ${r1(a.rest.left)} with it`).toBeLessThan(3);
	});
	let file = "", at: Box | null = null;
	cell("D", "premise for the next: the ink file with a stroke 250 px further left", {}, async (r, l) => {
		await far(r, l);
		await r.page.waitForTimeout(600);
		const b = r.known.get("far")!, saved = await r.ask<string | null>("file");
		expect(saved, "PREMISE: the note's ink is saved").not.toBeNull();
		file = await r.ask<string>("moved", saved, COLORS.far, -250); at = { ...b, x0: b.x0 - 250, x1: b.x1 - 250 };
	});
	it("ink past the page's own left edge, from 50 to 150 with the page pulled past its limit: it slides out of the pane painted, it does not vanish at the lift", async () => {
		expect(file, "PREMISE: the file of the cell before").not.toBe("");
		await past(file, at!);
	}, 120_000);
});

async function past(file: string, at: Box): Promise<void> {
	const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2, hasTouch: true }), page = await context.newPage(), cdp = await context.newCDPSession(page);
	await page.setContent('<!doctype html><body class="theme-light mod-windows"></body>');
	for (const content of [APP_CSS, css + REAL_OBSIDIAN_CSS]) await page.addStyleTag({ content });
	await page.addScriptTag({ content: script });
	const r = new Note("D-ink-past-the-page-s-left-edge", context, page, cdp, PANE);
	try {
		const l = await r.ask<Row>("mount", { ...PANE, file });
		r.known.set("far", at);
		await r.pinch(0.5, [PANE.left + PANE.width / 2, l.top + 60]);
		const a = await r.pinch(1.5, [PANE.left + 60, middle(r.place("far", await r.row()))[1]]);
		expect(r.inPane("far", a.held!, 30), "PREMISE: the ink stands in the pane under the fingers").not.toBeNull();
		expect(a.held!.left - a.rest.left, "PREMISE: the page slid back by more than the ink's picture has to spare").toBeGreaterThan(250);
		painted(r, a);
	} finally { await r.done(); }
}

function aboutTheMiddle(r: Note, l: Row, was: Row, now: Row, bare = false): void {
	const q = now.k / was.k, cx = r.at.left + r.at.width / 2, cy = r.at.top + r.at.height / 2, low = Math.min(64, (r.at.height - 15) / 12) * Math.min(1, (now.k - 1) * 4);
	const mostX = bare ? now.left - r.stand(now) + r.gap(now.k) : r.at.left + r.gap(now.k) + (l.left - r.at.left) * now.k, mostY = r.at.top + low + (l.top - r.at.top) * now.k;
	const x = Math.min(mostX, cx - (cx - was.left + (bare ? was.pan : 0)) * q), y = Math.min(mostY, cy - (cy - was.top + (bare ? was.down : 0)) * q);
	expect(Math.abs(now.left - x), `${r1(was.k * 100)} to ${r1(now.k * 100)}: the text's left at ${r1(now.left)}, it stood at ${r1(was.left)} and belongs at ${r1(x)}`).toBeLessThan(3);
	expect(Math.abs(now.top - y), `${r1(was.k * 100)} to ${r1(now.k * 100)}: the fifth line's top at ${r1(now.top)}, it stood at ${r1(was.top)} and belongs at ${r1(y)}`).toBeLessThan(4);
}
const beside = async (r: Note, l: Row, what: "loose ink" | "attached ink" | "a picture"): Promise<Name> => {
	if (what === "a picture") { await picture(r, l, l.left - 110); return "picture"; }
	await r.write("near", l.left - 110, l.top + 90, 3, what === "attached ink" ? 2600 : 200); await r.learn("near");
	expect(await r.ask<number>("attached"), "PREMISE: whether the ink is attached").toBe(what === "attached ink" ? 1 : 0);
	return "near";
};
const stands = async (r: Note, l: Row, pulled: 0 | 200 | 260): Promise<Row> => {
	if (pulled) { await r.pinch(1.3, [l.left + 420, l.top + 60]); await r.drag([r.at.left + 200, r.at.top + 500], pulled); } else await r.pinch(1.3, [r.at.left + 40, l.top + 60]);
	const now = await r.row();
	expect(r.stand(now) - r.gap(now.k), "PREMISE: the page stands right of its middle place").toBeGreaterThan(80);
	return now;
};
const WAYS = [[0, "a page a pinch left there"], [200, "a page one finger pulled 200 px"], [260, "a page one finger pulled 260 px"]] as const;

describe("S: the zoom bar's steps, ink or a picture left of the text in view", () => {
	for (const what of ["loose ink", "attached ink", "a picture"] as const) for (const [pulled, way] of WAYS) cell("S", `plus, ${what} beside the text, ${way}: the pane's middle holds and the page stays beside it`, { attach: what === "attached ink" }, async (r, l) => {
		const name = await beside(r, l, what), was = await stands(r, l, pulled), a = await r.bar(2);
		expect(a.rest.k, "PREMISE: the bar zoomed in").toBeGreaterThan(was.k * 1.05);
		expect(r.inPane(name, a.rest, 30), "it stands in the pane at rest").not.toBeNull();
		aboutTheMiddle(r, l, was, a.rest); painted(r, a);
	});
	for (const what of ["loose ink", "attached ink", "a picture"] as const) cell("S", `minus from 185 to 156 and to 125, ${what} beside the text: the pane's middle holds and the page stays beside it`, { attach: what === "attached ink" }, async (r, l) => {
		const name = await beside(r, l, what);
		await r.pinch(1.85, [r.at.left + 40, l.top + 60]);
		for (let was = await r.row(); was.k > 1.3; ) {
			const a = await r.bar(0);
			expect(a.rest.k, "PREMISE: the bar zoomed out").toBeLessThan(was.k * 0.95);
			expect(r.inPane(name, a.rest, 30), "it stands in the pane at rest").not.toBeNull();
			aboutTheMiddle(r, l, was, a.rest); painted(r, a);
			was = a.rest;
		}
	});
	for (const [pulled, way] of WAYS.slice(0, 2)) cell("S", `four presses, plus and minus by turns, ink beside the text, ${way}: each holds the pane's middle, and the last ends where the first began`, {}, async (r, l) => {
		await beside(r, l, "loose ink");
		await stands(r, l, pulled);
		const was = (await r.bar(2)).rest;
		for (const step of [2, 0, 0, 2] as const) aboutTheMiddle(r, l, was, (await r.bar(step)).rest);
		const now = await r.row();
		expect(Math.abs(now.k - was.k), "PREMISE: the steps came back").toBeLessThan(0.01);
		expect([Math.abs(now.left - was.left) < 3, Math.abs(now.top - was.top) < 4], `${r1(was.left)},${r1(was.top)} before, ${r1(now.left)},${r1(now.top)} after`).toEqual([true, true]);
	});
	cell("S", "plus twice, the second a moment behind the first, ink beside the text: the pane's middle holds", {}, async (r, l) => {
		await beside(r, l, "loose ink");
		const was = await stands(r, l, 0);
		await r.ask("bar", 2);
		await r.page.waitForTimeout(90);
		const a = await r.bar(2);
		expect(a.rest.k, "PREMISE: both steps came").toBeGreaterThan(was.k * 1.3);
		aboutTheMiddle(r, l, was, a.rest);
	});
	cell("S", "plus takes the ink by the pane's left edge out of the pane, a page one finger pulled: the text goes to the middle", {}, async (r, l) => {
		await far(r, l);
		await r.pinch(1.3, middle(r.place("far", l)));
		await r.drag([r.at.left + 400, r.at.top + 500], -30);
		const was = await r.row();
		expect(r.inPane("far", was, 20), "PREMISE: the ink stands in the pane").not.toBeNull();
		const a = await r.bar(2);
		expect(r.inPane("far", a.rest, 1), "PREMISE: the step takes it out").toBeNull();
		expect(Math.abs(r.stand(a.rest) - r.gap(a.rest.k)), "the page at rest stands in its middle place").toBeLessThan(1);
	});
	cell("S", "plus while the page still glides to its limit, the ink in view: the step goes from where the page is at that moment", {}, async (r, l) => {
		await far(r, l);
		const out = await r.pinch(0.5, [r.at.left + r.at.width / 2, l.top + 60]);
		const a = await r.barOnSlide(1.3, middle(r.place("far", out.rest)), 2), was = a.rows[0]!;
		expect(was.slide, "PREMISE: the page glides at the press").toBeGreaterThan(30);
		expect(a.rest.k, "PREMISE: the bar zoomed in").toBeGreaterThan(was.k * 1.05);
		aboutTheMiddle(r, l, was, a.rest);
	});
	for (const step of [0, 1] as const) cell("S", `${step ? "the 100 button" : "minus"} to 100, ink beside the text: the text stands where it stood before the zoom`, {}, async (r, l) => {
		await beside(r, l, "loose ink");
		await stands(r, l, 0);
		if (!step) await r.bar(0);
		const { rest } = await r.bar(step);
		expect(rest.k, "PREMISE: the bar went to 100").toBe(1);
		expect([Math.abs(rest.left - l.left) < 1, Math.abs(rest.top - l.top) < 1, rest.scroll], `the text at ${r1(rest.left)},${r1(rest.top)}, before the zoom at ${r1(l.left)},${r1(l.top)}`).toEqual([true, true, 0]);
	});
});

describe("T: the zoom bar's steps, nothing left of the text in view", () => {
	for (const pulled of [0, 260] as const) cell("T", `plus, no ink at the left, ${pulled ? "a page one finger pulled 260 px" : "a page in its middle place"}: its pan comes off, and then the pane's middle holds`, {}, async (r, l) => {
		await r.write("text", l.left + 40, l.top + 90); await r.learn("text");
		await r.pinch(1.3, [l.left + 250, l.top + 60]);
		if (pulled) await r.drag([r.at.left + 200, r.at.top + 500], pulled);
		const was = await r.row(), a = await r.bar(2);
		expect(a.rest.k, "PREMISE: the bar zoomed in").toBeGreaterThan(was.k * 1.05);
		aboutTheMiddle(r, l, was, a.rest, true); painted(r, a);
	});
	cell("T", "plus, Infinite canvas on, ink beside the text: its pan comes off, and then the pane's middle holds", { canvas: true }, async (r, l) => {
		await beside(r, l, "loose ink");
		await r.pinch(1.3, [r.at.left + 40, l.top + 60]);
		const was = await r.row(), a = await r.bar(2);
		expect(a.rest.k, "PREMISE: the bar zoomed in").toBeGreaterThan(was.k * 1.05);
		aboutTheMiddle(r, l, was, a.rest, true);
	});
});

type Switch = { scroll?: number; narrow?: boolean; off?: 0.5 | 1 | 2; never?: boolean };
const switched = async (r: Note, l: Row, o: Switch): Promise<void> => {
	r.blind = true;
	if (o.never) {
		await far(r, l);
		await r.write("text", r.at.left + r.at.width - 80, l.top + 90, 3, 1500);
	} else {
		await r.canvasTo(true);
		await r.pinch(0.5, [l.left + 60, l.top + 60]);
		const now = await r.row();
		await r.write("far", r.at.left + 14, now.top + 45);
		await r.write("text", now.left + 1330 * now.k, now.top + 45, 1.5);
		await r.pinch(o.off === 2 ? 2 : 1, [now.left + 60, now.top + 45]);
		if (o.off === 0.5) await r.pinch(0.5, [now.left + 60, now.top + 45]);
	}
	if (o.narrow !== false) await r.pane(553, 907);
	if (!o.never) await r.canvasTo(false);
	if (o.scroll !== undefined) expect(Math.abs(await r.ask<number>("sideways", o.scroll) - o.scroll), "PREMISE: the note takes the scroll").toBeLessThan(1);
};
const left45 = (r: Note): [number, number] => [r.at.left + 45, r.at.top + 270];
function inPlace(r: Note, a: Act): void {
	const f = a.rest, off = f.scroll * f.k, inner = r.at.width - 15, lo = r.at.left, hi = lo + inner;
	expect(f.k, "PREMISE: at or under 100 percent").toBeLessThan(1.001);
	expect(f.left + off, `the rows' start with the note scrolled to its left end, the pane from ${lo}`).toBeGreaterThan(lo - 1);
	if (f.page === null || f.right === null) return;
	const page = f.page + off, right = f.right + off;
	if (right - page <= inner) {
		expect(f.scroll, "the note's scroll sideways, the page fits its pane").toBeLessThan(1);
		expect(Math.abs((f.page + f.right) / 2 - (lo + hi) / 2), `the page at rest ${r1(f.page)}..${r1(f.right)}, the pane ${lo}..${hi}`).toBeLessThan(3);
	} else { expect(page, "the page's left edge, its scroll taken off").toBeLessThan(lo + 1); expect(right, "the page's right edge, its scroll taken off").toBeGreaterThan(hi - 1); }
}

describe("H: Infinite canvas was on and is switched off, then a zoom to 100 percent or less", () => {
	for (const scroll of [487, 300, 207, 100, 0]) cell("H", `the canvas off at 100, the note scrolled ${scroll} px sideways, fingers to 45: the page rests in the middle, where the same zoom puts it the next time`, {}, async (r, l) => {
		await switched(r, l, { scroll });
		const a = await r.pinch(0.45, left45(r));
		await r.pinch(1, left45(r));
		await r.ask("sideways", 0);
		const next = await r.pinch(0.45, left45(r));
		expect(Math.abs(next.rest.k / a.rest.k - 1), "PREMISE: both zooms ended alike").toBeLessThan(0.005);
		expect(Math.abs(a.rest.left - next.rest.left), `the text's left, ${r1(a.rest.left)} the first time and ${r1(next.rest.left)} the next`).toBeLessThan(3);
		inPlace(r, a); inPlace(r, next);
	});
	cell("H", "the pane as wide as it was, the canvas off at 100, scrolled 487, fingers to 62: the page rests in the middle", {}, async (r, l) => { await switched(r, l, { scroll: 487, narrow: false }); inPlace(r, await r.pinch(0.62, left45(r))); });
	cell("H", "the canvas off at 200, fingers to 45: the page rests in the middle", {}, async (r, l) => { await switched(r, l, { off: 2 }); inPlace(r, await r.pinch(0.45, left45(r))); });
	cell("H", "as before: the canvas off at 50, fingers to 100 and to 45: the page rests in its place", {}, async (r, l) => {
		await switched(r, l, { off: 0.5 });
		await r.wait(300);
		inPlace(r, await r.pinch(1, left45(r))); inPlace(r, await r.pinch(0.45, left45(r)));
	});
	cell("H", "as before: the canvas off at 100, scrolled 487, fingers to 80, a page wider than the pane: it covers the pane once its scroll is taken off, the blank at the pane's right is not asked, and every row's start can be scrolled to", {}, async (r, l) => { await switched(r, l, { scroll: 487 }); inPlace(r, await r.pinch(0.8, left45(r))); });
	cell("H", "the canvas off in the narrower pane, the pane then wide again, fingers to 62: the page rests in the middle", {}, async (r, l) => {
		await switched(r, l, { scroll: 487 });
		await r.pane(PANE.left, PANE.width);
		inPlace(r, await r.pinch(0.62, left45(r)));
	});
	cell("H", "a sidebar opens while the page slides to its place at 66: every row's start is on the screen or can be scrolled to", {}, async (r, l) => {
		await switched(r, l, { scroll: 487, narrow: false });
		const from = await r.fingers(0.66, left45(r));
		await r.page.waitForTimeout(60);
		await r.pane(553, 907);
		await r.page.waitForTimeout(1100);
		inPlace(r, await r.filmed("fingers to 66, the pane narrower 60 ms after the lift", from));
	});
	cell("H", "a second pane shows the same note scrolled right, fingers to 45 in the first: the page rests in the middle", {}, async (r, l) => {
		await switched(r, l, { narrow: false });
		await r.pane(60, 907);
		expect(await r.ask<number>("second", { left: 1000, top: PANE.top, width: 560, height: PANE.height }, 487), "PREMISE: the second pane is scrolled right").toBeGreaterThan(300);
		await r.ask("sideways", 487);
		inPlace(r, await r.pinch(0.45, left45(r)));
	});
	cell("H", "the canvas off at 100, scrolled 487, ctrl and the wheel to 45: the page rests in the middle", {}, async (r, l) => { await switched(r, l, { scroll: 487 }); inPlace(r, await r.wheel(0.45, left45(r))); });
	cell("H", "the pane as wide as it was, the canvas off at 100, scrolled 487, the zoom bar's minus twice: the page rests in the middle", {}, async (r, l) => {
		await switched(r, l, { scroll: 487, narrow: false });
		inPlace(r, await r.bar(0));
		inPlace(r, await r.bar(0));
	});
	cell("H", "as before: the canvas off at 100, scrolled 487, the zoom bar's Fit: every row's start is on the screen or can be scrolled to", {}, async (r, l) => {
		await switched(r, l, { scroll: 487 });
		const f = (await r.bar(3)).rest;
		expect(f.left + f.scroll * f.k - r.at.left, "the rows' start with the note scrolled to its left end").toBeGreaterThan(-1);
	});
	for (const narrow of [true, false]) cell("H", `as before: Infinite canvas never on, ink to the pane's right end, ${narrow ? "the pane then narrower, " : ""}fingers to 80 and to 54: the page rests in its place`, {}, async (r, l) => {
		await switched(r, l, { never: true, narrow });
		if (narrow) await r.ask("sideways", 300);
		inPlace(r, await r.pinch(0.8, left45(r))); inPlace(r, await r.pinch(0.54, left45(r)));
	});
	for (const off of [1, 2] as const) cell("H", `as before: the canvas off at ${off * 100}, fingers to 150, then one finger pulls the page left as far as it goes: it stops at the page's own right edge`, {}, async (r, l) => {
		await switched(r, l, { off });
		const now = await r.pinch(1.5, left45(r));
		let f = now.rest;
		for (let i = 0; i < 4; i++) f = (await r.drag([r.at.left + r.at.width - 60, r.at.top + 400], -780)).rest;
		expect(now.rest.left - f.left, "PREMISE: the finger pulled the page left").toBeGreaterThan(300);
		expect(f.right, "PREMISE: the page is there").not.toBeNull();
		const end = r.at.left + r.at.width - r.scrollBar(f.k);
		expect(f.right!, `the page's right edge, the pane ends at ${end}`).toBeGreaterThan(end - r.gap(f.k) - 2);
	});
});
