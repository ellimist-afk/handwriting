export type NoteZoomControlsMode = "auto" | "show" | "hide";

export const NOTE_ZOOM_CONTROLS_MODES: readonly NoteZoomControlsMode[] = ["auto", "show", "hide"];

let mode: NoteZoomControlsMode = "auto";

type NoteZoomControlsListener = () => void;
const listeners = new Set<NoteZoomControlsListener>();

export function onNoteZoomControlsChanged(listener: NoteZoomControlsListener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function announce(): void {
	for (const listener of [...listeners]) {
		try {
			listener();
		} catch (err) {
			console.error("[handwriting] note zoom controls listener failed", err);
		}
	}
}

export function getNoteZoomControlsMode(): NoteZoomControlsMode {
	return mode;
}

export function setNoteZoomControlsMode(m: NoteZoomControlsMode): void {
	if (mode === m) return;
	mode = m;
	announce();
}

export function normalizeNoteZoomControlsMode(raw: unknown): NoteZoomControlsMode {
	return raw === "show" || raw === "hide" ? raw : "auto";
}

export function nextNoteZoomControlsMode(cur: NoteZoomControlsMode): NoteZoomControlsMode {
	const i = NOTE_ZOOM_CONTROLS_MODES.indexOf(cur);
	return NOTE_ZOOM_CONTROLS_MODES[(i + 1) % NOTE_ZOOM_CONTROLS_MODES.length] ?? "auto";
}

export function noteZoomControlsVisible(m: NoteZoomControlsMode): boolean {
	if (m === "show") return true;
	if (m === "hide") return false;
	return true;
}

let canvasEnabled = true;

export function getZoomBarCanvasEnabled(): boolean {
	return canvasEnabled;
}

export function setZoomBarCanvasEnabled(on: boolean): void {
	if (canvasEnabled === on) return;
	canvasEnabled = on;
	announce();
}

export function noteZoomControlsVisibleWithCanvas(m: NoteZoomControlsMode, canvasHere: boolean): boolean {
	return canvasHere && noteZoomControlsVisible(m);
}

let regularZoomOn = false;

export function getRegularNoteZoomOn(): boolean {
	return regularZoomOn;
}

export function setRegularNoteZoomOn(on: boolean): void {
	if (regularZoomOn === on) return;
	regularZoomOn = on;
	announce();
}

let regularMode: NoteZoomControlsMode = "hide";

export function getRegularNoteZoomBarMode(): NoteZoomControlsMode {
	return regularMode;
}

export function setRegularNoteZoomBarMode(m: NoteZoomControlsMode): void {
	if (regularMode === m) return;
	regularMode = m;
	announce();
}

export function normalizeRegularNoteZoomBarMode(raw: unknown): NoteZoomControlsMode {
	return raw === "show" || raw === "auto" ? raw : "hide";
}

export function noteZoomBarMode(canvasHere: boolean): NoteZoomControlsMode {
	return canvasHere ? mode : regularMode;
}

export function noteZoomBarStepsAside(canvasHere: boolean): boolean {
	return noteZoomBarMode(canvasHere) === "auto";
}

export function noteZoomBarVisible(canvasHere: boolean): boolean {
	if (canvasHere) return noteZoomControlsVisible(mode);
	return regularZoomOn && noteZoomControlsVisible(regularMode);
}

export function resetNoteZoomControlsForTest(): void {
	mode = "auto";
	regularMode = "hide";
	regularZoomOn = false;
	canvasEnabled = true;
	listeners.clear();
}

export function noteZoomControlsListenerCountForTest(): number {
	return listeners.size;
}
