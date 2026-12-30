import { beforeAll, afterAll, it, expect } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const MINIMAL_CSS = readFileSync(fileURLToPath(new URL("./fixtures/minimal-9.0.2-theme.css", import.meta.url)), "utf8");

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import { PEN_MIN_MULT } from "../../src/ink/InkSize";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

installObsidianDom();
const ids = new Map(), sidecars = new Map();
const save = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const PANE_W = 1397.5, PANE_H = 800, TEXT_LINE = 6;
let HOST_LEFT = 300;
let rig = null;

function installSizer(view) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth; return sizer;
}
const lineEl = view => view.contentDOM.querySelectorAll(".cm-line")[TEXT_LINE];
function line() {
	const range = document.createRange();
	range.selectNodeContents(lineEl(rig.view));
	const r = range.getBoundingClientRect();
	return { x: r.left, y: (r.top + r.bottom) / 2, h: r.height };
}
function cameraTrace(o) {
	return { camera: { ...o.camera.snapshot }, lastPaintCam: o.lastPaintCam ? { ...o.lastPaintCam } : null, rasterPan: { ...o.rasterPan },
		viewportPan: { ...o.viewportPan }, bounceOffset: { ...o.bounceOffset }, layerTransform: o.inkLayer.style.transform,
		cssScale: o.cssScale, committedBacking: o.committedBacking, dpr: o.dpr };
}
function touch(type, delta, vertical) {
	const { overlay, view } = rig, router = overlay.router, sd = view.scrollDOM;
	const r = sd.getBoundingClientRect();
	const e = { type, pointerType: "touch", pointerId: 951, isPrimary: true, buttons: type === "pointerup" ? 0 : 1,
		clientX: r.left + 380 + (vertical ? 0 : delta), clientY: r.top + 310 + (vertical ? delta : 0),
		button: 0, pressure: type === "pointerup" ? 0 : .5, timeStamp: performance.now(), tiltX: 0, tiltY: 0,
		width: 0, height: 0, target: sd, preventDefault() {}, stopPropagation() {} };
	if (type === "pointerdown") router.pointerDown(e);
	else if (type === "pointermove") router.pointerMove(e);
	else router.pointerUpOrCancel(e);
}
function pinch(type, ratio, dx) {
	const router = rig.overlay.router, x = HOST_LEFT + (rig.preparing ? 12 : 240) + dx, y = 180;
	router.touchPos.set(911, { x: x - 120 * ratio, y });
	router.touchPos.set(912, { x: x + 120 * ratio, y });
	const e = new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
	if (type === "pointerdown") router.beginPinch(e);
	else if (type === "pointermove") router.updatePinch(e);
	else { router.endPinch(e, { x, y }); router.touchPos.clear(); }
}
function pen(type, x, y) {
	const buttons = type === "pointerup" ? 0 : 1;
	const target = document.elementFromPoint(x, y);
	if (!target) throw Error("pen left pane");
	target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen",
		pointerId: 901, isPrimary: true, clientX: x, clientY: y, buttons, pressure: .7 * buttons }));
}
function draw(phase, x, y) {
	if (phase === "down") {
		rig.point = { x, y };
		pen("pointerdown", x - 10, y);
	}
	const p = rig.point;
	if (phase === "up") return pen("pointerup", p.x + 10, p.y);
	if (phase === "move") for (let i = 8; i >= -10; i -= 2) pen("pointermove", p.x + i, p.y);
	for (let i = -8; i <= 10; i += 2) pen("pointermove", p.x + i, p.y);
}
window.gridArm = {
	highlightStep(step, tap) {
		const { view, overlay } = rig;
		if (step === 0) {
			rig.highlightStart = { x: line().x + 20, y: line().y + 64 };
			rig.events = [];
			setInlineTool("highlighter");
			setInkSizeMult("highlighter", .25);
			setInkColorHex("highlighter", "#00ff00");
			setPenInk(true);
		}
		const x = rig.highlightStart.x + 20 * (tap ? 0 : Math.min(step, 5)), y = rig.highlightStart.y;
		const pane = view.scrollDOM.getBoundingClientRect(), target = document.elementFromPoint(x, y);
		if (!view.scrollDOM.contains(target) || x < pane.left || x >= pane.right || y < pane.top || y >= pane.bottom)
			throw Error("highlighter left the scroller at step " + step);
		const type = step === 0 ? "pointerdown" : step === 6 ? "pointerup" : "pointermove";
		const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen",
			pointerId: 901, isPrimary: true, clientX: x, clientY: y, buttons: step === 6 ? 0 : 1, pressure: step === 6 ? 0 : .5 });
		Object.defineProperty(event, "timeStamp", { value: performance.now() });
		target.dispatchEvent(event);
		rig.events.push({ type, x, y, time: event.timeStamp, count: overlay.builder?.pointCount,
			point: overlay.builder?.lastPoint?.x, target: target.tagName });
	},
	highlightRead() {
		const { overlay: o, path } = rig;
		function read(canvas) {
			const { width, height } = canvas, rect = canvas.getBoundingClientRect();
			const ctx = canvas.getContext("2d");
			const columns = Array(width).fill(0);
			if (width && height) {
				const data = ctx.getImageData(0, 0, width, height).data;
				for (let i = 3; i < data.length; i += 4) {
					if (data[i]) columns[(i >>> 2) % width] += data[i] / 255;
				}
			}
			return { left: rect.left, width, height, scale: ctx.getTransform().a, columns };
		}
		const id = ids.get(path), bytes = sidecars.get(id);
		const opened = bytes && parsePage(bytes, id);
		const strokes = opened && !opened.recovered ? opened.data.strokes : [];
		return { zoom: o.pinchScaleNow, dpr: o.dpr, backing: o.committedBacking,
			wet: read(o.highlightWetCanvas), head: read(o.tailCanvas), saved: read(o.highlightCanvas),
			bytes, events: rig.events, savedX: strokes.at(-1)?.points.map(p => p.x), tools: strokes.map(s => s.tool), width: strokes[1]?.width };
	},
	async mount(cell) {
		setPenInk(true); setScrollExpansionEnabled(true);
		setInlineTool("pen"); setInkSizeMult("pen", PEN_MIN_MULT);
		const path = "bounce-grid-" + cell.id + ".md";
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6" + (cell.readable ? " is-readable-line-width" : "");
		HOST_LEFT = 300 + (cell.hostOffset ?? 0);
		pane.style.cssText = "position:relative;margin-left:" + HOST_LEFT + "px;width:1397.5px;height:800px;overflow:hidden";
		document.body.classList.add("handwriting-paper-" + cell.paper);
		const fence = String.fromCharCode(96).repeat(3);
		const doc = [fence + fence, fence + "7", "", "", "", "", "line " + TEXT_LINE + " alpha beta gamma", "", "", "", ""].join("\\n");
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
		installSizer(view);
		await settle(12);
		const overlay = overlayForPath(path);
		if (!overlay) throw Error("overlay missing");
		rig = { pane, view, overlay, path, cell, preparing: true, frames: 0 };
		const { drive, zoom } = cell;
		const start = drive === 3 ? zoom * 1.08 : zoom;
		if (start !== 1) {
			pinch("pointerdown", 1, 0);
			for (let i = 1; i <= 16; i++) { pinch("pointermove", 1 + (start - 1) * i / 16, 0); await frame(); }
			pinch("pointerup", start, 0);
			await settle(48);
		}
		rig.preparing = false;
		view.scrollDOM.scrollLeft = view.scrollDOM.scrollTop = 0;
		await settle(10);
		if (drive === 5) {
			if (view.scrollDOM.scrollWidth <= view.scrollDOM.clientWidth) return "no range, not run";
			setPenInk(false);
			touch("pointerdown", 0, false);
			for (let i = 1; i <= 14; i++) { touch("pointermove", 18 * i, false); await frame(); }
			touch("pointerup", 252, false);
			await frame();
			if (!overlay.overscrollBounceReadout().active) return "no bounce";
			if (line().x < HOST_LEFT + 42) throw Error("no left room");
			setPenInk(true); setInkColorHex("pen", "#0044ff");
			draw("down", HOST_LEFT + 18, line().y + 78);
			draw("up");
			await settle(start === 1 ? 60 : 250);
			const id = ids.get(path);
			if (!id || !sidecars.has(id)) throw Error("left ink was not saved");
			const saved = parsePage(sidecars.get(id), id);
			if (saved.recovered) throw Error("left ink failed to reopen");
			const strokes = saved.data.strokes;
			if (strokes.length !== 1 || !strokes[0].points.some(p => p.x < 0)) throw Error("no ink left of page");
			rig.leftmost = Math.min(...strokes[0].points.map(p => p.x));
			const range = view.scrollDOM.scrollWidth - view.scrollDOM.clientWidth;
			if (range <= 0) return "no range, not run";
			view.scrollDOM.scrollLeft = Math.min(range, 12);
			await settle(6);
		}
		setPenInk(true); setInkColorHex("pen", "#ff00ff");
		draw("down", line().x + 88, line().y + 44);
		draw("up");
		await settle(12);
		if (inlineInk.strokes(path).length !== (drive === 5 ? 2 : 1)) throw Error("old stroke missing");
		setPenInk(false);
		await document.fonts.ready;
	},
	start() {
		const loop = () => { rig.frames++; requestAnimationFrame(loop); };
		requestAnimationFrame(loop);
	},
	touch(type, delta) { touch(type, delta, rig.cell.top); },
	pinch,
	copy(up) {
		const o = rig.overlay;
		if (up) o.beginPreviewPaper(); else o.endPreviewPaper("bounce-end");
		rig.bounceCopy = up ? o.previewPaperEl : null;
		return { up: !!o.previewPaperEl?.isConnected, ride: o.previewPaperRide, transform: o.previewPaperTransform, inset: o.previewPaperInset, size: o.previewPaperSize };
	},
	paperCopy(mark) {
		const o = rig.overlay, el = o.previewPaperEl, s = el?.style;
		if (mark) rig.bounceCopy = el;
		return { up: !!el?.isConnected, preview: o.pinchPreview, kept: !!el && el === rig.bounceCopy, ride: !!o.previewPaperRide, inset: s?.inset ?? "", transform: s?.transform ?? "",
			width: s?.width ?? "", height: s?.height ?? "", image: s?.backgroundImage ?? "", position: s?.backgroundPosition ?? "" };
	},
	scroll(x, y) {
		const sd = rig.view.scrollDOM;
		sd.scrollLeft = x; sd.scrollTop = y;
		return { left: sd.scrollLeft, top: sd.scrollTop };
	},
	stroke(phase) {
		if (phase !== "down") return draw(phase, line().x + 162, line().y + 74);
		setPenInk(true);
		const tool = rig.cell.highlighter ? "highlighter" : "pen";
		if (rig.cell.highlighter) { setInlineTool(tool); setInkSizeMult(tool, .25); }
		setInkColorHex(tool, "#00ff00");
		const o = rig.overlay, carry = o.carryBakedPan, slide = o.slideCommittedPixels;
		const trace = rig.contact = { before: cameraTrace(o), attempted: false, carried: false };
		o.carryBakedPan = function(...args) {
			trace.attempted = true;
			this.slideCommittedPixels = function(x, y, backing) {
				slide.call(this, x, y, backing);
				trace.carried = true;
				trace.shift = { x, y, backing };
			};
			try { return carry.apply(this, args); }
			finally { this.slideCommittedPixels = slide; }
		};
		try { draw(phase, line().x + 162, line().y + 74); }
		finally { o.carryBakedPan = carry; }
		trace.after = cameraTrace(o);
	},
	state() {
		const { overlay, view, path, cell } = rig, b = overlay.overscrollBounceReadout();
		if (cell.shift) overlay.inkLayer.style.translate = b.active ? "1px 0px" : "";
		const carrier = overlay.panSizer();
		return { ...cameraTrace(overlay), hostLeft: rig.pane.getBoundingClientRect().left, contact: rig.contact, carrierTranslate: carrier && getComputedStyle(carrier).translate,
			carrierTransform: carrier && getComputedStyle(carrier).transform,
			layers: cell.drive === 4 ? [overlay.committedCanvas, overlay.wetTileCanvas, overlay.wetCanvas, overlay.tailCanvas].map(c => {
				const r = c.getBoundingClientRect();
				return [r.left, r.top, r.width, r.height, c.width, c.height];
			}) : undefined,
			paper: { pitch: overlay.previewPaperPitch, phaseX: overlay.previewPaperPhaseX, phaseY: overlay.previewPaperPhaseY,
				scale: overlay.cssScale, box: overlay.previewPaperBox, inset: overlay.previewPaperInset, transform: overlay.previewPaperTransform,
				copy: !!overlay.previewPaperEl, preview: overlay.pinchPreview, anchor: !!overlay.pinchAnchor },
			range: view.scrollDOM.scrollWidth - view.scrollDOM.clientWidth, line: line(), raf: rig.frames, active: b.active, offset: cell.top ? b.y : b.x,
			fling: !!overlay.router.flingRaf, vx: overlay.router.flingVx, k: overlay.pinchScaleNow,
			leftmost: rig.leftmost, scroll: view.scrollDOM.scrollLeft, strokes: inlineInk.strokes(path).length };
	},
};
`;

type Point = { x: number; y: number };
type WindowHint = Point & { h: number };
type Marker = { ink: Point; rule: Point; spanX: number[] };
type Pixels = { rules: { x: number[]; y: number[] }; text: Point; old: Marker; fresh: Marker | null };
type Cell = { id: string; drive: number; zoom: number; paper: string; top?: boolean; readable?: boolean; shift?: boolean; dpr?: number; hostOffset?: number; reason?: string; atRest?: boolean; highlighter?: boolean; passesBeforeFix?: boolean };
type State = { dpr: number; hostLeft: number; contact?: { attempted: boolean; carried: boolean }; leftmost?: number; range: number; line: WindowHint; raf: number; active: boolean; offset: number; fling: boolean; vx: number; k: number; scroll: number; strokes: number };
type Sample = State & Pixels & { phase: string };

async function measure({ png, left, top, width, height, hint, paper, dpr, hostLeft }: {
	png: string; left: number; top: number; width: number; height: number; hint: WindowHint; paper: string; dpr: number; hostLeft: number;
}): Promise<Pixels> {
	const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
	const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
	const w = bitmap.width, h = bitmap.height;
	if (w !== width * dpr || h !== height * dpr) throw Error("wrong device pixel ratio: " + w + "x" + h);
	const ctx = new OffscreenCanvas(w, h).getContext("2d")!;
	ctx.drawImage(bitmap, 0, 0);
	bitmap.close();
	const pixels = ctx.getImageData(0, 0, w, h).data;
	const histogram = new Array<number>(256).fill(0);
	for (let i = 1; i < pixels.length; i += 4) histogram[pixels[i]!]!++;
	const bg = histogram.indexOf(Math.max(...histogram));
	const col = new Array<number>(w).fill(0), row = new Array<number>(h).fill(0);
	const mass = () => ({ x: 0, y: 0, n: 0, min: w, max: 0 });
	const old = mass(), fresh = mass(), text = mass();
	function add(m: ReturnType<typeof mass>, x: number, y: number, n: number) {
		m.x += n * (x + .5); m.y += n * (y + .5); m.n += n;
		m.min = Math.min(m.min, x); m.max = Math.max(m.max, x);
	}
	const tx = (hint.x - left) * dpr, ty = (hint.y - top) * dpr;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const i = 4 * (y * w + x);
		const r = pixels[i]!, g = pixels[i + 1]!, b = pixels[i + 2]!;
		if (Math.abs(y - ty) < hint.h + 4 && x < tx + 600) continue;
		const purple = Math.min(r, b) - g, green = g - Math.max(r, b);
		if (purple > 8) { add(old, x, y, purple); continue; }
		if (green > 8) { add(fresh, x, y, green); continue; }
		if (Math.max(r, g, b) - Math.min(r, g, b) > 16) continue;
		const contrast = Math.abs(g - bg);
		if (contrast > 3) { col[x]! += contrast; row[y]! += contrast; }
	}
	const median = (start: number, step: number) => {
		const samples = Array.from({ length: 31 }, (_, i) => pixels[4 * (start + i * step) + 1]!);
		return samples.sort((a, b) => a - b)[15]!;
	};
	const columns = Array.from({ length: w }, (_, x) => median(x, w));
	for (let y = 0; y < h; y++) {
		if (Math.abs(y - ty) >= hint.h + 4) continue;
		const horizontal = median(y * w + w - 32, 1);
		if (paper === "dots" && row[y]! > 0) continue;
		for (let x = Math.max(0, Math.ceil(tx - 2)); x < Math.min(w, tx + hint.h * 3); x++) {
			const vertical = columns[x]!;
			if (vertical !== bg && horizontal !== bg) continue;
			const expected = horizontal === bg ? vertical : horizontal;
			const delta = Math.abs(pixels[4 * (y * w + x) + 1]! - expected);
			if (delta > 4) add(text, x, y, delta);
		}
	}
	function centres(a: number[]) {
		const peak = Math.max(...a);
		if (!peak) throw Error("blank paper projection");
		const cut = Math.min(...a) + .3 * (peak - Math.min(...a));
		const out: number[] = [];
		for (let i = 0; i < a.length;) {
			if (a[i]! <= cut) { i++; continue; }
			let moment = 0, n = 0;
			while (i < a.length && a[i]! > cut) {
				moment += (i + .5) * a[i]!; n += a[i]!; i++;
			}
			out.push(moment / n);
		}
		if (out.length < 2) throw Error("missing rules");
		return out;
	}
	const xs = paper === "lines" ? [] : centres(col), ys = centres(row);
	const nearest = (a: number[], v: number) => a.reduce((best, t) => Math.abs(t - v) < Math.abs(best - v) ? t : best);
	function centre(m: ReturnType<typeof mass>) {
		if (!m.n) throw Error("no painted " + (m === text ? "text" : "ink") + " at background " + bg + ", origin " + tx + "," + ty);
		return { x: m.x / m.n, y: m.y / m.n };
	}
	const pane = (p: Point) => ({ x: p.x + (left - hostLeft) * dpr, y: p.y + top * dpr });
	function marker(m: ReturnType<typeof mass>) {
		const ink = centre(m);
		const rule = { x: xs.length ? nearest(xs, ink.x) : ink.x, y: nearest(ys, ink.y) };
		return { ink: pane(ink), rule: pane(rule), spanX: [m.min, m.max].map(x => x + (left - hostLeft) * dpr) };
	}
	const rules = { x: xs.map(x => x + (left - hostLeft) * dpr), y: ys.map(y => y + top * dpr) };
	return { rules, text: pane(centre(text)), old: marker(old), fresh: fresh.n ? marker(fresh) : null };
}

let script: string, browser: Browser;
const cells: Cell[] = [
	{ id: "still", drive: 0, zoom: 1, paper: "grid" },
	{ id: "shift-2", drive: 1, zoom: 1, paper: "grid", shift: true },
	...[{ dpr: 1.5, hostOffset: 0, reason: "snap rule, DPR 1.5" }, { dpr: 2, hostOffset: .5, reason: "snap rule, host offset" }]
		.flatMap(setup => [.55, 1.3].flatMap(zoom => [1, 5].map(drive => ({
			...setup, id: (setup.hostOffset ? "host-half-" : "dpr-1.5-") + drive + "-" + Math.round(zoom * 100), drive, zoom, paper: "grid"
		})))),
	...[.55, 1.3].map(zoom => ({
		id: "host-quarter-1-" + Math.round(zoom * 100), drive: 1, zoom, paper: "grid",
		dpr: 2, hostOffset: .25, reason: "split pane edge off the device pixel grid"
	})),
	...[55, 70, 85, 100, 130].flatMap(percent => [false, true].map(highlighter => ({
		id: "rest-4-" + percent + (highlighter ? "-highlighter" : ""), drive: 4,
		zoom: percent / 100, paper: "grid", atRest: true, highlighter, passesBeforeFix: highlighter || percent >= 85
	}))),
	...[1, 1.3, .55].flatMap(zoom => [1, 2, 3, 4, 5].map(drive =>
		({ id: "left-" + drive + "-" + Math.round(zoom * 100), drive, zoom, paper: "grid" }))),
	...[1, 4].map(drive => ({ id: "top-" + drive, drive, zoom: 1, paper: "grid", top: true })),
	...["lines", "dots"].map(paper => ({ id: paper, drive: 1, zoom: 1, paper })),
	{ id: "readable", drive: 1, zoom: 1, paper: "grid", readable: true },
];
beforeAll(async () => {
	const bundle = await build({
		stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "bounceGridPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser",
		alias: { obsidian: fileURLToPath(new URL("./androidObsidianStub.ts", import.meta.url)) },
	});
	script = bundle.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
});
afterAll(async () => { await browser?.close(); });

async function open(page: Page, cell: Cell): Promise<string | undefined> {
	await page.setContent('<!doctype html><body class="theme-dark" style="margin:0; --font-text-size:19px; --background-modifier-border:#777777"></body>');
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS });
	await page.addStyleTag({ content: MINIMAL_CSS });

	const start = cell.id === "highlighter-floor" ? 1797300000000 : Date.now();
	await page.clock.install({ time: start });
	await page.clock.pauseAt(start + 1600);
	if (cell.id === "highlighter-floor") await page.evaluate(() => {
		let uid = 0;
		crypto.randomUUID = () => `${(++uid).toString(16).padStart(8, "0")}-1111-4111-8111-111111111111` as ReturnType<Crypto["randomUUID"]>;
	});
	await page.addScriptTag({ content: script });
	await page.evaluate(c => { (window as any).mounting = (window as any).gridArm.mount(c); }, cell);
	await page.clock.runFor(cell.drive === 5 && cell.zoom !== 1 ? 9000 : 5000);
	return page.evaluate(() => (window as any).mounting);
}

async function capture(page: Page, cell: Cell, frames: Sample[]) {
	const call = (method: string, ...args: unknown[]) =>
		page.evaluate(([m, a]) => (window as any).gridArm[m](...a), [method, args] as const);
	const unavailable = await open(page, cell);
	if (unavailable) return unavailable;
	await call("start");
	async function take(phase: string) {
		await page.clock.runFor(16);
		const state: State = await call("state");
		expect(state.raf, "a frame was lost or duplicated").toBe(frames.length + 1);
		const dpr = cell.dpr ?? 2, hostLeft = 300 + (cell.hostOffset ?? 0);
		if (cell.reason) {
			expect(state.dpr).toBe(dpr);
			expect(state.hostLeft).toBe(hostLeft);
		}
		const step = dpr === 1.5 ? 2 : 1;
		const left = Math.max(300, step * Math.floor((state.line.x - 36) / step));
		const top = Math.max(0, step * Math.floor((state.line.y - 54) / step));
		const width = Math.min(420, step * Math.floor((1697 - left) / step)), height = Math.min(222, 800 - top);
		if (width < 260 || height < 156) throw Error("markers outside the pane");
		const clip = { x: left, y: top, width, height };
		const shot = () => page.screenshot({ type: "png", scale: "device", clip });
		const data = (await shot()).toString("base64");
		if (!cell.drive && phase === "rest") {
			const second = (await shot()).toString("base64");
			expect(data === second, "same frame must produce identical PNG bytes").toBe(true);
		}
		const pixels = await page.evaluate(measure, { png: data, left, top, width, height, hint: state.line, paper: cell.paper, dpr, hostLeft });
		frames.push({ ...state, ...pixels, phase });
		return state;
	}
	const rest = await take("rest");
	expect(rest.active || rest.fling).toBe(false);
	expect(rest.strokes).toBe(cell.drive === 5 ? 2 : 1);
	if (cell.drive === 5) {
		if (rest.range <= 0) return "no range, not run";
		if (!(rest.leftmost !== undefined && rest.leftmost < 0 && rest.scroll > 0 && rest.scroll <= rest.range)) throw Error("left ink or native scroll missing at rest");
	}
	if (!cell.drive) {
		for (let i = 0; i < 12; i++) await take("still");
		return;
	}
	async function drawSecondStroke() {
		await call("stroke", "down");
		const contact = await take("pen down");
		expect(contact.active, "page must be still at contact").toBe(false);
		expect(typeof contact.contact?.attempted).toBe("boolean");
		expect(typeof contact.contact?.carried).toBe("boolean");
		for (let n = 0; n < 4; n++) { await call("stroke", "move"); await take("drawing"); }
		await call("stroke", "up");
	}
	if (cell.atRest) {
		await drawSecondStroke();
		for (let i = 0; i < 5; i++) await take("after lift");
		expect(frames.every(f => !f.active && !f.fling && f.offset === 0 && Math.abs(f.k - cell.zoom) < 1e-6)).toBe(true);
		expect(frames.slice(1).every(f => !!f.fresh)).toBe(true);
		expect(frames[frames.length - 1]!.strokes).toBe(rest.strokes + 1);
		return;
	}
	if (cell.drive === 3) {
		const ratio = cell.zoom / rest.k;
		await call("pinch", "pointerdown", 1, 0);
		await take("pinch down");
		for (let i = 1; i <= 14; i++) {
			await call("pinch", "pointermove", 1 + (ratio - 1) * i / 14, 8 * i);
			await take("pinch");
		}
		await call("pinch", "pointerup", ratio, 112);
	} else {
		const fling = cell.drive === 2, steps = fling ? 8 : 24;
		await call("touch", "pointerdown", 0);
		await take("finger down");
		for (let i = 1; i <= steps; i++) {
			await call("touch", "pointermove", i * (fling ? 30 : 10));
			await take(fling ? "fling" : "pull");
		}
		if (!fling) for (let i = 0; i < 5; i++) await take("held");
		await call("touch", "pointerup", 240);
	}
	let saw = false, down = false, resumed = false, ended = -1;
	for (let i = 0; i < 160; i++) {
		const s = await take(down ? "resume" : "release");
		if (cell.drive === 5 && !saw && !s.active && !s.fling && i >= 4) return "no bounce";
		if (s.active && Math.abs(s.offset) > 0) {
			saw = true;
			if (down) resumed = true;
			if (cell.drive === 4 && !down && Math.abs(s.offset) > 4) {
				await drawSecondStroke();
				down = true;
			}
		}
		if (saw && !s.active && !s.fling && (cell.drive !== 4 || resumed)) {
			if (ended < 0) ended = i;
			if (i === ended + 4) break;
		} else ended = -1;
	}
	const last = frames[frames.length - 1]!;
	expect(saw && ended >= 0 && !last.active && !last.fling, "complete spring and four post frames").toBe(true);
	expect(last.k, "target zoom").toBeCloseTo(cell.zoom, 2);
	if (cell.drive === 2) expect(frames.some(f => f.fling || Math.abs(f.vx) > 0), "fling velocity").toBe(true);
	if (cell.drive === 4) {
		expect(down && resumed && last.strokes === rest.strokes + 1).toBe(true);
		for (const f of frames) expect(!!f.fresh, f.phase).toBe(["pen down", "drawing", "resume"].includes(f.phase));
	}
}

function worst(frames: Sample[], cell: Cell) {
	let maximum = -1, peak = {};
	let centreX = 0, left = 0, right = 0;
	const first = frames[0]!, last = frames[frames.length - 1]!;
	for (const [frame, sample] of frames.entries()) for (const key of ["old", "fresh"] as const) {
		const marker = sample[key];
		if (cell.atRest && key === "old") continue;
		if (!marker || (key === "fresh" && sample.phase === "pen down")) continue;
		if (cell.drive === 3 && sample.phase !== "release") continue;
		if (cell.drive === 3 && Math.abs(sample.k - last.k) > 1e-6) throw Error("unsettled release scale");
		const ref = key === "old" && cell.drive !== 3 ? first : last;
		const base = ref[key]!;
		if (key === "fresh" && !cell.atRest) {
			centreX = Math.max(centreX, Math.abs((marker.ink.x - sample.old.ink.x) - (base.ink.x - ref.old.ink.x)));
			for (const edge of [0, 1] as const) {
				const gap = marker.spanX[edge]! - sample.old.spanX[0]!;
				const rest = base.spanX[edge]! - ref.old.spanX[0]!;
				const slip = Math.abs(gap - rest);
				if (!Number.isFinite(slip)) throw Error("Missing stroke edge");
				if (edge === 0) left = Math.max(left, slip);
				else right = Math.max(right, slip);
				if (slip <= maximum) continue;
				maximum = slip;
				peak = { frame, phase: sample.phase, key, against: "oldInk", axis: "x", edge: edge === 0 ? "left" : "right", rest, gap };
			}
			continue;
		}
		for (const axis of ["x", "y"] as const) {
			if (cell.paper === "lines" && axis === "x") continue;
			const target = base.rule[axis] + (cell.dpr ?? 2) * (sample.line[axis] - ref.line[axis]);
			const rule = key === "fresh" ? sample.old.ink[axis] : sample.rules[axis].reduce((a, b) => Math.abs(b - target) < Math.abs(a - target) ? b : a);
			const gap = marker.ink[axis] - rule;
			const reference = key === "fresh" ? ref.old.ink[axis] : base.rule[axis];
			const rest = base.ink[axis] - reference;
			const slip = Math.abs(gap - rest);
			if (slip <= maximum) continue;
			const ink = marker.ink[axis] - base.ink[axis], text = sample.text[axis] - ref.text[axis];
			const against = key === "fresh" ? "oldInk" : "rules";
			const delta = rule - reference;
			const moved = Object.entries({ ink, text, [against]: delta }).filter(([, delta]) => Math.abs(delta) > .01).map(([name]) => name);
			maximum = slip;
			peak = { frame, phase: sample.phase, key, against, axis, rest, gap, paneDelta: { ink, text, [against]: delta }, moved };
		}
	}
	return { maximum, ...peak, fresh: cell.drive === 4 && !cell.atRest ? { left, right, centreX } : undefined };
}

let controls = 0, restCentre = NaN;
for (const cell of cells) it("painted ink against paper " + cell.id + (cell.passesBeforeFix ? " (control: passes before the fix)" : ""), async ctx => {
	if ((cell.shift && controls !== 1) || (cell.drive && !cell.shift && controls !== 2)) {
		ctx.skip("Instrument controls did not pass");
		return;
	}
	const frames: Sample[] = [], errors: string[] = [];
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: cell.dpr ?? 2, hasTouch: true });
	page.on("pageerror", e => errors.push(e.message));
	let result: ReturnType<typeof worst> | undefined;
	let failure: string | undefined, unavailable: string | undefined;
	try {
		unavailable = await capture(page, cell, frames);
		expect(errors).toEqual([]);
		if (cell.reason && unavailable) throw Error(unavailable);
		if (unavailable) return;
		result = worst(frames, cell);
		expect(result.maximum).toBeGreaterThanOrEqual(0);
		if (cell.shift) {
			const moving = frames.filter(f => f.active);
			expect(worst([frames[0]!, ...moving], cell).maximum, "2 device px must read red").toBeGreaterThan(1);
			controls++;
		} else if (!cell.drive) {
			expect(frames.every(f => !f.active && !f.fling)).toBe(true);
			expect(result.maximum, "zero at rest").toBe(0);
			controls++;
		} else if (cell.atRest) {
			expect(Number.isFinite(result.maximum)).toBe(true);
			if (cell.id === "rest-4-55") restCentre = result.maximum;
			expect(result.maximum, JSON.stringify(result)).toBeLessThanOrEqual(1);
		} else expect(result.maximum, JSON.stringify(result)).toBeLessThanOrEqual(1);
	} catch (error) {
		failure = String(error).slice(0, 600);
		throw error;
	} finally {
		const row = { capture: "page.screenshot({ type: png, scale: device, clip })", sameBytes: cell.drive ? undefined : !failure, failure, sha: process.env.HW_GRID_SHA, ...cell, count: frames.length, result: unavailable ?? result ?? "INVALID", errors };
		console.log("GRID_ROW", JSON.stringify(row));
		if (process.env.HW_GRID_ROWS) appendFileSync(process.env.HW_GRID_ROWS, JSON.stringify({ ...row, frames }) + "\n");
		await page.close();
	}
});

type Swap = { id: string; zoom: number; paper: string; dpr?: number; hostOffset?: number; scroll?: [number, number]; reason: string };
const swaps: Swap[] = [
	...[1, .55, 1.3].map(zoom => ({ id: "grid-" + Math.round(zoom * 100), zoom, paper: "grid", reason: "his page's zooms: the copy stood 1.4 device px off at 55 and 1.25 at 130" })),
	...[.55, 1.3].map(zoom => ({ id: "grid-" + Math.round(zoom * 100) + "-dpr-1.5", zoom, paper: "grid", dpr: 1.5, reason: "a device ratio where a whole CSS px is not a whole device px; at 130 the copy's 30 px stand-off is 58.5 device px" })),
	{ id: "grid-127", zoom: 1.2731, paper: "grid", reason: "a zoom a pinch ends on, where no whole stand-off is whole device px: the copy was drawn resampled, every rule soft and 0.86 device px off" },
	{ id: "grid-127-scrolled", zoom: 1.2731, paper: "grid", scroll: [13, 38], reason: "the same zoom with the scroll in the pattern" },
	...[.25, .5].flatMap(hostOffset => [.55, 1.3].map(zoom => ({ id: "grid-" + Math.round(zoom * 100) + "-host-" + hostOffset, zoom, paper: "grid", hostOffset, reason: "a split pane edge off the px grid: an earlier fix shifted the wrong way here" }))),
	...[1, .55, 1.3].map(zoom => ({ id: "grid-" + Math.round(zoom * 100) + "-scrolled", zoom, paper: "grid", scroll: [12, 37] as [number, number], reason: "the copy's pattern carries the scroll" })),
	{ id: "grid-130-scrolled-up", zoom: 1.3, paper: "grid", scroll: [13, 38], reason: "a scroll whose device px fraction is over a half: the page is painted at the nearest whole px, not the one below" },
	...["lines", "dots"].map(paper => ({ id: paper + "-55-scrolled", zoom: .55, paper, scroll: [12, 37] as [number, number], reason: paper === "dots" ? "a tile takes the move in its position, not its stops" : "one axis of rules, on the scroller alone" })),
];

type RuleRun = { at: number; v: number[] };
async function ruleRuns({ png, axis, pick }: { png: string; axis: "x" | "y"; pick: "median" | "darkest" }): Promise<RuleRun[]> {
	const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
	const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
	const w = bitmap.width, h = bitmap.height;
	const ctx = new OffscreenCanvas(w, h).getContext("2d")!;
	ctx.drawImage(bitmap, 0, 0);
	bitmap.close();
	const pixels = ctx.getImageData(0, 0, w, h).data;
	const long = axis === "x" ? w : h, short = axis === "x" ? h : w, line: number[] = [];
	const tally = new Map<number, number>();
	for (let i = 1; i < w * h; i += 97) tally.set(pixels[4 * i + 1]!, (tally.get(pixels[4 * i + 1]!) ?? 0) + 1);
	const bg = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]![0];
	for (let i = 0; i < long; i++) {
		const v: number[] = [];
		for (let j = 0; j < short; j++) v.push(pixels[4 * (axis === "x" ? j * w + i : i * w + j) + 1]!);
		v.sort((a, b) => Math.abs(a - bg) - Math.abs(b - bg));
		line.push(v[pick === "median" ? v.length >> 1 : v.length - 1]! - bg);
	}
	const out: RuleRun[] = [];
	for (let i = 0; i < long;) {
		if (Math.abs(line[i]!) <= 2) { i++; continue; }
		const run: RuleRun = { at: i, v: [] };
		while (i < long && Math.abs(line[i]!) > 2) run.v.push(line[i++]!);
		out.push(run);
	}
	return out;
}
const runCentre = (r: RuleRun) => r.at + r.v.reduce((a, v, i) => a + (i + .5) * Math.abs(v), 0) / r.v.reduce((a, v) => a + Math.abs(v), 0);

function ruleGap(paper: RuleRun[], copy: RuleRun[]) {
	const peaks = new Map<number, number>();
	for (const r of paper) { const peak = Math.max(...r.v.map(Math.abs)); peaks.set(peak, (peaks.get(peak) ?? 0) + 1); }
	const full = [...peaks.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
	const soft = (r: RuleRun) => r.v.filter(v => Math.abs(v) < full - 2).length;
	let gap = 0, differ = 0, blurred = 0;
	for (const [i, r] of paper.entries()) {
		const c = copy[i];
		if (!c) break;
		gap = Math.max(gap, Math.abs(runCentre(c) - runCentre(r)));
		if (c.at !== r.at || c.v.join() !== r.v.join()) differ++;
		if (soft(c) > soft(r)) blurred++;
	}
	return { rules: paper.length, copy: copy.length, gap, differ, blurred };
}

for (const swap of swaps) it("bounce copy at rest is the paper " + swap.id, async () => {
	const errors: string[] = [];
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: swap.dpr ?? 2, hasTouch: true });
	page.on("pageerror", e => errors.push(e.message));
	const call = (method: string, ...args: unknown[]) =>
		page.evaluate(([m, a]) => (window as any).gridArm[m](...a), [method, args] as const);
	let row: Record<string, unknown> = { ...swap, swap: true };
	try {
		const unavailable = await open(page, { ...swap, drive: 1 });
		if (unavailable) throw Error(unavailable);
		if (swap.scroll) {
			const at: { left: number; top: number } = await call("scroll", ...swap.scroll);
			row.scrolled = at;
			expect(at.left > 0 && at.top > 0, "the note must scroll both ways").toBe(true);
		}
		await page.clock.runFor(320);
		const left = 300 + (swap.hostOffset ?? 0), thick = swap.paper === "dots" ? 20 : 12, pick = swap.paper === "dots" ? "darkest" as const : "median" as const;
		const strips = { x: { x: left, y: 700, width: 1370, height: thick }, y: { x: 1500, y: 0, width: thick, height: 800 } };
		async function shot() {
			const png = { x: "", y: "" }, runs = { x: [] as RuleRun[], y: [] as RuleRun[] };
			for (const axis of ["x", "y"] as const) {
				png[axis] = (await page.screenshot({ type: "png", scale: "device", clip: strips[axis] })).toString("base64");
				runs[axis] = await page.evaluate(ruleRuns, { png: png[axis], axis, pick });
			}
			return { png, runs };
		}
		const paper = await shot();
		const up: { up: boolean; ride: unknown } = await call("copy", true);
		const stood = JSON.stringify(await call("paperCopy"));
		const copy = await shot();
		const again = (["x", "y"] as const).some(axis => copy.runs[axis].length !== paper.runs[axis].length) ? await shot() : null, judged = again ?? copy;
		const untouched = JSON.stringify(await call("paperCopy")) === stood;
		const missing = (seen: typeof copy, axis: "x" | "y") =>
			paper.runs[axis].flatMap((r, i) => seen.runs[axis].some(c => Math.abs(c.at - r.at) <= 2) ? [] : [`${i + 1} at ${r.at} px`]).join(", ") || "none";
		const lost = (axis: "x" | "y") => again ? `; the paper's rules missing from it: ${missing(copy, axis)}; from a second picture: ${missing(again, axis)};` : "";
		const down: { up: boolean } = await call("copy", false);
		const back = await shot();
		const x = ruleGap(paper.runs.x, judged.runs.x), y = ruleGap(paper.runs.y, judged.runs.y);
		const same = judged.png.x === paper.png.x && judged.png.y === paper.png.y, restored = back.png.x === paper.png.x && back.png.y === paper.png.y;
		row = { ...row, up, same, restored, x, y, ...(again && { firstMissed: { x: missing(copy, "x"), y: missing(copy, "y") } }) };
		expect(up.up, "the copy must be up").toBe(true);
		expect(untouched, "the copy must stand untouched while its pictures are taken").toBe(true);
		expect(down.up, "the copy must come down").toBe(false);
		expect(restored, "the paper must come back as it was").toBe(true);
		expect(y.rules, "the strip must show rules").toBeGreaterThan(4);
		if (swap.paper !== "lines") expect(x.rules, "the strip must show rules").toBeGreaterThan(4);
		for (const [axis, gap] of [["x", x], ["y", y]] as const) {
			expect(gap.copy, axis + ": as many rules as the paper" + lost(axis)).toBe(gap.rules);
			expect(gap.gap, axis + ": no rule moves more than half a device px").toBeLessThanOrEqual(.5);
			if (swap.paper === "dots") { expect(gap.gap, axis + ": no dot moves more than a tenth of a device px").toBeLessThanOrEqual(.1); continue; }
			expect(gap.differ * 7, axis + ": at most one rule in seven differs").toBeLessThanOrEqual(gap.rules);
			expect(gap.blurred, axis + ": no rule is less sharp than the paper's").toBe(0);
		}
		expect(!!up.ride, "the copy must ride the bounce").toBe(true);
		expect(errors).toEqual([]);
	} finally {
		console.log("GRID_SWAP", JSON.stringify(row));
		if (process.env.HW_GRID_ROWS) appendFileSync(process.env.HW_GRID_ROWS, JSON.stringify({ sha: process.env.HW_GRID_SHA, ...row }) + "\n");
		await page.close();
	}
});

it("a pinch started on a bounce's copy places the paper as any pinch does", async () => {
	type CopyFrame = { up: boolean; preview: boolean; kept: boolean; ride: boolean; inset: string; transform: string; width: string; height: string; image: string; position: string };
	const errors: string[] = [];
	async function run(onCopy: boolean) {
		const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2, hasTouch: true });
		page.on("pageerror", e => errors.push(e.message));
		const call = (method: string, ...args: unknown[]) =>
			page.evaluate(([m, a]) => (window as any).gridArm[m](...a), [method, args] as const);
		try {
			const unavailable = await open(page, { id: "pinch-on-copy", drive: 1, zoom: 1.3, paper: "grid" });
			if (unavailable) throw Error(unavailable);
			await call("touch", "pointerdown", 0);
			for (let i = 1; i <= 24; i++) { await call("touch", "pointermove", i * 10); await page.clock.runFor(16); }
			await page.clock.runFor(80);
			await call("touch", "pointerup", 240);
			for (let i = 0; i < 6; i++) await page.clock.runFor(16);
			const bounce: { active: boolean; offset: number } = await call("state");
			const before: CopyFrame = await call("paperCopy", true);
			if (!onCopy) await call("copy", false);
			await call("pinch", "pointerdown", 1, 0);
			const frames: CopyFrame[] = [];
			for (let i = 1; i <= 10; i++) {
				await call("pinch", "pointermove", 1 - .015 * i, 0);
				await page.clock.runFor(16);
				frames.push(await call("paperCopy"));
			}
			const png = (await page.screenshot({ type: "png", scale: "device", clip: { x: 300, y: 0, width: 1398, height: 800 } })).toString("base64");
			await call("pinch", "pointerup", .85, 0);
			await page.clock.runFor(3000);
			const after: CopyFrame = await call("paperCopy");
			return { bounce: { active: bounce.active, offset: bounce.offset }, before, frames, png, after };
		} finally {
			await page.close();
		}
	}
	const plain = await run(false), taken = await run(true);
	const styles = (f: CopyFrame) => ({ ...f, kept: undefined });
	const row = { id: "pinch-on-copy", pinchOnCopy: true, bounce: [plain.bounce, taken.bounce], before: [styles(plain.before), styles(taken.before)],
		plain: plain.frames.map(styles), taken: taken.frames.map(styles), kept: taken.frames.map(f => f.kept), same: taken.png === plain.png,
		after: [plain.after.up, taken.after.up] };
	console.log("GRID_PINCH_ON_COPY", JSON.stringify(row));
	if (process.env.HW_GRID_ROWS) appendFileSync(process.env.HW_GRID_ROWS, JSON.stringify({ sha: process.env.HW_GRID_SHA, ...row }) + "\n");
	for (const r of [plain, taken]) {
		expect(r.bounce.active && Math.abs(r.bounce.offset) > 4, "the pinch must start mid-bounce").toBe(true);
		expect(r.before.up && r.before.ride, "the bounce's copy must be up and riding when the pinch starts").toBe(true);
	}
	expect(styles(taken.before), "both runs stand on the same bounce frame").toEqual(styles(plain.before));
	const shown = (frames: CopyFrame[]) => frames.filter(f => f.preview);
	expect(shown(plain.frames).length, "the pinch must preview").toBeGreaterThanOrEqual(4);
	expect(shown(plain.frames).every(f => f.up), "a previewing pinch shows its paper").toBe(true);
	expect(taken.frames.map(f => f.preview), "the pinch previews on the same frames either way").toEqual(plain.frames.map(f => f.preview));
	expect(taken.frames.every(f => f.kept), "the pinch must take the bounce's own element, not a new one").toBe(true);
	expect(plain.frames.some(f => f.kept), "a pinch on no copy has none to keep").toBe(false);
	expect(shown(taken.frames).map(styles), "every previewing frame writes the copy what a pinch on no copy writes").toEqual(shown(plain.frames).map(styles));
	expect(row.same, "the pinch's last frame paints the same pane either way").toBe(true);
	expect(taken.after.up, "the copy ends the same way").toBe(plain.after.up);
	expect(errors).toEqual([]);
});

it("rest-4-55 centre holds through lift", () => {
	expect(restCentre).toBeLessThanOrEqual(1);
});

async function highlighterFrame(page: Page, lift: boolean, prefix = "") {
	for (const step of lift ? [6] : prefix ? [0] : [0, 1, 2, 3, 4, 5]) {
		await page.evaluate(([i, tap]) => (window as any).gridArm.highlightStep(i, tap), [step, !!prefix] as const);
		await page.clock.runFor(lift ? 192 : 16);
	}
	const state = await page.evaluate(() => (window as any).gridArm.highlightRead());
	const dir = process.env.HW_HIGHLIGHT_PAIR;
	if (dir) {
		const base = dir + "/" + prefix;
		await page.screenshot({ path: base + (lift ? "lifted.png" : "drawn.png"), scale: "device" });
		writeFileSync(base + (lift ? "lifted.json" : "drawn.json"), JSON.stringify(state));
		if (lift && state.bytes) writeFileSync(base + "saved.ink", state.bytes);
	}
	return state;
}

for (const percent of [10, 20]) it("inline highlighter " + percent + "pct DPR1 keeps the body as wide as the tip and saved line", async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 1, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message));
	try {
		const cell = { id: "highlighter-floor", zoom: percent / 100, drive: 4, paper: "grid", dpr: 1 };
		expect(await open(page, cell)).toBeUndefined();
		const live = await highlighterFrame(page, false), lifted = await highlighterFrame(page, true);
		const events: { time: number; count: number }[] = live.events;
		const xs: number[] = lifted.savedX ?? [];
		const span = (Math.max(...xs) - Math.min(...xs)) * lifted.backing;
		console.log("HIGHLIGHT_INPUT", JSON.stringify({ events: lifted.events, savedPoints: xs.length, span }));
		expect(events.map(e => e.count)).toEqual([1, 2, 3, 4, 5, 6]);
		expect(events.every((e, i) => !i || e.time > events[i - 1]!.time)).toBe(true);
		expect(span, "reopened horizontal span in device pixels").toBeGreaterThan(90);
		const body: number[] = live.wet.columns, tip: number[] = live.head.columns, saved: number[] = lifted.saved.columns;
		const end = (a: number[]) => a.reduce((last, v, i) => v > 0 ? i : last, -1);
		const first = body.findIndex(a => a > 0), last = end(body);
		const offset = Math.round(live.head.left - live.wet.left);
		const tipEnd = end(tip) + offset;
		const mean = (a: number[]) => a.reduce((sum, v) => sum + v, 0) / a.length;
		const bodyWidth = mean(body.slice(first + 3, first + 8));
		const savedWidth = mean(saved.slice(first + 3, first + 8));
		const headWidth = mean(tip.slice(tipEnd - offset - 5, tipEnd - offset - 1));
		const junction = body.slice(last - 2, last + 4).map((a, i) => a + (tip[last - 2 + i - offset] ?? 0));
		console.log("HIGHLIGHT", JSON.stringify({ first, last, tipEnd, bodyWidth, headWidth, savedWidth, junction,
			backing: live.backing, wetLeft: live.wet.left, headLeft: live.head.left, tools: lifted.tools,
			residualWet: Math.max(0, ...lifted.wet.columns), residualHead: Math.max(0, ...lifted.head.columns) }));
		expect(errors).toEqual([]);
		expect(live.zoom).toBeCloseTo(percent / 100, 5);
		expect(live.dpr).toBe(1);
		expect(live.backing).toBeCloseTo(percent / 100, 5);
		for (const layer of [live.wet, live.head, lifted.saved]) expect(layer.scale).toBeCloseTo(live.backing, 5);
		expect([live.wet.width, live.wet.height]).toEqual([lifted.saved.width, lifted.saved.height]);
		expect(lifted.tools).toHaveLength(2);
		expect(lifted.tools[1]).toBe("highlighter");
		expect(lifted.width).toBe(4);
		expect(first).toBeGreaterThanOrEqual(0);
		expect(last - first).toBeGreaterThan(60);
		expect(tipEnd - last).toBeGreaterThan(5);
		expect.soft(Math.min(...junction)).toBeGreaterThan(0);
		expect.soft(Math.abs(savedWidth - 1)).toBeLessThan(.125);
		expect.soft(Math.abs(headWidth - savedWidth)).toBeLessThan(.125);
		expect.soft(lifted.wet.columns.every((a: number) => a === 0)).toBe(true);
		expect.soft(lifted.head.columns.every((a: number) => a === 0)).toBe(true);
		expect(Math.abs(bodyWidth - savedWidth), "live body width vs lifted width in device pixels").toBeLessThan(.125);
	} finally {
		await page.close();
	}
});

it("inline highlighter 10pct DPR1 clears an off-grid tap before reuse (control: passes before the fix)", async () => {
	const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 1, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message));
	try {
		expect(await open(page, { id: "highlighter-floor", zoom: .1, drive: 4, paper: "grid", dpr: 1 })).toBeUndefined();
		let original: number[] | undefined;
		for (const prefix of ["tap-", "reuse-"]) {
			const live = await highlighterFrame(page, false, prefix);
			const lifted = await highlighterFrame(page, true, prefix);
			const xs: number[] = lifted.savedX;
			const alpha = (values: number[]) => values.reduce((sum, v) => sum + v, 0);
			const wet = alpha(lifted.wet.columns), head = alpha(lifted.head.columns);
			console.log("TAP", JSON.stringify({ prefix, wet, head, live: alpha(live.head.columns), events: lifted.events }));
			expect(live.dpr).toBe(1);
			expect(live.zoom).toBeCloseTo(.1, 5);
			expect(live.head.scale).toBeCloseTo(.1, 5);
			expect(live.events[0].count).toBe(1);
			expect(Number.isInteger(live.events[0].x)).toBe(false);
			expect(lifted.tools).toHaveLength(original ? 3 : 2);
			expect(lifted.tools.at(-1)).toBe("highlighter");
			expect((Math.max(...xs) - Math.min(...xs)) * lifted.backing).toBeLessThan(.01);
			expect(alpha(lifted.saved.columns)).toBeGreaterThan(0);
			expect(alpha(live.head.columns)).toBeGreaterThan(0);
			if (original) expect.soft(live.head.columns, "same tap on the reused layer").toEqual(original);
			original = live.head.columns;
			expect.soft(wet, prefix + "wet residue").toBe(0);
			expect.soft(head, prefix + "tip residue").toBe(0);
		}
		expect(errors).toEqual([]);
	} finally {
		await page.close();
	}
});
