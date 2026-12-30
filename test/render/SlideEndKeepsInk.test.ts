import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const OUT = ".lane-out/slide-end";
const APP_CSS = `
body { --file-margins: 32px 32px; --file-folding-offset: 24px; --font-text-size: 16px; --font-ui-smaller: 12px; margin: 0; }
.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller{padding:var(--file-margins);overflow-y:auto;overflow-x:hidden}
.markdown-source-view.mod-cm6 .cm-editor{height:100%;font-size:var(--font-text-size)}
.markdown-source-view.mod-cm6 .cm-gutters{flex:0 0 auto;border-right:none!important;margin-inline-end:var(--file-folding-offset);font-size:var(--font-ui-smaller);z-index:1}
`;
const BAR_CSS = "body.styled-scrollbars ::-webkit-scrollbar{width:12px;height:12px}.view-content>.markdown-source-view.mod-cm6>.cm-editor>.cm-scroller.handwriting-hscroll-axis{overflow-x:auto}";
const VIEW = { width: 1600, height: 900 }, PANE = { left: 44, top: 60, width: 1396, height: 834 };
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
import { setCanvasNoteOverrideForTest } from "../../src/inline/CanvasNoteOverride";
import { parsePage, serializePage } from "../../src/model/PageData";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isWin: true });
installObsidianDom();
const PATH = "note.md", ids = new Map(), files = new Map();
const keep = (id, page) => { files.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (files.has(id) ? parsePage(files.get(id), id) : null), scheduleSidecar: keep, scheduleSidecarNow: async (id, page) => keep(id, page), notify: () => {} });
const overrides = new Map();
setCanvasNoteOverrideForTest({ canvasForNote: (path, all) => (path !== null && overrides.has(path) ? overrides.get(path) : all), onChanged: () => () => {} });
const app = { commands: { executeCommandById: () => false }, vault: { getConfig: k => (k === "readableLineLength" ? true : undefined) } };
window.activeWindow = window; window.activeDocument = document;
const frame = () => new Promise(r => requestAnimationFrame(() => r())), frames = async n => { for (let i = 0; i < n; i++) await frame(); };
const SAY = ["By eight the market is loud. Crates come up the steps two at a time, somebody counts them aloud, and the ice under the fish has already begun to run down the stones.",
	"A school class crosses the bridge in pairs. The teacher stops halfway to show them the tide marks on the pillar, and one boy writes the numbers down in his book.",
	"At noon the wind drops and the flags hang straight down. The old men move their chairs into the shade of the net store, where the talk is slow and nobody hurries."];
const TEXT = Array.from({ length: 15 }, (_, i) => (i % 2 ? "" : SAY[(i / 2) % 3])).join("\\n");
const ROWS = ["bread near the lantern", "water under the ladder", "bridge behind the bread", "lantern beside the kettle", "market above the harbour", "window near the garden"];
const SHORT = Array.from({ length: 61 }, (_, i) => (i === 60 ? "" : i === 13 ? "strawberries on row 14 near the door" : "row " + String(i + 1).padStart(2, "0") + " " + ROWS[i % 6])).join("\\n");
const COLORS = { far: "#0000ff", text: "#ff0000", below: "#00a000" }, HIT = { far: (r, g, b) => b - r > 110 && b - g > 110, text: (r, g, b) => r - b > 110 && r - g > 110, below: (r, g, b) => g - r > 60 && g - b > 60 };
let view, pane, own, n = 0, known = {}, start = SAY[2].slice(0, 24);
const rows = [], squares = [], eye = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
const line = () => [...view.contentDOM.querySelectorAll(".cm-line")].find(e => e.textContent.startsWith(start)) ?? null;
const fifth = () => line()?.getBoundingClientRect() ?? null;
function onCanvases(name, a) {
	const w = Math.ceil((a.x1 - a.x0) * 2), h = Math.ceil((a.y1 - a.y0) * 2);
	eye.canvas.width = w; eye.canvas.height = h;
	for (const c of pane.querySelectorAll("canvas")) {
		const r = c.getBoundingClientRect();
		if (!c.width || !c.height || !r.width || !c.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
		eye.drawImage(c, (r.left - a.x0) * 2, (r.top - a.y0) * 2, r.width * 2, r.height * 2);
	}
	const d = eye.getImageData(0, 0, w, h).data;
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, count = 0;
	for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 110 && HIT[name](d[i], d[i + 1], d[i + 2])) {
		const x = (i / 4) % w, y = (i / 4 - x) / w;
		count++; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
	}
	return count > 8 ? { x0: a.x0 + x0 / 2, x1: a.x0 + x1 / 2, y0: a.y0 + y0 / 2, y1: a.y0 + y1 / 2 } : null;
}
function asked(name, l, k) {
	const b = known[name], p = pane.getBoundingClientRect(), edge = { x0: p.left, x1: p.right - 15, y0: p.top, y1: p.bottom - 15 };
	const all = { x0: l.left + b.x0 * k, x1: l.left + b.x1 * k, y0: l.top + b.y0 * k, y1: l.top + b.y1 * k };
	const cut = a => ({ x0: Math.max(edge.x0, a.x0), x1: Math.min(edge.x1, a.x1), y0: Math.max(edge.y0, a.y0), y1: Math.min(edge.y1, a.y1) }), want = cut(all);
	if (want.x1 - want.x0 < 8 || want.y1 - want.y0 < 4) return null;
	return { want, whole: want.x0 === all.x0 && want.x1 === all.x1, got: onCanvases(name, cut({ x0: want.x0 - 14, x1: want.x1 + 14, y0: want.y0 - 14, y1: want.y1 + 14 })) };
}
function row() {
	const o = own, s = view.scrollDOM, l = fifth(), ink = {};
	if (l) for (const name of Object.keys(known)) ink[name] = asked(name, l, o.pinchScaleNow);
	return { n, t: performance.now(), k: o.pinchScaleNow, live: !!o.pinchPreview, left: l?.left ?? NaN, top: l?.top ?? NaN, scroll: s.scrollLeft, slide: o.bounceState ? o.bounceOffset.x : 0, bar: s.offsetHeight - s.clientHeight, layer: [o.committedCanvas.width, o.committedCanvas.height], ink };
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
	}).observe(pulse);
	let wide = false;
	const beat = () => { wide = !wide; pulse.style.width = (wide ? 2 : 1) + "px"; requestAnimationFrame(beat); };
	requestAnimationFrame(beat);
}
const resizes = [];
let observing = false, again = false;
const higher = by => { pane.style.height = Number.parseFloat(pane.style.height) + by + "px"; };
function hear() {
	const Native = window.ResizeObserver;
	window.ResizeObserver = class extends Native { constructor(say) { super((entries, me) => {
		const speak = () => { const were = resizes.length; observing = true; try { say.call(me, entries, me); } finally { observing = false; } return resizes.length > were; };
		const landed = again && resizes.some(r => r.n === n && r.by === "landing");
		if (landed) higher(12);
		if (speak() && landed) { again = false; higher(-12); speak(); } else if (landed) higher(-12);
	}); } };
}
function listen(refused, later) {
	const size = () => [own.committedCanvas.width, own.committedCanvas.height, view.scrollDOM.clientWidth, view.scrollDOM.clientHeight];
	const { handleResize, landCanvasOff } = own, counts = () => [own.wholePaints ?? 0, own.standInCopies ?? 0, own.standInDeferrals ?? 0];
	const lower = () => requestAnimationFrame(() => { if (own.repaintQueued) lower(); else higher(later); });
	let landing = false;
	own.landCanvasOff = (...a) => { landing = true; try { return landCanvasOff.apply(own, a); } finally { landing = false; } };
	own.handleResize = (...a) => {
		const by = landing ? "landing" : observing ? "observer" : "other", from = size(), was = counts();
		if (landing && refused) own.shownMoves++;
		handleResize.apply(own, a);
		if (landing && later) setTimeout(lower, 100);
		const is = counts();
		resizes.push({ n, by, from, to: size(), ink: ["drawn", "copied in", "put off"].filter((_, i) => is[i] > was[i]).join(", "), held: own.standIn !== null });
	};
}
window.slideEnd = {
	async mount(m) {
		again = !!m.again;
		if (m.refused !== undefined || m.bar || m.later) hear();
		setPenInk(true); setScrollExpansionEnabled(false); Ink.setRegularNoteZoomEnabled?.(true); setInlineTool("pen"); setInkSizeMult("pen", 3); setAutoAttach(false); setPenToolsMode("hide"); setNoteZoomControlsMode("hide");
		if (m.file) { ids.set(PATH, "p1"); files.set("p1", m.file); }
		if (m.canvas) overrides.set(PATH, true);
		if (m.short) start = "strawberries";
		const leaf = document.body.appendChild(document.createElement("div")), content = leaf.appendChild(document.createElement("div"));
		leaf.className = "workspace-leaf-content"; content.className = "view-content";
		pane = content.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view cm-s-obsidian mod-cm6 is-live-preview is-readable-line-width";
		pane.style.cssText = "position:absolute;left:" + m.left + "px;top:" + m.top + "px;width:" + m.width + "px;height:" + m.height + "px;overflow:hidden;display:flex;flex-direction:column";
		view = new EditorView({ parent: pane });
		const sizer = document.createElement("div"), inner = document.createElement("div"), native = view.scrollDOM.insertBefore.bind(view.scrollDOM);
		sizer.className = "cm-sizer"; inner.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.append(inner); inner.append(view.contentDOM);
		view.scrollDOM.insertBefore = (e, before) => e.classList?.contains("cm-gutters") ? inner.insertBefore(e, view.contentDOM) : native(e, before);
		view.setState(EditorState.create({ doc: m.short ? SHORT : TEXT, extensions: [history(), keymap.of([...historyKeymap, ...defaultKeymap]), EditorView.lineWrapping, lineNumbers(), inkOverlayExtension(),
			editorInfoField.init(() => ({ app, file: { path: PATH }, editor: {} }))] }));
		for (let i = 0; i < 120 && !(overlayForPath(PATH) && inlineInk.isLoaded(PATH)); i++) await frame();
		own = overlayForPath(PATH); known = m.known ?? {};
		if (m.refused !== undefined || m.bar || m.later) listen(!!m.refused, m.later);
		number();
		await frames(60);
		return row();
	},
	row,
	since(from) { return rows.filter(r => r.n >= from); },
	resizes: from => resizes.filter(r => r.n >= from),
	async pen(name, points) {
		setInkColorHex("pen", COLORS[name]);
		const send = (type, p, buttons) => (document.elementFromPoint(p[0], p[1]) ?? view.contentDOM).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: p[0], clientY: p[1], buttons, pressure: buttons ? 0.5 : 0 }));
		send("pointermove", points[0], 0); await frame(); send("pointerdown", points[0], 1); await frame();
		for (const p of points.slice(1)) { send("pointermove", p, 1); await frame(); }
		send("pointerup", points.at(-1), 0); await frames(20);
		const xs = points.map(p => p[0]), ys = points.map(p => p[1]), l = fifth(), b = onCanvases(name, { x0: Math.min(...xs) - 12, x1: Math.max(...xs) + 12, y0: Math.min(...ys) - 12, y1: Math.max(...ys) + 12 });
		if (b) known[name] = { x0: b.x0 - l.left, x1: b.x1 - l.left, y0: b.y0 - l.top, y1: b.y1 - l.top };
		return !!b;
	},
	async sideways(to) { view.scrollDOM.scrollLeft = to; await frames(50); return view.scrollDOM.scrollLeft; },
	word() { const l = line(), r = document.createRange(), t = document.createTreeWalker(l, NodeFilter.SHOW_TEXT).nextNode(); r.setStart(t, 0); r.setEnd(t, 12); const b = r.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; },
	kept: () => ({ file: files.get(ids.get(PATH)) ?? null, known }),
};
`;

type Box = { x0: number; y0: number; x1: number; y1: number };
type Name = "far" | "text" | "below";
type Asked = { want: Box; whole: boolean; got: Box | null } | null;
type Row = { n: number; t: number; k: number; live: boolean; left: number; top: number; scroll: number; slide: number; bar: number; layer: [number, number]; ink: Partial<Record<Name, Asked>> };
type Picture = { n: number; seen: Record<Name, Box | null>; png: string };
type Kept = { file: string | null; known: Partial<Record<Name, Box>> };
type Resize = { n: number; by: "landing" | "observer" | "other"; from: Size; to: Size; ink: string; held: boolean };
type Size = [number, number, number, number];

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
	const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d", { willReadFrequently: true })!;
	g.drawImage(bmp, 0, 0);
	const W = bmp.width, px = W / (wide as number), d = g.getImageData(0, 0, W, bmp.height).data, B = bits as number, S = square as number;
	const dark = (i: number): boolean => d[4 * (Math.floor((i + 0.5) * S * px) + W * Math.floor(S * px / 2))]! < 128;
	let n = 0;
	for (let i = 0; i < B; i++) { if (dark(i) === dark(i + B)) return null; if (dark(i)) n |= 1 << i; }
	const box = (hit: (r: number, g: number, b: number) => boolean) => {
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, count = 0;
		for (let i = 4 * W * Math.ceil((S + 2) * px); i < d.length; i += 4) if (hit(d[i]!, d[i + 1]!, d[i + 2]!)) {
			const x = (i / 4) % W, y = (i / 4 - x) / W;
			count++; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
		}
		return count > 8 ? { x0: x0 / px, y0: y0 / px, x1: x1 / px, y1: y1 / px } : null;
	};
	return { n, seen: { far: box((r, g, b) => b - r > 110 && b - g > 110), text: box((r, g, b) => r - g > 110 && r - b > 110), below: box((r, g, b) => g - r > 60 && g - b > 60) }, png };
}, [png, VIEW.width, BITS, SQUARE] as const) as Promise<Picture | null>;

const r1 = (v: number) => (Math.round(v * 10) / 10).toString();
const NAMES: readonly Name[] = ["far", "text", "below"];
const off = (got: Box, want: Box, whole: boolean): number => Math.max(Math.abs(got.x0 - want.x0), Math.abs(got.x1 - want.x1), ...(whole ? [Math.abs(got.y0 - want.y0), Math.abs(got.y1 - want.y1)] : []));

type Word = { x: number; y: number; w: number; h: number };
type Walked = { rows: Row[]; pictures: Picture[] };

class Note {
	private frames: string[] = [];
	private constructor(readonly page: Page, readonly cdp: CDPSession, readonly at: typeof PANE, readonly thrown: string[]) {}
	static async open(width: number, m: { short?: boolean; canvas?: boolean; screen?: number; high?: number; refused?: boolean; bar?: boolean; again?: boolean; later?: number } & Partial<Kept> = {}): Promise<[Note, Row]> {
		const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: m.screen ?? (m.short ? 2.000499963760376 : 2), hasTouch: true }), page = await context.newPage(), cdp = await context.newCDPSession(page), thrown: string[] = [];
		page.on("pageerror", e => thrown.push(String(e)));
		await page.setContent(`<!doctype html><body class="theme-light mod-windows${m.bar ? " styled-scrollbars" : ""}"></body>`);
		for (const content of [APP_CSS, css + REAL_OBSIDIAN_CSS, ...(m.short ? [readFileSync(here("./fixtures/minimal-9.0.2-theme.css"), "utf8"), "body{--font-text-size:17px;--font-ui-smaller:12px}"] : []), ...(m.bar ? [BAR_CSS] : [])]) await page.addStyleTag({ content });
		await page.addScriptTag({ content: script });
		const note = new Note(page, cdp, { ...PANE, width, height: m.high ?? PANE.height }, thrown);
		return [note, await note.ask<Row>("mount", { ...note.at, ...m })];
	}
	ask<T>(m: string, ...a: unknown[]): Promise<T> { return this.page.evaluate(([m, a]) => (window as any).slideEnd[m as string](...(a as unknown[])), [m, a] as const) as Promise<T>; }
	row(): Promise<Row> { return this.ask<Row>("row"); }
	async write(name: Name, x: number, y: number, step = 3): Promise<void> {
		expect(await this.ask<boolean>("pen", name, Array.from({ length: 16 }, (_, i) => [x + i * step, y + (i % 4 < 2 ? 0 : 10)])), `PREMISE: the ${name} stroke is written and painted`).toBe(true);
	}
	private touch(type: "touchStart" | "touchMove" | "touchEnd", points: [number, number][] = [], id = 1) {
		return this.cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], i) => ({ id: id + i, x, y, radiusX: 10, radiusY: 10, force: 0.5 })) } as never);
	}
	private take = (e: { data: string; sessionId: number }) => {
		this.frames.push(e.data);
		void this.cdp.send("Page.screencastFrameAck", { sessionId: e.sessionId }).catch(() => {});
	};
	async fingers(to: number, x: number, film = false): Promise<Walked> {
		const from = await this.row(), y = this.at.top + this.at.height / 2, q = to / from.k, steps = 30, first = q < 1 ? 540 : 540 / q, two = (s: number): [number, number][] => [[x, y - s / 2], [x, y + s / 2]];
		await this.touch("touchStart", two(first));
		for (let i = 1; i <= steps; i++) { await this.page.waitForTimeout(16); await this.touch("touchMove", two(first * (1 + (q - 1) * i / steps))); }
		let span = first * q, k = 0;
		for (let i = 0; i < 20; i++) {
			await this.page.waitForTimeout(60);
			k = (await this.row()).k;
			if (Math.abs(k / to - 1) < 0.002) break;
			span *= to / k;
			await this.touch("touchMove", two(span));
		}
		expect(Math.abs(k / to - 1), `PREMISE: the fingers hold it at ${to}, it is at ${k}`).toBeLessThan(0.002);
		if (film) await this.film();
		await this.page.waitForTimeout(300);
		await this.touch("touchEnd");
		await this.page.waitForTimeout(1200);
		return this.walked(from.n, film);
	}
	async hand(to: number, [x, y]: [number, number], hold: [number, number], film = false): Promise<Walked> {
		const from = await this.row(), ratio = to / from.k, room = 2 * Math.min(y - this.at.top, this.at.top + this.at.height - y) - 60, first = ratio < 1 ? Math.min(440, room) : 230, s0 = first * ratio > room ? room / ratio : first;
		let grain = 2, s = s0 * ratio, k = NaN;
		const part = (n: number) => Math.round(n * grain) / grain;
		const pair = (s: number): [number, number][] => { const a = Math.min(0.12, 14 / s), c = s / 2 * Math.cos(a), d = s / 2 * Math.sin(a); return [[part(x + d), part(y - c)], [part(x - d), part(y + c)]]; };
		if (film) await this.film();
		await this.touch("touchStart", [pair(s0)[0]!]); await this.page.waitForTimeout(8);
		await this.touch("touchStart", pair(s0)); await this.page.waitForTimeout(20);
		for (let i = 1; i <= 40; i++) { await this.touch("touchMove", pair(s0 * Math.pow(ratio, i / 40))); await this.page.waitForTimeout(14); }
		grain = 100;
		for (let i = 0; i < 12; i++) {
			await this.page.waitForTimeout(60);
			k = (await this.row()).k;
			if (k >= hold[0] && k <= hold[1]) break;
			s *= to / k;
			await this.touch("touchMove", pair(s));
		}
		expect(k >= hold[0] && k <= hold[1], `PREMISE: the fingers hold it between ${hold.join(" and ")}, it is at ${k}`).toBe(true);
		await this.page.waitForTimeout(60);
		await this.page.screenshot({ clip: { x: 0, y: 0, ...VIEW } });
		await this.touch("touchMove", [pair(s)[1]!], 2); await this.page.waitForTimeout(14);
		await this.touch("touchEnd");
		await this.page.waitForTimeout(2000);
		return this.walked(from.n, film);
	}
	private async film(): Promise<void> {
		this.cdp.on("Page.screencastFrame", this.take as never);
		await this.cdp.send("Page.startScreencast", { format: "png", maxWidth: VIEW.width, maxHeight: VIEW.height, everyNthFrame: 1 });
	}
	private async walked(from: number, film: boolean): Promise<Walked> {
		if (film) await this.cdp.send("Page.stopScreencast");
		const all = await this.ask<Row[]>("since", from), rows = all.slice(all.map(r => r.live).lastIndexOf(true)), pictures: Picture[] = [];
		expect(rows[0]!.live, "PREMISE: the fingers zoomed it").toBe(true);
		for (const png of this.frames) { const p = await read(png); if (p && p.n >= rows[0]!.n) pictures.push(p); }
		return { rows, pictures };
	}
}

function whole(r: Note, name: string, { rows, pictures }: Walked, from: "left" | "right"): void {
	const held = rows[0]!, after = rows.slice(1), rest = rows.at(-1)!, by = new Map(after.map(f => [f.n, f])), at = (f: Row) => `+${Math.round(f.t - held.t)} ms`;
	const inFrames = after.flatMap(f => NAMES.flatMap(name => {
		const a = f.ink[name];
		return !a ? [] : !a.got ? [`${at(f)} frame: ${name} on no canvas`] : off(a.got, a.want, a.whole) > 1 ? [`${at(f)} frame: ${name} ${r1(off(a.got, a.want, a.whole))} px off its place`] : [];
	}));
	const shown = pictures.filter(p => by.has(p.n)), inPictures = shown.flatMap(p => NAMES.flatMap(name => {
		const f = by.get(p.n)!, a = f.ink[name], got = p.seen[name];
		return !a ? [] : !got ? [`${at(f)} picture: ${name} not painted`] : off(got, a.want, a.whole) > 3 ? [`${at(f)} picture: ${name} ${r1(off(got, a.want, a.whole))} px off its place`] : [];
	}));
	const line = (f: Row) => `${f.n} ${at(f)} k ${f.k} text ${r1(f.left)},${r1(f.top)} scroll ${r1(f.scroll)} slide ${r1(f.slide)} bar ${f.bar} layer ${f.layer.join("x")} ${NAMES.map(name => { const a = f.ink[name]; return `${name} ${!a ? "outside" : !a.got ? "NONE" : `${r1(a.got.x0)}..${r1(a.got.x1)} off ${r1(off(a.got, a.want, a.whole))}`}`; }).join(", ")}`;
	writeFileSync(`${OUT}/${name}.txt`, `${name}, at rest the text at ${r1(rest.left)}, in the frames behind the lift ${r1(Math.min(...after.map(f => f.left)))}..${r1(Math.max(...after.map(f => f.left)))}\n${[...inFrames, ...inPictures].join("\n") || "all ink in its place in every frame and picture"}\n${shown.length} pictures of ${after.length} frames\n\n${rows.map(line).join("\n")}\n`);
	const lost = shown.find(p => NAMES.some(name => by.get(p.n)!.ink[name] && !p.seen[name]));
	for (const [what, p] of [["lost", lost], ["rest", shown.at(-1)]] as const) if (p) writeFileSync(`${OUT}/${name}-${what}.png`, Uint8Array.from(atob(p.png), c => c.charCodeAt(0)));
	expect(r.thrown, "nothing was thrown").toEqual([]);
	expect(rest.k, "PREMISE: the zoom landed on 100 percent").toBe(1);
	const most = Math.max(...after.map(f => (from === "left" ? rest.left - f.left : f.left - rest.left)));
	expect(most, `PREMISE: the page slid home from the ${from}`).toBeGreaterThan(30);
	const last = after.map(f => f.slide !== 0).lastIndexOf(true), wide = after[last]?.layer[0];
	expect(wide !== undefined && after.slice(last + 1, last + 4).some(f => f.layer[0] !== wide), `PREMISE: right behind the slide the ink's layer is not as wide any more as in it, ${wide} px`).toBe(true);
	expect(after.filter(f => f.ink.text).length, "PREMISE: the ink on the text stands in the pane in every frame").toBe(after.length);
	expect(rest.t - held.t, "PREMISE: the frames reach 700 ms behind the lift").toBeGreaterThan(700);
	expect(shown.length, "PREMISE: the browser's own pictures of the slide").toBeGreaterThan(10);
	expect([...inFrames, ...inPictures], "ink in the pane that is not painted in its place").toEqual([]);
}

function said(name: string, all: Resize[]): string {
	const text = all.map(r => `frame ${r.n} by the ${r.by}, ${r.from.join(" ")} to ${r.to.join(" ")}, ${r.ink || "nothing painted"}${r.held ? ", an old picture held" : ""}`).join("\n");
	writeFileSync(`${OUT}/${name}-resizes.txt`, `${text}\n`);
	return text;
}

function twice(all: Resize[], refused: boolean, said: string): void {
	const i = all.findIndex(r => r.by === "landing"), land = all[i], next = all[i + 1];
	expect(land && [land.ink, land.held], `PREMISE: at the landing the old picture is ${refused ? "refused" : "copied in"}\n${said}`).toEqual(refused ? ["drawn", false] : ["copied in", true]);
	expect([next?.by, next?.n], `PREMISE: the size observer resizes the layer again in the landing's frame\n${said}`).toEqual(["observer", land!.n]);
	expect(land!.to[0] < land!.from[0] && next!.to[0] < land!.to[0], `PREMISE: each of the two leaves the layer narrower\n${said}`).toBe(true);
}

function emptied(all: Resize[], when: "landing" | "later", said: string): void {
	const i = all.findIndex(r => r.by === "landing"), land = all[i]!, rest = all.slice(i + 1).filter(r => r.ink), last = rest.at(-1);
	expect(all[i]?.ink, `PREMISE: at the landing the old picture is copied in\n${said}`).toBe("copied in");
	expect(rest[0] && [rest[0].n === land.n, rest[0].to[0] < land.to[0], rest[0].to[3] > land.from[3]], `PREMISE: the scroll bar goes in the landing's frame, the layer gets narrower and the pane higher\n${said}`).toEqual([true, true, true]);
	expect(last && [last.held, last.to[1] < last.from[1]], `PREMISE: the layer is resized once more, to a lower one, with an old picture held\n${said}`).toEqual([true, true]);
	if (when === "landing") expect([last!.n === land.n, last!.to[0] < land.from[0], last!.to[1] > land.from[1]], `PREMISE: all in the landing's frame, and the layer is narrower and higher behind it than in the slide\n${said}`).toEqual([true, true, true]);
	else expect(last!.n, `PREMISE: in a frame behind the landing's\n${said}`).toBeGreaterThan(land.n);
}

const FROM_THE_LEFT: readonly { far: boolean; refused?: boolean; bar?: boolean; again?: boolean; later?: number }[] = [{ far: true }, { far: false }, { far: true, refused: true }, { far: true, refused: false }, { far: true, bar: true, again: true }, { far: true, bar: true, later: -12 }];

describe("Infinite canvas off, a zoom out that lands on 100 percent with the page sliding home: no frame without the ink", () => {
	for (const { far, refused, bar, again, later } of FROM_THE_LEFT) it(`${far ? "ink on a word and left of it" : "ink on the text only"}, written with Infinite canvas on, the page scrolled sideways at 200 percent: it slides home from the left${refused === undefined ? "" : `, a second resize in the frame it lands in, the old picture ${refused ? "refused" : "copied in"} there`}${bar ? ", a scroll bar at the pane's foot till it is home" : ""}${again ? ", three resizes in the frame it lands in" : ""}${later ? `, and 100 ms later the pane is ${-later} px lower` : ""}`, async () => {
		const wide = PANE.width + (bar ? 0.13 : refused === undefined ? 0 : 0.4), high = bar ? PANE.height - 0.02 : PANE.height, screen = refused === undefined ? undefined : 1.25;
		const [first] = await Note.open(wide, { short: true, canvas: true, screen, high, bar });
		let kept: Kept;
		try {
			const w = await first.ask<Word>("word");
			await first.write("text", w.x - 6, w.y + 6, 6.8); await first.page.waitForTimeout(2600);
			if (far) await first.write("far", w.x - 106, w.y + 6); else await first.write("below", w.x + 40, w.y + 70);
			await first.page.waitForTimeout(2600);
			kept = await first.ask<Kept>("kept");
			expect(kept.file, "PREMISE: the note's ink is saved").not.toBeNull();
		} finally { await first.page.context().close(); }
		const [r, l] = await Note.open(wide, { short: true, screen, high, refused, bar, again, later, ...kept });
		try {
			await r.page.waitForTimeout(900);
			const { left, width, top, height } = r.at, opened = await r.ask<Word>("word");
			const on = (w: Word): [number, number] => [Math.round(Math.max(left + 45, w.x + w.w / 2)), Math.round(Math.min(top + height - 270, Math.max(top + 270, w.y + w.h / 2)))];
			await r.hand(2, on(opened), [1.98, 2.02]);
			let w = await r.ask<Word>("word");
			const past = far ? left - w.x - (kept.known.far!.x1 - (opened.x - l.left)) * w.w / opened.w : 0;
			expect(await r.ask<number>("sideways", far ? (await r.row()).scroll + 330 - past : 380), "PREMISE: the zoomed page takes the scroll").toBeGreaterThan(300);
			await r.page.waitForTimeout(900);
			w = await r.ask<Word>("word");
			const q = (await r.row()).k / 0.9989, home = Math.round(Math.min(left + width - 110, Math.max(left + 45, (opened.x * q - w.x) / (q - 1))));
			const name = `${far ? "ink-left-of-the-word" : "ink-on-the-text-only"}-home-from-the-left${refused === undefined ? "" : `-resized-twice-${refused ? "refused" : "copied"}`}${bar ? "-with-a-bar" : ""}${again ? "-three-resizes" : ""}${later ? "-pane-lower-later" : ""}`;
			const walked = await r.hand(0.9989, [home, on(w)[1]], [0.9982, 0.9995], true);
			if (refused !== undefined || bar) { const all = await r.ask<Resize[]>("resizes", walked.rows[0]!.n), text = said(name, all); if (refused !== undefined) twice(all, refused, text); else emptied(all, again ? "landing" : "later", text); }
			whole(r, name, walked, "left");
		} finally { await r.page.context().close(); }
	}, 120_000);

	it("ink left of the text and past the pane's left edge, a pane 900 wide, it slides home from the right", async () => {
		const [wide, w] = await Note.open(PANE.width);
		let kept: Kept;
		try {
			await wide.write("far", wide.at.left + 14, w.top + 90); await wide.write("text", w.left + 40, w.top + 90);
			await wide.page.waitForTimeout(600);
			kept = await wide.ask<Kept>("kept");
			expect(kept.file, "PREMISE: the note's ink is saved").not.toBeNull();
		} finally { await wide.page.context().close(); }
		const [r, l] = await Note.open(900, kept);
		try {
			expect(l.left + kept.known.far!.x1, "PREMISE: the ink at the left lies past the pane's edge").toBeLessThan(r.at.left);
			expect(l.ink.text?.got, "PREMISE: the ink on the text is painted").toBeTruthy();
			await r.fingers(2, l.left + 150);
			const x = Math.min(r.at.left + r.at.width - 110, Math.max(r.at.left + 45, 2 * (l.left + 120) - (await r.row()).left));
			whole(r, "ink-past-the-pane-home-from-the-right", await r.fingers(0.999, x, true), "right");
		} finally { await r.page.context().close(); }
	}, 120_000);
});
