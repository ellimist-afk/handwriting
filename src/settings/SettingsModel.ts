import { DEFAULT_ERASER_RADIUS_PX } from "../ink/EraserSize";
import { InkPreset } from "../ink/InkPresets";
import { HIGHLIGHTER_COLORS, PEN_COLORS } from "../ink/InkColor";
import { PaperStyle } from "../inline/Paper";
import { ExportPage, PdfInkColorMode } from "../ink/InkPdf";
import { PenToolsMode } from "../inline/PenToolsMode";
import { NoteZoomControlsMode } from "../inline/NoteZoomControlsMode";
import { type BarsPair } from "../inline/BarsToggle";
import { DEFAULT_FOLD_ORDER } from "../inline/MobileTools";
import type { ToolbarBlocks } from "../inline/MobileToolsButtons";
import { DEFAULT_INK_FOLDER } from "../persistence/InkFolder";
import { DEFAULT_TOOLBAR_CORNER, ToolbarCorner } from "../inline/ToolbarCorner";

export interface PartDoneFollow {
	held: string;
	id: string;
	rounds: number;
	keptLive: boolean;
	wrote?: string;
	kind?: "move" | "copy";
	copied?: Record<string, string>;
}

export interface BoardDeleted {
	path: string;
	deletedAt: number;
	mtime?: number;
	size?: number;
	ink?: string;
	reused?: true;
}

export interface HandwritingSettings {
	savedViews: unknown[];
	linkRenames: [string, string][];
	cameras: Record<string, Record<string, unknown>>;
	inkSizes: { pen: number; highlighter: number };
	pressureSensitivity: boolean;
	pressureChoice: boolean;
	inkSmoothing: boolean;
	inkAdaptsToTheme: boolean;
	inkReadableOnScreen: boolean;
	inkReadableInExports: boolean;
	inkPdfColorMode: PdfInkColorMode;
	exportPage?: ExportPage;
	autoSvgCopy: boolean;
	inkFolder: string;
	toolbarCorner: ToolbarCorner;
	stripFoldOrder: string[];
	toolbarBlocks: ToolbarBlocks | null;
	inkColors: { pen: string; highlighter: string };
	penPalette: Record<string, string>;
	highlighterPalette: Record<string, string>;
	pageOwners: Record<string, string>;
	boardOwners: Record<string, string>;
	boardReleased: Record<string, true>;
	boardDeleted: Record<string, BoardDeleted>;
	partDoneFollows: Record<string, PartDoneFollow>;
	eraserRadiusPx: number;
	mouseInk: boolean;
	strokePrediction: boolean;
	booxMode: boolean;
	einkHintOffered: boolean;
	scribbleHintOffered: boolean;
	paperStyle: PaperStyle;
	pageGuides: boolean;
	extendCanvasWhileScrolling: boolean;
	hideStatusBarOnInkedNotes: boolean;
	penTools: PenToolsMode;
	noteZoomControls: NoteZoomControlsMode;
	zoomRegularNotes: boolean;
	noteZoomControlsRegular: NoteZoomControlsMode;
	barsRestore: BarsPair | null;
	eraserMode: "stroke" | "reticle";
	penReticle: boolean;
	shapeSnap: boolean;
	scribbleErase: boolean;
	autoAttach: boolean;
	checkForUpdates: boolean;
	devDiagnostics: boolean;
	slidesInk: boolean;
	colorSizeCommands: boolean;
	penPresets: InkPreset[];
	lastSeenVersion: string | null;
}

export const DEFAULT_SETTINGS: HandwritingSettings = {
	cameras: {},
	savedViews: [],
	linkRenames: [],
	inkSizes: { pen: 1, highlighter: 1 },
	pressureSensitivity: true,
	pressureChoice: true,
	inkSmoothing: true,
	inkAdaptsToTheme: false,
	inkReadableOnScreen: false,
	inkReadableInExports: true,
	inkPdfColorMode: "auto",
	autoSvgCopy: false,
	inkColors: { pen: PEN_COLORS[0]!.hex, highlighter: HIGHLIGHTER_COLORS[0]!.hex },
	penPalette: paletteSlots(PEN_COLORS.map((c) => c.hex)),
	highlighterPalette: paletteSlots(HIGHLIGHTER_COLORS.map((c) => c.hex)),
	pageOwners: {},
	boardOwners: {},
	boardReleased: {},
	boardDeleted: {},
	partDoneFollows: {},
	eraserRadiusPx: DEFAULT_ERASER_RADIUS_PX,
	mouseInk: false,
	strokePrediction: true,
	booxMode: false,
	einkHintOffered: false,
	scribbleHintOffered: false,
	paperStyle: "none",
	pageGuides: false,
	extendCanvasWhileScrolling: false,
	hideStatusBarOnInkedNotes: false,
	penTools: "auto",
	noteZoomControls: "auto",
	zoomRegularNotes: false,
	noteZoomControlsRegular: "hide",
	barsRestore: null,
	eraserMode: "stroke",
	penReticle: true,
	shapeSnap: true,
	scribbleErase: false,
	autoAttach: false,
	checkForUpdates: true,
	devDiagnostics: false,
	slidesInk: true,
	colorSizeCommands: false,
	penPresets: [],
	lastSeenVersion: null,
	toolbarCorner: DEFAULT_TOOLBAR_CORNER,
	stripFoldOrder: [...DEFAULT_FOLD_ORDER],
	toolbarBlocks: null,
	inkFolder: DEFAULT_INK_FOLDER,
};

export function paletteSlots(hexes: readonly string[]): Record<string, string> {
	return Object.fromEntries(hexes.map((hex, i) => [String(i), hex]));
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function pressureChoiceFrom(
	raw: (Partial<HandwritingSettings> & { inkShaping?: boolean }) | null | undefined
): boolean {
	if (typeof raw?.pressureChoice === "boolean") return raw.pressureChoice;
	return raw?.pressureSensitivity ?? raw?.inkShaping !== false;
}
