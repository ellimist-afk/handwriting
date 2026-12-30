import { isOpaqueAttachment, type AttachmentData, type AttachmentRecord } from "./InkAttachments";
import type { InkStroke } from "../ink/Stroke";

export function wordGroups(list: readonly AttachmentData[], from: number, to: number, follows: (id: string) => boolean): string[] {
	if (!(to > from)) return [];
	const out: string[] = [];
	for (const a of list) {
		if (isOpaqueAttachment(a)) continue;
		const t = a.target;
		if (t.kind !== "range" || !(t.to > t.from) || !follows(a.id)) continue;
		if (from <= t.from && to >= t.to) out.push(a.id);
	}
	return out;
}

export interface WordTint {
	path: string;
	from: number;
	to: number;
	ids: readonly string[];
}

export function tintStillOn(t: WordTint, list: readonly AttachmentData[], follows: (id: string) => boolean): string[] {
	const on = new Set(wordGroups(list, t.from, t.to, follows));
	return t.ids.filter((id) => on.has(id));
}

const tints = new WeakMap<object, WordTint>();
const shown = new WeakMap<object, readonly string[]>();
const armed = new WeakSet<object>();

export function tintOf(o: object): WordTint | null {
	return tints.get(o) ?? null;
}

export function tintedIds(o: object): readonly string[] {
	const t = tints.get(o);
	return t ? (shown.get(o) ?? t.ids) : [];
}

export function setTint(o: object, tint: WordTint | null): boolean {
	const was = tints.get(o) ?? null;
	if (!was && !tint) return false;
	shown.delete(o);
	if (tint) tints.set(o, tint);
	else tints.delete(o);
	return true;
}

export function keepTintShown(o: object, ids: readonly string[]): boolean {
	const now = tintedIds(o);
	if (!tints.has(o) || (now.length === ids.length && now.every((id, i) => id === ids[i]))) return false;
	shown.set(o, ids);
	return true;
}

export function armWordPick(o: object, on: boolean): void {
	if (on) armed.add(o);
	else armed.delete(o);
}

export function takeWordPick(o: object): boolean {
	return armed.delete(o);
}

export interface WordCut {
	text: string;
	tie: string;
	marker: string | null;
	from: number;
	records: readonly AttachmentRecord[];
	strokes: readonly InkStroke[];
	fontRefPx: number | null;
	minted: readonly string[];
}

let wordCut: WordCut | null = null;

export function keepWordCut(c: WordCut | null): void {
	wordCut = c;
}

export function wordCutFor(text: string, tie: string, marker: string | null, held: ReadonlySet<string>): WordCut | null {
	const c = wordCut;
	if (!c || !tie || c.tie !== tie || c.text !== text || c.marker !== marker) return null;
	if (c.strokes.some((s) => held.has(s.id)) || c.minted.some((id) => held.has(id))) return null;
	return c;
}
