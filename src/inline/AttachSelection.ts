import { isOpaqueAttachment, type AttachmentData, type AttachmentRecord } from "./InkAttachments";
import type { InkStroke } from "../ink/Stroke";

/** The groups a double-clicked word takes: each range target that follows its text and lies wholly inside the selection. */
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

/** A word's tint: the note, the selected text and the groups tinted with it. Never written to the record. */
export interface WordTint {
	path: string;
	from: number;
	to: number;
	ids: readonly string[];
}

/** The tint's groups that wordGroups still finds on its word in this list: what shows tinted and what a key or a cut takes. */
export function tintStillOn(t: WordTint, list: readonly AttachmentData[], follows: (id: string) => boolean): string[] {
	const on = new Set(wordGroups(list, t.from, t.to, follows));
	return t.ids.filter((id) => on.has(id));
}

const tints = new WeakMap<object, WordTint>();
/** The tint's ids still on its word, as last read (keepTintShown); absent means all of them. */
const shown = new WeakMap<object, readonly string[]>();
/** Overlays whose next selection is a mouse double-click's word. */
const armed = new WeakSet<object>();

/** The tint shown on this overlay, or null. */
export function tintOf(o: object): WordTint | null {
	return tints.get(o) ?? null;
}

/** The tinted group ids on this overlay, none when no tint shows. */
export function tintedIds(o: object): readonly string[] {
	const t = tints.get(o);
	return t ? (shown.get(o) ?? t.ids) : [];
}

/** Sets or clears the tint; true when it changed. */
export function setTint(o: object, tint: WordTint | null): boolean {
	const was = tints.get(o) ?? null;
	if (!was && !tint) return false;
	shown.delete(o);
	if (tint) tints.set(o, tint);
	else tints.delete(o);
	return true;
}

/** Keeps the tinted ids shown; true when they changed. */
export function keepTintShown(o: object, ids: readonly string[]): boolean {
	const now = tintedIds(o);
	if (!tints.has(o) || (now.length === ids.length && now.every((id, i) => id === ids[i]))) return false;
	shown.set(o, ids);
	return true;
}

/** Arms or disarms the word pick for the overlay's next selection. */
export function armWordPick(o: object, on: boolean): void {
	if (on) armed.add(o);
	else armed.delete(o);
}

/** Whether the word pick was armed; disarms it. */
export function takeWordPick(o: object): boolean {
	return armed.delete(o);
}

/** A tinted word cut with its ink: what a paste of the cut's own clipboard brings, in its note or another. */
export interface WordCut {
	text: string;
	/** The id the cut left on the clipboard beside its text. */
	tie: string;
	/** The ink clipboard's marker at the cut. */
	marker: string | null;
	/** Where the cut text started: each record's target sits at the same place in the pasted text. */
	from: number;
	records: readonly AttachmentRecord[];
	strokes: readonly InkStroke[];
	/** The font size the cut note's ink was held at (its fontRefPx), null when unknown: a paste scales by it as the ink paste does. */
	fontRefPx: number | null;
	/** The stroke ids every paste of this cut put in, in any note, under any name. */
	minted: readonly string[];
}

let wordCut: WordCut | null = null;

export function keepWordCut(c: WordCut | null): void {
	wordCut = c;
}

/** The cut a paste of `text` carrying `tie` brings back, or null for a text-only paste; `held`: the note's record ids. */
export function wordCutFor(text: string, tie: string, marker: string | null, held: ReadonlySet<string>): WordCut | null {
	const c = wordCut;
	if (!c || !tie || c.tie !== tie || c.text !== text || c.marker !== marker) return null;
	if (c.strokes.some((s) => held.has(s.id)) || c.minted.some((id) => held.has(id))) return null;
	return c;
}
