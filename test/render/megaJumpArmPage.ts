/**
 * Page half of MegaJumpArm.arm.test.ts. Mounts one note under the real overlay with the settings, text and ink of the
 * note Alan was writing in on 2026-12-10 (the test passes them in), and reads after each step where the page sits, the
 * editor's undo and redo depth and the store's stroke count. Reads only; nothing here changes what the overlay does.
 */
import { Compartment, EditorSelection, StateEffect } from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap, invertedEffects, isolateHistory, redoDepth, undoDepth } from "@codemirror/commands";
import { Platform } from "obsidian";
import {
	inkExternallyReloaded, inkOverlayExtension, inlineInk, overlayForPath, setEraserRadiusPx, setEraserWholeStrokes,
	setInkSizeMult, setInlineTool, setPenReticle, setScrollExpansionEnabled, setShapeSnap, setToolbarCorner,
} from "../../src/inline/InkOverlay";
import { setAutoAttach } from "../../src/inline/AutoAttach";
import { setPressureSensitivity } from "../../src/ink/PenStyle";
import { setInkShaping } from "../../src/ink/InkShape";
import { setInkColorHex } from "../../src/ink/InkColor";
import { setMouseInk } from "../../src/inline/MouseInk";
import { setPrediction } from "../../src/inline/StrokePrediction";
import { setPenToolsMode } from "../../src/inline/PenToolsMode";
import { setNoteZoomControlsMode, setZoomBarCanvasEnabled } from "../../src/inline/NoteZoomControlsMode";
import { setPenInk } from "../../src/inline/PenInk";
import { setDiagnosticsEnabled } from "../../src/diag/DiagSwitch";
import { invertInkOp, type InkOp } from "../../src/inline/InkHistory";
import { installObsidianDom } from "./obsidianDom";
import { editorInfoField } from "./iphoneObsidianStub";
import { parsePage, serializePage } from "../../src/model/PageData";
import { onInkChanged } from "../../src/inline/InkEvents";
import { setCanvasNoteOverrideForTest, type CanvasNoteOverride } from "../../src/inline/CanvasNoteOverride";
import { captureInlinePenTrace, clearInlinePenTrace, formatInlinePenTrace } from "../../src/inline/InlinePenRouterTrace";

installObsidianDom();
// Helios runs the Windows desktop app.
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });

const ids = new Map<string, string>(), sidecars = new Map<string, string>();
const save = (id: string, page: any) => { sidecars.set(id, serializePage(page)); };
let incoming: any = null;
(inlineInk as any).attachHost({
	readPageId: (p: string) => ids.get(p) ?? null,
	claimId: async (p: string, id: string) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async (id: string) => (sidecars.has(id) ? parsePage(sidecars.get(id)!, id) : null),
	scheduleSidecar: save, scheduleSidecarNow: async (id: string, p: any) => save(id, p), notify: () => {},
	// The sync poll's preserving adoption, as main.ts's live-reload poll drives it.
	prepareExternalAdoption: async () => ({ kind: "prepared", prepared: { pageId: incoming.pageId, data: incoming.data, reused: false, mtime: Date.now(), stamp: "arm" } }),
	acceptExternalAdoption() {},
});

const warns: string[] = [];
const realWarn = console.warn.bind(console);
console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(" ").slice(0, 160)); realWarn(...a); };

const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
/** After the frame has rendered: its layout, its observer deliveries and its paint have run. */
const rendered = () => new Promise<void>(r => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await frame(); };
const r2 = (v: number) => Math.round(v * 100) / 100;
let rig: any = null;

function installSizer(view: EditorView) {
	const sizer = document.createElement("div"); sizer.className = "cm-sizer";
	const container = document.createElement("div"); container.className = "cm-contentContainer";
	view.contentDOM.parentElement!.insertBefore(sizer, view.contentDOM); sizer.appendChild(container); container.appendChild(view.contentDOM);
	void view.scrollDOM.clientWidth;
	return sizer;
}

function docHash(s: string): number {
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
	return h >>> 0;
}

/** A strip button by its label, with whether it is shown and lit. */
function toolButton(label: string): { el: HTMLElement; shown: boolean; lit: boolean; rect: { x: number; y: number } } | null {
	const el = [...rig.pane.querySelectorAll(".handwriting-mobile-tool")].find((b: any) => (b.dataset.tipLabel ?? b.getAttribute("aria-label") ?? "").startsWith(label)) as HTMLElement | undefined;
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return { el, shown: r.width > 0 && r.height > 0, lit: !el.classList.contains("is-disabled") && el.getAttribute("aria-disabled") !== "true", rect: { x: r.left + r.width / 2, y: r.top + r.height / 2 } };
}

/** Where the note's first text line sits on the glass, when CodeMirror has it drawn. */
function firstTextLine(): { left: number; top: number } | null {
	const { view } = rig;
	const line = view.state.doc.line(rig.firstTextLine);
	const c = view.coordsAtPos(line.from, 1);
	return c ? { left: r2(c.left), top: r2(c.top) } : null;
}

function read(step: string, kind: string) {
	const { view, overlay, path } = rig;
	const s = view.scrollDOM, cr = view.contentDOM.getBoundingClientRect();
	const pan = overlay.viewportPan ?? { x: 0, y: 0 };
	// The live ink camera (world px at the glass's top left). lastPaintCam is only the camera the last full repaint used,
	// and moves when a repaint catches up, with nothing on the glass moving: kept beside it, not judged.
	const cam = overlay.camera?.snapshot ?? null, painted = overlay.lastPaintCam;
	const line = firstTextLine();
	const u = toolButton("Undo"), rd = toolButton("Redo");
	const hold = overlay.panAnchorHold;
	const doc = view.state.doc.toString();
	return {
		step, kind, k: r2(overlay.pinchScaleNow ?? 1),
		scrollLeft: r2(s.scrollLeft), scrollTop: r2(s.scrollTop), panX: r2(pan.x), panY: r2(pan.y),
		contentLeft: r2(cr.left), contentTop: r2(cr.top), lineLeft: line ? line.left : null, lineTop: line ? line.top : null,
		camX: cam ? r2(cam.x) : null, camY: cam ? r2(cam.y) : null, camZ: cam ? r2(cam.zoom) : null,
		paintX: painted ? r2(painted.x) : null, paintY: painted ? r2(painted.y) : null,
		undo: undoDepth(view.state), redo: redoDepth(view.state), strokes: inlineInk.strokes(path).length,
		docLen: doc.length, docHash: docHash(doc), head: view.state.selection.main.head,
		undoBtn: u ? (u.shown ? (u.lit ? "lit" : "grey") : "folded") : "none", redoBtn: rd ? (rd.shown ? (rd.lit ? "lit" : "grey") : "folded") : "none",
		warns: warns.length, hold: hold ? `${hold.outcome}/${hold.attempts}` : null,
		focus: document.activeElement === view.contentDOM, canvasMode: !!overlay.canvasMode,
		// The body's classes, and whether the note's box still owes the refresh a class change asks for, and why it may wait.
		bodyCls: document.body.className, styleDirty: !!overlay.viewportStyleDirty, defer: !!overlay.deferPinchRaster?.(), frameLocked: !!overlay.frame?.locked,
	};
}

/** The status bar class (src/PluginApply.ts applyStatusBarVisibility). */
const ACTIVE_PAGE = "handwriting-active-page";
/** The two fingers of an open pinch, held across calls so a key can be pressed between frames. */
let gesture: { cx: number; cy: number; from: number; spread: number } | null = null;
function touchPair(sp: number) {
	const router = rig.overlay.router, g = gesture!;
	router.touchPos.set(911, { x: g.cx - sp / 2, y: g.cy }); router.touchPos.set(912, { x: g.cx + sp / 2, y: g.cy });
}
const touchEvent = (type: string) => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });

(window as any).mj = {
	async mount(opts: { noteText: string; sidecar: string; pageId: string; paneW: number; paneH: number; readable: boolean; caretLine: number | null; firstTextLine: number; settings: any;
		inkless?: boolean; statusBar?: boolean; canvasOff?: boolean; recording?: boolean }) {
		const st = opts.settings;
		// recording: the plugin's diagnostics recording on, as when he records a bug report.
		setDiagnosticsEnabled(!!opts.recording);
		// applyRuntimeSettings (src/settings/PluginSettings.ts), the keys this note's data.json holds, in its order.
		setPenToolsMode(st.penTools); setNoteZoomControlsMode(st.noteZoomControls); setToolbarCorner(st.toolbarCorner);
		setScrollExpansionEnabled(st.extendCanvasWhileScrolling); setZoomBarCanvasEnabled(st.extendCanvasWhileScrolling);
		setInkSizeMult("pen", st.inkSizes.pen); setInkSizeMult("highlighter", st.inkSizes.highlighter);
		setPressureSensitivity(st.pressureSensitivity);
		setPrediction(st.strokePrediction); setInkShaping(st.inkSmoothing); setPenReticle(st.penReticle);
		setInkColorHex("pen", st.inkColors.pen); setInkColorHex("highlighter", st.inkColors.highlighter);
		setEraserRadiusPx(st.eraserRadiusPx); setEraserWholeStrokes(st.eraserMode === "stroke");
		setShapeSnap(st.shapeSnap); setAutoAttach(st.autoAttach); setMouseInk(st.mouseInk);
		// paperStyle none: no paper class; pageGuides on: no guides-off class (applyPaperTo).
		setPenInk(true); setInlineTool("pen");
		const path = "alan-words-2.md";
		// His global canvas setting is off (extendCanvasWhileScrolling false), and with the canvas off a pinch is not a zoom
		// (InkOverlayPinch.ts) and the zoom bar has no Zoom in. His saved console holds a pinch settle's warning, so this
		// note had its own canvas choice on: set here through the override module's test seam, the global left as his.
		// canvasOff: the note as saved (no canvas key in its frontmatter), so his global setting decides: canvas off.
		const ownChoice = new Map<string, boolean>(opts.canvasOff ? [] : [[path, true]]);
		setCanvasNoteOverrideForTest({ canvasForNote: (p: string | null, d: boolean) => (p !== null && ownChoice.has(p) ? ownChoice.get(p)! : d), onChanged: () => () => {} } as unknown as CanvasNoteOverride);
		// inkless: the same file with its strokes taken out, so one stroke drawn here is the note's only ink.
		let file = opts.sidecar;
		if (opts.inkless) { const parsed = parsePage(file, opts.pageId).data; parsed.strokes = []; file = serializePage(parsed); }
		sidecars.set(opts.pageId, file); ids.set(path, opts.pageId);
		let applyBar: (() => void) | null = null;
		if (opts.statusBar) {
			// A stand-in for the app's status bar, which floats over the corner and takes no room from the pane.
			const sb = document.body.appendChild(document.createElement("div"));
			sb.className = "status-bar"; sb.textContent = "status bar";
			sb.style.cssText = "position:fixed;right:0;bottom:0;height:24px;padding:0 8px";
			// applyStatusBarVisibility (src/PluginApply.ts), wired as the plugin's load wires it, before any editor: every
			// ink change on the note, and once when the note's ink file has been read.
			applyBar = () => {
				if (!st.hideStatusBarOnInkedNotes) { document.body.classList.remove(ACTIVE_PAGE); return; }
				const presence = inlineInk.inkPresence(path);
				if (presence !== "unknown") document.body.classList.toggle(ACTIVE_PAGE, presence === "ink");
			};
			onInkChanged(p => { if (p === path) applyBar!(); });
		}
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6" + (opts.readable ? " is-readable-line-width" : "");
		pane.style.cssText = "position:relative;margin-left:300px;margin-top:20px;width:" + opts.paneW + "px;height:" + opts.paneH + "px;overflow:hidden";
		const doc = opts.noteText.replace(/\r\n/g, "\n");
		const caret = opts.caretLine === null ? 0 : EditorState.create({ doc }).doc.line(opts.caretLine).to;
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, selection: EditorSelection.cursor(caret), extensions: [
			history(), keymap.of(historyKeymap), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: opts.paneW + "px", height: opts.paneH + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
		const sizer = installSizer(view);
		for (let i = 0; i < 120 && (opts.inkless ? inlineInk.inkPresence(path) === "unknown" : inlineInk.strokes(path).length === 0); i++) await settle(2);
		applyBar?.();
		await settle(12);
		const overlay: any = overlayForPath(path);
		if (!overlay) throw new Error("no overlay");
		rig = { pane, view, overlay, sizer, path, pageId: opts.pageId, firstTextLine: opts.firstTextLine, oldSlot: null };
		overlay.updateExtent(true);
		await settle(12);
		view.focus();
		await settle(4);
		if (opts.recording) clearInlinePenTrace();
		const pr = pane.getBoundingClientRect();
		return { row: read("mount", "mount"), pane: { left: pr.left, top: pr.top, width: pr.width, height: pr.height } };
	},
	read,
	/** Frames after a step: one row a frame, then a row after the glide has ended. */
	async after(step: string, kind: string, frames = 10, ms = 150) {
		const rows = [];
		for (let i = 1; i <= frames; i++) { await rendered(); rows.push(read(`${step}~f${i}`, kind)); }
		await new Promise(r => setTimeout(r, ms));
		for (let i = 0; i < 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; i++) await frame();
		await settle(2);
		rows.push(read(step, kind));
		return rows;
	},
	/** The router's two-finger pinch about a client point, spread 300 -> 300 x to over `steps` frames (RoundTripRoom's driver). */
	async pinch(to: number, steps: number, cx: number, cy: number) {
		const { overlay } = rig, router = overlay.router, from = overlay.pinchScaleNow;
		const spread0 = 300, spread1 = 300 * to / from;
		const touch = (sp: number) => { router.touchPos.set(911, { x: cx - sp / 2, y: cy }); router.touchPos.set(912, { x: cx + sp / 2, y: cy }); };
		const ev = (type: string) => new PointerEvent(type, { pointerId: 912, pointerType: "touch" });
		touch(spread0); router.beginPinch(ev("pointerdown"));
		for (let i = 1; i <= steps; i++) { touch(spread0 + (spread1 - spread0) * i / steps); router.updatePinch(ev("pointermove")); await rendered(); }
		router.endPinch(ev("pointerup"), { x: cx, y: cy }); router.touchPos.clear();
		for (let j = 1; j <= 16; j++) await rendered();
		for (let j = 1; j <= 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; j++) await rendered();
		return read("pinch", "zoom");
	},
	/** The same pinch in three calls, so a key or a class change can land while the preview is live (fingers down). */
	pinchBegin(cx: number, cy: number) {
		gesture = { cx, cy, from: rig.overlay.pinchScaleNow, spread: 300 };
		touchPair(300); rig.overlay.router.beginPinch(touchEvent("pointerdown"));
		return read("pinch-begin", "pinch");
	},
	async pinchTo(to: number, steps: number) {
		const g = gesture!, s0 = g.spread, s1 = 300 * to / g.from;
		for (let i = 1; i <= steps; i++) { g.spread = s0 + (s1 - s0) * i / steps; touchPair(g.spread); rig.overlay.router.updatePinch(touchEvent("pointermove")); await rendered(); }
		return read("pinch-to", "pinch");
	},
	pinchEnd() {
		const g = gesture!;
		rig.overlay.router.endPinch(touchEvent("pointerup"), { x: g.cx, y: g.cy }); rig.overlay.router.touchPos.clear(); gesture = null;
		return read("pinch-end", "pinch");
	},
	/** A class that is not the plugin's, put on the body or taken off, as a theme, a snippet or another plugin would. */
	bodyClass(on: boolean, cls: string) { document.body.classList.toggle(cls, on); return read(`body-class-${on ? "on" : "off"}`, "class"); },
	/** One rendered frame, then a read. */
	async probe(tag: string) { await rendered(); return read(tag, "probe"); },
	/** The committed ink canvas's box on the glass (css px), its backing size and transform, and its layer's box. */
	canvasBox() {
		const c = rig.overlay.committedCanvas as HTMLCanvasElement | undefined;
		if (!c) return null;
		const r = c.getBoundingClientRect(), l = c.parentElement!.getBoundingClientRect();
		return { left: r2(r.left), top: r2(r.top), width: r2(r.width), height: r2(r.height), backingW: c.width, backingH: c.height,
			transform: getComputedStyle(c).transform, layerLeft: r2(l.left), layerTop: r2(l.top) };
	},
	/** Centre of a zoom bar button by its label, and whether it can be pressed. */
	zoomButton(label: string) {
		const b = rig.pane.querySelector(`.handwriting-note-viewport-controls button[aria-label="${label}"]`) as HTMLButtonElement | null;
		if (!b) return null;
		const r = b.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: b.disabled, shown: r.width > 0 && r.height > 0 };
	},
	/** Centre of a strip button by its label; opens the strip's second row first if the button sits there. */
	async stripButton(label: string) {
		let b = toolButton(label), opened = false;
		if (b && !b.shown) {
			const more = rig.pane.querySelector(".handwriting-tools-more") as HTMLElement | null;
			if (more) { more.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "mouse" })); await settle(2); b = toolButton(label); opened = true; }
		}
		return b ? { x: b.rect.x, y: b.rect.y, shown: b.shown, lit: b.lit, opened } : null;
	},
	/** Whether the topmost element at a client point is the strip button with that label, or inside it, and what it is. */
	hitAt(label: string, x: number, y: number) {
		const b = toolButton(label), at = document.elementFromPoint(x, y) as HTMLElement | null;
		return { onButton: !!(b && at && b.el.contains(at)), at: at ? `${at.tagName.toLowerCase()}.${[...at.classList].join(".")}`.slice(0, 80) : "none" };
	},
	/** With recording on: the pen guard's suppressed-event rows (page clock) and the trace's summary line. */
	suppressedTrace() {
		const rows = captureInlinePenTrace({}).events.filter(e => e.type === "suppressed").map(e => ({ t: r2(e.t), note: e.note }));
		const summary = formatInlinePenTrace().split("\n").find(l => l.startsWith("SUMMARY")) ?? "no summary";
		return { rows, summary };
	},
	/** Focus the editor without moving its caret, as a key press needs. */
	focus() { rig.view.focus(); return document.activeElement === rig.view.contentDOM; },
	/** Every stroke's id, newest last, so a cell can name what it drew. */
	strokeCount() { return inlineInk.strokes(rig.path).length; },
	/**
	 * Steps an earlier load of the plugin wrote. Reloading main.js defines a new ink effect type; the editor's history keeps
	 * the entries the old one wrote, with their inverses computed by the old load's facet at the time. Modelled as a
	 * separately defined effect of the same shape, inverted by a facet in its own compartment that is then removed, so the
	 * history holds `n` entries whose undo the current load cannot apply. Each names one stroke the note's file already has,
	 * as ink drawn in the old session and saved would.
	 */
	olderLoadSteps(n: number) {
		const { view, path } = rig;
		const old = StateEffect.define<InkOp>();
		const slot = new Compartment();
		view.dispatch({ effects: StateEffect.appendConfig.of(slot.of(invertedEffects.of(tr => tr.effects.filter(e => e.is(old)).map(e => old.of(invertInkOp((e as StateEffect<InkOp>).value)))))) });
		const strokes = inlineInk.strokes(path);
		for (let i = 0; i < n; i++) {
			const s = strokes[strokes.length - 1 - i];
			view.dispatch({ effects: old.of({ type: "add", path, historyIdentity: Symbol("older load"), strokes: [s] } as InkOp), annotations: [isolateHistory.of("full")] });
		}
		view.dispatch({ effects: slot.reconfigure([]) });
		return read("older-load", "setup");
	},
	/** The note's ink file read again from disk with what it now holds, through the sync poll's preserving adoption. */
	async diskReload() {
		const { path, pageId } = rig;
		const file = sidecars.get(pageId);
		if (!file) throw new Error("no saved file");
		incoming = { pageId, data: parsePage(file, pageId).data };
		const adoption = await (inlineInk as any).adoptExternal(path, () => true);
		if (adoption?.outcome === "adopted") inkExternallyReloaded(path, adoption.changed);
		await settle(8);
		return { outcome: adoption?.outcome ?? null, changed: adoption?.changed ?? null, row: read("disk-reload", "setup") };
	},
	warnings() { return [...warns]; },
};
