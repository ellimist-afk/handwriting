import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

declare const process: { env: Record<string, string | undefined> };

const OBSIDIAN_GUTTER_CSS = `
.markdown-source-view.mod-cm6 .cm-gutters{flex:0 0 auto;background-color:transparent;color:var(--text-faint)!important;border-right:none!important;margin-inline-end:var(--file-folding-offset);font-size:var(--font-ui-smaller);z-index:1;font-variant:tabular-nums}
`;
const HOST_CSS = `
body { --font-ui-smaller: 12px; --file-folding-offset: 24px; }
.inline-title { white-space: pre-wrap; font-size: 2em; font-weight: 700; line-height: 1.2; margin-block-end: 0.5em; }
`;

const PAGE = `
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { setCanvasNoteOverrideForTest } from "../../src/inline/CanvasNoteOverride";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });
installObsidianDom();
const ids = new Map(), sidecars = new Map();
const calls = [], watch = [];
let switchAt = null;
const save = (id, page) => { sidecars.set(id, serializePage(page)); };
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async id => (sidecars.has(id) ? parsePage(sidecars.get(id), id) : null), scheduleSidecar: save, scheduleSidecarNow: async (id, p) => save(id, p), notify: () => {} });

const overrides = new Map(), listeners = new Set();
setCanvasNoteOverrideForTest({
	canvasForNote: (path, globalDefault) => (path !== null && overrides.has(path) ? overrides.get(path) : globalDefault),
	onChanged: l => { listeners.add(l); return () => { listeners.delete(l); }; },
});

const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const wait = async ms => { const t = performance.now(); for (let n = 0; n < 240 && performance.now() - t < ms; n++) await frame(); };
const quiet = async () => { await settle(8); await wait(900); await settle(8); };
const PANE_W = 1100, PANE_H = 800, HOST_LEFT = 300, HOST_TOP = 60, PATH = "smooth-test.md";
const t0 = performance.now(), now = () => +(performance.now() - t0).toFixed(1);
let rig = null, mark = "mount";

function lineAt(y) {
	for (const el of rig.view.contentDOM.querySelectorAll(".cm-line")) {
		const r = el.getBoundingClientRect();
		if (r.bottom > y) { const m = /^line (\\d+)/.exec(el.textContent || ""); return { n: m ? +m[1] : null, inside: r.top <= y, topDy: +(r.top - y).toFixed(2) }; }
	}
	return { n: null, inside: false, topDy: null };
}

function pointAt(y) {
	const content = rig.view.contentDOM, cr = content.getBoundingClientRect();
	const scale = content.offsetHeight > 0 ? cr.height / content.offsetHeight : Number.NaN;
	for (const el of content.querySelectorAll(".cm-line")) {
		const r = el.getBoundingClientRect();
		if (r.bottom > y) {
			const m = /^line (\\d+)/.exec(el.textContent || "");
			return { n: m ? +m[1] : null, inside: r.top <= y, scale: +scale.toFixed(4), offNote: +((y - r.top) / scale).toFixed(2), hNote: +(r.height / scale).toFixed(2) };
		}
	}
	return null;
}

function read(phase) {
	const { pane, view, overlay } = rig, sd = view.scrollDOM;
	const p = pane.getBoundingClientRect(), g = pane.querySelector(".cm-gutters"), t = pane.querySelector(".inline-title");
	const gr = g ? g.getBoundingClientRect() : null, tr = t ? t.getBoundingClientRect() : null, cr = view.contentDOM.getBoundingClientRect();
	const pan = overlay.viewportPan || { x: Number.NaN, y: Number.NaN };
	const top = lineAt(p.top + 1), mid = lineAt(p.top + p.height / 2);
	return { phase, t: now(), sinceSwitch: switchAt === null ? null : +(performance.now() - switchAt).toFixed(1),
		k: overlay.pinchScaleNow, canvas: !!overlay.canvasModeOn(), pending: !!overlay.canvasOffResetPending,
		scrollLeft: sd.scrollLeft, rangeX: sd.scrollWidth - sd.clientWidth, scrollTop: sd.scrollTop, rangeY: sd.scrollHeight - sd.clientHeight,
		panX: pan.x, panY: pan.y, topLine: top.n, topLineInside: top.inside, topLineDy: top.topDy, midLine: mid.n, midLineInside: mid.inside, midLineDy: mid.topDy,
		gutterDx: gr ? gr.left - p.left : Number.NaN, titleDx: tr ? tr.left - p.left : Number.NaN, titleDy: tr ? tr.top - p.top : Number.NaN, contentDx: cr.left - p.left,
		midDocY: tr ? (p.height / 2 - (tr.top - p.top)) / overlay.pinchScaleNow : Number.NaN,
		px: pointAt(p.top + p.height / 2),
		preview: !!overlay.pinchPreview, strokes: inlineInk.strokes(PATH).length,
		hold: overlay.canvasOffHoldReport ? overlay.canvasOffHoldReport() : null };
}

function traceViewCalls(overlay) {
	const callerOf = () => (new Error().stack || "").split("\\n").slice(3, 6).map(s => s.trim().replace(/^at /, "").split(" ")[0]).join(" < ");
	for (const name of ["zoomAroundCenter", "commitCameraScale", "clearViewportPan", "retirePanSettle", "startOverscrollBounce", "cancelOverscrollBounce"]) {
		const fn = overlay[name];
		if (typeof fn !== "function") continue;
		overlay[name] = function (...args) {
			const sd = rig.view.scrollDOM, before = { panX: this.viewportPan ? this.viewportPan.x : Number.NaN, panY: this.viewportPan ? this.viewportPan.y : Number.NaN, scrollLeft: sd.scrollLeft, scrollTop: sd.scrollTop, k: this.pinchScaleNow };
			const result = fn.apply(this, args);
			if (switchAt !== null) calls.push({ sinceSwitch: +(performance.now() - switchAt).toFixed(1), mark, name, from: callerOf(), args: args.map(a => (typeof a === "number" || typeof a === "boolean" || typeof a === "string" ? a : typeof a)),
				before, after: { panX: this.viewportPan ? this.viewportPan.x : Number.NaN, panY: this.viewportPan ? this.viewportPan.y : Number.NaN, scrollLeft: sd.scrollLeft, scrollTop: sd.scrollTop, k: this.pinchScaleNow },
				result: typeof result === "boolean" ? result : undefined });
			return result;
		};
	}
	let prev = "";
	const tick = () => {
		const o = rig.overlay, sd = rig.view.scrollDOM, s = [o.pinchScaleNow.toFixed(3), !!o.canvasModeOn(), Math.round(sd.scrollTop), Math.round(sd.scrollLeft), o.viewportPan ? Math.round(o.viewportPan.y) : "n"].join(",");
		if (switchAt !== null && s !== prev) { watch.push({ sinceSwitch: +(performance.now() - switchAt).toFixed(1), mark, k: o.pinchScaleNow, canvas: !!o.canvasModeOn(), scrollTop: sd.scrollTop, scrollLeft: sd.scrollLeft, panX: o.viewportPan ? o.viewportPan.x : Number.NaN, panY: o.viewportPan ? o.viewportPan.y : Number.NaN }); prev = s; }
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
}

window.col = {
	async mount(readable, noteOff) {
		setPenInk(true); setScrollExpansionEnabled(true);
		setInlineTool("pen"); setInkColorHex("pen", "#ff00ff"); setInkSizeMult("pen", 4);
		overrides.clear();
		if (noteOff) overrides.set(PATH, false);
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6" + (readable ? " is-readable-line-width" : "");
		pane.style.cssText = "position:relative;margin-left:" + HOST_LEFT + "px;margin-top:" + HOST_TOP + "px;width:" + PANE_W + "px;height:" + PANE_H + "px;overflow:hidden";
		const doc = Array.from({ length: 400 }, (_, i) => "line " + i + " alpha beta gamma delta epsilon zeta").join("\\n");
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, extensions: [history(), EditorView.lineWrapping, lineNumbers(),
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
		const sizer = document.createElement("div"); sizer.className = "cm-sizer";
		const container = document.createElement("div"); container.className = "cm-contentContainer";
		view.contentDOM.parentElement.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
		const gutters = view.scrollDOM.querySelector(":scope > .cm-gutters");
		if (!gutters) throw new Error("no line-number gutter at mount");
		const insert = view.scrollDOM.insertBefore.bind(view.scrollDOM);
		view.scrollDOM.insertBefore = (node, before) => node === gutters
			? container.insertBefore(node, before?.parentNode === container ? before : view.contentDOM)
			: insert(node, before);
		container.insertBefore(gutters, view.contentDOM);
		const title = document.createElement("div"); title.className = "inline-title"; title.setAttribute("contenteditable", "true");
		title.textContent = "Smooth test"; sizer.insertBefore(title, sizer.firstChild);
		await settle(12);
		const overlay = overlayForPath(PATH);
		if (!overlay) throw new Error("no overlay for " + PATH);
		rig = { pane, view, overlay };
		traceViewCalls(overlay);
		const line = view.contentDOM.querySelectorAll(".cm-line")[6], lr = line.getBoundingClientRect(), x = lr.left + 80, y = (lr.top + lr.bottom) / 2;
		const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
		pen("pointerdown", x, y, 1); for (let i = 1; i <= 6; i++) pen("pointermove", x + 30 * i, y, 1); pen("pointerup", x + 180, y, 0);
		await quiet();
		return read("mounted");
	},
	async place(where) {
		mark = "place-" + where;
		const sd = rig.view.scrollDOM, range = () => sd.scrollHeight - sd.clientHeight;
		if (where === "text-end") rig.view.dispatch({ effects: EditorView.scrollIntoView(rig.view.state.doc.length, { y: "end" }) });
		else sd.scrollTop = where === "top" ? 0 : where === "middle" ? Math.round(range() / 2) : range();
		await quiet();
		if (where === "end" && sd.scrollTop < range() - 1) { sd.scrollTop = range(); await quiet(); }
		return read("placed-" + where);
	},
	async pinchTo(to) {
		mark = "pinch";
		const { pane, overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const p = pane.getBoundingClientRect(), cx = p.left + p.width / 2, cy = p.top + p.height / 2;
		const setTouch = s => { router.touchPos.set(861, { x: cx - s / 2, y: cy }); router.touchPos.set(862, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const s0 = 300, s1 = 300 * to / from, steps = 20;
		setTouch(s0); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) { setTouch(s0 + (s1 - s0) * i / steps); router.updatePinch(ev("pointermove")); await frame(); }
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
		for (let j = 0; j < 60 && overlay.pinchPreview; j++) await frame();
		await quiet();
		return read("zoomed");
	},
	switchOff() {
		const before = read("before-switch");
		mark = "switch"; switchAt = performance.now();
		overrides.set(PATH, false);
		for (const l of listeners) l(PATH);
		const at = read("switch-frame");
		mark = "after-switch";
		return { before, at };
	},
	async atSince(ms, phase) {
		const left = ms - (performance.now() - switchAt);
		if (left > 0) await wait(left);
		return read(phase);
	},
	mark(m) { mark = m; return true; },
	async quiet(phase) { await quiet(); return read(phase); },
	trace() { return { calls: calls.slice(), watch: watch.slice() }; },
	geometry() { const p = rig.pane.getBoundingClientRect(); return { left: p.left, top: p.top, width: p.width, height: p.height }; },
};
`;

let script: string;
let browser: Browser;

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "canvasOffLandingPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Row = { phase: string; t: number; sinceSwitch: number | null; k: number; canvas: boolean; pending: boolean; scrollLeft: number; rangeX: number; scrollTop: number; rangeY: number;
	panX: number; panY: number; topLine: number | null; topLineInside: boolean; topLineDy: number | null; midLine: number | null; midLineInside: boolean; midLineDy: number | null;
	gutterDx: number; titleDx: number; titleDy: number; contentDx: number; midDocY: number; preview: boolean; strokes: number;
	px: { n: number | null; inside: boolean; scale: number; offNote: number; hNote: number } | null;
	hold: { top: number; writes: number; attempts: number; outcome: string; endedBy: string | null } | null };
type Trace = { calls: Array<Record<string, unknown>>; watch: Array<Record<string, unknown>> };
type Geo = { left: number; top: number; width: number; height: number };
type Rig = { context: BrowserContext; page: Page; cdp: CDPSession; errors: string[]; g: Geo; y: number };
type Start = "top" | "middle" | "text-end" | "end";
type Drive = { start: Start; readable: boolean; placed: Row; zoomed: Row; panned: Row; before: Row; at: Row; plus1s: Row; plus3s: Row; trace: Trace };

const call = (page: Page, fn: string, ...args: unknown[]): Promise<any> => page.evaluate(([f, a]) => (window as any).col[f as string](...(a as unknown[])), [fn, args] as const);
const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
	cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 0.5 }] } as never);

async function drag(r: Rig, x0: number, dx: number, phase: string): Promise<Row> {
	await call(r.page, "mark", phase);
	await touch(r.cdp, "touchStart", x0, r.y);
	for (let i = 1; i <= 24; i++) { await r.page.waitForTimeout(16); await touch(r.cdp, "touchMove", x0 + dx * i / 24, r.y); }
	await r.page.waitForTimeout(150);
	await touch(r.cdp, "touchEnd");
	return call(r.page, "quiet", phase);
}

const moved = (a: Row, b: Row) => Math.abs(a.scrollLeft - b.scrollLeft) >= 1 || Math.abs(a.panX - b.panX) >= 1;

async function panRight(r: Rig, from: Row, rows: Row[], max: number): Promise<Row> {
	let last = from;
	for (let i = 1; i <= max; i++) {
		const row = await drag(r, r.g.left + r.g.width * 0.8, -r.g.width * 0.6, "right-" + i); rows.push(row);
		const go = moved(last, row); last = row; if (!go) break;
	}
	if (Math.abs(last.scrollLeft - from.scrollLeft) + Math.abs(last.panX - from.panX) < 100) throw new Error("premise: the drags did not pan right: " + JSON.stringify(last));
	return last;
}

const COLS = ["phase", "sinceSwitch", "k", "canvas", "scrollLeft", "scrollTop", "rangeY", "panX", "panY", "topLine", "midLine", "gutterDx", "titleDx", "titleDy"] as const;
const cell = (r: Row, c: (typeof COLS)[number]) => { const v = r[c]; return typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : String(v); };
const table = (rows: Row[]) => [COLS.join(" | "), ...rows.map(r => COLS.map(c => cell(r, c)).join(" | "))].join("\n");
const KEEP = ["k", "scrollLeft", "scrollTop", "rangeY", "panX", "panY", "topLine", "midLine", "midLineDy", "gutterDx", "titleDx"] as const;
const pick = (r: Row) => Object.fromEntries(KEEP.map(c => [c, r[c]]));

const all: Record<string, unknown> = {};
const out = () => { if (process.env.HW_CANVAS_OFF_LANDING_OUT) writeFileSync(process.env.HW_CANVAS_OFF_LANDING_OUT, JSON.stringify(all, null, 2)); };
const mode = (readable: boolean) => `readable ${readable ? "on" : "off"}`;

async function open(readable: boolean, noteOff: boolean): Promise<{ r: Rig; mounted: Row }> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: true });
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(String(e)));
	await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
	await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + OBSIDIAN_GUTTER_CSS + HOST_CSS });
	await page.addScriptTag({ content: script });
	const mounted = await call(page, "mount", readable, noteOff) as Row;
	const g = await call(page, "geometry") as Geo;
	return { r: { context, page, cdp, errors, g, y: g.top + g.height / 2 }, mounted };
}

async function close(r: Rig): Promise<void> {
	await r.cdp.detach().catch(() => {});
	await r.context.close();
}

const fresh = new Map<boolean, Promise<Row>>();
function freshOff(readable: boolean): Promise<Row> {
	const have = fresh.get(readable);
	if (have) return have;
	const made = (async () => {
		const { r, mounted } = await open(readable, true);
		try {
			all[`fresh, note off, ${mode(readable)}`] = { mounted, errors: r.errors };
			if (mounted.canvas) throw new Error("premise: the fresh note reads canvas on");
			if (r.errors.length) throw new Error("premise: page errors on the fresh note: " + r.errors.join(" ; "));
			return mounted;
		} finally {
			out();
			await close(r);
		}
	})();
	fresh.set(readable, made);
	return made;
}

const drives = new Map<string, Promise<Drive>>();
function drive(start: Start, readable: boolean): Promise<Drive> {
	const key = `drive ${start}, ${mode(readable)}`;
	const have = drives.get(key);
	if (have) return have;
	const made = (async () => {
		const { r, mounted } = await open(readable, false);
		const rows: Row[] = [mounted];
		try {
			const placed = await call(r.page, "place", start) as Row; rows.push(placed);
			if (mounted.canvas !== true) throw new Error("premise: the note did not mount with its canvas on: " + JSON.stringify(mounted));
			if (start === "top" && placed.scrollTop !== 0) throw new Error("premise: the note is not at its top: " + JSON.stringify(placed));
			if (start !== "top" && placed.scrollTop < 100) throw new Error(`premise: the note did not move to its ${start}: ` + JSON.stringify(placed));
			if (start === "text-end" && placed.midLine === null) throw new Error("premise: no text line at the pane's middle at the text's end: " + JSON.stringify(placed));
			const zoomed = await call(r.page, "pinchTo", 2) as Row; rows.push(zoomed);
			if (Math.abs(zoomed.k - 2) > 0.02) throw new Error("premise: the pinch did not settle at 200 percent: " + JSON.stringify(zoomed));
			const panned = await panRight(r, zoomed, rows, 6);
			const sw = await call(r.page, "switchOff") as { before: Row; at: Row }; rows.push(sw.before, sw.at);
			const plus1s = await call(r.page, "atSince", 1000, "plus-1s") as Row; rows.push(plus1s);
			const plus3s = await call(r.page, "atSince", 3000, "plus-3s") as Row; rows.push(plus3s);
			const trace = await call(r.page, "trace") as Trace;
			const record = { placed: pick(placed), zoomed: pick(zoomed), panned: pick(panned), before: pick(sw.before), switchFrame: pick(sw.at), plus1s: pick(plus1s), plus1sSince: plus1s.sinceSwitch, plus3s: pick(plus3s), plus3sSince: plus3s.sinceSwitch };
			const moves = trace.calls.map(c => `  +${c.sinceSwitch} ms ${c.name}(${(c.args as unknown[]).join(", ")})${c.result !== undefined ? " -> " + c.result : ""}: ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}; from ${c.from}`);
			console.log(`\n[${key}]\n${table([placed, zoomed, panned, sw.before, sw.at, plus1s, plus3s])}\n[${key}] record ${JSON.stringify(record)}\n[${key}] view calls after the switch\n${moves.join("\n")}\n[${key}] every row\n${table(rows)}\n[${key}] page errors: ${r.errors.length ? r.errors.join(" ; ") : "none"}`);
			all[key] = { record, rows, trace, errors: r.errors };
			if (sw.at.canvas || plus1s.canvas) throw new Error("premise: the note still reads canvas on after its button: " + JSON.stringify(plus1s));
			if (Math.abs(plus1s.k - 1) > 1e-6) throw new Error("premise: the scale is not back at 100 percent one second after the switch: " + JSON.stringify(plus1s));
			if (r.errors.length) throw new Error("premise: page errors: " + r.errors.join(" ; "));
			return { start, readable, placed, zoomed, panned, before: sw.before, at: sw.at, plus1s, plus3s, trace };
		} catch (error) {
			const trace = await call(r.page, "trace").catch(() => null);
			all[key] = { ...((all[key] as object | undefined) ?? {}), invalid: String(error), rows, trace, errors: r.errors };
			console.log(`\n[${key}] INVALID: ${String(error)}\n${table(rows)}`);
			throw error;
		} finally {
			out();
			await close(r);
		}
	})();
	drives.set(key, made);
	return made;
}

for (const readable of [true, false]) {
	const name = `fresh, note off, ${mode(readable)}`;
	it(`${name}, not judged: a note mounted with the canvas on globally and its own choice off, never zoomed - where the line numbers and the title sit`, async () => {
		const m = await freshOff(readable);
		console.log(`\n[${name}] canvas ${m.canvas}, never zoomed: gutter dx ${m.gutterDx}, title dx ${m.titleDx}, content dx ${m.contentDx}, scrollLeft ${m.scrollLeft}, pan x ${m.panX}, pan y ${m.panY}`);
	}, 120_000);
}

it("offset, readable on, from the scroller's end (the blank room under the text): zoomed 200 percent, panned to the right end, the canvas turned off by the header button; one second and three seconds later the page sits where it was left (the note's y at the pane's middle within one line) and stands no more than 1 px off its scroll in x and in y", async () => {
	const d = await drive("end", true);
	const name = "offset, readable on, from the scroller's end";
	if (d.before.midLine !== null) throw new Error("premise: a text line sits at the pane's middle just before the switch, so the view is not in the blank room: " + JSON.stringify(d.before));
	const story = { panX: { before: d.before.panX, switchFrame: d.at.panX, plus1s: d.plus1s.panX, plus3s: d.plus3s.panX },
		panY: { before: d.before.panY, switchFrame: d.at.panY, plus1s: d.plus1s.panY, plus3s: d.plus3s.panY },
		scrollTop: { before: d.before.scrollTop, switchFrame: d.at.scrollTop, plus1s: d.plus1s.scrollTop, plus3s: d.plus3s.scrollTop, rangeYPlus1s: d.plus1s.rangeY },
		midDocY: { before: d.before.midDocY, switchFrame: d.at.midDocY, plus1s: d.plus1s.midDocY, plus3s: d.plus3s.midDocY, moved1s: +(d.plus1s.midDocY - d.before.midDocY).toFixed(2), moved3s: +(d.plus3s.midDocY - d.before.midDocY).toFixed(2) },
		landing: { midLineBefore: d.before.midLine, midLinePlus1s: d.plus1s.midLine, topLinePlus1s: d.plus1s.topLine },
		hold: { plus1s: d.plus1s.hold, plus3s: d.plus3s.hold } };
	console.log(`\n[${name}] ${JSON.stringify(story)} (text-line landing recorded, not judged)`);
	for (const [at, row, moved] of [["one second", d.plus1s, story.midDocY.moved1s], ["three seconds", d.plus3s, story.midDocY.moved3s]] as const) {
		expect.soft(Math.abs(moved), `[${name}] the note's y at the pane's middle ${at} after the switch against just before: ${JSON.stringify(story)}`).toBeLessThanOrEqual(24);
		expect.soft(Math.abs(row.panX), `[${name}] pan x ${at} after the switch: ${JSON.stringify(story)}`).toBeLessThanOrEqual(1);
		expect.soft(Math.abs(row.panY), `[${name}] pan y ${at} after the switch: ${JSON.stringify(story)}`).toBeLessThanOrEqual(1);
	}
}, 240_000);

for (const readable of [true, false]) {
	const name = `edges, ${mode(readable)}, from the top`;
	it(`${name}: zoomed 200 percent, panned to the right end, the canvas turned off by the header button; one second and three seconds later the line numbers and the title sit within 1 px of where a fresh note with its own choice off puts them`, async () => {
		const control = await freshOff(readable);
		const d = await drive("top", readable);
		const edges = { gutterDx: d.plus1s.gutterDx, freshGutterDx: control.gutterDx, gutterGap: +(d.plus1s.gutterDx - control.gutterDx).toFixed(2),
			titleDx: d.plus1s.titleDx, freshTitleDx: control.titleDx, titleGap: +(d.plus1s.titleDx - control.titleDx).toFixed(2),
			plus3s: { gutterDx: d.plus3s.gutterDx, titleDx: d.plus3s.titleDx, gutterGap: +(d.plus3s.gutterDx - control.gutterDx).toFixed(2), titleGap: +(d.plus3s.titleDx - control.titleDx).toFixed(2) },
			panXPlus1s: d.plus1s.panX, scrollLeftPlus1s: d.plus1s.scrollLeft };
		console.log(`\n[${name}] ${JSON.stringify(edges)}`);
		expect.soft(Math.abs(edges.gutterGap), `[${name}] the line numbers against the fresh note one second after the switch: ${JSON.stringify(edges)}`).toBeLessThanOrEqual(1);
		expect.soft(Math.abs(edges.titleGap), `[${name}] the title against the fresh note one second after the switch: ${JSON.stringify(edges)}`).toBeLessThanOrEqual(1);
		expect.soft(Math.abs(edges.plus3s.gutterGap), `[${name}] the line numbers against the fresh note three seconds after the switch: ${JSON.stringify(edges)}`).toBeLessThanOrEqual(1);
		expect.soft(Math.abs(edges.plus3s.titleGap), `[${name}] the title against the fresh note three seconds after the switch: ${JSON.stringify(edges)}`).toBeLessThanOrEqual(1);
	}, 360_000);
}

for (const start of ["top", "middle", "text-end"] as const) {
	const name = `landing, readable on, from the ${start}`;
	it(`${name}: zoomed 200 percent, panned to the right end, the canvas turned off by the header button; one second later the line at the pane's middle is the line that was there just before (how it works today)`, async () => {
		const d = await drive(start, true);
		if (d.before.midLine === null) throw new Error("premise: no text line at the pane's middle just before the switch: " + JSON.stringify(d.before));
		const landing = { midLineBefore: d.before.midLine, midLinePlus1s: d.plus1s.midLine, midLinePlus3s: d.plus3s.midLine, topLineBefore: d.before.topLine, topLinePlus1s: d.plus1s.topLine,
			scrollTop: { before: d.before.scrollTop, plus1s: d.plus1s.scrollTop }, panY: { before: d.before.panY, plus1s: d.plus1s.panY } };
		console.log(`\n[${name}] ${JSON.stringify(landing)}`);
		expect(d.plus1s.midLine, `[${name}] the line at the pane's middle one second after the switch: ${JSON.stringify(landing)}`).toBe(d.before.midLine);
	}, 240_000);
}

type Point = Row["px"];
function pointMove(a: Point, b: Point): number | null {
	if (!a || !b || a.n === null || b.n === null || !(a.hNote > 0) || Math.abs(a.hNote - b.hNote) > 0.01) return null;
	return +((b.n - a.n) * a.hNote + (b.offNote - a.offNote)).toFixed(2);
}
const TOP_ZOOM = 8;
const pointMoves = new Map<number, Array<{ at: string; move: number | null }>>();

async function zoomedLanding(zoom: number, judgePoint: boolean): Promise<void> {
	const name = zoom === TOP_ZOOM ? "landing from the top zoom, readable on, from the middle" : `landing in px from ${zoom * 100} percent, readable on, from the middle`;
	const control = await freshOff(true);
	const { r, mounted } = await open(true, false);
	const rows: Row[] = [mounted];
	try {
		const placed = await call(r.page, "place", "middle") as Row; rows.push(placed);
		if (mounted.canvas !== true) throw new Error("premise: the note did not mount with its canvas on: " + JSON.stringify(mounted));
		if (placed.scrollTop < 100) throw new Error("premise: the note did not move to its middle: " + JSON.stringify(placed));
		const zoomed = await call(r.page, "pinchTo", zoom) as Row; rows.push(zoomed);
		if (Math.abs(zoomed.k - zoom) > 0.05) throw new Error("premise: the pinch did not settle at the zoom asked: " + JSON.stringify(zoomed));
		const panned = await panRight(r, zoomed, rows, 6);
		const pre = await call(r.page, "quiet", "pre-switch") as Row; rows.push(pre);
		console.log(`\n[${name}] before the switch ${JSON.stringify({ k: pre.k, scrollLeft: pre.scrollLeft, rangeX: pre.rangeX, panX: pre.panX, scrollTop: pre.scrollTop, midLine: pre.midLine })}`);
		if (Math.abs(pre.k - zoom) > 0.05) throw new Error("premise: the zoom read back is not the zoom asked just before the switch: " + JSON.stringify(pre));
		if (!(pre.scrollLeft > 0)) throw new Error("premise: not panned right (scrollLeft 0) just before the switch: " + JSON.stringify(pre));
		const sw = await call(r.page, "switchOff") as { before: Row; at: Row }; rows.push(sw.before, sw.at);
		const plus1s = await call(r.page, "atSince", 1000, "plus-1s") as Row; rows.push(plus1s);
		const plus3s = await call(r.page, "atSince", 3000, "plus-3s") as Row; rows.push(plus3s);
		const moves = ([["the switch frame", sw.at], ["one second after the switch", plus1s], ["three seconds after the switch", plus3s]] as const)
			.map(([at, row]) => ({ at, move: pointMove(sw.before.px, row.px) }));
		const story = { point: { before: sw.before.px, switchFrame: sw.at.px, plus1s: plus1s.px, plus3s: plus3s.px, moves },
			midLine: { before: sw.before.midLine, plus1s: plus1s.midLine, plus3s: plus3s.midLine },
			gutter: { plus1s: plus1s.gutterDx, plus3s: plus3s.gutterDx, fresh: control.gutterDx, gap1s: +(plus1s.gutterDx - control.gutterDx).toFixed(2), gap3s: +(plus3s.gutterDx - control.gutterDx).toFixed(2) },
			title: { plus1s: plus1s.titleDx, plus3s: plus3s.titleDx, fresh: control.titleDx, gap1s: +(plus1s.titleDx - control.titleDx).toFixed(2), gap3s: +(plus3s.titleDx - control.titleDx).toFixed(2) },
			k: { zoomed: zoomed.k, plus1s: plus1s.k, plus3s: plus3s.k }, panned: pick(panned) };
		console.log(`\n[${name}]\n${table([placed, zoomed, panned, sw.before, sw.at, plus1s, plus3s])}\n[${name}] ${JSON.stringify(story)}\n[${name}] page errors: ${r.errors.length ? r.errors.join(" ; ") : "none"}`);
		all[name] = { story, rows, errors: r.errors };
		if (sw.at.canvas || plus1s.canvas) throw new Error("premise: the note still reads canvas on after its button: " + JSON.stringify(plus1s));
		if (sw.before.midLine === null) throw new Error("premise: no text line at the pane's middle just before the switch: " + JSON.stringify(sw.before));
		if (r.errors.length) throw new Error("premise: page errors: " + r.errors.join(" ; "));
		const unread = moves.filter(m => !Number.isFinite(m.move)).map(m => m.at);
		if (unread.length) throw new Error("premise: no reading of the note point under the pane's middle on " + unread.join(", ") + ": " + JSON.stringify(story.point));
		console.log(`\n[${name}] note point moves, px: ${JSON.stringify(moves)}`);
		pointMoves.set(zoom, moves);
		for (const [at, row] of [["one second", plus1s], ["three seconds", plus3s]] as const) {
			expect.soft(Math.abs(row.k - 1), `[${name}] 100 percent ${at} after the switch: ${JSON.stringify(story)}`).toBeLessThanOrEqual(1e-6);
			expect.soft(Math.abs(row.gutterDx - control.gutterDx), `[${name}] the line numbers against the fresh note ${at} after the switch: ${JSON.stringify(story)}`).toBeLessThanOrEqual(1);
			expect.soft(Math.abs(row.titleDx - control.titleDx), `[${name}] the title against the fresh note ${at} after the switch: ${JSON.stringify(story)}`).toBeLessThanOrEqual(1);
		}
		if (judgePoint) for (const m of moves) {
			expect.soft(Math.abs(m.move as number), `[${name}] the note point under the pane's middle on ${m.at}, against just before: ${JSON.stringify(story.point)}`).toBeLessThanOrEqual(1);
		}
	} catch (error) {
		all[name] = { ...((all[name] as object | undefined) ?? {}), invalid: String(error), rows, errors: r.errors };
		console.log(`\n[${name}] INVALID or failed: ${String(error)}\n${table(rows)}`);
		throw error;
	} finally {
		out();
		await close(r);
	}
}

for (const zoom of [2, 4]) {
	it(`landing in px from ${zoom * 100} percent, readable on, from the middle: zoomed ${zoom * 100} percent, panned to the right end, the canvas turned off by the header button; on the switch frame, one second and three seconds later the note point under the pane's middle within 1 px of where it was just before; at one and three seconds 100 percent, the line numbers and the title where a fresh note puts them`, () => zoomedLanding(zoom, true), 360_000);
}

it(`landing from the top zoom, readable on, from the middle: zoomed ${TOP_ZOOM * 100} percent, panned to the right end, the canvas turned off by the header button; one second and three seconds later 100 percent, the line numbers and the title where a fresh note puts them (the note point is judged in the next cell)`, () => zoomedLanding(TOP_ZOOM, false), 360_000);

it.fails(`landing in px from the top zoom: on the switch frame, one second and three seconds after the switch the note point under the pane's middle within 1 px of where it was just before`, () => {
	const moves = pointMoves.get(TOP_ZOOM);
	console.log(`\n[landing in px from the top zoom] note point moves, px: ${moves ? JSON.stringify(moves) : "none recorded (the drive cell did not finish)"}`);
	if (!moves) return;
	for (const m of moves) expect(Math.abs(m.move as number), `the note point under the pane's middle on ${m.at}, against just before: ${JSON.stringify(moves)}`).toBeLessThanOrEqual(1);
});
