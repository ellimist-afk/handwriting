export interface ScrollCarry {
	readonly target: number;
	readonly written: number;
}

export interface ScrollAxis {
	readonly offset: number;
	readonly range: number;
}

export interface ScrollCarryStep {
	readonly carry: ScrollCarry;
	readonly moved: boolean;
	readonly adopted: boolean;
}

export function scrollGrid(layoutPerScreenPx: number): number {
	return Number.isFinite(layoutPerScreenPx) && layoutPerScreenPx > 1 ? layoutPerScreenPx : 1;
}

export function carryFrom(offset: number): ScrollCarry {
	return { target: offset, written: offset };
}

export function carryStep(carry: ScrollCarry, axis: ScrollAxis, step: number, grid: number): ScrollCarryStep {
	const adopted = Math.abs(axis.offset - carry.written) > grid;
	const from = adopted ? axis.offset : carry.target;
	const top = Number.isFinite(axis.range) ? Math.max(0, axis.range) : Infinity;
	const target = Math.min(top, Math.max(0, from + step));
	return { carry: { target, written: target }, moved: target !== from, adopted };
}

export function carryPinned(step: ScrollCarryStep, offset: number, grid: number): boolean {
	return !step.moved && Math.abs(offset - step.carry.target) <= grid;
}
