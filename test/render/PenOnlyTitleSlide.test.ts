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
.view-header { position: absolute; height: 40px; display: flex; align-items: center; justify-content: flex-end; }
.view-header .clickable-icon { width: 32px; height: 32px; }
`;

const PAGE = `
import { EditorState, EditorSelection } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { Platform } from "obsidian";
import { inlineInk, inkOverlayExtension, overlayForPath, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setPenInk } from "../../src/inline/PenInk";
import { setPenOnly, penOnlyEnabled } from "../../src/inline/PenOnlyTouch";
import { setCanvasNoteOverrideForTest } from "../../src/inline/CanvasNoteOverride";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });
installObsidianDom();
const ids = new Map(), sidecars = new Map();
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
const wait = async ms => { const t = performance.now(); for (let n = 0; n < 1200 && performance.now() - t < ms; n++) await frame(); };
const quiet = async () => { await settle(8); await wait(900); await settle(8); };
const PANE_W = 1100, PANE_H = 800, HOST_LEFT = 300, HOST_TOP = 60, PATH = "smooth-test.md";
const t0 = performance.now(), now = () => +(performance.now() - t0).toFixed(1);
let rig = null, offAt = null, sampling = false, plant = null, lastDownType = null;
const rows = [], taps = [], writes = [];
const sinceOff = () => (offAt === null ? null : +(performance.now() - offAt).toFixed(1));
const callerOf = () => (new Error().stack || "").split("\\n").slice(3, 7).map(s => s.trim().replace(/^at /, "").split(" ")[0]).join(" < ");

function traceWrites(sd) {
	const d = Object.getOwnPropertyDescriptor(Element.prototype, "scrollLeft");
	Object.defineProperty(sd, "scrollLeft", { configurable: true, get() { return d.get.call(this); }, set(v) {
		const before = d.get.call(this); d.set.call(this, v);
		writes.push({ t: now(), since: sinceOff(), what: "scrollLeft=", asked: v, before, after: d.get.call(this), from: callerOf() });
	} });
	for (const name of ["scrollTo", "scrollBy"]) {
		const real = sd[name].bind(sd);
		sd[name] = (...a) => { const before = d.get.call(sd); real(...a); writes.push({ t: now(), since: sinceOff(), what: name, asked: JSON.stringify(a), before, after: d.get.call(sd), from: callerOf() }); };
	}
}

function read(phase) {
	const { pane, view, overlay, title } = rig, sd = view.scrollDOM;
	const p = pane.getBoundingClientRect(), g = pane.querySelector(".cm-gutters"), tr = title.getBoundingClientRect();
	const gr = g ? g.getBoundingClientRect() : null, cr = view.contentDOM.getBoundingClientRect();
	const pan = overlay.viewportPan || { x: Number.NaN, y: Number.NaN }, sizer = view.contentDOM.closest(".cm-sizer");
	const hold = overlay.panAnchorHold, ps = pane.style;
	return { phase, t: now(), since: sinceOff(), canvas: !!overlay.canvasModeOn(), penOnly: penOnlyEnabled(), k: overlay.pinchScaleNow,
		titleDx: tr.left - p.left, gutterDx: gr ? gr.left - p.left : Number.NaN, contentDx: cr.left - p.left,
		scrollLeft: sd.scrollLeft, rangeX: sd.scrollWidth - sd.clientWidth, scrollTop: sd.scrollTop, panX: pan.x,
		bx: overlay.bounceOffset ? overlay.bounceOffset.x : Number.NaN, sizerTransform: sizer ? sizer.style.transform || "" : "",
		sizerTranslate: sizer ? sizer.style.translate || "" : "",
		paneCls: Array.from(pane.classList).filter(c => c.startsWith("handwriting-note-column")).map(c => c.replace("handwriting-note-column", "col")).join(" "),
		holdVar: ps.getPropertyValue("--handwriting-note-column-hold") || "", capVar: ps.getPropertyValue("--handwriting-note-column-cap-sizer") || "",
		layout: !!overlay.viewportLayout, hold: hold ? (hold.outcome || "pending") + "/" + (hold.attempts ?? "") : "",
		bounce: !!overlay.bounceState, fling: ((overlay.router && overlay.router.flingRaf) || 0) !== 0, fit: !!overlay.columnFit,
		focus: document.activeElement === title ? "title" : view.hasFocus ? "editor" : "other" };
}

function sampleLoop() {
	if (!sampling) return;
	if (plant && offAt !== null) { plant.n++; rig.title.style.transform = plant.n <= 60 ? "translateX(" + plant.n + "px)" : ""; }
	rows.push(read("frame"));
	requestAnimationFrame(sampleLoop);
}

window.pot = {
	async mount(penOnly) {
		setPenOnly(false); setPenInk(true); setScrollExpansionEnabled(false);
		setInlineTool("pen"); setInkColorHex("pen", "#ff00ff"); setInkSizeMult("pen", 4);
		overrides.clear();
		const header = document.body.appendChild(document.createElement("div"));
		header.className = "view-header";
		header.style.cssText = "left:" + HOST_LEFT + "px;top:" + (HOST_TOP - 44) + "px;width:" + PANE_W + "px";
		const actions = header.appendChild(document.createElement("div")); actions.className = "view-actions";
		const button = actions.appendChild(document.createElement("button")); button.className = "clickable-icon hw-canvas-button"; button.setAttribute("aria-label", "Infinite canvas");
		button.addEventListener("pointerdown", ev => { lastDownType = ev.pointerType; });
		button.addEventListener("click", () => {
			const next = !rig.overlay.canvasModeOn();
			overrides.set(PATH, next);
			if (!next) offAt = performance.now();
			taps.push({ t: now(), next, pointerType: lastDownType });
			lastDownType = null;
			for (const l of listeners) l(PATH);
		});
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-readable-line-width";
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
		rig = { pane, view, overlay, title, button };
		traceWrites(view.scrollDOM);
		const line = view.contentDOM.querySelectorAll(".cm-line")[6], lr = line.getBoundingClientRect(), x = lr.left + 80, y = (lr.top + lr.bottom) / 2;
		const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
		pen("pointerdown", x, y, 1); for (let i = 1; i <= 6; i++) pen("pointermove", x + 30 * i, y, 1); pen("pointerup", x + 180, y, 0);
		await quiet();
		setPenOnly(penOnly);
		await quiet();
		return read("mounted");
	},
	where() {
		const b = rig.button.getBoundingClientRect(), t = rig.title.getBoundingClientRect();
		return { button: { x: b.left + b.width / 2, y: b.top + b.height / 2 }, title: { x: t.left + Math.min(40, t.width / 2), y: t.top + t.height / 2 } };
	},
	async pinchTo(to) {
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
	startSampling(withPlant) { plant = withPlant ? { n: 0 } : null; sampling = true; requestAnimationFrame(sampleLoop); return true; },
	stopSampling() { sampling = false; return { rows: rows.slice(), taps: taps.slice(), writes: writes.slice() }; },
	async quiet(phase) { await quiet(); return read(phase); },
	async untilSince(ms) {
		if (offAt === null) return null;
		const rest = ms - (performance.now() - offAt);
		if (rest > 0) await wait(rest);
		return read("at-" + ms);
	},
	caretTo(n) {
		const { view } = rig, line = view.state.doc.line(n + 1);
		view.dispatch({ selection: EditorSelection.cursor(line.to) });
		view.focus();
		return read("caret");
	},
};
`;

let script: string;
let browser: Browser;

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "penOnlyTitleSlidePage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });

type Row = { phase: string; t: number; since: number | null; canvas: boolean; penOnly: boolean; k: number; titleDx: number; gutterDx: number; contentDx: number;
	scrollLeft: number; rangeX: number; scrollTop: number; panX: number; bx: number; sizerTransform: string; sizerTranslate: string; paneCls: string;
	holdVar: string; capVar: string; layout: boolean; hold: string; bounce: boolean; fling: boolean; fit: boolean; focus: string };
type Tap = { t: number; next: boolean; pointerType: string | null };
type Write = { t: number; since: number | null; what: string; asked: unknown; before: number; after: number; from: string };
type Pt = { x: number; y: number };
type Rig = { context: BrowserContext; page: Page; cdp: CDPSession; errors: string[]; warnings: string[] };

const call = (page: Page, fn: string, ...args: unknown[]): Promise<any> => page.evaluate(([f, a]) => (window as any).pot[f as string](...(a as unknown[])), [fn, args] as const);

async function penTap(r: Rig, p: Pt): Promise<void> {
	await r.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, pointerType: "pen" } as never);
	await r.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", buttons: 1, clickCount: 1, pointerType: "pen", force: 0.5 } as never);
	await r.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", buttons: 0, clickCount: 1, pointerType: "pen" } as never);
}

const REF_MS = 400, WATCH_MS = 10_000, AFTER_MS = 2000;

function story(rows: Row[], ref: Row, from: number, to: number) {
	const span = rows.filter(r => r.since !== null && r.since >= from && r.since <= to);
	let title = 0, titleAt = from, scroll = 0, scrollAt = from, firstMove: number | null = null;
	for (const r of span) {
		const dt = Math.abs(r.titleDx - ref.titleDx), ds = Math.abs(r.scrollLeft - ref.scrollLeft);
		if (dt > title) { title = dt; titleAt = r.since!; }
		if (ds > scroll) { scroll = ds; scrollAt = r.since!; }
		if (firstMove === null && (dt > 1 || ds > 1)) firstMove = r.since!;
	}
	return { frames: span.length, title: +title.toFixed(2), titleAt, scroll: +scroll.toFixed(2), scrollAt, firstMove, still: title <= 1 && scroll <= 1 };
}
type Story = ReturnType<typeof story>;

const COLS = ["phase", "since", "canvas", "k", "titleDx", "gutterDx", "contentDx", "scrollLeft", "rangeX", "scrollTop", "panX", "bx", "sizerTransform", "sizerTranslate",
	"paneCls", "holdVar", "capVar", "layout", "hold", "bounce", "fling", "fit", "focus"] as const;
const cellText = (r: Row, c: (typeof COLS)[number]) => { const v = r[c]; return typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : String(v); };
const table = (rows: Row[]) => [COLS.join(" | "), ...rows.map(r => COLS.map(c => cellText(r, c)).join(" | "))].join("\n");
const STATES = ["canvas", "sizerTransform", "sizerTranslate", "paneCls", "holdVar", "capVar", "layout", "hold", "bounce", "fling", "fit", "focus"] as const;
const changes = (rows: Row[]) => rows.filter((r, i) => i === 0 || Math.abs(r.titleDx - rows[i - 1]!.titleDx) > 0.5 || Math.abs(r.scrollLeft - rows[i - 1]!.scrollLeft) > 0.5 || STATES.some(c => r[c] !== rows[i - 1]![c]));
const writeLines = (ws: Write[]) => ws.filter(w => w.since !== null && Math.abs(w.after - w.before) >= 0.5).map(w => `  +${w.since} ms ${w.what} ${String(w.asked)}: ${w.before} -> ${w.after}; from ${w.from}`).join("\n") || "  none that moved it";

const all: Record<string, unknown> = {};
const out = () => { if (process.env.HW_PEN_ONLY_TITLE_OUT) writeFileSync(process.env.HW_PEN_ONLY_TITLE_OUT, JSON.stringify(all, null, 2)); };

type Then = "letter" | "finger" | "mouse" | "pen" | null;
const THEN_WORDS: Record<NonNullable<Then>, string> = { letter: "a letter", finger: "a finger tap on the title", mouse: "a mouse click on the title", pen: "a pen tap on the title" };

async function mouseClick(r: Rig, p: Pt): Promise<void> {
	await r.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y } as never);
	await r.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", buttons: 1, clickCount: 1 } as never);
	await r.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", buttons: 0, clickCount: 1 } as never);
}

async function fingerTap(r: Rig, p: Pt): Promise<void> {
	await r.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y, id: 1, radiusX: 4, radiusY: 4, force: 0.5 }] } as never);
	await r.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] } as never);
}

async function run(name: string, penOnly: boolean, zoom: number, then: Then, withPlant = false): Promise<Story> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2, hasTouch: true });
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	const r: Rig = { context, page, cdp, errors: [], warnings: [] };
	page.on("pageerror", e => r.errors.push(String(e)));
	page.on("console", m => { if (m.type() === "warning" || m.type() === "error") r.warnings.push(m.text().slice(0, 200)); });
	let mounted: Row | null = null;
	try {
		await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + OBSIDIAN_GUTTER_CSS + HOST_CSS });
		await page.addScriptTag({ content: script });
		mounted = await call(page, "mount", penOnly) as Row;
		if (mounted.penOnly !== penOnly) throw new Error("premise: Pen only does not read " + (penOnly ? "on" : "off") + ": " + JSON.stringify(mounted));
		if (mounted.canvas) throw new Error("premise: the note opened with the canvas on: " + JSON.stringify(mounted));
		const at = await call(page, "where") as { button: Pt; title: Pt };
		await call(page, "startSampling", withPlant);
		await penTap(r, at.button);
		const on = await call(page, "quiet", "canvas-on") as Row;
		if (!on.canvas) throw new Error("premise: the canvas does not read on after the first tap: " + JSON.stringify(on));
		if (zoom !== 1) {
			const z = await call(page, "pinchTo", zoom) as Row;
			if (!z.canvas || Math.abs(z.k - zoom) > 0.02) throw new Error(`premise: the pinch did not settle at ${zoom} with the canvas on: ` + JSON.stringify(z));
		}
		await penTap(r, at.button);
		const ref = await call(page, "untilSince", REF_MS) as Row | null;
		if (ref === null) throw new Error("premise: the second tap did not turn the canvas off through the button");
		if (ref.canvas) throw new Error("premise: the canvas still reads on after the second tap: " + JSON.stringify(ref));
		await call(page, "untilSince", WATCH_MS);
		if (then === "letter") { await call(page, "caretTo", 3); await page.keyboard.type("x"); }
		if (then === "finger") await fingerTap(r, at.title);
		if (then === "mouse") await mouseClick(r, at.title);
		if (then === "pen") await penTap(r, at.title);
		await call(page, "untilSince", WATCH_MS + AFTER_MS);
		const { rows, taps, writes } = await call(page, "stopSampling") as { rows: Row[]; taps: Tap[]; writes: Write[] };
		if (taps.length < 2 || taps.slice(0, 2).some(t => t.pointerType !== "pen")) throw new Error("premise: the taps did not reach the button as a pen: " + JSON.stringify(taps));
		const s = story(rows, ref, REF_MS, WATCH_MS), afterThen = story(rows, ref, WATCH_MS, WATCH_MS + AFTER_MS);
		const end = rows[rows.length - 1]!;
		console.log(`\n[${name}] before the first tap: title ${mounted.titleDx.toFixed(2)}, scrollLeft ${mounted.scrollLeft}; 400 ms after the off tap: title ${ref.titleDx.toFixed(2)}, scrollLeft ${ref.scrollLeft}, range ${ref.rangeX}, zoom ${ref.k}; ` +
			`largest move to 10 s: title ${s.title} px at +${s.titleAt} ms, scrollLeft ${s.scroll} px at +${s.scrollAt} ms; first move over 1 px ${s.firstMove === null ? "none" : "at +" + s.firstMove + " ms"}; ${s.frames} frames\n` +
			`[${name}] after ${then ?? "nothing"} (10 to 12 s, not judged): largest move title ${afterThen.title} px, scrollLeft ${afterThen.scroll} px; at the end title ${end.titleDx.toFixed(2)}, scrollLeft ${end.scrollLeft}, focus ${end.focus}\n` +
			`[${name}] writes to scrollLeft that moved it\n${writeLines(writes)}\n[${name}] rows where a read changed\n${table(changes(rows))}\n` +
			`[${name}] console warnings: ${r.warnings.length ? r.warnings.join(" ; ") : "none"}\n[${name}] page errors: ${r.errors.length ? r.errors.join(" ; ") : "none"}`);
		all[name] = { mounted, on, ref, story: s, afterThen, taps, writes, rows, warnings: r.warnings, errors: r.errors };
		return s;
	} catch (error) {
		all[name] = { invalid: String(error), mounted, warnings: r.warnings, errors: r.errors };
		console.log(`\n[${name}] INVALID: ${String(error)}`);
		throw error;
	} finally {
		out();
		await cdp.detach().catch(() => {});
		await context.close();
	}
}

const judge = (name: string, s: Story) => {
	expect.soft(s.title, `[${name}] the title's left moved ${s.title} px (at +${s.titleAt} ms after the off tap) from where it sat 400 ms after it`).toBeLessThanOrEqual(1);
	expect.soft(s.scroll, `[${name}] scrollLeft moved ${s.scroll} px (at +${s.scrollAt} ms after the off tap) from where it sat 400 ms after it`).toBeLessThanOrEqual(1);
};

const zoomName = (z: number) => (z === 1 ? "zoom 1" : `zoom ${z} (${z < 1 ? "under" : "over"} 1)`);

for (const zoom of [1, 0.83, 2]) {
	for (const then of ["letter", "finger", "mouse", "pen"] as const) {
		const name = `pen only on, ${zoomName(zoom)}, then ${THEN_WORDS[then]}`;
		it(`${name}: the note's button tapped by the pen, canvas on then off; to 10 s after, the title's left and scrollLeft stay`, async () => {
			judge(name, await run(name, true, zoom, then));
		}, 120_000);
	}
	const control = `control, pen only off, ${zoomName(zoom)}, then a letter`;
	it(`${control}: the note's button tapped by the pen, canvas on then off; to 10 s after, the title's left and scrollLeft stay`, async () => {
		judge(control, await run(control, false, zoom, "letter"));
	}, 120_000);
}

it("the reader's own check: a plant slides the title 1 px a frame for 60 frames after the off tap, then snaps it back; the reader sees it and the judge fails it", async () => {
	const name = "reader check";
	const s = await run(name, true, 1, null, true);
	expect(s.title, `[${name}] the reader saw the planted slide as ${s.title} px`).toBeGreaterThanOrEqual(20);
	expect(s.still, `[${name}] the judge passed a planted slide`).toBe(false);
}, 120_000);
