import { Notice, Platform } from "obsidian";
import { airSwitchEnabled, setTipMode, takeAirSwitchHint, tipMode } from "./TipMode";
import { tl } from "../i18n/tl";

const AIR_HINT = tl("Click the pen button while hovering over the screen to switch pen and eraser.");

let state: "idle" | "pressed" | "spent" = "idle";

let lastStamp = Number.NEGATIVE_INFINITY;

export function sideButtonAirHover(pointerType: string, buttons: number, pressure: number, timeStamp: number): string | null {
	if (!Platform.isAndroidApp || pointerType !== "pen" || !airSwitchEnabled()) return null;
	if (timeStamp < lastStamp) return null;
	lastStamp = timeStamp;
	if ((buttons & 1) !== 0) {
		if (pressure > 0) state = "spent";
		else if (state === "idle") state = "pressed";
		return null;
	}
	if (buttons !== 0) return null;
	const was = state;
	state = "idle";
	if (was !== "pressed") return null;
	const from = tipMode();
	const to = from === "eraser" ? "nib" : "eraser";
	setTipMode(to);
	return `side button in the air: ${from} -> ${to}`;
}

export function sideButtonAirInterrupt(leave = false): string | null {
	const was = state;
	state = "spent";
	if (was !== "pressed") return null;
	if (leave && takeAirSwitchHint()) new Notice(AIR_HINT);
	return "side button held into a touch: no switch";
}

export function resetSideButtonAirForTest(): void {
	state = "idle";
	lastStamp = Number.NEGATIVE_INFINITY;
}
