import { Notice } from "obsidian";
import { routineNoticesVisible } from "../diag/RoutineNotices";
import { DEFAULT_ERASER_RADIUS_PX, clampEraserRadius } from "../ink/EraserSize";
import { applyInkColor, setInkColorChangeListener } from "../ink/InkColor";
import { clampInkSize } from "../ink/InkSize";
import { InkTool } from "../ink/Stroke";
import { markToolPicked } from "./MouseInk";
import {
	releaseTipMode,
	setTipModeListener,
	tipMode,
	tipModeHeld as tipModeHeldNow,
	toggleTipMode,
} from "./TipMode";
import {
	DEFAULT_TOOLBAR_CORNER,
	ToolbarCorner,
	normalizeToolbarCorner,
} from "./ToolbarCorner";
import { instances, prepareFingerInkEverywhere, refreshAllStrips } from "./InkOverlay";
import { repaintAllInkOverlays } from "./InkOverlayRegistry";
import { autoAttachOn } from "./AutoAttach";
import { clearPdfHeldShapes } from "../pdf/PdfViewList";

export let inlineTool: InkTool = "pen";

function clearHeldShapes(): void {
	for (const overlay of instances) overlay.clearSnapPreview();
	clearPdfHeldShapes();
}

setInkColorChangeListener((tool) => {
	if (tool === inlineTool) clearHeldShapes();
});

const inkSizeMult: Record<InkTool, number> = { pen: 1, highlighter: 1 };

export function getInkSizeMult(tool: InkTool): number {
	return inkSizeMult[tool];
}

export function setInkSizeMult(tool: InkTool, mult: number): void {
	const size = clampInkSize(mult, tool);
	if (inkSizeMult[tool] === size) return;
	inkSizeMult[tool] = size;
	clearHeldShapes();
}

export function getInlineTool(): InkTool {
	return inlineTool;
}

export function setInlineTool(tool: InkTool): void {
	const changed = inlineTool !== tool;
	inlineTool = tool;
	if (changed) clearHeldShapes();
	markToolPicked();
	releaseTipMode();
	prepareFingerInkEverywhere();
}

setTipModeListener(() => {
	for (const p of instances) p.refreshStrip();
	refreshStripSurfaces();
	if (autoAttachOn()) repaintAllInkOverlays();
	if (tipMode() !== "lasso") {
		for (const p of instances) p.dissolveSelection();
		for (const fn of tipModeSurfaces) fn();
	}
});

export function getInlineEraserMode(): boolean {
	return tipMode() === "eraser";
}

export function setInlineEraserMode(on: boolean): void {
	toggleTipMode("eraser", on);
}

export function getInlineLassoMode(): boolean {
	return tipMode() === "lasso";
}

export function setInlineLassoMode(on: boolean): void {
	toggleTipMode("lasso", on);
}

export function getInlineSpaceMode(): boolean {
	return tipMode() === "space";
}

export function setInlineSpaceMode(on: boolean): void {
	toggleTipMode("space", on);
}

export function tipModeHeld(): boolean {
	return tipModeHeldNow();
}

export function releaseTipModes(): void {
	releaseTipMode();
}

export function getInlinePanMode(): boolean {
	return tipMode() === "pan";
}

export function setInlinePanMode(on: boolean): void {
	toggleTipMode("pan", on);
}

export let inlineEraserRadiusPx: number = DEFAULT_ERASER_RADIUS_PX;

export function getEraserRadiusPx(): number {
	return inlineEraserRadiusPx;
}

export function setEraserRadiusPx(px: number): void {
	inlineEraserRadiusPx = clampEraserRadius(px);
}

let persistEraserRadius: ((px: number) => void) | null = null;

export function setPersistEraserRadius(fn: ((px: number) => void) | null): void {
	persistEraserRadius = fn;
}

export let toolbarCorner: ToolbarCorner = DEFAULT_TOOLBAR_CORNER;

export function getToolbarCorner(): ToolbarCorner {
	return toolbarCorner;
}

const stripSurfaces = new Set<() => void>();

const tipModeSurfaces = new Set<() => void>();

export const repaintSurfaces = new Set<() => void>();

export const hideCursorSurfaces = new Set<() => void>();

export const endStrokeSurfaces = new Set<(preserveMouse?: boolean) => void>();

export function addStripSurface(
	refresh: () => void,
	onTipMode?: () => void,
	onRepaint?: () => void,
	onHideCursor?: () => void,
	onEndLiveStroke?: (preserveMouse?: boolean) => void
): () => void {
	stripSurfaces.add(refresh);
	if (onTipMode) tipModeSurfaces.add(onTipMode);
	if (onRepaint) repaintSurfaces.add(onRepaint);
	if (onHideCursor) hideCursorSurfaces.add(onHideCursor);
	if (onEndLiveStroke) endStrokeSurfaces.add(onEndLiveStroke);
	return () => {
		stripSurfaces.delete(refresh);
		if (onTipMode) tipModeSurfaces.delete(onTipMode);
		if (onRepaint) repaintSurfaces.delete(onRepaint);
		if (onHideCursor) hideCursorSurfaces.delete(onHideCursor);
		if (onEndLiveStroke) endStrokeSurfaces.delete(onEndLiveStroke);
	};
}

export function refreshStripSurfaces(): void {
	for (const refresh of stripSurfaces) refresh();
}

export function setToolbarCorner(corner: ToolbarCorner): void {
	toolbarCorner = corner;
	for (const p of instances) p.applyToolbarCorner();
	refreshStripSurfaces();
}

let persistToolbarCorner: ((corner: ToolbarCorner) => void) | null = null;

export function setPersistToolbarCorner(fn: ((corner: ToolbarCorner) => void) | null): void {
	persistToolbarCorner = fn;
}

export function applyToolbarPlacement(corner: ToolbarCorner): void {
	const safe = normalizeToolbarCorner(corner);
	setToolbarCorner(safe);
	persistToolbarCorner?.(safe);
}

export let penReticleOn = true;
export let eraserWholeStrokes = true;
export let shapeSnapOn = true;

export function setShapeSnap(on: boolean): void {
	const was = shapeSnapOn;
	shapeSnapOn = on;
	if (was && !on) clearHeldShapes();
}

export let scribbleEraseOn = false;

export function setScribbleErase(on: boolean): void {
	scribbleEraseOn = on;
}

export function setPenReticle(on: boolean): void {
	penReticleOn = on;
}

export function penReticleEnabled(): boolean {
	return penReticleOn;
}

export function setEraserWholeStrokes(on: boolean): void {
	eraserWholeStrokes = on;
}

export function getEraserWholeStrokes(): boolean {
	return eraserWholeStrokes;
}

export let persistEraserMode: ((on: boolean) => void) | null = null;

export function setPersistEraserMode(fn: ((on: boolean) => void) | null): void {
	persistEraserMode = fn;
}

export function persistEraserModeNow(on: boolean): void {
	persistEraserMode?.(on);
}

export function pickStripColor(name: string, hex: string): void {
	const tool = getInlineTool();
	setInlineEraserMode(false);
	setInlineLassoMode(false);
	setInlineSpaceMode(false);
	setInlinePanMode(false);
	applyInkColor(tool, hex);
	refreshAllStrips();
	if (routineNoticesVisible()) new Notice(`Handwriting: ${tool} ${name}`);
}

export function commitEraserRadius(): void {
	persistEraserRadius?.(inlineEraserRadiusPx);
}

export let persistInkSize: ((tool: InkTool, mult: number) => void) | null = null;

export function setPersistInkSize(fn: ((tool: InkTool, mult: number) => void) | null): void {
	persistInkSize = fn;
}

export function applyInkSize(tool: InkTool, mult: number): void {
	setInkSizeMult(tool, mult);
	persistInkSize?.(tool, getInkSizeMult(tool));
}
