import { DEFAULT_TOOLBAR_CORNER, isColumnPlacement, isMiddleAnchor } from "./ToolbarCorner";
import type { ToolbarCorner } from "./ToolbarCorner";

export interface Box {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface ClearanceInput {
	corner: ToolbarCorner;
	strip: Box;
	actions: Box | null;
	pane: Box;
	gap: number;
	zoomBar?: Box | null;
	bands?: (Box | null)[];
}

export interface Clearance {
	x: number;
	y: number;
}

const NONE: Clearance = { x: 0, y: 0 };

export function stripClearance(input: ClearanceInput): Clearance {
	const { corner, strip, actions, gap } = input;
	const bands = input.bands ?? [];
	if (isColumnPlacement(corner)) return belowClearance(strip, [actions, input.zoomBar ?? null, ...bands], gap);
	const side = actionsClearance(input);
	const moved = { left: strip.left + side.x, right: strip.right + side.x, top: strip.top + side.y, bottom: strip.bottom + side.y };
	if (!bands.some((band) => hasArea(band) && overlaps(moved, band))) return side;
	return belowClearance(strip, [actions, ...bands], gap);
}

function overlaps(a: Box, b: Box): boolean {
	return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function actionsClearance(input: ClearanceInput): Clearance {
	const { corner, strip, actions, pane, gap } = input;
	if (isColumnPlacement(corner) || !actions) return NONE;
	if (actions.right - actions.left <= 0 || actions.bottom - actions.top <= 0) return NONE;
	const overlapsX = strip.left < actions.right && actions.left < strip.right;
	const overlapsY = strip.top < actions.bottom && actions.top < strip.bottom;
	if (!overlapsX || !overlapsY) return NONE;
	const away = isMiddleAnchor(corner)
		? actions.left + actions.right >= strip.left + strip.right
		: corner.endsWith("right");
	const dx = away
		? -(strip.right - actions.left + gap)
		: actions.right - strip.left + gap;
	const fits =
		strip.left + dx >= pane.left - 0.5 && strip.right + dx <= pane.right + 0.5;
	if (fits) return { x: dx, y: 0 };
	return { x: 0, y: actions.bottom - strip.top + gap };
}

export interface ColumnInput {
	corner: ToolbarCorner;
	strip: Box;
	column: Box | null;
	pane: Box;
	gap: number;
}

export function columnClearance(input: ColumnInput): Clearance {
	const { corner, strip, column, pane, gap } = input;
	if (corner !== DEFAULT_TOOLBAR_CORNER || !column) return NONE;
	if (column.right - column.left <= 0 || column.bottom - column.top <= 0) return NONE;
	const overlapsX = strip.left < column.right && column.left - gap < strip.right;
	const overlapsY = strip.top < column.bottom && column.top < strip.bottom;
	if (!overlapsX || !overlapsY) return NONE;
	const dx = column.left - gap - strip.right;
	if (strip.left + dx >= pane.left - 0.5) return { x: dx, y: 0 };
	const dy = column.bottom + gap - strip.top;
	if (strip.bottom + dy <= pane.bottom + 0.5) return { x: 0, y: dy };
	return NONE;
}

export interface BarInput {
	corner: ToolbarCorner;
	strip: Box;
	bars: readonly (Box | null)[];
	pane: Box;
	gap: number;
}

export function barClearance(input: BarInput): Clearance {
	const { corner, strip, pane, gap } = input;
	if (corner === DEFAULT_TOOLBAR_CORNER || isColumnPlacement(corner)) return NONE;
	const bars = input.bars.filter(hasArea);
	const meets = (bar: Box, dy: number) =>
		strip.left < bar.right && bar.left < strip.right && strip.top + dy < bar.bottom && bar.top < strip.bottom + dy;
	if (!bars.some((bar) => meets(bar, 0))) return NONE;
	const away = (up: boolean): number | null => {
		let dy = 0;
		for (const bar of [...bars].sort((a, b) => (up ? b.bottom - a.bottom : a.top - b.top))) {
			if (meets(bar, dy)) dy = up ? bar.top - gap - strip.bottom : bar.bottom + gap - strip.top;
		}
		const inPane = strip.top + dy >= pane.top - 0.5 && strip.bottom + dy <= pane.bottom + 0.5;
		return inPane && !bars.some((bar) => meets(bar, dy)) ? dy : null;
	};
	const moves = [away(true), away(false)].filter((dy): dy is number => dy !== null);
	if (moves.length === 0) return NONE;
	return { x: 0, y: moves.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)) };
}

export function canvasClearance(input: BarInput): Clearance {
	if (input.corner !== DEFAULT_TOOLBAR_CORNER) return barClearance(input);
	const move = { x: 0, y: 0 };
	for (const column of input.bars) {
		const { strip } = input;
		const at = { left: strip.left + move.x, right: strip.right + move.x, top: strip.top + move.y, bottom: strip.bottom + move.y };
		const step = columnClearance({ corner: input.corner, strip: at, column, pane: input.pane, gap: input.gap });
		move.x += step.x;
		move.y += step.y;
	}
	return move;
}

export function topBars<T extends Box>(bars: readonly T[], pane: Box): T[] {
	return bars.filter((bar) => hasArea(bar) && bar.top < (pane.top + pane.bottom) / 2);
}

function hasArea(box: Box | null): box is Box {
	return box !== null && box.right - box.left > 0 && box.bottom - box.top > 0;
}

export function columnBudgetTop(strip: Box, pane: Box, obstacles: (Box | null)[], gap: number, inset: number): number {
	let top = inset;
	for (const box of obstacles) {
		if (!hasArea(box)) continue;
		if (!(strip.left < box.right && box.left < strip.right)) continue;
		top = Math.max(top, box.bottom - pane.top + gap);
	}
	return top;
}

function belowClearance(strip: Box, obstacles: (Box | null)[], gap: number): Clearance {
	let y = 0;
	const inTheWay = obstacles.filter(hasArea).sort((a, b) => a.top - b.top);
	for (const box of inTheWay) {
		const top = strip.top + y;
		const bottom = strip.bottom + y;
		const overlapsX = strip.left < box.right && box.left < strip.right;
		const overlapsY = top < box.bottom && box.top < bottom;
		if (overlapsX && overlapsY) y = box.bottom - strip.top + gap;
	}
	return y === 0 ? NONE : { x: 0, y };
}
