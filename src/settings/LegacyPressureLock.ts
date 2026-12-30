import { pressureChoiceFrom, type HandwritingSettings } from "./SettingsModel";

export const LEGACY_PRESSURE_KEY = "handwriting-legacy-ink-pressure";
export const NO_FILE = "no settings file";
const PENDING = "pending";
const SET_ON = "pending, set on";
const SET_OFF = "pending, set off";

export interface LegacyPressureStore {
	load(key: string): unknown;
	save(key: string, value: string): void;
}

let store: LegacyPressureStore | null = null;

export function setLegacyPressureStore(s: LegacyPressureStore | null): void {
	store = s;
}

type Stored = boolean | typeof PENDING | typeof SET_ON | typeof SET_OFF | null;

function read(): Stored {
	let v: unknown = null;
	try {
		v = store?.load(LEGACY_PRESSURE_KEY) ?? null;
	} catch {
		return null;
	}
	if (v === true || v === "true") return true;
	if (v === false || v === "false") return false;
	if (v === PENDING) return PENDING;
	if (v === SET_ON) return SET_ON;
	if (v === SET_OFF) return SET_OFF;
	return null;
}

function write(v: Exclude<Stored, null>): void {
	try {
		store?.save(LEGACY_PRESSURE_KEY, String(v));
	} catch {
		/* empty */
	}
}

function from1420(raw: Partial<HandwritingSettings>): boolean {
	return raw.lastSeenVersion === "1.4.20" && raw.pressureSensitivity === true && typeof raw.pressureChoice !== "boolean";
}

export function takeLegacyPressureLock(
	raw: Partial<HandwritingSettings> | typeof NO_FILE | null,
	onMarkedPending?: () => void
): boolean | null {
	const stored = read();
	if (typeof stored === "boolean") return stored;
	if (stored === SET_ON || stored === SET_OFF) {
		const v = stored === SET_ON;
		write(v);
		return v;
	}
	if (stored === PENDING) return null;
	if (raw === NO_FILE) {
		write(PENDING);
		return null;
	}
	if (raw === null) return null;
	if (from1420(raw)) {
		write(PENDING);
		onMarkedPending?.();
		return null;
	}
	const v = pressureChoiceFrom(raw);
	write(v);
	return v;
}

export function lockOnSwitch(on: boolean): boolean | null {
	const stored = read();
	if (typeof stored === "boolean") return stored;
	if (stored === null) return null;
	write(on ? SET_ON : SET_OFF);
	return null;
}
