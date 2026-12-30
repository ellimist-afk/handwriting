const REFERENCE_MAX = 0.55;
const GAIN_CAP = 3;
const STORAGE_KEY = "handwriting-device-pressure-max";

export const IOS_WEBKIT_CEILING = 0.24;

let deviceMax = 0;
let assumedMax = 0;

export interface PressureStore {
	load(key: string): string | null;
	save(key: string, value: string): void;
}

let store: PressureStore | null = null;

export function setPressureStore(s: PressureStore | null): void {
	store = s;
}

function readStored(): number {
	try {
		const raw = store?.load(STORAGE_KEY);
		if (raw === null || raw === undefined) return 0;
		const v = Number(raw);
		return Number.isFinite(v) && v > 0 && v <= 1 ? v : 0;
	} catch {
		return 0;
	}
}

function writeStored(v: number): void {
	try {
		store?.save(STORAGE_KEY, String(v));
	} catch {
		/* empty */
	}
}

export function initPressureGain(coldStartMax = 0): void {
	deviceMax = readStored();
	assumedMax = coldStartMax;
}

export function strokeGain(): number {
	const max = deviceMax > 0 ? deviceMax : assumedMax;
	if (max <= 0) return 1;
	return Math.min(GAIN_CAP, Math.max(1, REFERENCE_MAX / max));
}

export function resetPressureCalibration(): void {
	deviceMax = 0;
	try {
		store?.save(STORAGE_KEY, "");
	} catch {
		/* empty */
	}
}

export function observeStrokeMax(rawMax: number): void {
	if (!Number.isFinite(rawMax) || rawMax <= 0 || rawMax > 1) return;
	if (rawMax > deviceMax) {
		deviceMax = rawMax;
		writeStored(rawMax);
	}
}

export function resetPressureGainForTest(max = 0, assumed = 0): void {
	deviceMax = max;
	assumedMax = assumed;
}
