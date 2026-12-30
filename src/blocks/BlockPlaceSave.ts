import type { PageData } from "../model/PageData";
import { isBlockPageId, noteIdOfBlock } from "./BlockIdentity";

export interface BlockPlaceData {
	pageId: string;
	from: number;
}

export const BLOCK_PLACES_KEY = "blockPlaces";
export const BLOCK_PLACED_KEY = "blockPlaced";

export type RawBlockPlaces = readonly unknown[];

function entry(raw: unknown): (BlockPlaceData & { out: boolean }) | null {
	if (typeof raw !== "object" || raw === null) return null;
	const { pageId, from, out } = raw as { pageId?: unknown; from?: unknown; out?: unknown };
	if (!isBlockPageId(pageId) || typeof from !== "number" || !Number.isInteger(from) || from < 0) return null;
	return { pageId, from, out: out === true };
}

export function rawBlockPlaces(page: PageData | null | undefined): RawBlockPlaces {
	const raw: unknown = page?.unknownTop?.[BLOCK_PLACES_KEY];
	return Array.isArray(raw) ? (raw as unknown[]) : [];
}

export function saysPlaces(page: PageData): boolean {
	const list: unknown = page.unknownTop[BLOCK_PLACES_KEY];
	return list !== undefined && !(Array.isArray(list) && list.length === 0);
}

export function keepLivePlaces(live: PageData, page: PageData): void {
	if (saysPlaces(live)) page.unknownTop = { ...page.unknownTop, [BLOCK_PLACES_KEY]: live.unknownTop[BLOCK_PLACES_KEY] };
}

export function readBlockPlaces(raw: RawBlockPlaces): { places: BlockPlaceData[]; twice: string[]; known: Set<string> } {
	const count = new Map<string, number>();
	const read = raw.map(entry);
	for (const e of read) if (e) count.set(e.pageId, (count.get(e.pageId) ?? 0) + 1);
	const places: BlockPlaceData[] = [];
	for (const e of read) if (e && !e.out && count.get(e.pageId) === 1) places.push({ pageId: e.pageId, from: e.from });
	return { places, twice: [...count].filter(([, n]) => n > 1).map(([id]) => id), known: new Set(count.keys()) };
}

export function putOver<T>(list: readonly T[], item: T, under: (entry: T) => boolean): T[] {
	const at = list.findIndex(under);
	return at < 0 ? [...list, item] : [...list.slice(0, at), item, ...list.slice(at)];
}

export function placeSet(raw: RawBlockPlaces, place: BlockPlaceData, under: readonly string[] = []): RawBlockPlaces | null {
	const at = raw.findIndex((r) => entry(r)?.pageId === place.pageId);
	if (at < 0) return putOver<unknown>(raw, { pageId: place.pageId, from: place.from }, (r) => under.includes(entry(r)?.pageId ?? ""));
	if (raw.some((r, i) => i !== at && entry(r)?.pageId === place.pageId)) return null;
	const was = entry(raw[at])!;
	if (was.from === place.from && !was.out) return null;
	const { out: _out, ...rest } = raw[at] as Record<string, unknown>;
	return raw.map((r, i) => (i === at ? { ...rest, from: place.from } : r));
}

export function placesMoved(raw: RawBlockPlaces, at: ReadonlyMap<string, number>): RawBlockPlaces | null {
	const { places, twice } = readBlockPlaces(raw);
	let moved = false;
	const out = raw.map((r) => {
		const e = entry(r);
		const from = e ? at.get(e.pageId) : undefined;
		if (!e || from === undefined || from === e.from || twice.includes(e.pageId)) return r;
		moved = true;
		return { ...(r as Record<string, unknown>), from };
	});
	if (!moved) return null;
	const ids = [...at.keys()].filter((id) => places.some((p) => p.pageId === id));
	const rank = (r: unknown): number => ids.indexOf(entry(r)?.pageId ?? "");
	return out.map((r) => {
		const here = out.filter((o) => rank(o) >= 0 && entry(o)!.from === entry(r)?.from);
		return [...here].sort((a, b) => rank(a) - rank(b))[here.indexOf(r)] ?? r;
	});
}

export function placeTakenOut(raw: RawBlockPlaces, pageId: string): RawBlockPlaces | null {
	if (!raw.some((r) => entry(r)?.pageId === pageId && !entry(r)!.out)) return null;
	return raw.map((r) => (entry(r)?.pageId === pageId ? { ...(r as Record<string, unknown>), out: true } : r));
}

export function placeRemoved(raw: RawBlockPlaces, pageId: string): RawBlockPlaces | null {
	const kept = raw.filter((r) => entry(r)?.pageId !== pageId);
	return kept.length === raw.length ? null : kept;
}

export function placesForCopy(raw: RawBlockPlaces, id: string, newId: string, held: RawBlockPlaces, at: (place: BlockPlaceData) => number): unknown[] {
	const name = (r: unknown): string => entry(r)?.pageId ?? JSON.stringify(r);
	const turned = raw.map((r) => {
		const e = entry(r);
		return e && noteIdOfBlock(e.pageId) === id ? { ...(r as Record<string, unknown>), pageId: newId + e.pageId.slice(id.length), from: at(e) } : r;
	});
	const known = new Set([...raw, ...turned].map(name));
	return [...turned, ...held.filter((r) => !known.has(name(r)))];
}

export function isPlacedPage(page: PageData | null | undefined): boolean {
	return page?.surface === "block" && page.unknownTop?.[BLOCK_PLACED_KEY] === true;
}

export function markPlaced(page: PageData): PageData {
	page.unknownTop[BLOCK_PLACED_KEY] = true;
	return page;
}
