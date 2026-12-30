import { clearToolPicked } from "./MouseInk";

let enabled = true;

export function penInkEnabled(): boolean {
	return enabled;
}

export function setPenInk(on: boolean): void {
	enabled = on;
	if (!on) clearToolPicked();
}

export function resetPenInkForTest(): void {
	enabled = true;
}
