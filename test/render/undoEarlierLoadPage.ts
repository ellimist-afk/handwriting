import { Compartment, EditorSelection, StateEffect } from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap, invertedEffects, isolateHistory, redoDepth, undoDepth } from "@codemirror/commands";
import { Platform } from "obsidian";
import {
	inkOverlayExtension, inlineInk, overlayForPath, setEraserRadiusPx, setEraserWholeStrokes,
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
import { setCanvasNoteOverrideForTest, type CanvasNoteOverride } from "../../src/inline/CanvasNoteOverride";

installObsidianDom();
Object.assign(Platform, { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false, isDesktopApp: true, isMobileApp: false, isPhone: false, isTablet: false, isWin: true });

const ids = new Map<string, string>(), sidecars = new Map<string, string>();
const save = (id: string, page: any) => { sidecars.set(id, serializePage(page)); };
(inlineInk as any).attachHost({
	readPageId: (p: string) => ids.get(p) ?? null,
	claimId: async (p: string, id: string) => { ids.set(p, id); return { pageId: id }; },
	loadSidecar: async (id: string) => (sidecars.has(id) ? parsePage(sidecars.get(id)!, id) : null),
	scheduleSidecar: save, scheduleSidecarNow: async (id: string, p: any) => save(id, p), notify: () => {},
});

const warns: string[] = [];
const realWarn = console.warn.bind(console);
console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(" ").slice(0, 160)); realWarn(...a); };

const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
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

function fnv(s: string, h = 2166136261): number {
	for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
	return h >>> 0;
}

function inkHash(path: string): number {
	let h = 2166136261;
	for (const s of inlineInk.strokes(path)) {
		h = fnv(s.id, h);
		for (const p of s.points) h = fnv(`${p.x},${p.y};`, h);
		h = fnv("|", h);
	}
	return h;
}

function toolButton(label: string): { el: HTMLElement; shown: boolean; lit: boolean; rect: { x: number; y: number } } | null {
	const el = [...rig.pane.querySelectorAll(".handwriting-mobile-tool")].find((b: any) => (b.dataset.tipLabel ?? b.getAttribute("aria-label") ?? "").startsWith(label)) as HTMLElement | undefined;
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return { el, shown: r.width > 0 && r.height > 0, lit: !el.classList.contains("is-disabled") && el.getAttribute("aria-disabled") !== "true", rect: { x: r.left + r.width / 2, y: r.top + r.height / 2 } };
}

const buttonState = (b: ReturnType<typeof toolButton>) => (b ? (b.shown ? (b.lit ? "lit" : "grey") : "folded") : "none");

function read(step: string, kind: string) {
	const { view, overlay, path } = rig;
	const doc = view.state.doc.toString();
	const u = toolButton("Undo"), rd = toolButton("Redo");
	return {
		step, kind, k: r2(overlay.pinchScaleNow ?? 1),
		undo: undoDepth(view.state), redo: redoDepth(view.state), undoBtn: buttonState(u), redoBtn: buttonState(rd),
		strokes: inlineInk.strokes(path).length, ink: inkHash(path), docLen: doc.length, docHash: fnv(doc),
		warns: warns.length,
	};
}

(window as any).ul = {
	async mount(opts: { noteText: string; sidecar: string; pageId: string; paneW: number; paneH: number; settings: any }) {
		const st = opts.settings;
		setDiagnosticsEnabled(false);
		setPenToolsMode(st.penTools); setNoteZoomControlsMode(st.noteZoomControls); setToolbarCorner(st.toolbarCorner);
		setScrollExpansionEnabled(st.extendCanvasWhileScrolling); setZoomBarCanvasEnabled(st.extendCanvasWhileScrolling);
		setInkSizeMult("pen", st.inkSizes.pen); setInkSizeMult("highlighter", st.inkSizes.highlighter);
		setPressureSensitivity(st.pressureSensitivity);
		setPrediction(st.strokePrediction); setInkShaping(st.inkSmoothing); setPenReticle(st.penReticle);
		setInkColorHex("pen", st.inkColors.pen); setInkColorHex("highlighter", st.inkColors.highlighter);
		setEraserRadiusPx(st.eraserRadiusPx); setEraserWholeStrokes(st.eraserMode === "stroke");
		setShapeSnap(st.shapeSnap); setAutoAttach(st.autoAttach); setMouseInk(st.mouseInk);
		setPenInk(true); setInlineTool("pen");
		const path = "undo-earlier-load.md";
		const ownChoice = new Map<string, boolean>([[path, true]]);
		setCanvasNoteOverrideForTest({ canvasForNote: (p: string | null, d: boolean) => (p !== null && ownChoice.has(p) ? ownChoice.get(p)! : d), onChanged: () => () => {} } as unknown as CanvasNoteOverride);
		sidecars.set(opts.pageId, opts.sidecar); ids.set(path, opts.pageId);
		const pane = document.body.appendChild(document.createElement("div"));
		pane.className = "markdown-source-view mod-cm6 is-readable-line-width";
		pane.style.cssText = "position:relative;margin-left:300px;margin-top:20px;width:" + opts.paneW + "px;height:" + opts.paneH + "px;overflow:hidden";
		const doc = opts.noteText.replace(/\r\n/g, "\n");
		const view = new EditorView({ parent: pane, state: EditorState.create({ doc, selection: EditorSelection.cursor(0), extensions: [
			history(), keymap.of(historyKeymap), EditorView.lineWrapping,
			editorInfoField.init(() => ({ app: { commands: { executeCommandById: () => false } }, file: { path }, editor: {} })), inkOverlayExtension(),
			EditorView.theme({ "&": { width: opts.paneW + "px", height: opts.paneH + "px" }, ".cm-scroller": { overflowY: "auto", overflowX: "hidden" } })] }) });
		const sizer = installSizer(view);
		for (let i = 0; i < 120 && inlineInk.strokes(path).length === 0; i++) await settle(2);
		await settle(12);
		const overlay: any = overlayForPath(path);
		if (!overlay) throw new Error("no overlay");
		rig = { pane, view, overlay, sizer, path, pageId: opts.pageId };
		overlay.updateExtent(true);
		await settle(12);
		view.focus();
		await settle(4);
		const pr = pane.getBoundingClientRect();
		return { row: read("mount", "mount"), pane: { left: pr.left, top: pr.top, width: pr.width, height: pr.height } };
	},
	read,
	async after(step: string, kind: string, ms = 150) {
		for (let i = 0; i < 10; i++) await rendered();
		await new Promise(r => setTimeout(r, ms));
		for (let i = 0; i < 90 && rig.overlay.overscrollBounceReadout && rig.overlay.overscrollBounceReadout().active; i++) await frame();
		await settle(2);
		return read(step, kind);
	},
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
	async stripButton(label: string) {
		let b = toolButton(label);
		if (b && !b.shown) {
			const more = rig.pane.querySelector(".handwriting-tools-more") as HTMLElement | null;
			if (more) { more.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "mouse" })); await settle(2); b = toolButton(label); }
		}
		return b ? { x: b.rect.x, y: b.rect.y, shown: b.shown, lit: b.lit } : null;
	},
	focus() { rig.view.focus(); return document.activeElement === rig.view.contentDOM; },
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
	warnings() { return [...warns]; },
};
