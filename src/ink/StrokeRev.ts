import { InkStroke } from "./Stroke";

const revs = new WeakMap<InkStroke, number>();

let ink = 0;

export function inkRevision(): number {
	return ink;
}

export function bumpInkRevision(): void {
	ink++;
}

let list = 0;

export function inkListRevision(): number {
	return list;
}

export function bumpInkListRevision(): void {
	list++;
}

export function strokeRev(stroke: InkStroke): number {
	return revs.get(stroke) ?? 0;
}

const sources = new WeakMap<InkStroke, InkStroke>();

export function markCopy(copy: InkStroke, of: InkStroke): void {
	sources.set(copy, sources.get(of) ?? of);
}

export function sourceOf(stroke: InkStroke): InkStroke {
	return sources.get(stroke) ?? stroke;
}

export function bumpStrokeRev(stroke: InkStroke): void {
	revs.set(stroke, (revs.get(stroke) ?? 0) + 1);
	ink++;
}

export function bumpCopyRev(copy: InkStroke): void {
	revs.set(copy, (revs.get(copy) ?? 0) + 1);
}
