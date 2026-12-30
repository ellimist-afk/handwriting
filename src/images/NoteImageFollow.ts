import type { AttachmentData, AttachmentRecord, AttachmentTarget, OpaqueAttachment } from "../inline/InkAttachments";
import type { ImageData } from "../model/PageData";

type Delta = { dx: number; dy: number };
type Ref = { x: number; y: number };
type Base = { v: 3; id: string; ref: Ref; shown?: Delta };
export type Ride = Base & { strokeIds: string[]; target: { kind: "image"; image: string } };
export type Pin = Base & { image: string; target: AttachmentTarget; layout: AttachmentRecord["layout"]; probe: AttachmentRecord["probe"] };
export type Tie = Ride | Pin;

export function isRide(t: Tie): t is Ride {
	return t.target.kind === "image";
}
export type Reader = { groupOffset(id: string): Delta | null };
export const still = { dx: 0, dy: 0 };
const point = (p: unknown): p is Ref => !!p && typeof p === "object" && "x" in p && "y" in p && Number.isFinite(p.x) && Number.isFinite(p.y);

export function tie(a: AttachmentData): Tie | undefined {
	if (!("opaque" in a)) return;
	const r = a.raw, t = r.target;
	if (r.v !== 3 || r.id !== a.id || !point(r.ref) || !t || typeof t !== "object" || !("kind" in t)) return;
	if (r.shown !== undefined) {
		const s = r.shown;
		if (!s || typeof s !== "object" || !("dx" in s && "dy" in s) || !Number.isFinite(s.dx) || !Number.isFinite(s.dy)) return;
	}
	if (t.kind === "image" && "image" in t && typeof t.image === "string" && Array.isArray(r.strokeIds) &&
		r.strokeIds.length && r.strokeIds.every(id => typeof id === "string" && id)) return r as Ride;
	if ((t.kind === "range" || t.kind === "paragraph") && typeof r.image === "string" && r.image &&
		"from" in t && "to" in t && typeof t.from === "number" && Number.isSafeInteger(t.from) && t.from >= 0 &&
		typeof t.to === "number" && Number.isSafeInteger(t.to) && t.to >= t.from &&
		"text" in t && typeof t.text === "string" && "before" in t && typeof t.before === "string" &&
		"after" in t && typeof t.after === "string" && point(r.probe) && "id" in r.probe && typeof r.probe.id === "string" &&
		r.layout && typeof r.layout === "object" && "width" in r.layout && "font" in r.layout &&
		Number.isFinite(r.layout.width) && Number.isFinite(r.layout.font)) return r as Pin;
}

export function textTie(a: AttachmentData): Pin | AttachmentRecord | undefined {
	if (!("opaque" in a)) return a;
	const t = tie(a);
	return t && !isRide(t) ? t : undefined;
}

export function hasOwner(list: readonly AttachmentData[], ids: readonly string[]): boolean {
	const picked = new Set(ids);
	return list.some(a => {
		if (!("opaque" in a)) return a.strokeIds.some(id => picked.has(id));
		const t = tie(a);
		return t && isRide(t) && t.strokeIds.some(id => picked.has(id));
	});
}

export function packed(t: Tie): OpaqueAttachment {
	return { opaque: true, id: t.id, raw: { ...t } };
}

export function ties(list: readonly AttachmentData[]): Tie[] {
	const out: Tie[] = [];
	for (const a of list) {
		const t = tie(a);
		if (t) out.push(t);
	}
	return out;
}

export function stamped(t: Tie, offset: Delta) {
	const next = { ...t };
	if (offset.dx || offset.dy) next.shown = { ...t.shown, ...offset };
	else delete next.shown;
	return packed(next);
}

export function pinsOf(list: readonly AttachmentData[]) {
	const pins = new Map<string, Pin>();
	for (const t of ties(list)) if (!isRide(t)) pins.set(t.image, t);
	return pins;
}

export function shownImages(images: readonly ImageData[], list: readonly AttachmentData[], reader?: Reader): readonly ImageData[] {
	if (!images.length || !list.length) return images;
	const pins = pinsOf(list);
	if (!pins.size) return images;
	return images.map(i => {
		const p = pins.get(i.id);
		const d = p && (reader?.groupOffset(p.id) ?? p.shown);
		return d ? { ...i, x: i.x + d.dx, y: i.y + d.dy } : i;
	});
}

export function followRecord(t: Tie): AttachmentRecord {
	if (!isRide(t)) return { ...t, v: 1, strokeIds: [] };
	return {
		v: 1, id: t.id, strokeIds: t.strokeIds, ref: t.ref, shown: t.shown,
		target: { kind: "range", from: 0, to: 0, text: "", before: "", after: "" },
		layout: { width: 0, font: 0 }, probe: { id: t.strokeIds[0]!, ...t.ref },
	};
}

export function rideOffset(t: Ride, pin: Pin | undefined, reader: Reader): Delta {
	const base = t.shown ?? still;
	if (!pin) return base;
	const d = reader.groupOffset(pin.id);
	if (!d) return base;
	return { dx: base.dx + d.dx - (pin.shown?.dx ?? 0), dy: base.dy + d.dy - (pin.shown?.dy ?? 0) };
}

export function stampTie(a: AttachmentData, d?: Delta | null): AttachmentData {
	const t = tie(a);
	return t && d && (d.dx !== (t.shown?.dx ?? 0) || d.dy !== (t.shown?.dy ?? 0)) ? stamped(t, d) : a;
}

export type TieChange = {
	before: AttachmentData[];
	after: AttachmentData[];
	owners?: { id: string; placement?: ImageData }[];
	beforeOrder?: string[];
	afterOrder?: string[];
};

export function withoutRiders(list: readonly AttachmentData[], ids: readonly string[]): AttachmentData[] {
	const gone = new Set(ids);
	const out: AttachmentData[] = [];
	for (const a of list) {
		const ride = tie(a);
		if (!ride || !isRide(ride) || !ride.strokeIds.some(id => gone.has(id))) { out.push(a); continue; }
		const strokeIds = ride.strokeIds.filter(id => !gone.has(id));
		if (strokeIds.length) out.push(packed({ ...ride, strokeIds }));
	}
	return out;
}

export function withTies(list: readonly AttachmentData[], change: TieChange): AttachmentData[] | null {
	const before = new Map(change.before.map(t => [t.id, t]));
	const current = new Map(list.map(a => [a.id, a]));
	for (const t of change.before) {
		const existing = current.get(t.id);
		if (existing === t) continue;
		if (!existing) return null;
		const live = tie(existing), expected = tie(t);
		if (live && expected) {
			if (JSON.stringify({ ...live, shown: undefined }) !== JSON.stringify({ ...expected, shown: undefined })) return null;
		} else if (JSON.stringify(existing) !== JSON.stringify(t)) return null;
	}
	if (change.after.some(t => !before.has(t.id) && current.has(t.id))) return null;
	const out = list.filter(t => !before.has(t.id));
	const members = new Set<string>(), pinned = new Set(pinsOf(out).keys());
	for (const a of out) {
		const t = tie(a);
		for (const id of !("opaque" in a) ? a.strokeIds : t && isRide(t) ? t.strokeIds : []) members.add(id);
	}
	for (const a of change.after) {
		const t = tie(a);
		if (t && !isRide(t)) {
			if (pinned.has(t.image)) return null;
			pinned.add(t.image);
		}
		const added = !("opaque" in a) ? a.strokeIds : t && isRide(t) ? t.strokeIds : [];
		if (added.some(id => members.has(id))) return null;
		for (const id of added) members.add(id);
	}
	const replacements = new Map(change.after.map(a => [a.id, a]));
	const ordered: AttachmentData[] = [];
	for (const a of list) {
		const next = replacements.get(a.id);
		if (next) {
			ordered.push(next);
			replacements.delete(a.id);
		} else if (!before.has(a.id)) ordered.push(a);
	}
	if (!replacements.size || !change.afterOrder) return ordered.concat([...replacements.values()]);
	const present = new Set(ordered.map(a => a.id));
	const ahead = new Map<string, AttachmentData[]>();
	let pending: AttachmentData[] = [], previous: string | undefined;
	for (const id of change.afterOrder) {
		const insert = replacements.get(id);
		if (insert) {
			pending.push(insert);
			replacements.delete(id);
		} else if (present.has(id)) {
			if (pending.length) ahead.set(id, pending);
			pending = [];
			previous = id;
		}
	}
	const result: AttachmentData[] = [];
	if (!previous) result.push(...pending);
	for (const a of ordered) {
		const saved = ahead.get(a.id);
		if (saved) result.push(...saved);
		result.push(a);
		if (a.id === previous) result.push(...pending);
	}
	return result.concat([...replacements.values()]);
}