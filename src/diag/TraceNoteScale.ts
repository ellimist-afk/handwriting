export type NoteScaleAt = { scale: number; zoom: number };

let lookup: (target: EventTarget | null) => NoteScaleAt | null = () => null;

export function setTraceNoteScale(fn: (target: EventTarget | null) => NoteScaleAt | null): void {
	lookup = fn;
}

export function traceNoteScale(target: EventTarget | null): NoteScaleAt | null {
	try {
		return lookup(target);
	} catch {
		return null;
	}
}
