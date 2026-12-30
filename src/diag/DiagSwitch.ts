let enabled = false;
let recordingEpoch = 0;

export function diagnosticsEnabled(): boolean {
	return enabled;
}

export function diagnosticsEpoch(): number {
	return recordingEpoch;
}

let onChanged: (() => void) | null = null;

export function setDiagnosticsChangedListener(fn: (() => void) | null): void {
	onChanged = fn;
}

let onRecording: ((on: boolean) => void) | null = null;

export function setDiagnosticsRecordingHook(fn: ((on: boolean) => void) | null): void {
	onRecording = fn;
	fn?.(enabled);
}

export function setDiagnosticsEnabled(on: boolean): void {
	if (enabled === on) return;
	if (on) recordingEpoch++;
	enabled = on;
	onRecording?.(on);
	onChanged?.();
}

export function endRecordingForReport(): boolean {
	if (!enabled) return false;
	enabled = false;
	onRecording?.(false);
	onChanged?.();
	return true;
}

export function endRecordingIfCurrent(epoch: number): boolean {
	if (epoch !== recordingEpoch) return false;
	if (enabled) {
		enabled = false;
		onRecording?.(false);
		onChanged?.();
	}
	return true;
}

export const DIAG_OFF_NOTE =
	"Handwriting diagnostics are off. Run 'Diagnostics: begin recording', reproduce, then copy again.";
