import { ToolbarCorner } from "./ToolbarCorner";
import { type InkPreset } from "../ink/InkPresets";

export interface MobileToolsHost {
 noteViewport?: {
  getNoteViewportState():{zoom:number;busy:boolean;fitAvailable:boolean};
  zoomNoteBy(factor:number):boolean;
  resetNoteZoom():boolean;
  fitHandwriting():string;
 };

	notePath?: () => string | null;

	exec(commandId: string): void;
	activeTool(): string;
	eraserOn(): boolean;
	eraserWholeStroke(): boolean;
	setEraserWholeStroke(on: boolean): void;
	lassoOn(): boolean;
	spaceOn(): boolean;
	panOn(): boolean;
	toolColor(tool: string): string;
	eraserRadiusPx(): number;
	setEraserRadiusPx(px: number, commit: boolean): void;
	inkSizeMult(tool: string): number;
	setInkSizeMult(tool: string, mult: number, commit: boolean): void;
	canUndo(): boolean;
	canRedo(): boolean;
	canPasteInk(): boolean;
	mouseInkOn(): boolean;
	armMouseInkQuietly(): void;
	disarmMouseInkQuietly(): void;
	toast(message: string): void;
	recordingOn(): boolean;
	hasInkSelection(): boolean;
	canCopyInkSelection?(): boolean;
	strokeSelected?(): boolean;
	recolourSelected?(tool: string, hex: string): boolean;
	inkGestureLive?(): boolean;
	paletteFor(tool: string): ReadonlyArray<{ name: string; hex: string; title?: string }>;
	pickColor(name: string, hex: string): void;
	presetsFor(tool: string): ReadonlyArray<InkPreset>;
	applyPreset(tool: string, index: number): void;
	starPreset(tool: string): void;
	forgetPreset(tool: string, index: number): void;
	setEditorFocus(focused: boolean): void;
	penInksHere(): boolean;
	fingerInkAvailable?(): boolean;
	prepareFingerInk?(): void;
	canInsertBlock?(): boolean;
	hasTouch(): boolean;
	setPlacement(corner: ToolbarCorner): void;
}
