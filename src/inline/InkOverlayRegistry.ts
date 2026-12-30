import type { Editor, TFile } from "obsidian";
import { contentOrigin } from "./ContentOrigin";
import { markPenSeen, releaseMouseInkQuietly } from "./PenToolsMode";
import { StrokeMetrics } from "../ink/StrokeMetrics";
import { ribbonCacheStats } from "../ink/StrokeRenderer";
import { InlineInkStore } from "./InlineInkStore";
import { embedInkLayerCount, embedInkPrintSwaps, initEmbedInkAttachments, initEmbedInkCanvasNote, initEmbedInkColumnWidth, initEmbedInkLineSignature, initEmbedInkPenDown, printColumnWidth } from "./EmbedInk";
import { initEmbedInkPrintCanvas } from "./EmbedInkPrint";
import { canvasForNote } from "./CanvasNoteOverride";
import { getRegularNoteZoomOn, setRegularNoteZoomOn } from "./NoteZoomControlsMode";
import { setNoteChoiceSource } from "./NoteChoiceHint";
import { armMouseInkQuietly, mouseInkEnabled, toolPickedHere } from "./MouseInk";
import { surfaceExtents } from "./SurfaceExtent";
import { tipModeHeld, releaseTipModes, repaintSurfaces, hideCursorSurfaces, endStrokeSurfaces, refreshStripSurfaces } from "./InkOverlayToolState";
import { rasterProbeLine } from "./RasterProbe";
import { onInkReread } from "./InkEvents";
import type { InkOverlayPlugin } from "./InkOverlay";
import { tl } from "../i18n/tl";

const sessionStartMs = Date.now();
export let enabled = true;

export const inlineInk = new InlineInkStore();
setNoteChoiceSource(inlineInk);
export const instances = new Set<InkOverlayPlugin>();

export let scrollExpansionEnabled = false;
export function setScrollExpansionEnabled(on: boolean): void {
	if (on === scrollExpansionEnabled) return;
	scrollExpansionEnabled = on;
	if (!on) surfaceExtents.oweShrinkXEverywhere();
	for (const overlay of instances) {
		overlay.applyCanvasMode();
		overlay.scheduleRepaint("scroll-expansion-setting");
	}
}

export function setRegularNoteZoomEnabled(on: boolean): void {
	if (on === getRegularNoteZoomOn()) return;
	setRegularNoteZoomOn(on);
	for (const overlay of instances) if (!overlay.canvasModeOn()) overlay.applyCanvasMode();
}

export function prepareFingerInkEverywhere(): void {
	for (const p of instances) p.prepareFingerInk();
}
export const metrics = new StrokeMetrics();

export function isInlineInkEnabled(): boolean {
	return enabled;
}

export function setInlineInkEnabled(on: boolean): void {
	enabled = on;
	for (const p of instances) (on ? p.mount() : p.unmount());
}

export type GutterPanMode = { kind: "ride" } | { kind: "counter"; translate: string } | { kind: "none" };

export function gutterPanMode(sizer: HTMLElement | null, gutters: HTMLElement, scroller: HTMLElement | undefined): GutterPanMode {
	if (!sizer || typeof sizer.contains !== "function" || !sizer.contains(gutters)) return { kind: "ride" };
	const win = gutters.ownerDocument?.defaultView;
	const cs = win?.getComputedStyle?.(gutters);
	if (!cs || !win || typeof gutters.computedStyleMap !== "function") return { kind: "none" };
	if (cs.position !== "absolute" && cs.position !== "fixed") return { kind: "none" };
	let el = gutters.parentElement;
	for (; el && el !== scroller; el = el.parentElement) {
		const s = win.getComputedStyle(el);
		if (s.position !== "static" || (el !== sizer && s.transform !== "none")) return { kind: "none" };
	}
	if (!el) return { kind: "none" };
	const map = gutters.computedStyleMap(), page = win.getComputedStyle(el);
	const dx = String(map.get("left")) !== "auto" ? sizer.offsetLeft + sizer.clientLeft : page.direction === "rtl" && String(map.get("right")) !== "auto" ? -(Number.parseFloat(page.paddingRight) || 0) : 0;
	const dy = String(map.get("top")) !== "auto" ? sizer.offsetTop + sizer.clientTop : 0;
	return { kind: "counter", translate: dx === 0 && dy === 0 ? "" : `translate(${-dx}px,${-dy}px)` };
}

export function overlayForPath(path: string): InkOverlayPlugin | null {
	for (const p of instances) {
		if (p.showsPath(path)) return p;
	}
	return null;
}

initEmbedInkColumnWidth((path) => { const p = overlayForPath(path); const line = p ? contentOrigin(p.view.contentDOM).line : null; return printColumnWidth(p?.viewportLayout?.columnBox, line instanceof HTMLElement ? line.offsetWidth : null); });
initEmbedInkLineSignature((path) => overlayForPath(path)?.lineAnchorState?.sig ?? null);
initEmbedInkPenDown(() => [...instances].some((p) => p.router?.anyPenDown()));
initEmbedInkAttachments((path) => inlineInk.attachments(path));
initEmbedInkPrintCanvas((path) => canvasForNote(path, scrollExpansionEnabled));
initEmbedInkCanvasNote((path) => canvasForNote(path, scrollExpansionEnabled));

export function overlayForActiveEditor(editor: Editor, file: TFile): InkOverlayPlugin | null {
	for (const p of instances) {
		if (p.ownsActiveEditor(editor, file)) return p;
	}
	return null;
}

export function refreshPenToolsAll(): void {
	for (const p of instances) p.ensurePenTools();
}

export function endLiveStrokesEverywhere(preserveMouse = false): void {
	for (const p of instances) p.endLiveStroke(preserveMouse);
	for (const end of endStrokeSurfaces) end(preserveMouse);
}

export function refreshAllStrips(): void {
	for (const p of instances) p.refreshStrip();
	refreshStripSurfaces();
}

export function hidePenCursorsEverywhere(): void {
	for (const p of instances) p.hidePenCursor();
	for (const hide of hideCursorSurfaces) hide();
}

export function releaseMouseInkQuietlyEverywhere(): void {
	releaseMouseInkQuietly();
	refreshAllStrips();
	hidePenCursorsEverywhere();
}

export function peelInkEscapeFloor(event: KeyboardEvent): boolean {
	if (event.key !== "Escape" || event.defaultPrevented) return false;
	if (tipModeHeld()) {
		releaseTipModes();
		hidePenCursorsEverywhere();
		refreshAllStrips();
	} else if (mouseInkEnabled() || toolPickedHere()) {
		releaseMouseInkQuietlyEverywhere();
	} else return false;
	event.preventDefault();
	return true;
}

export function peelInlineEscapeSelection(doc: Document, event: KeyboardEvent): boolean {
	if (event.key !== "Escape" || event.defaultPrevented) return false;
	for (const overlay of instances) {
		if (overlay.ownerDocument === doc && overlay.hasSelection) return overlay.handleKeyDown(event);
	}
	return false;
}

export function closeInlineInkDocument(doc: Document): void {
	for (const overlay of [...instances]) {
		if (overlay.ownerDocument === doc) overlay.destroy();
	}
}

export function bindInkEscapeWindow(win: Window, peelSelection: (event: KeyboardEvent) => boolean): () => void {
	const doc = win.document;
	const onKey = (event: KeyboardEvent): void => {
		if (event.key !== "Escape" || event.defaultPrevented) return;
		const hostLayers = doc.querySelectorAll(".modal-container, .menu, .suggestion-container");
		if ([...hostLayers].some(layer => layer.getClientRects().length > 0 && win.getComputedStyle(layer).visibility !== "hidden")) return;
		if (!peelSelection(event)) peelInkEscapeFloor(event);
	};
	win.addEventListener("keydown", onKey);
	return () => win.removeEventListener("keydown", onKey);
}

export function armMouseInkQuietlyEverywhere(): void {
	armMouseInkQuietly();
	markPenSeen();
	refreshPenToolsAll();
	refreshAllStrips();
}

export function repaintAllInkOverlays(): void {
	for (const p of instances) p.scheduleRepaint("shaping-toggle");
	for (const repaint of repaintSurfaces) repaint();
}

export function paperCssChangeAll(): void {
	for (const p of instances) p.paperCssChanged();
}

export function columnCssChangeAll(): void {
	for (const p of instances) p.columnCssChanged();
}

export function copyInlineInkMetrics(): string {
	let downs = 0;
	let ups = 0;
	let backstops = 0;
	let silentLifts = 0;
	let palms = 0;
	for (const p of instances) {
		downs += p.routerCounters().downs;
		ups += p.routerCounters().ups;
		backstops += p.routerCounters().backstops;
		silentLifts += p.routerCounters().silentLifts;
		palms += p.routerCounters().palms;
	}
	const cache = inlineInk.cacheStats();
	const lines = [
		`Handwriting ink metrics: ${metrics.summaries.length} stroke(s)`,
		`down/up/backstop/silent: ${downs}/${ups}/${backstops}/${silentLifts}  palms blocked: ${palms}`,
		`session: up ${((Date.now() - sessionStartMs) / 60000).toFixed(0)} min  overlays ${instances.size}  embed layers ${embedInkLayerCount()}  print swaps ${embedInkPrintSwaps()}`,
		`ink cache: ${cache.notes} note(s), ${cache.strokes} strokes, ${cache.points} points`,
		`ribbon cache: ${ribbonCacheStats().hits} hit / ${ribbonCacheStats().misses} miss`,
		[...instances][0]?.latencyReport() ?? "canvas latency: (no overlay mounted)",
		"",
		...metrics.summaries.map((s) => StrokeMetrics.summaryText(s)),
	];
	return lines.join("\n");
}


export function inkExternallyReloaded(path: string, strokesChanged = true): void {
	for (const p of instances) p.noteExternallyReloaded(path, strokesChanged);
}

onInkReread((path) => inkExternallyReloaded(path, false));

export interface InlineReloadBinding {
	pane: object;
	attachment: object;
	epoch: number;
	file: object;
	editor: object | undefined;
	path: string;
	quiet: boolean;
}

export function inlineReloadBindings(): InlineReloadBinding[] {
	const bindings: InlineReloadBinding[] = [];
	for (const pane of instances) {
		const binding = pane.reloadBinding();
		if (binding) bindings.push(binding);
	}
	return bindings;
}

export function inlineReloadCandidates(): string[] {
	const quietByPath = new Map<string, boolean>();
	for (const binding of inlineReloadBindings()) {
		quietByPath.set(binding.path, (quietByPath.get(binding.path) ?? true) && binding.quiet);
	}
	return [...quietByPath].filter(([, quiet]) => quiet).map(([path]) => path);
}

export function captureInlineReloadAdmission(path: string): (() => boolean) | null {
	const bindings = () => inlineReloadBindings().filter(binding => binding.path === path);
	const expected = bindings();
	if (!expected.length || expected.some(binding => !binding.quiet)) return null;
	return () => {
		const current = bindings();
		return current.length === expected.length && expected.every((before, index) => {
			const now = current[index];
			return !!now && now.quiet && now.pane === before.pane && now.attachment === before.attachment &&
				now.epoch === before.epoch && now.file === before.file && now.editor === before.editor;
		});
	};
}

export function copyInlineZoomReport(): string {
	if (instances.size === 0) return "Handwriting zoom report: no editors mounted";
	const parts = [`Handwriting zoom report: ${instances.size} editor(s)`, rasterProbeLine()];
	let n = 0;
	for (const p of instances) parts.push(`\n--- editor ${++n} ---`, p.zoomReport());
	return parts.join("\n");
}

function newestCommitInstance(): InkOverlayPlugin | null {
	let best: InkOverlayPlugin | null = null;
	for (const p of instances) {
		if (p.lastCommitAt > (best?.lastCommitAt ?? Number.NEGATIVE_INFINITY)) best = p;
	}
	return best && best.lastCommitAt > Number.NEGATIVE_INFINITY ? best : null;
}

export function copyRegionCensus(): string {
	const p = newestCommitInstance();
	const live = [...instances].map((i) => i.containerEl()).filter((c): c is Element => !!c);
	const r = p?.censusReport(live);
	return r ?? "Handwriting region census: no committed stroke this session. Draw one first.";
}

export async function copyPresentationReport(): Promise<string> {
	const p = newestCommitInstance();
	const r = await p?.presentationReport();
	return r ?? "Handwriting presentation capture: no committed stroke this session. Draw one first.";
}

export function deleteAllInkOn(path: string, preferred?: InkOverlayPlugin | null): number | null {
	if (preferred !== undefined) {
		return preferred && instances.has(preferred) && preferred.showsPath(path)
			? preferred.clearAllInk(path)
			: null;
	}
	for (const p of instances) {
		const n = p.clearAllInk(path);
		if (n !== null) return n;
	}
	return null;
}

export function copyInlineSurfaceReport(): string {
	if (instances.size === 0) return "Handwriting surface report: no editors mounted";
	const parts = [`Handwriting surface report: ${instances.size} editor(s)`];
	let n = 0;
	for (const p of instances) parts.push(`\n--- editor ${++n} ---`, p.surfaceReport());
	return parts.join("\n");
}

export type CutSelectionOutcome =
	| { kind: "cut"; count: number }
	| { kind: "empty" }
	| { kind: "unmatched"; count: number };

export function copySelectionNotice(copied: number): string {
	if (copied > 0) return `Handwriting: copied ${copied} stroke(s)`;
	return tl("Handwriting: lasso some ink first");
}

export function copySelectionNoticeIsRoutine(copied: number): boolean {
	return copied > 0;
}

export function cutSelectionNotice(outcome: CutSelectionOutcome): string {
	if (outcome.kind === "cut") return `Handwriting: cut ${outcome.count} stroke(s)`;
	if (outcome.kind === "empty") return tl("Handwriting: lasso some ink first");
	return tl("Handwriting: copied {count} stroke(s) but could not remove them - the lasso has been kept", { count: outcome.count });
}

export function cutSelectionNoticeIsRoutine(outcome: CutSelectionOutcome): boolean {
	return outcome.kind === "cut";
}

export function committedFloorFor(backing: number | null, dpr: number): { backing: number; dpr: number } | undefined {
	return backing === null ? undefined : { backing, dpr };
}

export function onDeviceGrid(raw: number, bounded: number, dpr: number): number {
	const k = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
	const d = (raw - bounded) * k;
	if (!Number.isFinite(d) || Math.abs(d) < 1e-6) return bounded;
	return raw - (d > 0 ? Math.floor(d + 1e-6) : Math.ceil(d - 1e-6)) / k;
}
