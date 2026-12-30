import type { InkStroke } from "../ink/Stroke";
import { emptyPage, type PageData, type PdfLinkData } from "../model/PageData";

const OWN = new Set<string>(["schemaVersion", "pageId", "surface", "coordSpace", "pdfPaths", "pdfLinks", "strokes", "unknownTop", "unknownByObject"]);

const hasOwn = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);

function copyMap<T>(map: Record<string, T>): Record<string, T> {
	const out = Object.create(null) as Record<string, T>;
	for (const key of Object.keys(map)) out[key] = map[key]!;
	return out;
}

export function mergePdfLinks(
	held: PdfLinkData[], incoming: readonly PdfLinkData[] | undefined, placed: readonly InkStroke[],
	removed?: ReadonlyMap<string, number>
): PdfLinkData[] {
	if (!incoming?.length) return held;
	const pages = new Map(placed.map((stroke) => [stroke.id, stroke.page]));
	const taken = new Set(held.flatMap((link) => link.strokeIds));
	const ids = new Set(held.map((link) => link.id));
	const additions: PdfLinkData[] = [];
	for (const link of incoming) {
		if (ids.has(link.id)) continue;
		const strokeIds = link.strokeIds.filter((id) => (pages.has(id) ? pages.get(id) : removed?.get(id)) === link.page && !taken.has(id));
		if (!strokeIds.length) continue;
		ids.add(link.id);
		for (const id of strokeIds) taken.add(id);
		additions.push({ ...link, strokeIds });
	}
	return additions.length ? [...held, ...additions] : held;
}

export function canCarryPdfLinks(into: PageData | null, from: PageData): boolean {
	const opaque = into && Object.hasOwn(into.unknownTop, "pdfLinks");
	if (Object.hasOwn(from.unknownTop, "pdfLinks")) {
		if (opaque && into) return JSON.stringify(into.unknownTop.pdfLinks) === JSON.stringify(from.unknownTop.pdfLinks);
		return into?.pdfLinks === undefined;
	}
	return !opaque || !from.pdfLinks?.length;
}

const empty = (v: unknown): boolean => v === undefined || (Array.isArray(v) && v.length === 0);

export function carriedBase(base: PageData | null, id: string, from: PageData, added: readonly InkStroke[]): PageData | null {
	const into = base ?? emptyPage(id);
	const out: PageData = {
		...into,
		unknownTop: copyMap(into.unknownTop),
		unknownByObject: copyMap(into.unknownByObject),
		strokes: [...into.strokes],
	};
	let changed = false;
	const entryFor = (objectId: string): void => {
		if (!hasOwn(from.unknownByObject, objectId) || hasOwn(out.unknownByObject, objectId)) return;
		out.unknownByObject[objectId] = from.unknownByObject[objectId]!;
		changed = true;
	};
	const fields = out as unknown as Record<string, unknown>;
	const old = from as unknown as Record<string, unknown>;
	for (const key of Object.keys(old)) {
		if (OWN.has(key) || empty(old[key]) || !empty(fields[key])) continue;
		const value = old[key];
		fields[key] = Array.isArray(value) ? [...(value as unknown[])] : value;
		changed = true;
		if (!Array.isArray(value)) continue;
		for (const item of value) {
			const objectId = item && typeof item === "object" ? (item as { id?: unknown }).id : undefined;
			if (typeof objectId === "string") entryFor(objectId);
		}
	}
	for (const key of Object.keys(from.unknownTop)) {
		if (hasOwn(out.unknownTop, key)) continue;
		out.unknownTop[key] = from.unknownTop[key];
		changed = true;
	}
	const held = new Map<string, number>();
	for (const s of out.strokes) {
		if (typeof s.page === "number") continue;
		const key = JSON.stringify(s);
		held.set(key, (held.get(key) ?? 0) + 1);
	}
	for (const s of from.strokes) {
		if (typeof s.page === "number") continue;
		const key = JSON.stringify(s);
		const left = held.get(key) ?? 0;
		if (left > 0) {
			held.set(key, left - 1);
			continue;
		}
		out.strokes.push(s);
		entryFor(s.id);
		changed = true;
	}
	for (const s of added) entryFor(s.id);
	return changed ? out : null;
}
