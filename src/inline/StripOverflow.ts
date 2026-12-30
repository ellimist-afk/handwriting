export interface StripItem {
	id: string;
	width: number;
}

export interface OverflowInput {
	available: number;
	fixed: number;
	items: readonly StripItem[];
	chevron: number;
	demote: readonly string[];
}

export interface OverflowPlan {
	moved: string[];
	chevron: boolean;
	fits: boolean;
}

export function overflowPlan(input: OverflowInput): OverflowPlan {
	const { available, fixed, items, chevron, demote } = input;
	const width = (id: string): number => items.find((i) => i.id === id)?.width ?? 0;
	let total = fixed;
	for (const item of items) total += item.width;
	if (total <= available) return { moved: [], chevron: false, fits: true };
	const budget = available - chevron;
	const order: string[] = [];
	for (const id of demote) {
		if (total <= budget) break;
		if (!items.some((i) => i.id === id)) continue;
		order.push(id);
		total -= width(id);
	}
	return { moved: order.reverse(), chevron: true, fits: total <= budget };
}

export function gridColumns(cells: number, perLine: number): number {
	if (cells <= 0 || perLine <= 1) return 1;
	if (cells <= perLine) return cells;
	const lines = Math.ceil(cells / perLine);
	return Math.ceil(cells / lines);
}

export interface ColumnItem {
	id: string;
	height: number;
}

export interface ColumnInput {
	available: number;
	fixed: number;
	fixedCells: number;
	items: readonly ColumnItem[];
	cell: number;
	gap: number;
	demote: readonly string[];
	maxColumns?: number;
}

export interface ColumnPlan {
	columns: number;
	rows: number;
	moved: string[];
	chevron: boolean;
	fits: boolean;
}

export function columnPlan(input: ColumnInput): ColumnPlan {
	const { available, fixed, fixedCells, items, cell, gap, demote } = input;
	let total = fixed;
	for (const item of items) total += item.height;
	if (available <= 0 || total <= available) return { columns: 1, rows: 0, moved: [], chevron: false, fits: true };
	const perColumn = Math.max(1, Math.floor((available + gap) / (cell + gap)));
	const rowsFor = (cells: number) => Math.ceil(cells / 2);
	let kept = items.length;
	if (rowsFor(fixedCells + kept) <= perColumn) {
		return { columns: 2, rows: rowsFor(fixedCells + kept), moved: [], chevron: false, fits: true };
	}
	const order: string[] = [];
	for (const id of demote) {
		if (rowsFor(fixedCells + 1 + kept) <= perColumn) break;
		if (!items.some((i) => i.id === id)) continue;
		order.push(id);
		kept -= 1;
	}
	const cells = fixedCells + 1 + kept;
	const moved = order.reverse();
	if (rowsFor(cells) <= perColumn) return { columns: 2, rows: rowsFor(cells), moved, chevron: true, fits: true };
	const rowsFit = Math.floor((available + gap) / (cell + gap));
	const widest = Math.max(2, Math.min(cells, input.maxColumns ?? cells));
	const columns = rowsFit >= 1 ? Math.min(widest, Math.ceil(cells / rowsFit)) : widest;
	const rows = Math.ceil(cells / columns);
	return { columns, rows, moved, chevron: true, fits: rowsFit >= 1 && rows <= rowsFit };
}
