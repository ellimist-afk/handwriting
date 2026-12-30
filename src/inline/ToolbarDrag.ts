import {
	TOOLBAR_COLUMNS,
	TOOLBAR_CORNERS,
	isColumnPlacement,
	toolbarAnchorColumn,
	toolbarAnchorRow,
} from "./ToolbarCorner";
import type { ToolbarCorner } from "./ToolbarCorner";

export interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface Point {
	x: number;
	y: number;
}

export interface Size {
	width: number;
	height: number;
}

export const DRAG_THRESHOLD_PX = 6;

export const TOOLBAR_ANCHOR_INSET_PX = 8;

export function dragPassedThreshold(dx: number, dy: number): boolean {
	return dx * dx + dy * dy > DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX;
}

export function anchorRestingCentre(
	corner: ToolbarCorner,
	pane: Box,
	size: Size,
	inset: number
): Point {
	if (isColumnPlacement(corner)) {
		const x = corner === "left-edge"
			? pane.left + inset + size.width / 2
			: pane.right - inset - size.width / 2;
		return { x, y: (pane.top + pane.bottom) / 2 };
	}
	const column = toolbarAnchorColumn(corner);
	const row = toolbarAnchorRow(corner);
	const x = column === "left"
		? pane.left + inset + size.width / 2
		: column === "right"
			? pane.right - inset - size.width / 2
			: (pane.left + pane.right) / 2;
	const y = row === "top"
		? pane.top + inset + size.height / 2
		: row === "bottom"
			? pane.bottom - inset - size.height / 2
			: (pane.top + pane.bottom) / 2;
	return { x, y };
}

export interface NearestAnchorInput {
	centre: Point;
	pane: Box;
	size: Size;
	inset: number;
	current: ToolbarCorner;
	panel?: number;
}

export function nearestAnchor(input: NearestAnchorInput): ToolbarCorner {
	const { centre, pane, size, inset, current, panel } = input;
	const own = anchorRestingCentre(current, pane, size, inset).x;
	const distanceTo = (corner: ToolbarCorner): number => {
		const at = anchorRestingCentre(corner, pane, size, inset);
		const other = panel && at.x !== own ? 24 * 24 : 0;
		if (panel) at.x = Math.max(at.x, pane.left + panel + inset + size.width / 2);
		const dx = at.x - centre.x;
		const dy = at.y - centre.y;
		return dx * dx + dy * dy + other;
	};
	let best = current;
	let bestDistance = distanceTo(current);
	const family: readonly ToolbarCorner[] = isColumnPlacement(current) ? TOOLBAR_COLUMNS : TOOLBAR_CORNERS;
	for (const corner of family) {
		const d = distanceTo(corner);
		if (d < bestDistance) {
			best = corner;
			bestDistance = d;
		}
	}
	return best;
}
