import { isColumnPlacement, toolbarAnchorRow, type ToolbarCorner } from "./ToolbarCorner";

export type PopFlip = "up" | "down" | "left" | "right";

export function popFlipFor(corner: ToolbarCorner): PopFlip {
	if (isColumnPlacement(corner)) return corner === "left-edge" ? "right" : "left";
	return toolbarAnchorRow(corner) === "bottom" ? "up" : "down";
}

export interface Span {
	left: number;
	right: number;
}

export interface PopOffsetInput {
	strip: Span;
	button: Span;
	popWidth: number;
	pane: Span;
}

export function popRightOffset(input: PopOffsetInput): number {
	const { strip, button, popWidth, pane } = input;
	const centred = strip.right - button.right + (button.right - button.left - popWidth) / 2;
	const min = strip.right - pane.right;
	const max = strip.right - popWidth - pane.left;
	if (max < min) return max;
	return Math.min(Math.max(centred, min), max);
}

export interface VSpan {
	top: number;
	bottom: number;
}

export interface PopTopInput {
	strip: VSpan;
	button: VSpan;
	popHeight: number;
	pane: VSpan;
}

export function popTopOffset(input: PopTopInput): number {
	const { strip, button, popHeight, pane } = input;
	const centred = button.top - strip.top + (button.bottom - button.top - popHeight) / 2;
	const min = pane.top - strip.top;
	const max = pane.bottom - popHeight - strip.top;
	if (max < min) return min;
	return Math.min(Math.max(centred, min), max);
}
