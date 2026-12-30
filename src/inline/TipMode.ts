import { markToolPicked } from "./MouseInk";

export type TipMode = "nib" | "eraser" | "lasso" | "space" | "pan";

let mode: TipMode = "nib";
let sideButtonErases = false;

export function setSideButtonErases(enabled: boolean): void {
	sideButtonErases = enabled;
}

export function sideButtonErasesEnabled(): boolean {
	return sideButtonErases;
}

export interface SideButtonStore {
	load(key: string): unknown;
	save(key: string, value: string): void;
	defaultErases: boolean;
}

export const SIDE_BUTTON_ERASES_KEY = "handwriting-side-button-erases";
let sideButtonStore: SideButtonStore | null = null;

export function setSideButtonStore(store: SideButtonStore | null): void {
	sideButtonStore = store;
}

export function restoreSideButtonErases(): void {
	let stored: unknown;
	try {
		stored = sideButtonStore?.load(SIDE_BUTTON_ERASES_KEY);
	} catch {
		/* empty */
	}
	setSideButtonErases(stored === true || stored === "true" ? true
		: stored === false || stored === "false" ? false
			: sideButtonStore?.defaultErases ?? false);
	let air: unknown;
	try {
		air = sideButtonStore?.load(AIR_SWITCH_KEY);
	} catch {
		/* empty */
	}
	airSwitch = !(air === false || air === "false");
}

export const AIR_SWITCH_KEY = "handwriting-side-button-air-switch";
let airSwitch = true;

export function airSwitchEnabled(): boolean {
	return airSwitch;
}

export function saveAirSwitch(enabled: boolean): void {
	airSwitch = enabled;
	try {
		sideButtonStore?.save(AIR_SWITCH_KEY, String(enabled));
	} catch {
		/* empty */
	}
}

export const AIR_HINT_SHOWN_KEY = "handwriting-side-button-air-hint-shown";
let airHintShownThisSession = false;

export function takeAirSwitchHint(): boolean {
	if (!airSwitch || airHintShownThisSession) return false;
	airHintShownThisSession = true;
	let shown: unknown;
	try {
		shown = sideButtonStore?.load(AIR_HINT_SHOWN_KEY);
	} catch {
		/* empty */
	}
	if (shown === true || shown === "true") return false;
	try {
		sideButtonStore?.save(AIR_HINT_SHOWN_KEY, "true");
	} catch {
		/* empty */
	}
	return true;
}

export function saveSideButtonErases(enabled: boolean): void {
	setSideButtonErases(enabled);
	try {
		sideButtonStore?.save(SIDE_BUTTON_ERASES_KEY, String(enabled));
	} catch {
		/* empty */
	}
}

let listener: (() => void) | null = null;

export function setTipModeListener(fn: (() => void) | null): void {
	listener = fn;
}

export function tipMode(): TipMode {
	return mode;
}

export function tipModeHeld(): boolean {
	return mode !== "nib";
}

export function setTipMode(next: TipMode): void {
	if (mode === next) return;
	mode = next;
	markToolPicked();
	listener?.();
}

export function toggleTipMode(kind: Exclude<TipMode, "nib">, on: boolean): void {
	if (on) setTipMode(kind);
	else if (mode === kind) setTipMode("nib");
}

export function releaseTipMode(): void {
	setTipMode("nib");
}

export type PenContactIntent = "erase" | "lasso" | "pan" | "space" | "ink";

export function penContactIntent(buttons: number, button: number, m: TipMode): PenContactIntent {
	if ((buttons & 32) !== 0 || button === 5 || m === "eraser") return "erase";
	if (sideButtonErases && (buttons & 2) !== 0) return "erase";
	if ((buttons & 2) !== 0 || m === "lasso") return "lasso";
	if (m === "pan") return "pan";
	if (m === "space") return "space";
	return "ink";
}

export function resetTipModeForTest(): void {
	sideButtonStore = null;
	sideButtonErases = false;
	airSwitch = true;
	airHintShownThisSession = false;
	mode = "nib";
	listener = null;
}
