import type { TipMode } from "./TipMode";

export const FINGER_INK_PRESSURE = 0.5;

export interface FingerInkState {
	isIosApp: boolean;
	isPhone: boolean;
	toolPicked: boolean;
	penInkEnabled: boolean;
	tipMode: TipMode;
	tool: string;
}

export function fingerInkEligible(state: FingerInkState): boolean {
	return (
		state.isIosApp &&
		state.isPhone &&
		state.toolPicked &&
		state.penInkEnabled &&
		state.tipMode === "nib" &&
		(state.tool === "pen" || state.tool === "highlighter")
	);
}
