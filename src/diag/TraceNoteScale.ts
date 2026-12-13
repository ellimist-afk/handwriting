/** The scale and zoom of the note under a pen trace row, through a lookup the bug report command sets. */
export type NoteScaleAt = { scale: number; zoom: number };

let lookup: (target: EventTarget | null) => NoteScaleAt | null = () => null;

export function setTraceNoteScale(fn: (target: EventTarget | null) => NoteScaleAt | null): void {
	lookup = fn;
}

export function traceNoteScale(target: EventTarget | null): NoteScaleAt | null {
	try {
		return lookup(target);
	} catch {
		// A trace row never stops the pen path; the row goes without.
		return null;
	}
}
