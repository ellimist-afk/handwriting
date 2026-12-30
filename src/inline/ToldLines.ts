import type { EditorView, ViewUpdate } from "@codemirror/view";

let missed = false;
export function tellLines(view: EditorView): boolean {
	try {
		const state = (view as unknown as { viewState?: { visibleRanges?: unknown } }).viewState;
		if (Array.isArray(state?.visibleRanges)) {
			state.visibleRanges = [];
			return true;
		}
	} catch { /* empty */ }
	if (!missed) console.warn("Handwriting: the editor's viewState.visibleRanges cannot be written; after a zoom, headings can stand as plain text until the page is scrolled");
	missed = true;
	return false;
}

const told = new WeakMap<EditorView, EditorView["visibleRanges"]>();
export function linesTold(view: EditorView, u?: ViewUpdate): void {
	if (!u || u.viewportChanged) told.set(view, view.visibleRanges);
}
export function rowTold(view: EditorView, pos: number): boolean {
	const was = told.get(view);
	return !was || was.some((r) => r.from <= pos && r.to >= pos);
}
export function linesUntold(view: EditorView): boolean {
	const was = told.get(view);
	if (!was) return false;
	const now = view.visibleRanges;
	return now.length > 0 && (was.length !== now.length || was.some((r, i) => r.from !== now[i]!.from || r.to !== now[i]!.to));
}
