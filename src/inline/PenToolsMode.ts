import { timerHost } from "../util/RuntimeScheduler";

import { clearToolPicked, disarmMouseInkQuietly, mouseActsAsPen } from "./MouseInk";

export type PenToolsMode = "auto" | "show" | "hide";

export const PEN_TOOLS_MODES: readonly PenToolsMode[] = ["auto", "show", "hide"];

let mode: PenToolsMode = "auto";
let penSeen = false;
let penHardware = false;
let penHardwareEver = false;

let persistPenHardwareSeen: (() => void) | null = null;

export function setPersistPenHardwareSeen(fn: (() => void) | null): void {
	persistPenHardwareSeen = fn;
}

const PEN_HARDWARE_SEEN_KEY = "handwriting-device-pen-hardware-seen";

export interface PenHardwareStore {
	load(key: string): string | boolean | null;
	save(key: string, value: string): void;
}

let penHardwareStore: PenHardwareStore | null = null;

export function setPenHardwareStore(s: PenHardwareStore | null): void {
	penHardwareStore = s;
}

export function persistPenHardwareSeenToStore(): void {
	try {
		penHardwareStore?.save(PEN_HARDWARE_SEEN_KEY, "true");
	} catch {
		/* empty */
	}
}

export function restorePenHardwareEverSeenFromStore(): void {
	let stored: string | boolean | null = null;
	try {
		stored = penHardwareStore?.load(PEN_HARDWARE_SEEN_KEY) ?? null;
	} catch {
		return;
	}
	if (stored === "true" || stored === true) restorePenHardwareEverSeen();
}

type PenToolsListener = () => void;
const listeners = new Set<PenToolsListener>();

export function onPenToolsChanged(listener: PenToolsListener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function announce(): void {
	for (const listener of [...listeners]) {
		try {
			listener();
		} catch (err) {
			console.error("[handwriting] pen tools listener failed", err);
		}
	}
}

export function getPenToolsMode(): PenToolsMode {
	return mode;
}

export function setPenToolsMode(m: PenToolsMode): void {
	if (mode === m) return;
	mode = m;
	announce();
}

export function normalizePenToolsMode(raw: unknown): PenToolsMode {
	return raw === "show" || raw === "hide" ? raw : "auto";
}

export function nextPenToolsMode(cur: PenToolsMode): PenToolsMode {
	const i = PEN_TOOLS_MODES.indexOf(cur);
	return PEN_TOOLS_MODES[(i + 1) % PEN_TOOLS_MODES.length] ?? "auto";
}

export function markPenSeen(): void {
	if (penSeen) return;
	penSeen = true;
	announce();
}

export function penSeenThisSession(): boolean {
	return penSeen;
}

export function markPenHardwareSeen(): void {
	penHardware = true;
	const firstEver = !penHardwareEver;
	penHardwareEver = true;
	markPenSeen();
	if (firstEver) schedulePersistPenHardwareSeen();
}

let persistScheduled = false;

function schedulePersistPenHardwareSeen(): void {
	if (persistScheduled) return;
	persistScheduled = true;
	timerHost().setTimeout(() => {
		try {
			persistPenHardwareSeen?.();
		} catch (err) {
			console.error("[handwriting] persisting the pen hardware latch failed", err);
		}
	}, 0);
}

export function restorePenHardwareEverSeen(): void {
	if (penHardwareEver) return;
	penHardwareEver = true;
	announce();
}

export function penHardwareSeen(): boolean {
	return penHardware;
}

export function penHardwareEverSeen(): boolean {
	return penHardwareEver;
}

export function deviceHasNeverSeenAPen(): boolean {
	return !penHardwareEverSeen();
}

export function shouldRaiseStripOnPenOff(hardwareSeen: boolean): boolean {
	return hardwareSeen;
}

export function clearPenHardwareSeen(): void {
	penHardware = false;
	if (penHardwareEver) clearToolPicked();
}

export function releaseMouseInkQuietly(): void {
	disarmMouseInkQuietly();
	penHardware = false;
	clearToolPicked();
}

export function pointerRaisesPenTools(pointerType?: string): boolean {
	return pointerType === "pen" || mouseActsAsPen(pointerType);
}

export function penToolsVisible(m: PenToolsMode, isMobile: boolean, seen: boolean): boolean {
	if (m === "show") return true;
	if (m === "hide") return false;
	return isMobile || seen;
}

export function resetPenToolsForTest(): void {
	mode = "auto";
	penSeen = false;
	penHardware = false;
	penHardwareEver = false;
	persistScheduled = false;
	persistPenHardwareSeen = null;
	penHardwareStore = null;
	listeners.clear();
}

export function penToolsListenerCountForTest(): number {
	return listeners.size;
}
