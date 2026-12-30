import { tl } from "../i18n/tl";

export type ToolbarRowCorner =
	| "top-right"
	| "top-left"
	| "top-center"
	| "middle-right"
	| "middle-left"
	| "middle-center"
	| "bottom-right"
	| "bottom-left"
	| "bottom-center";

export type ToolbarColumn = "left-edge" | "right-edge";

export type ToolbarCorner = ToolbarRowCorner | ToolbarColumn;

export type ToolbarAnchorRow = "top" | "middle" | "bottom";
export type ToolbarAnchorColumn = "left" | "center" | "right";

export interface ToolbarAnchorPosition {
	row: ToolbarAnchorRow;
	column: ToolbarAnchorColumn;
}

export type ToolbarPlacement = ToolbarCorner;

export const TOOLBAR_CORNERS: readonly ToolbarRowCorner[] = [
	"top-right",
	"top-left",
	"top-center",
	"middle-right",
	"middle-left",
	"middle-center",
	"bottom-right",
	"bottom-left",
	"bottom-center",
];

export const TOOLBAR_COLUMNS: readonly ToolbarColumn[] = ["left-edge", "right-edge"];

export const DEFAULT_TOOLBAR_CORNER: ToolbarRowCorner = "top-right";

export const TOOLBAR_CORNER_LABELS: ReadonlyArray<{ value: ToolbarRowCorner; label: string }> = [
	{ value: "top-right", label: tl("Top right") },
	{ value: "top-left", label: tl("Top left") },
	{ value: "top-center", label: tl("Top middle") },
	{ value: "middle-right", label: tl("Middle right") },
	{ value: "middle-left", label: tl("Middle left") },
	{ value: "middle-center", label: tl("Middle center") },
	{ value: "bottom-right", label: tl("Bottom right") },
	{ value: "bottom-left", label: tl("Bottom left") },
	{ value: "bottom-center", label: tl("Bottom middle") },
];

export function isColumnPlacement(corner: ToolbarCorner): corner is ToolbarColumn {
	return corner === "left-edge" || corner === "right-edge";
}

export function previewCornerFor(corner: ToolbarCorner): ToolbarRowCorner {
	if (corner === "left-edge") return "top-left";
	if (corner === "right-edge") return "top-right";
	return corner;
}

const TOOLBAR_ANCHOR_POSITIONS = {
	"top-right": { row: "top", column: "right" },
	"top-left": { row: "top", column: "left" },
	"top-center": { row: "top", column: "center" },
	"middle-right": { row: "middle", column: "right" },
	"middle-left": { row: "middle", column: "left" },
	"middle-center": { row: "middle", column: "center" },
	"bottom-right": { row: "bottom", column: "right" },
	"bottom-left": { row: "bottom", column: "left" },
	"bottom-center": { row: "bottom", column: "center" },
} as const satisfies Readonly<Record<ToolbarRowCorner, ToolbarAnchorPosition>>;

export function toolbarAnchorRow(corner: ToolbarRowCorner): ToolbarAnchorRow {
	return TOOLBAR_ANCHOR_POSITIONS[corner].row;
}

export function toolbarAnchorColumn(corner: ToolbarRowCorner): ToolbarAnchorColumn {
	return TOOLBAR_ANCHOR_POSITIONS[corner].column;
}

export function isCenterColumnAnchor(corner: ToolbarRowCorner): boolean {
	return toolbarAnchorColumn(corner) === "center";
}

export function isMiddleAnchor(corner: ToolbarRowCorner): boolean {
	return isCenterColumnAnchor(corner);
}

export function normalizeToolbarCorner(raw: unknown): ToolbarCorner {
	return ALL_PLACEMENTS.find((placement) => placement === raw) ?? DEFAULT_TOOLBAR_CORNER;
}

const ALL_PLACEMENTS: readonly ToolbarCorner[] = [...TOOLBAR_CORNERS, ...TOOLBAR_COLUMNS];

export function collapseChevronIcon(corner: ToolbarCorner): string {
	if (isColumnPlacement(corner)) return corner === "left-edge" ? "chevron-left" : "chevron-right";
	const column = toolbarAnchorColumn(corner);
	if (column === "left") return "chevron-left";
	if (column === "right") return "chevron-right";
	const row = toolbarAnchorRow(corner);
	return row === "top" ? "chevron-up" : row === "bottom" ? "chevron-down" : "minus";
}

export function collapseChevronGlyph(corner: ToolbarCorner): string {
	if (isColumnPlacement(corner)) return corner === "left-edge" ? "<" : ">";
	const column = toolbarAnchorColumn(corner);
	if (column === "left") return "<";
	if (column === "right") return ">";
	const row = toolbarAnchorRow(corner);
	return row === "top" ? "^" : row === "bottom" ? "v" : "−";
}

export function toolbarCornerClass(corner: ToolbarCorner): string {
	return `handwriting-corner-${corner}`;
}

export function allToolbarCornerClasses(): string[] {
	return TOOLBAR_CORNERS.map(toolbarCornerClass);
}

export function allToolbarPlacementClasses(): string[] {
	return ALL_PLACEMENTS.map(toolbarCornerClass);
}

export function columnSide(column: ToolbarColumn): "left" | "right" {
	return column === "left-edge" ? "left" : "right";
}
