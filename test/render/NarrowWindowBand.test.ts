import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import css from "../../styles.css?raw";
import REAL_OBSIDIAN_CSS from "./obsidianReadableWidth";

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
import { inlineInk, inkOverlayExtension, overlayForPath, scrollExpansionEnabled, setScrollExpansionEnabled, setInlineTool, setInkSizeMult } from "../../src/inline/InkOverlay";
import { setInkColorHex } from "../../src/ink/InkColor";
import { settleAnchorLines } from "../../src/inline/InkOverlayPinch";
import { setPenInk } from "../../src/inline/PenInk";
import { setCanvasNoteOverrideForTest } from "../../src/inline/CanvasNoteOverride";
import { penSeenThisSession } from "../../src/inline/PenToolsMode";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { emptyPage, parsePage, serializePage } from "../../src/model/PageData";

Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });
installObsidianDom();
const ids = new Map(), sidecars = new Map();
let switchAt = null;
const save = (id, page) => { sidecars.set(id, serializePage(page)); };
let claimHeld = false;
inlineInk.attachHost({ readPageId: p => ids.get(p) ?? null, claimId: async (p, id) => { if (claimHeld) return new Promise(() => {}); ids.set(p, id); return { pageId: id }; },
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
let PANE_W = 1100, PANE_H = 800, HOST_LEFT = 300, HOST_TOP = 60; const PATH = "smooth-test.md";
const t0 = performance.now(), now = () => +(performance.now() - t0).toFixed(1);
let rig = null;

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
			return { n: m ? +m[1] : null, inside: r.top <= y, scale, offNote: (y - r.top) / scale, hNote: r.height / scale };
		}
	}
	return null;
}

let known = null, penIds = 0;
function findKnown() {
	const cv = Array.from(rig.pane.querySelectorAll("canvas")).filter(c => c.width > 0 && c.height > 0);
	const look = (c, r, bx0, by0, bw, bh) => {
		bx0 = Math.max(0, Math.floor(bx0)); by0 = Math.max(0, Math.floor(by0));
		bw = Math.min(c.width - bx0, Math.ceil(bw)); bh = Math.min(c.height - by0, Math.ceil(bh));
		if (bw <= 0 || bh <= 0) return null;
		const ctx = c.getContext("2d");
		if (!ctx) return null;
		const d = ctx.getImageData(bx0, by0, bw, bh).data;
		let n = 0, sx = 0, sy = 0;
		for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 180 && d[i] < 90 && d[i + 2] < 90 && d[i + 3] > 150) { const q = i / 4; sx += q % bw; sy += Math.floor(q / bw); n++; }
		if (!n) return null;
		return { x: r.left + (bx0 + sx / n) * r.width / c.width, y: r.top + (by0 + sy / n) * r.height / c.height, n };
	};
	let best = null, where = "window", found = 0;
	const pass = whole => { for (const c of cv) { const r = c.getBoundingClientRect(); if (!r.width || !r.height) continue; const kx = c.width / r.width, ky = c.height / r.height, h = 120;
		const f = whole ? look(c, r, 0, 0, c.width, c.height) : look(c, r, (known.x - r.left - h) * kx, (known.y - r.top - h) * ky, 2 * h * kx, 2 * h * ky);
		if (f) { found++; if (!best || f.n > best.n) best = f; } } };
	if (known) pass(false);
	if (!best) { where = "whole"; found = 0; pass(true); }
	if (best) known = { x: best.x, y: best.y };
	return best ? { x: +best.x.toFixed(2), y: +best.y.toFixed(2), n: best.n, where, canvases: found } : null;
}
function watchShown() {
	const channel = new MessageChannel();
	const rows = [];
	let ticket = 0, sent = 0, stopped = false, previous = "", stillSince = null;
	let start, finish;
	const baseline = new Promise(resolve => { start = resolve; });
	const complete = new Promise(resolve => { finish = resolve; });
	function stop(problem) {
		if (stopped) return;
		stopped = true;
		cancelAnimationFrame(ticket);
		channel.port1.close();
		channel.port2.close();
		start(false);
		finish({ rows, problem, stillSince });
	}
	function queue(timestamp) {
		if (sent !== rows.length) return stop("Frame callback overtook its queued read");
		channel.port2.postMessage({ index: sent++, timestamp, queued: performance.now() });
		ticket = requestAnimationFrame(queue);
	}
	channel.port1.onmessage = ({ data }) => {
		try {
			const task = performance.now();
			const elapsed = switchAt === null ? null : (rig.lift ? task : data.queued) - switchAt;
			const row = read("shown-" + data.index);
			if (rig.lift) {
				row.mark = findKnown();
				row.bounce = rig.overlay.bounceState?.startedAt ?? null;
			}
			rows.push({ ...row, ...data, task, elapsed, paintedPreview: !!rig.overlay.pinchPaintedValid });
			if (document.visibilityState !== "visible") return stop("Page not visible");
			if (data.index === 0) {
				start(true); // The caller drops in this task, before another frame.
				return;
			}
			if (elapsed === null || elapsed < 0) return stop("No drop between baseline and first shown frame");
			const key = JSON.stringify([row.k, row.scrollLeft, row.scrollTop, row.panX, row.panY,
				row.mark, row.bounce, row.px, row.contentDx, row.titleDy, row.canvas, row.preview, row.pending]);
			if (key !== previous || row.preview || row.pending) stillSince = elapsed;
			previous = key;
			if (elapsed >= 3000 && elapsed - stillSince >= 2000) stop(null);
			else if (elapsed > 12000) stop("No two seconds of stillness");
		} catch (error) {
			stop(String(error));
		}
	};
	ticket = requestAnimationFrame(queue);
	return { baseline, complete };
}

async function lastShown() {
	rig.shownFrames = watchShown();
	if (!await rig.shownFrames.baseline)
		throw new Error("INCONCLUSIVE: no pre-drop frame. " + (await rig.shownFrames.complete).problem);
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

const trace = [];
let tracing = false;
function observe(overlay) {
	const { view, pane } = rig;
	let lastHold = null;
	function capture(stage, extra = {}) {
		if (!tracing) return;
		const hold = overlay.panAnchorHold;
		if (hold) lastHold = hold;
		const anchor = hold || overlay.pinchAnchor || lastHold;
		const held = anchor && settleAnchorLines.get(anchor);
		const p = pane.getBoundingClientRect(), y = p.top + p.height / 2;
		const n = held ? view.state.doc.lineAt(held.pos).number - 1 : null;
		const el = held && Array.from(view.contentDOM.querySelectorAll(".cm-line"))
			.find(line => line.textContent.startsWith("line " + n + " "));
		const box = el?.getBoundingClientRect();
		const band = overlay.band;
		trace.push({
			stage, t: now(), middle: pointAt(y), held: held ? { ...held, n,
				topDy: box ? box.top - y : null, height: box?.height ?? null } : null,
			owner: hold ? "settle" : overlay.pinchAnchor ? "gesture" : lastHold ? "retired" : "none",
			outcome: lastHold?.outcome, attempts: lastHold?.attempts, ready: lastHold?.ready,
			canvasHold: overlay.canvasOffHoldReport(), scale: overlay.pinchScaleNow,
			css: overlay.cssScale, scaleY: view.scaleY, geometry: overlay.scaleGeometryValid,
			scroll: [view.scrollDOM.scrollLeft, view.scrollDOM.scrollTop],
			pan: [overlay.panX(), overlay.panY()],
			band: band && [band.left, band.top, band.width, band.height], ...extra,
		});
	}
	rig.capture = capture;
	for (const name of ["centreSettleHold", "commitCameraScale", "restoreViewportLayout",
		"setViewportScroll", "reanchorPan", "retirePanSettle", "landCanvasOff"]) {
		const fn = overlay[name];
		if (typeof fn !== "function") throw new Error("Missing trace point " + name);
		overlay[name] = function (...args) {
			capture(name + ":before", name === "setViewportScroll" ? { target: args.slice(0, 2) } : {});
			const result = fn.apply(this, args);
			capture(name + ":after");
			return result;
		};
	}
	const request = view.requestMeasure.bind(view), observed = new WeakSet();
	view.requestMeasure = spec => {
		if (tracing && spec?.key === overlay && spec.write && !observed.has(spec)) {
			observed.add(spec);
			const write = spec.write;
			spec.write = function (...args) {
				const result = write.apply(this, args);
				capture("layout-write");
				if (switchAt !== null && !rig.layout && lastHold?.ready && overlay.pinchScaleNow === 1)
					rig.layout = read("first-completed-layout");
				return result;
			};
		}
		return request(spec);
	};
	const block = view.lineBlockAt.bind(view);
	view.lineBlockAt = pos => {
		const result = block(pos);
		const held = overlay.panAnchorHold && settleAnchorLines.get(overlay.panAnchorHold);
		if (tracing && held && pos === held.pos) capture("held block", { blockTop: result.top, pos });
		return result;
	};
}

function observeNW(subject, control, start, widths) {
	const rows = [], channel = new MessageChannel();
	const state = window.nw = { start, rows, ready: -1, issue: "", done: false };
	let ticket, sent = 0, stage = 0, since = start, still = start, lastKey = "";
	function finish(reason) {
		state.issue = reason;
		state.done = true;
		cancelAnimationFrame(ticket);
		channel.port1.close();
		channel.port2.close();
	}
	function queue(stamp) {
		if (sent !== rows.length) return finish("missed shown frame");
		channel.port2.postMessage({ index: sent++, stamp, width: innerWidth, queued: performance.now() });
		ticket = requestAnimationFrame(queue);
	}
	function boxes({ pane, view }) {
		const p = pane.getBoundingClientRect(), sd = view.scrollDOM;
		const line = view.contentDOM.querySelector(".cm-line");
		const text = line.getBoundingClientRect(), gutter = sd.querySelector(".cm-gutters").getBoundingClientRect();
		const caret = view.coordsAtPos(0);
		const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
		const range = document.createRange(), breaks = [], textX = [];
		let offset = 0, top;
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			for (let i = 0; i < node.length; i++, offset++) {
				if (node.data[i] === " ") continue;
				range.setStart(node, i);
				range.setEnd(node, i + 1);
				const rect = range.getBoundingClientRect();
				if (!(rect.width > 0 && rect.height > 0 && Number.isFinite(rect.top))) throw Error("missing text box");
				if (rect.top !== top) {
					breaks.push(offset);
					textX.push(rect.left - p.left);
					top = rect.top;
				}
			}
		}
		return { clientRight: sd.getBoundingClientRect().left + sd.clientLeft + sd.clientWidth,
			breaks, textX, pane: p.width, client: sd.clientWidth, scroll: sd.scrollWidth, left: sd.scrollLeft,
			column: text.width, content: view.contentDOM.getBoundingClientRect().width,
			gutter: gutter.left - p.left, caret: caret.left - p.left, line: line.textContent };
	}
	channel.port1.onmessage = ({ data }) => {
		const entered = performance.now();
		try {
			if (document.visibilityState !== "visible" || data.index !== rows.length || innerWidth !== data.width)
				return finish("hidden, reordered or overtaken frame");
			const previous = rows.at(-1);
			if (!previous) since = data.queued;
			if (data.width !== widths[stage]) {
				if (state.ready !== stage || data.width !== widths[stage + 1]) return finish("unexpected resize");
				stage++;
				since = still = data.queued;
			}
			const overlay = overlayForPath(PATH);
			const box = subject.pane.querySelector(".handwriting-ink-overlay").getBoundingClientRect();
			const spacer = subject.pane.querySelector(".handwriting-surface-extent");
			const row = { ...data, stage, entered, measured: boxes(subject), native: boxes(control),
				controlOverlay: !!control.pane.querySelector(".handwriting-ink-overlay"),
				x: box.left, right: box.right, overlayWidth: box.width,
				spacerRight: spacer ? spacer.getBoundingClientRect().right : null,
				globalCanvas: scrollExpansionEnabled, k: overlay.pinchScaleNow, canvas: overlay.canvasModeOn(), pending: !!overlay.canvasOffResetPending,
				preview: !!overlay.pinchPreview, strokes: inlineInk.strokes(PATH).length,
				completed: performance.now() };
			rows.push(row);
			if (![start, data.stamp, data.queued, entered, row.completed].every(Number.isFinite) ||
				data.stamp > data.queued || data.queued < start || entered < data.queued || row.completed < entered ||
				row.completed - data.queued > 50 || row.completed - (previous?.completed ?? start) > 50 ||
				(previous && (data.stamp <= previous.stamp || data.stamp - previous.stamp > 50 ||
					data.queued < previous.completed || data.queued - previous.queued > 50 || entered - previous.entered > 50)))
				return finish("shown frame coverage gap");
			const key = JSON.stringify([row.measured, row.native, box.left, box.right, row.spacerRight]);
			if (lastKey !== key) still = row.completed;
			lastKey = key;
			if (data.queued - since >= 3000 && data.queued - still >= 2000) {
				state.ready = stage;
				if (stage === widths.length - 1) finish("");
			}
		} catch (error) { finish(String(error)); }
	};
	ticket = requestAnimationFrame(queue);
}

let nwControl;
const KEPT_ID = "kept-band-page";
window.col = {
	seed(kind) {
		if (kind === "ink-no-id") { claimHeld = true; return; }
		const page = emptyPage(KEPT_ID);
		page.surface = "inline";
		if (kind === "ink") page.strokes = [{ id: "kept-band-stroke", tool: "pen", color: "#000000", width: 2,
			points: [{ x: 40, y: 100, pressure: 0.5, t: 0 }, { x: 60, y: 140, pressure: 0.5, t: 8 }],
			bbox: { x: 40, y: 100, width: 20, height: 40 }, createdAt: 0 }];
		ids.set(PATH, KEPT_ID);
		sidecars.set(KEPT_ID, serializePage(page));
	},
	nwStorage(begin) {
		if (begin) {
			window.nwWrites = 0;
			for (const store of [ids, sidecars]) {
				for (const method of ["set", "delete", "clear"]) {
					const original = store[method].bind(store);
					store[method] = (...args) => {
						window.nwWrites++;
						return original(...args);
					};
				}
			}
		}
		return { writes: window.nwWrites, bytes: Array.from(new TextEncoder().encode(JSON.stringify([[...ids], [...sidecars]]))) };
	},
	async nwSettled() {
		await quiet();
		const overlay = overlayForPath(PATH), sd = overlay.view.scrollDOM, sp = sd.querySelector(".handwriting-surface-extent");
		return [sp ? sp.offsetLeft + sp.offsetWidth : null, sd.clientWidth, sd.scrollWidth, sd.scrollLeft, [overlay.band.left, overlay.band.width]];
	},
	async mount(readable, noteOff, fluid, lift, nw) {
		const startNW = nw ? performance.now() : 0;
		if (lift) [PANE_W, PANE_H, HOST_LEFT, HOST_TOP] = [1247, 649, 44, 78];
		setPenInk(true); setScrollExpansionEnabled(!fluid || noteOff);
		setInlineTool("pen"); setInkColorHex("pen", "#ff00ff"); setInkSizeMult("pen", 4);
		overrides.clear();
		if (noteOff) overrides.set(PATH, false);
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6" + (readable ? " is-readable-line-width" : "");
		pane.style.cssText = "position:relative;margin-left:" + HOST_LEFT + "px;margin-top:" + HOST_TOP + "px;width:" + PANE_W + "px;height:" + PANE_H + "px;overflow:hidden";
		if (fluid) Object.assign(pane.style, { marginLeft: "44px", width: "calc(100% - 44px)" });
		if (nw) {
			pane.classList.add("nw-pane");
			Object.assign(pane.style, { position: "absolute", top: "0", right: "0", marginLeft: "0" });
		}
		const doc = Array.from({ length: 400 }, (_, i) => "line " + i + " alpha beta gamma delta epsilon zeta").join("\\n");
		const nwDoc = nw ? "alpha beta gamma delta epsilon zeta ".repeat(5) + doc : doc;
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc: nwDoc, extensions: [history(), EditorView.lineWrapping, lineNumbers(),
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path: PATH }, editor: {} })), nw === "control" ? [] : inkOverlayExtension(),
			EditorView.theme({ "&": { width: fluid ? "100%" : PANE_W + "px", height: PANE_H + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" }, ".cm-content": { fontFamily: "monospace", fontSize: "16px", lineHeight: "24px" } })] }) });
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
		if (nw === "control") {
			nwControl = { pane, view };
			await settle(12);
			return;
		}
		if (nw?.isolate) {
			await settle(12); // Mount only. All layout steps below run in this task.
			const noId = nw.kind === "ink-no-id", inked = nw.kind === "ink" || noId;
			const kept = () => inlineInk.isLoaded(PATH) && inlineInk.pageIdOf(PATH) === (noId ? null : KEPT_ID) &&
				inlineInk.hasInk(PATH) === inked && inlineInk.strokes(PATH).length === (inked ? 1 : 0);
			if (noId) {
				const line = view.contentDOM.querySelectorAll(".cm-line")[6], lr = line.getBoundingClientRect(), x = lr.left + 80, y = (lr.top + lr.bottom) / 2;
				const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 902, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
				pen("pointerdown", x, y, 1); for (let i = 1; i <= 6; i++) pen("pointermove", x + 30 * i, y, 1); pen("pointerup", x + 180, y, 0);
			}
			if (nw.kind) {
				for (let i = 0; i < 240 && !kept(); i++) await frame();
				await quiet();
				if (!kept()) throw Error("seeded note did not load");
			}
			const overlay = overlayForPath(PATH), sd = view.scrollDOM, native = nwControl.view.scrollDOM;
			const box = sd.querySelector(".handwriting-ink-overlay");
			if (!box || overlay?.container !== box || overlay.view !== view || native.querySelector(".handwriting-ink-overlay"))
				throw Error("wrong width fixture");
			if (nw.pen) {
				const lr = view.contentDOM.querySelectorAll(".cm-line")[6].getBoundingClientRect(), x = lr.left + 80, y = (lr.top + lr.bottom) / 2;
				document.elementFromPoint(x, y)?.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, pointerType: "pen",
					pointerId: 903, isPrimary: true, clientX: x, clientY: y, buttons: 0, pressure: 0 }));
				await quiet();
				const seen = penSeenThisSession(), hoverSpacer = !!sd.querySelector(".handwriting-surface-extent");
				sd.scrollTop = 48; await quiet(); sd.scrollTop = 0; await quiet();
				const premise = { seen, hoverSpacer, spacer: !!sd.querySelector(".handwriting-surface-extent"), top: sd.scrollTop,
					strokes: inlineInk.strokes(PATH).length, ink: inlineInk.hasInk(PATH), id: inlineInk.pageIdOf(PATH) };
				if (!seen || !premise.spacer || premise.top !== 0 || premise.strokes || premise.ink || premise.id !== null)
					throw Error("pen premise " + JSON.stringify(premise));
			}
			if (nw.probe) {
				const { from, to, placement } = nw.probe;
				const setScale = ([external, font]) => {
					pane.style.transformOrigin = "0 0";
					pane.style.transform = "scale(" + external + ")";
					view.contentDOM.style.setProperty("font-size", (16 * font) + "px", "important");
				};
				setScale(from);
				overlay.handleResize(); // Establish the previous scale at the wide width.
				if (placement === "override") {
					const rule = document.head.appendChild(document.createElement("style"));
					rule.textContent = ".nw-pane .handwriting-ink-overlay { left:0 !important }";
				}
				if (placement === "transition") box.style.transition = "left 1s linear";
				setScale(to);
				pane.style.setProperty("width", "856px", "important");
				const original = overlay.syncBand;
				if (Object.hasOwn(overlay, "syncBand")) throw Error("unexpected sync override");
				let first;
				overlay.syncBand = function () {
					if (first) return original.call(this);
					const before = {
						cached: [this.cssScale, this.fontZoom],
						live: [box.getBoundingClientRect().width / box.offsetWidth,
							parseFloat(getComputedStyle(view.contentDOM).fontSize) / this.refFontPx],
						client: sd.clientWidth, incoming: sd.scrollWidth, old: [this.band.left, this.band.width],
						left: sd.scrollLeft, duration: getComputedStyle(box).transitionDuration,
					};
					const result = original.call(this);
					first = { ...before, band: [this.band.left, this.band.width], effectiveLeft: getComputedStyle(box).left };
					return result;
				};
				try {
					overlay.handleResize();
					if (!first || overlay.canvasModeOn() || scrollExpansionEnabled || overlay.pinchScaleNow !== 1 ||
						overlay.frame.locked || overlay.pinchPreview || inlineInk.strokes(PATH).length)
						throw Error("missing first sync or invalid premise");
					return { first, adopted: [overlay.cssScale, overlay.fontZoom] };
				} finally {
					delete overlay.syncBand;
				}
			}
			if (nw.room) for (const scroller of [sd, native]) {
				if (getComputedStyle(scroller).position === "static") scroller.style.position = "relative";
				const wide = scroller.appendChild(document.createElement("div"));
				wide.style.cssText = "position:absolute;left:0;top:0;height:1px;width:" + nw.room + "px";
			}
			return nw.isolate.map(width => {
				for (const p of [pane, nwControl.pane]) p.style.setProperty("width", width + "px", "important");
				if (nw.offset && sd.clientWidth < nw.room) {
					sd.scrollLeft = nw.offset;
					if (sd.scrollLeft !== nw.offset) throw Error("scroll control did not move");
				}
				const incoming = sd.scrollWidth, oldRight = box.getBoundingClientRect().right - sd.getBoundingClientRect().left;
				return [1, 2].map(pass => {
					const sp = sd.querySelector(".handwriting-surface-extent"), spacerRight = sp ? sp.offsetLeft + sp.offsetWidth : null;
					overlay.handleResize();
					const rect = box.getBoundingClientRect(), client = sd.clientWidth;
					if (scrollExpansionEnabled || overlay.canvasModeOn() || overlay.pinchScaleNow !== 1 ||
						overlay.deferPinchRaster() || overlay.frame.locked || overlay.pinchPreview || overlay.viewportLayout || overlay.bandFreeScrollWidth != null ||
						(nw.kind ? !kept() : inlineInk.strokes(PATH).length || !!sd.querySelector(".handwriting-surface-extent") !== !!nw.pen) ||
						client <= 0 || sd.clientHeight !== 800 || client !== native.clientWidth ||
						Math.abs(pane.getBoundingClientRect().width - width) > 0.02 ||
						Math.abs(nwControl.pane.getBoundingClientRect().width - width) > 0.02 ||
						!overlay.band || rect.width <= 0 || rect.width !== overlay.band.width)
						throw Error("invalid empty band premise");
					const column = view.contentDOM.querySelector(".cm-line").getBoundingClientRect().left - sd.getBoundingClientRect().left + sd.scrollLeft;
					return { width, pass, incoming, oldRight, spacerRight, column, client, scroll: sd.scrollWidth, left: sd.scrollLeft,
						nativeRange: native.scrollWidth - native.clientWidth, band: { ...overlay.band },
						right: rect.right - sd.getBoundingClientRect().left - sd.clientLeft };
				});
			});
		}
		if (nw) {
			observeNW({ pane, view }, nwControl, startNW, nw);
			return;
		}
		if (fluid) {
			const sd = view.scrollDOM, samples = [];
			const channel = new MessageChannel();
			let queued = false;
			function schedule() {
				if (queued) samples.push({ error: "missed frame" });
				queued = true;
				channel.port2.postMessage([innerWidth, performance.now()]);
				requestAnimationFrame(schedule);
			}
			channel.port1.onmessage = ({ data: [width, time] }) => {
				queued = false;
				if (innerWidth !== width) return samples.push({ error: "resize overtook read" });
				samples.push({ width, time, client: sd.clientWidth, excess: sd.scrollWidth - sd.clientWidth,
					right: pane.querySelector(".handwriting-ink-overlay")?.getBoundingClientRect().right });
			};
			window.widthSamples = samples;
			requestAnimationFrame(schedule);
		}
		await settle(12);
		const overlay = overlayForPath(PATH);
		if (!overlay) throw new Error("no overlay for " + PATH);
		rig = { pane, view, overlay };
		if (!fluid) observe(overlay);
		const line = view.contentDOM.querySelectorAll(".cm-line")[6], lr = line.getBoundingClientRect(), x = lr.left + 80, y = (lr.top + lr.bottom) / 2;
		const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: 901, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
		pen("pointerdown", x, y, 1); for (let i = 1; i <= 6; i++) pen("pointermove", x + 30 * i, y, 1); pen("pointerup", x + 180, y, 0);
		await quiet();
		return read("mounted");
	},
	async place(where) {

		const sd = rig.view.scrollDOM, range = () => sd.scrollHeight - sd.clientHeight;
		if (where === "text-end") rig.view.dispatch({ effects: EditorView.scrollIntoView(rig.view.state.doc.length, { y: "end" }) });
		else sd.scrollTop = where === "top" ? 0 : where === "middle" ? Math.round(range() / 2) : range();
		await quiet();
		if (where === "end" && sd.scrollTop < range() - 1) { sd.scrollTop = range(); await quiet(); }
		return read("placed-" + where);
	},
	async pinchTo(to, dropping = false) {

		const { pane, overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const p = pane.getBoundingClientRect(), cx = p.left + p.width / 2, cy = p.top + p.height / 2;
		const setTouch = s => { router.touchPos.set(861, { x: cx - s / 2, y: cy }); router.touchPos.set(862, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const s0 = dropping ? 300 * from : 300, s1 = dropping ? 300 : 300 * to / from, steps = 20;
		setTouch(s0); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) {
			setTouch(s0 + (s1 - s0) * i / steps);
			router.updatePinch(ev("pointermove"));
			if (dropping) rig.capture("pinch-move");
			if (dropping && i === steps) await lastShown();
			else await frame();
		}
		if (dropping) switchAt = performance.now();
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
		if (dropping) { rig.capture("synchronous"); return read("synchronous"); }
		for (let j = 0; j < 60 && overlay.pinchPreview; j++) await frame();
		await quiet();
		return read("zoomed");
	},
	async strokes(list, hex) {
		setInkColorHex("pen", hex);
		const p = rig.pane.getBoundingClientRect();
		for (const [fx0, fy0, fx1, fy1] of list) {
			const x0 = p.left + p.width * fx0, y0 = p.top + p.height * fy0, x1 = p.left + p.width * fx1, y1 = p.top + p.height * fy1, id = 950 + (penIds++);
			const pen = (type, px, py, buttons) => document.elementFromPoint(px, py)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "pen", pointerId: id, isPrimary: true, clientX: px, clientY: py, buttons, pressure: buttons ? 0.5 : 0 }));
			pen("pointerdown", x0, y0, 1);
			for (let i = 1; i <= 8; i++) { pen("pointermove", x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8, 1); await frame(); }
			pen("pointerup", x1, y1, 0);
			await settle(4);
		}
		setInkColorHex("pen", "#ff00ff");
		await quiet();
		return read("stroked-" + hex);
	},
	async pinchOut(to) {
		const { pane, overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const p = pane.getBoundingClientRect(), cx = p.left + p.width / 2, cy = p.top + p.height / 2;
		const setTouch = s => { router.touchPos.set(861, { x: cx - s / 2, y: cy }); router.touchPos.set(862, { x: cx + s / 2, y: cy }); };
		const ev = type => new PointerEvent(type, { pointerId: 862, pointerType: "touch" });
		const s0 = 300, s1 = 300 * to / from, steps = 40;
		setTouch(s0); router.beginPinch(ev("pointerdown"));
		rig.lift = true;

		for (let i = 1; i <= steps; i++) {
			setTouch(s0 + (s1 - s0) * i / steps);
			router.updatePinch(ev("pointermove"));
			if (i === steps - 1) await lastShown();
			else await frame();
		}
		switchAt = performance.now();
		router.endPinch(ev("pointerup"), { x: cx, y: cy });
		router.touchPos.clear();
		const result = await rig.shownFrames.complete;
		return result;
	},
	async drop(route) {
		const { overlay, capture } = rig;
		tracing = true;
		const before = read("before");
		capture("before");
		let at;
		if (route === "pinch") {
			at = await this.pinchTo(1, true);
		} else {
			await lastShown();
			switchAt = performance.now();
			if (route === "bar") {
				const button = document.querySelector('.handwriting-note-viewport-controls button[aria-label="Reset note zoom to 100%"]');
				if (!button || button.disabled || !button.getClientRects().length) throw new Error("No live 100% button");
				button.click();
			} else {
				overrides.set(PATH, false);
				for (const listener of listeners) listener(PATH);
			}
		}
		const sample = phase => { capture(phase); return read(phase); };
		at ??= sample("synchronous");
		await frame();
		const first = sample("first-frame");
		for (let i = 0; i < 120 && (!rig.layout && performance.now() - switchAt < 900); i++) {
			await frame();
			capture("settling");
		}

		const timed = async ms => {
			while (performance.now() - switchAt < ms) await frame();
			return sample("+" + ms);
		};
		const one = await timed(1000), three = await timed(3000);
		const shown = await rig.shownFrames.complete;
		tracing = false;
		return { before, at, first, settled: rig.layout ?? null, one, three, trace, shown };
	},
	async frames(n) { await settle(n); },
	async quiet() { await quiet(); return read("pan"); },

	geometry() { const p = rig.pane.getBoundingClientRect(); return { left: p.left, top: p.top, width: p.width, height: p.height }; },
};
`;

let script: string;
let browser: Browser;

beforeAll(async () => {
	const b = await build({ stdin: { contents: PAGE, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: "narrowWindowBandPage.ts" },
		bundle: true, write: false, format: "iife", platform: "browser", alias: { obsidian: fileURLToPath(new URL("./iphoneObsidianStub.ts", import.meta.url)) } });
	script = b.outputFiles[0]!.text;
	browser = await chromium.launch({ headless: true });
}, 180_000);
afterAll(async () => { await browser?.close(); });


const call = (page: Page, fn: string, ...args: unknown[]): Promise<any> => page.evaluate(([f, a]) => (window as any).col[f as string](...(a as unknown[])), [fn, args] as const);
const nwWidths: Record<number, number> = { 900: 856, 906: 862.7, 1280: 1236, 2560: 2516 };

const unitScale = [1, 1], largeFont = [1, 1.25], externalZoom = [1.25, 1];
const firstSyncChecks: { name: string; from: number[]; to: number[]; release?: boolean; placement?: string }[] = [
	{ name: "stable unit", from: unitScale, to: unitScale, release: true },
	{ name: "font change", from: unitScale, to: largeFont },
	{ name: "font reverse", from: largeFont, to: unitScale },
	{ name: "font held", from: largeFont, to: largeFont },
	{ name: "external change", from: unitScale, to: externalZoom },
	{ name: "external reverse", from: externalZoom, to: unitScale },
	{ name: "external held", from: externalZoom, to: externalZoom },
	{ name: "zero font", from: unitScale, to: [1, 0] },
	{ name: "left override", from: unitScale, to: unitScale, placement: "override" },
	{ name: "left transition", from: unitScale, to: unitScale, placement: "transition" },
];
const widthIsolation = [
	...[[900], [906], [1280], [1280, 900, 906, 900, 1280], [1280, 906, 1280]]
		.map(windows => ({ windows, room: 0, offset: 0 })),
	{ windows: [1280, 900, 1280], room: 950, offset: 0 },
	{ windows: [1280, 906, 1280], room: 1221, offset: 0 },
	{ windows: [1280, 900, 1280], room: 1221, offset: 37 },
	{ windows: [1280, 900], room: 0, offset: 0, pen: true },
	{ windows: [1280, 900, 906, 900, 1280], room: 0, offset: 0, pen: true },
];
type Cell = { windows: number[]; room: number; offset: number; pen?: boolean; probe?: (typeof firstSyncChecks)[number] };
const cells: Cell[] = [...widthIsolation, ...firstSyncChecks.map(probe => ({ windows: [1280, 900], room: 0, offset: 0, probe }))];
for (const cell of cells) {
	const { windows, room, offset, pen, probe } = cell;
	const suffix = probe ? " first sync " + probe.name : room ? " room " + room + " offset " + offset : pen ? " pen seen" : "";
	it("empty band width isolation " + windows.join(" → ") + suffix, async () => {
		const context = await browser.newContext({ viewport: { width: windows[0]!, height: 960 }, deviceScaleFactor: 2 });
		try {
			const page = await context.newPage(), errors: string[] = [];
			page.on("pageerror", e => errors.push(String(e)));
			await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
			const isolate = windows.map(w => nwWidths[w]!);
			await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + OBSIDIAN_GUTTER_CSS + HOST_CSS +
				".nw-pane { width:" + isolate[0] + "px !important }" });
			await page.addScriptTag({ content: script });
			const before = await call(page, "nwStorage", true);
			await call(page, "mount", true, false, true, false, "control");
			const stages = await call(page, "mount", true, false, true, false, { isolate, room, offset, pen, probe });
			console.log("[empty band]", JSON.stringify(stages));
			expect(await call(page, "nwStorage", false)).toEqual({ writes: 0, bytes: before.bytes });
			expect(errors).toEqual([]);
			if (probe) {
				const { first, adopted } = stages;
				expect(first.old).toEqual([0, 1221]);
				expect([first.client, first.incoming, first.left]).toEqual([841, 1221, 0]);
				expect(first.cached).toEqual(probe.from);
				expect(first.live).toEqual(probe.to);
				expect(adopted).toEqual(probe.name === "zero font" ? unitScale : probe.to);
				if (probe.placement === "override") expect(first.effectiveLeft).toBe("0px");
				if (probe.placement === "transition") expect(first.duration).toBe("1s");
				expect(first.band).toEqual(probe.release ? [0, 841] : [-200, 1241]);
				return;
			}
			expect(stages).toHaveLength(isolate.length);
			for (const stage of stages) {
				expect(stage).toHaveLength(2);
				for (const r of stage) {
					const label = r.width + " pass " + r.pass;
					expect(r.client).toBe(Math.round(r.width) - 15);
					if (room) {
						const extent = Math.max(room, r.client), x = extent > r.client ? offset : 0;
						expect(r.nativeRange).toBe(extent - r.client);
						expect.soft(r.left, label + " scroll retained").toBe(x);
						expect.soft(r.scroll, label + " real extent").toBe(extent);
						expect.soft(r.right + r.left, label + " band right").toBe(Math.min(extent, x + r.client + 200));
						expect.soft(r.band.width, label + " band width").toBe(r.client + (extent > r.client ? 400 : 0));
						continue;
					}
					expect(Math.abs(r.nativeRange)).toBeLessThanOrEqual(1);
					expect.soft(Math.abs(r.left), label + " offset").toBeLessThanOrEqual(1);
					expect.soft(Math.abs(r.scroll - r.client), label + " range").toBeLessThanOrEqual(1);
					expect.soft(r.right - r.client, label + " overhang").toBeLessThanOrEqual(1);
				}
			}
		} finally { await context.close(); }
	});
}

type KeptRow = [number, number, number, number, number, [number, number], number];
const keptRows: KeptRow[] = [
	[1236, 1, 1221, 1221, 0, [0, 1221], 1221], [1236, 2, 1221, 1221, 0, [0, 1221], 1221],
	[856, 1, 841, 1041, 0, [-200, 1241], 1041], [856, 2, 841, 1041, 0, [-200, 1241], 1041],
];
const keptBand: { kind: "ink" | "page" | "ink-no-id"; label: string; want: KeptRow[] }[] = [
	{ kind: "ink", label: "a note with ink", want: keptRows },
	{ kind: "page", label: "an empty page with a page id", want: keptRows },
	{ kind: "ink-no-id", label: "a note with a first stroke and no page id yet", want: keptRows },
];
for (const { kind, label, want } of keptBand) {
	it("control, passes before the fix: band kept for " + label + " 1280 → 900", async () => {
		const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, deviceScaleFactor: 2 });
		try {
			const page = await context.newPage(), errors: string[] = [];
			page.on("pageerror", e => errors.push(String(e)));
			await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
			const isolate = [nwWidths[1280]!, nwWidths[900]!];
			await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + OBSIDIAN_GUTTER_CSS + HOST_CSS +
				".nw-pane { width:" + isolate[0] + "px !important }" });
			await page.addScriptTag({ content: script });
			await call(page, "seed", kind);
			const before = await call(page, "nwStorage", true);
			await call(page, "mount", true, false, true, false, "control");
			const stages = await call(page, "mount", true, false, true, false, { isolate, room: 0, offset: 0, kind });
			const rows = (stages as any[][]).flat().map((r): KeptRow =>
				[r.width, r.pass, r.client, r.scroll, r.left, [r.band.left, r.band.width], r.right]);
			console.log("[kept band] " + kind, JSON.stringify(rows));
			expect(await call(page, "nwStorage", false)).toEqual({ writes: 0, bytes: before.bytes });
			expect(errors).toEqual([]);
			expect(rows).toEqual(want);
		} finally { await context.close(); }
	});
}

type StaleRow = [number, number, number | null, number, number, number, [number, number], number];
const staleRows = (wide: number, narrow: number): StaleRow[] => [
	[2516, 1, wide, 2501, 2501, 0, [0, 2501], 2501], [2516, 2, wide, 2501, 2501, 0, [0, 2501], 2501],
	[856, 1, wide, 841, 1041, 0, [-200, 1241], 1041], [856, 2, narrow, 841, 1041, 0, [-200, 1241], 1041],
];
const staleSettled = (narrow: number): unknown[] => [narrow, 841, 1041, 0, [-200, 1241]];
it("limit, as before the fix: band kept while a spacer from a 2560 pane stands past the 900 pane", async () => {
	const context = await browser.newContext({ viewport: { width: 2560, height: 960 }, deviceScaleFactor: 2 });
	try {
		const page = await context.newPage(), errors: string[] = [];
		page.on("pageerror", e => errors.push(String(e)));
		await page.setContent('<!doctype html><body class="theme-light" style="margin:0"></body>');
		const isolate = [nwWidths[2560]!, nwWidths[900]!];
		await page.addStyleTag({ content: css + REAL_OBSIDIAN_CSS + OBSIDIAN_GUTTER_CSS + HOST_CSS +
			".nw-pane { width:" + isolate[0] + "px !important }" });
		await page.addScriptTag({ content: script });
		const before = await call(page, "nwStorage", true);
		await call(page, "mount", true, false, true, false, "control");
		const stages = await call(page, "mount", true, false, true, false, { isolate, room: 0, offset: 0, pen: true });
		const rows = (stages as any[][]).flat().map((r): StaleRow =>
			[r.width, r.pass, r.spacerRight, r.client, r.scroll, r.left, [r.band.left, r.band.width], r.right]);
		const [wide, narrow] = (stages as any[][]).map(passes => Math.round(passes[0]!.column) + 1) as [number, number];
		const settled = await call(page, "nwSettled");
		console.log("[stale spacer]", JSON.stringify(rows), "settled", JSON.stringify(settled), "column", JSON.stringify((stages as any[][]).map(passes => passes[0]!.column)));
		expect(await call(page, "nwStorage", false)).toEqual({ writes: 0, bytes: before.bytes });
		expect(errors).toEqual([]);
		expect(wide, "premise: the wide pane's place is past the narrow pane").toBeGreaterThan(841);
		expect(narrow, "premise: the narrow pane's place is inside it").toBeLessThan(841);
		expect(rows).toEqual(staleRows(wide, narrow));
		expect(settled).toEqual(staleSettled(narrow));
	} finally { await context.close(); }
});
