import { Platform } from "obsidian";
import { runGatedCommand } from "../CommandPaletteSplit";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { colorsFor, getInkColorHex } from "../ink/InkColor";
import { applyInkPreset, forgetInkPreset, inkPresetsFor, starInkPreset } from "../ink/InkPresets";
import { DEFAULT_PEN, HIGHLIGHTER_PEN, type PenStyle } from "../ink/PenStyle";
import type { InkTool } from "../ink/Stroke";
import { TailRenderer } from "../ink/TailRenderer";
import { WetInkRenderer } from "../ink/WetInkRenderer";
import { deviceHasTouch } from "../inline/DeviceInput";
import {
	addStripSurface, applyInkSize, applyToolbarPlacement, armMouseInkQuietlyEverywhere, commitEraserRadius,
	getEraserRadiusPx, getEraserWholeStrokes, getInkSizeMult, getInlineEraserMode, getInlineLassoMode, getInlinePanMode,
	getInlineSpaceMode, getInlineTool, getToolbarCorner, persistEraserModeNow, pickStripColor,
	releaseMouseInkQuietlyEverywhere, setEraserRadiusPx, setEraserWholeStrokes, setInkSizeMult,
} from "../inline/InkOverlay";
import { MobileTools } from "../inline/MobileTools";
import { mouseInkEnabled } from "../inline/MouseInk";
import { getPenToolsMode, onPenToolsChanged, penSeenThisSession, penToolsVisible } from "../inline/PenToolsMode";
import type { BandCanvas } from "./BoardBand";
import type { BoardToolsTarget } from "./BoardController";
import type { BoardNib } from "./BoardInkPath";

const SHARED_TOOLS: readonly string[] = [
	"handwriting:inline-tool-pen",
	"handwriting:inline-tool-highlighter",
	"handwriting:inline-tool-eraser",
];

export const BOARD_TOOL_COMMANDS: readonly string[] = [...SHARED_TOOLS, "editor:undo", "editor:redo"];

const CANVAS_BARS = ".canvas-controls, .canvas-card-menu";

export function boardNib(): BoardNib {
	const tool = getInlineTool();
	const base = tool === "highlighter" ? HIGHLIGHTER_PEN : DEFAULT_PEN;
	return { tool, color: getInkColorHex(tool), width: base.baseWidth * getInkSizeMult(tool) };
}

export function boardStyle(nib: BoardNib): PenStyle {
	const base = nib.tool === "highlighter" ? HIGHLIGHTER_PEN : DEFAULT_PEN;
	return { ...base, color: nib.color, baseWidth: nib.width };
}

export function boardWet(canvas: BandCanvas): WetInkRenderer {
	const wet = new WetInkRenderer(canvas as unknown as HTMLCanvasElement, false);
	wet.smooth = true;
	return wet;
}

export function boardHead(canvas: BandCanvas): TailRenderer {
	return new TailRenderer(canvas as unknown as HTMLCanvasElement);
}

function buildBoardTools(parent: HTMLElement, target: BoardToolsTarget, exec: (id: string) => void, toast: (text: string) => void): { strip: MobileTools; remove: () => void } {
	const root = parent.createDiv({ cls: "handwriting-board-tools" });
	root.setCssStyles({ position: "absolute", inset: "0", pointerEvents: "none", zIndex: "40" });
	const shared = new Set(SHARED_TOOLS);
	const strip = new MobileTools(root, {
		exec: (id) => {
			if (!target.live()) return;
			if (id === "editor:undo") { target.endStroke(); target.undo(); return; }
			if (id === "editor:redo") { target.endStroke(); target.redo(); return; }
			if (shared.has(id)) { target.endStroke(); if (!runGatedCommand(id)) exec(id); return; }
			if (id === "handwriting:toggle-diagnostics") exec(id);
		},
		activeTool: getInlineTool, eraserOn: getInlineEraserMode,
		eraserWholeStroke: getEraserWholeStrokes,
		setEraserWholeStroke: (on) => { if (!target.live()) return; setEraserWholeStrokes(on); persistEraserModeNow(on); },
		lassoOn: getInlineLassoMode, spaceOn: getInlineSpaceMode, panOn: getInlinePanMode,
		toolColor: (tool) => getInkColorHex(tool as InkTool),
		eraserRadiusPx: getEraserRadiusPx,
		setEraserRadiusPx: (px, commit) => { if (!target.live()) return; setEraserRadiusPx(px); if (commit) commitEraserRadius(); },
		inkSizeMult: (tool) => getInkSizeMult(tool as InkTool),
		setInkSizeMult: (tool, mult, commit) => {
			if (!target.live()) return;
			if (commit) applyInkSize(tool as InkTool, mult);
			else setInkSizeMult(tool as InkTool, mult);
		},
		canUndo: () => target.canUndo(),
		canRedo: () => target.canRedo(),
		canPasteInk: () => false, hasInkSelection: () => false,
		mouseInkOn: mouseInkEnabled, armMouseInkQuietly: armMouseInkQuietlyEverywhere, disarmMouseInkQuietly: releaseMouseInkQuietlyEverywhere,
		toast, recordingOn: diagnosticsEnabled,
		paletteFor: (tool) => colorsFor(tool as InkTool),
		pickColor: (name, hex) => { if (target.live()) pickStripColor(name, hex); },
		presetsFor: (tool) => inkPresetsFor(tool as InkTool),
		applyPreset: (tool, index) => { if (target.live()) applyInkPreset(tool as InkTool, index); },
		starPreset: (tool) => { if (target.live()) starInkPreset(tool as InkTool); },
		forgetPreset: (tool, index) => { if (target.live()) forgetInkPreset(tool as InkTool, index); },
		setEditorFocus: () => {}, penInksHere: () => true, hasTouch: deviceHasTouch,
		setPlacement: applyToolbarPlacement,
	}, { supportedCommands: new Set(BOARD_TOOL_COMMANDS), clearOf: CANVAS_BARS });
	for (const control of root.querySelectorAll<HTMLElement>(".handwriting-mobile-tools, .handwriting-pen-pill")) {
		control.setCssStyles({ pointerEvents: "auto" });
	}
	let corner = getToolbarCorner();
	strip.setCorner(corner);
	const refresh = () => {
		const next = getToolbarCorner();
		if (next !== corner) { corner = next; strip.setCorner(corner); }
		strip.refresh();
	};
	const end = () => target.endStroke();
	const offShared = addStripSurface(refresh, end, undefined, undefined, end);
	const offSteps = target.watch?.(() => strip.refresh());
	return { strip, remove: () => { offSteps?.(); offShared(); strip.destroy(); root.remove(); } };
}

export function mountBoardTools(
	parent: HTMLElement,
	target: BoardToolsTarget,
	exec: (id: string) => void,
	toast: (text: string) => void
): () => void {
	let built: ReturnType<typeof buildBoardTools> | null = null;
	const ensure = () => {
		const want = target.live() && penToolsVisible(getPenToolsMode(), Platform.isMobileApp, penSeenThisSession());
		if (built && (!want || built.strip.stale())) { const { remove } = built; built = null; remove(); }
		if (want && !built) built = buildBoardTools(parent, target, exec, toast);
	};
	const offMode = onPenToolsChanged(ensure);
	const offRing = addStripSurface(() => target.checkEraserRing?.(), undefined, undefined, () => target.hideHoverRing?.());
	ensure();
	return () => { offMode(); offRing(); built?.remove(); built = null; };
}
