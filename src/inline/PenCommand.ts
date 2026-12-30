import { markToolPicked, toolIsLit } from "./MouseInk";
import { penInkEnabled, setPenInk } from "./PenInk";
import { penHardwareSeen } from "./PenToolsMode";

export interface PenCommandHost {
	tool(): string;
	tipMode(): boolean;
	pickPen(): void;
	afterFlip(on: boolean): void;
}

export function penIsLit(h: PenCommandHost): boolean {
	return anyToolLit() && h.tool() === "pen" && !h.tipMode();
}

function anyToolLit(): boolean {
	return toolIsLit(penInkEnabled()) || (penInkEnabled() && penHardwareSeen());
}

export function keyboardOnOff(h: PenCommandHost): boolean {
	if (anyToolLit()) {
		setPenInk(false);
		h.afterFlip(false);
		return false;
	}
	setPenInk(true);
	markToolPicked();
	h.afterFlip(true);
	return true;
}

export function penOnOff(h: PenCommandHost): boolean {
	if (penIsLit(h)) {
		setPenInk(false);
		h.afterFlip(false);
		return false;
	}
	setPenInk(true);
	h.pickPen();
	h.afterFlip(true);
	return true;
}

export function togglePenInput(h: PenCommandHost): boolean {
	const on = !penInkEnabled();
	setPenInk(on);
	h.afterFlip(on);
	return on;
}
