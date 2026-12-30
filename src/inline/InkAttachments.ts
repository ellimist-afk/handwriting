import type { ChangeDesc } from "@codemirror/state";

export const ATTACHMENT_CONTEXT = 32;

export interface AttachmentTarget {
	kind: "range" | "paragraph";
	from: number;
	to: number;
	text: string;
	before: string;
	after: string;
}

export const NOTE_LINK = "handwriting:noteLink";

export interface AttachmentRecord {
	v: 1;
	id: string;
	strokeIds: string[];
	target: AttachmentTarget;
	ref: { x: number; y: number };
	layout: { width: number; font: number };
	probe: { id: string; x: number; y: number };
	shown?: { dx: number; dy: number };
	[NOTE_LINK]?: 1;
}

export function targetsNote(a: AttachmentData): boolean {
	if (isOpaqueAttachment(a)) return false;
	if (a[NOTE_LINK] === 1) return true;
	const t = a.target;
	if (t.kind !== "range" || t.from >= t.to || !t.text.startsWith("[") || t.before.endsWith("!")) return false;
	const parts = linkParts(t.text);
	if (!parts || /[:?\\[\]<>]|^\/|\/$/.test(parts.name)) return false;
	const leaf = parts.name.slice(parts.name.lastIndexOf("/") + 1);
	return leaf.trim() !== "" && (parts.typed || !/\.[a-z][a-z0-9]*$/i.test(leaf));
}

export interface OpaqueAttachment {
	opaque: true;
	id: string;
	raw: Record<string, unknown>;
}

export type AttachmentData = AttachmentRecord | OpaqueAttachment;

export type AttachmentStatus = "resolved" | "needs-reattachment" | "pending";

export interface AttachStep {
	type: "attach";
	id: string;
	before: AttachmentRecord | null;
	after: AttachmentRecord | null;
	settle?: { strokeIds: string[]; dx: number[]; dy: number[]; from: Array<{ x: number; y: number }> };
}

export const KNOWN_ATTACHMENT = new Set(["v", "id", "strokeIds", "target", "ref", "layout", "probe", "shown"]);

export function isOpaqueAttachment(a: AttachmentData): a is OpaqueAttachment {
	return (a as OpaqueAttachment).opaque === true;
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const offset = (n: unknown): n is number => finite(n) && Number.isInteger(n) && n >= 0;

export interface CardAttachment {
	v: 2;
	id: string;
	strokeIds: string[];
	target: { kind: "card"; card: string };
	ref: { x: number; y: number };
	shown?: { dx: number; dy: number };
	rest?: Record<string, unknown>;
}

const KNOWN_CARD_ATTACHMENT = new Set(["v", "id", "strokeIds", "target", "ref", "shown"]);

const only = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));

export function readCardAttachment(a: AttachmentData): CardAttachment | null {
	if (!isOpaqueAttachment(a) || a.raw.v !== 2) return null;
	const raw = a.raw;
	const t = raw.target as Record<string, unknown> | null, ref = raw.ref as Record<string, unknown> | null;
	if (!t || typeof t !== "object" || t.kind !== "card" || typeof t.card !== "string" || t.card === "" || !only(t, ["kind", "card"])) return null;
	if (!Array.isArray(raw.strokeIds) || !raw.strokeIds.every((s) => typeof s === "string")) return null;
	if (!ref || typeof ref !== "object" || !finite(ref.x) || !finite(ref.y) || !only(ref, ["x", "y"])) return null;
	const shown = raw.shown as Record<string, unknown> | null | undefined;
	if (shown !== undefined && (!shown || typeof shown !== "object" || !finite(shown.dx) || !finite(shown.dy) || !only(shown, ["dx", "dy"]))) return null;
	const rest: Record<string, unknown> = {};
	for (const k of Object.keys(raw)) if (!KNOWN_CARD_ATTACHMENT.has(k)) rest[k] = raw[k];
	return {
		v: 2,
		id: a.id,
		strokeIds: [...new Set(raw.strokeIds)],
		target: { kind: "card", card: t.card },
		ref: { x: ref.x, y: ref.y },
		...(shown && (shown.dx !== 0 || shown.dy !== 0) ? { shown: { dx: shown.dx as number, dy: shown.dy as number } } : {}),
		...(Object.keys(rest).length > 0 ? { rest } : {}),
	};
}

export function cardAttachmentData(c: CardAttachment): OpaqueAttachment {
	const raw: Record<string, unknown> = {
		v: 2,
		id: c.id,
		strokeIds: [...c.strokeIds],
		target: { kind: "card", card: c.target.card },
		ref: { x: c.ref.x, y: c.ref.y },
		...(c.shown ? { shown: { dx: c.shown.dx, dy: c.shown.dy } } : {}),
	};
	for (const [k, v] of Object.entries(c.rest ?? {})) if (!KNOWN_CARD_ATTACHMENT.has(k)) raw[k] = v;
	return { opaque: true, id: c.id, raw };
}

export function readAttachment(raw: Record<string, unknown>, safeId: (id: unknown) => id is string): AttachmentData | null {
	if (!safeId(raw.id)) return null;
	const id = raw.id;
	if (raw.v !== 1) return { opaque: true, id, raw };
	const t = raw.target as Record<string, unknown> | null, ref = raw.ref as Record<string, unknown> | null;
	const layout = raw.layout as Record<string, unknown> | null, probe = raw.probe as Record<string, unknown> | null;
	if (!Array.isArray(raw.strokeIds) || !raw.strokeIds.every((s) => typeof s === "string")) return null;
	if (!t || typeof t !== "object" || (t.kind !== "range" && t.kind !== "paragraph")) return null;
	if (!offset(t.from) || !offset(t.to) || t.to < t.from) return null;
	if (typeof t.text !== "string" || typeof t.before !== "string" || typeof t.after !== "string") return null;
	if (!ref || !finite(ref.x) || !finite(ref.y)) return null;
	if (!layout || !finite(layout.width) || !finite(layout.font)) return null;
	if (!probe || typeof probe.id !== "string" || !finite(probe.x) || !finite(probe.y)) return null;
	const shown = raw.shown as Record<string, unknown> | null | undefined;
	const kept = shown && typeof shown === "object" && finite(shown.dx) && finite(shown.dy) && (shown.dx !== 0 || shown.dy !== 0);
	return {
		v: 1,
		id,
		strokeIds: [...new Set(raw.strokeIds)],
		target: { kind: t.kind, from: t.from, to: t.to, text: t.text, before: t.before, after: t.after },
		ref: { x: ref.x, y: ref.y },
		layout: { width: layout.width, font: layout.font },
		probe: { id: probe.id, x: probe.x, y: probe.y },
		...(kept ? { shown: { dx: shown.dx as number, dy: shown.dy as number } } : {}),
		...(raw[NOTE_LINK] === 1 ? { [NOTE_LINK]: 1 as const } : {}),
	};
}

export function unknownAttachmentKeys(raw: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(raw)) if (!KNOWN_ATTACHMENT.has(k) && !(k === NOTE_LINK && v === 1)) out[k] = v;
	return out;
}

export function liveAttachments(list: AttachmentData[], strokeIds: ReadonlySet<string>): AttachmentData[] {
	const out: AttachmentData[] = [];
	for (const a of list) {
		if (isOpaqueAttachment(a)) {
			const ride = tie(a);
			if (!ride || !isRide(ride)) { out.push(a); continue; }
			const live = ride.strokeIds.filter(id => strokeIds.has(id));
			if (live.length) out.push(live.length === ride.strokeIds.length ? a : packed({ ...ride, strokeIds: live }));
			continue;
		}
		const strokes = a.strokeIds.filter((id) => strokeIds.has(id));
		if (strokes.length === 0) continue;
		out.push(strokes.length === a.strokeIds.length ? a : { ...a, strokeIds: strokes });
	}
	return out;
}

export const normalizeText = (text: string): string => text.replace(/\s+/g, " ");

export function targetAt(doc: string, from: number, to: number, kind: AttachmentTarget["kind"]): AttachmentTarget {
	return {
		kind,
		from,
		to,
		text: normalizeText(doc.slice(from, to)),
		before: normalizeText(doc.slice(Math.max(0, from - ATTACHMENT_CONTEXT), from)),
		after: normalizeText(doc.slice(to, to + ATTACHMENT_CONTEXT)),
	};
}

export interface WordPlace {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export function wordsIn(doc: string, from: number, to: number): { from: number; to: number }[] {
	const out: { from: number; to: number }[] = [];
	for (const m of doc.slice(from, to).matchAll(/\S+/g)) out.push({ from: from + m.index, to: from + m.index + m[0].length });
	return out;
}

const DRAWN_REACH = 1.25;

export function wordRangeUnder(
	words: readonly { from: number; to: number }[],
	box: { x: number; y: number; width: number; height: number },
	placeOf: (w: { from: number; to: number }) => WordPlace | null,
	lineHeight = 0,
	drawn = false,
): { from: number; to: number } | null {
	const cy = box.y + box.height / 2, right = box.x + box.width;
	let from = -1, to = -1, row: { c: number; l: number } | null = null;
	for (const w of words) {
		const p = placeOf(w);
		if (!p) continue;
		const c = (p.top + p.bottom) / 2, l = Math.max(Number.isFinite(lineHeight) ? lineHeight : 0, p.bottom - p.top);
		if (row) {
			if (Math.abs(c - row.c) >= row.l / 2) break;
		} else {
			if (c - l / 2 > cy) break;
			if (cy > c + l / 2 + (drawn && box.height > l ? 0 : l / 4)) continue;
			if (drawn ? box.height / 2 + Math.abs(cy - c) > DRAWN_REACH * l : box.height > 1.5 * l) return null;
			row = { c, l };
		}
		const mid = (p.left + p.right) / 2;
		if (mid <= box.x || mid >= right) continue;
		if (from < 0) from = w.from;
		to = w.to;
	}
	return from < 0 ? null : { from, to };
}

export function mapTarget(target: AttachmentTarget, changes: ChangeDesc, swaps?: LinkSwaps): AttachmentTarget {
	if (target.to > target.from) {
		let replaced = false;
		changes.iterChangedRanges((fromA, toA) => {
			if (fromA <= target.from && toA >= target.to) replaced = true;
		});
		if (replaced) {
			const s = swaps?.find((w) => w.fromA === target.from && w.toA === target.to);
			if (s) return { ...target, from: s.fromB, to: s.toB };
			const at = changes.mapPos(target.from, 1);
			return { ...target, from: at, to: at };
		}
	}
	const from = changes.mapPos(target.from, 1), to = Math.max(from, changes.mapPos(target.to, -1));
	return from === target.from && to === target.to ? target : { ...target, from, to };
}

export interface LinkSwap {
	fromA: number;
	toA: number;
	fromB: number;
	toB: number;
}

export type LinkSwaps = readonly LinkSwap[];

const PICTURE_EXTENSIONS = new Set(["bmp", "png", "jpg", "jpeg", "gif", "svg", "webp", "avif"]);

const SWAP_MAX = 1024;

export function pictureLinkFile(text: string): string | null {
	let form: string, path: string;
	const wiki = /^!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(text);
	if (wiki) { form = "w"; path = wiki[1]!; }
	else {
		const md = /^!\[[^\]]*\]\(\s*(<[^>\n]*>|[^\s)]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)$/.exec(text);
		if (!md) return null;
		form = "m";
		path = md[1]!.startsWith("<") ? md[1]!.slice(1, -1) : md[1]!;
	}
	const dot = path.lastIndexOf(".");
	if (dot < 0 || !PICTURE_EXTENSIONS.has(path.slice(dot + 1).toLowerCase())) return null;
	return `${form}:${path}`;
}

export function sameFileLinkSwaps(changes: ChangeDesc, before: { sliceString(from: number, to: number): string }, after: { sliceString(from: number, to: number): string }): LinkSwaps | null {
	const ranges: LinkSwap[] = [];
	changes.iterChangedRanges((fromA, toA, fromB, toB) => { ranges.push({ fromA, toA, fromB, toB }); });
	if (ranges.length !== 1) return null;
	const out: LinkSwap[] = [];
	for (const w of ranges) {
		if (w.toA <= w.fromA || w.toB <= w.fromB || w.toA - w.fromA > SWAP_MAX || w.toB - w.fromB > SWAP_MAX) continue;
		const was = pictureLinkFile(before.sliceString(w.fromA, w.toA));
		if (was !== null && was === pictureLinkFile(after.sliceString(w.fromB, w.toB))) out.push(w);
	}
	return out.length > 0 ? out : null;
}

import { isRide, tie, packed, pinsOf, textTie } from "../images/NoteImageFollow";

export function mapAttachments(list: AttachmentData[], changes: ChangeDesc, swaps?: LinkSwaps, keep?: ReadonlySet<string>): AttachmentData[] {
	if (changes.empty) return list;
	let out: AttachmentData[] | null = null;
	for (let i = 0; i < list.length; i++) {
		const a = list[i]!;
		if (keep?.has(a.id)) continue;
		if (isOpaqueAttachment(a)) {
			const pin = tie(a);
			if (pin && !isRide(pin) && pin.target.to <= changes.length) {
				const target = mapTarget(pin.target, changes, swaps);
				if (target !== pin.target) (out ??= list.slice())[i] = packed({ ...pin, target });
			}
			continue;
		}
		const target = mapTarget(a.target, changes, swaps);
		if (target === a.target) continue;
		(out ??= list.slice())[i] = { ...a, target };
	}
	return out ?? list;
}

export function refreshTarget(target: AttachmentTarget, doc: string): AttachmentTarget {
	const next = targetAt(doc, target.from, target.to, target.kind);
	return next.text === target.text && next.before === target.before && next.after === target.after ? target : next;
}

export interface FlatText {
	flat: string;
	starts: number[];
	ends: number[];
}

export function flatText(doc: string): FlatText {
	const starts: number[] = [], ends: number[] = [];
	let flat = "";
	for (const m of doc.matchAll(/\s+|[^\s]/g)) {
		starts.push(m.index);
		ends.push(m.index + m[0].length);
		flat += m[0].length > 1 || /\s/.test(m[0]) ? " " : m[0];
	}
	return { flat, starts, ends };
}

export function resolveTarget(target: AttachmentTarget, doc: string, flat: () => FlatText = () => flatText(doc)): AttachmentTarget | null {
	const text = normalizeText(target.text), before = normalizeText(target.before), after = normalizeText(target.after);
	const core = text.trim();
	if (core === "") return null;
	if (target.to > target.from && target.to <= doc.length) {
		const at = targetAt(doc, target.from, target.to, target.kind);
		if (at.text === text && at.before === before && at.after === after) return target;
	}
	const { flat: flatDoc, starts, ends } = flat();
	const lead = text.startsWith(" "), trail = text.endsWith(" ");
	const head = normalizeText(before + (lead ? " " : "")), tail = normalizeText((trail ? " " : "") + after), needle = head + core + tail;
	let found = -1;
	for (let i = flatDoc.indexOf(needle); i !== -1; i = flatDoc.indexOf(needle, i + 1)) {
		if (found !== -1) return null;
		found = i;
	}
	let first: number, last: number;
	if (found !== -1) {
		first = found + head.length;
		last = first + core.length - 1;
	} else {
		const renamed = renamedPlace(head, core, tail, flatDoc, target.from);
		if (!renamed) return null;
		[first, last] = renamed;
	}
	let from = starts[first]!, to = ends[last]!;
	if (lead) {
		const s = starts[first - 1]!, e = ends[first - 1]!, br = doc.lastIndexOf("\n", e - 1);
		from = br >= s ? br + 1 : before.endsWith(" ") ? e - 1 : s;
	}
	if (trail) {
		const s = starts[last + 1]!, e = ends[last + 1]!, br = doc.indexOf("\n", s);
		to = br !== -1 && br < e ? br : after.startsWith(" ") ? s + 1 : e;
	}
	return { ...target, from, to };
}

export interface InsertedText {
	from: number;
	to: number;
	text: string;
}

function wholeLineMatch(target: AttachmentTarget, doc: string): AttachmentTarget | null {
	const want = normalizeText(target.text);
	let found: AttachmentTarget | null = null;
	for (let start = 0; ; ) {
		const br = doc.indexOf("\n", start), end = br === -1 ? doc.length : br;
		if (normalizeText(doc.slice(start, end)) === want) {
			if (found) return null;
			found = { ...target, from: start, to: end };
		}
		if (br === -1) return found;
		start = br + 1;
	}
}

export function movedLineMatch(target: AttachmentTarget, doc: string, flat: FlatText, inserted: readonly InsertedText[], old?: CutLine): AttachmentTarget | null {
	const text = normalizeText(target.text), before = normalizeText(target.before), after = normalizeText(target.after);
	if (text === "" || text.trim() !== text) return null;
	let found: AttachmentTarget | null = null, line = { from: 0, to: 0 };
	for (let i = flat.flat.indexOf(text); i !== -1; i = flat.flat.indexOf(text, i + 1)) {
		const from = flat.starts[i]!, to = flat.ends[i + text.length - 1]!;
		if (doc.slice(from, to).includes("\n") || !beforeMatches(doc, from, before) || !afterMatches(doc, to, after)) continue;
		const ls = doc.lastIndexOf("\n", from - 1) + 1, br = doc.indexOf("\n", to), le = br === -1 ? doc.length : br;
		const left = normalizeText(doc.slice(ls, from)), right = normalizeText(doc.slice(to, le));
		if ((left + right).trim() === "") continue;
		if (old && (left.trimStart() !== old.left || right.trimEnd() !== old.right)) continue;
		if (found) return null;
		found = { ...target, from, to };
		line = { from: ls, to: le };
	}
	return found && inserted.some((t) => t.from <= line.from && line.to <= t.to) ? found : null;
}

function beforeMatches(doc: string, from: number, before: string): boolean {
	const lo = Math.max(0, from - ATTACHMENT_CONTEXT), near = doc.slice(lo, from);
	if (normalizeText(near) === before) return true;
	const ls = lo + near.lastIndexOf("\n") + 1;
	if (from - ls >= ATTACHMENT_CONTEXT) return false;
	const left = normalizeText(doc.slice(ls, from)), edgeL = left.startsWith(" ") ? left : " " + left;
	return before.length > left.length && before.endsWith(edgeL);
}

function afterMatches(doc: string, to: number, after: string): boolean {
	const near = doc.slice(to, to + ATTACHMENT_CONTEXT);
	if (normalizeText(near) === after) return true;
	const br = near.indexOf("\n"), le = to + (br === -1 ? near.length : br);
	if (le - to >= ATTACHMENT_CONTEXT) return false;
	const right = normalizeText(doc.slice(to, le)), edgeR = right.endsWith(" ") ? right : right + " ";
	return after.length > right.length && after.startsWith(edgeR);
}

const NO_FLAT_SEARCH: FlatText = { flat: "", starts: [], ends: [] };

export function standsAt(target: AttachmentTarget, doc: { readonly length: number; sliceString(from: number, to: number): string }): boolean {
	if (target.to <= target.from || target.to > doc.length) return false;
	const lo = Math.max(0, target.from - ATTACHMENT_CONTEXT), near = { ...target, from: target.from - lo, to: target.to - lo };
	return resolveTarget(near, doc.sliceString(lo, Math.min(doc.length, target.to + ATTACHMENT_CONTEXT)), () => NO_FLAT_SEARCH) === near;
}

const LINK_SOURCE = String.raw`\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\)`;
const LINK_TOKEN = new RegExp(LINK_SOURCE, "g"), HAS_LINK = new RegExp(LINK_SOURCE);
export const LINK_OR_EMBED = new RegExp(`!?(?:${LINK_SOURCE})`, "g");

let linkLookup: ((name: string) => unknown) | null = null;
export const setLinkLookup = (lookup: ((name: string) => unknown) | null): void => { linkLookup = lookup; };

function renamedPlace(head: string, core: string, tail: string, flat: string, from: number): [number, number] | null {
	if (!HAS_LINK.test(core)) return null;
	const parts: { source: string; link?: string }[] = [];
	const add = (s: string) => {
		let i = 0;
		for (const m of s.matchAll(LINK_TOKEN)) {
			if (m.index > i) parts.push({ source: escapeRegExp(s.slice(i, m.index)) });
			parts.push({ source: `(?:${LINK_SOURCE})`, link: m[0] });
			i = m.index + m[0].length;
		}
		if (i < s.length) parts.push({ source: escapeRegExp(s.slice(i)) });
	};
	const links = [head, core, tail].flatMap((s) => Array.from(s.matchAll(LINK_TOKEN), (m) => m[0]));
	const left = from > ATTACHMENT_CONTEXT ? clippedEdge(head, links, true) : "";
	const right = clippedEdge(tail, links, false);
	add(head.slice(left.length));
	const coreFirst = parts.length;
	add(core);
	const coreLast = parts.length - 1;
	add(tail.slice(0, tail.length - right.length));
	const re = new RegExp(parts.map((p) => `(${p.source})`).join(""), "dg");
	const ending = new Map<number, string>(), starting = new Map<number, string>();
	if (left || right) {
		for (const m of flat.matchAll(LINK_TOKEN)) {
			if (left) ending.set(m.index + m[0].length, m[0]);
			if (right) starting.set(m.index, m[0]);
		}
	}
	let hit: RegExpExecArray | null = null;
	let literalEdges = false;
	for (let m = re.exec(flat); m; m = re.exec(flat)) {
		re.lastIndex = m.index + 1;
		const end = m.index + m[0].length;
		const before = flat.slice(Math.max(0, m.index - left.length), m.index) === left;
		const after = flat.startsWith(right, end);
		if ((!before && !ending.has(m.index)) || (!after && !starting.has(end))) continue;
		if (hit) return null;
		hit = m;
		literalEdges = before && after;
	}
	if (!hit || !literalEdges) return null;
	let was: string | null = null, now: string | null = null;
	for (let k = 0; k < parts.length; k++) {
		const stored = parts[k]!.link, here = hit[k + 1]!;
		if (stored === undefined || stored === here) continue;
		const a = linkParts(stored), b = linkParts(here);
		if (a === null || b === null || (was ??= a.name) !== a.name || (now ??= b.name) !== b.name || !sameButName(a, b)) return null;
	}
	if (was === null || was === now) return null;
	for (const m of flat.matchAll(LINK_TOKEN)) {
		const name = bareName(linkParts(m[0])?.name ?? "");
		if (name && name !== bareName(now!) && (endsIn(name, bareName(was)) || endsIn(bareName(was), name))) return null;
	}
	const old = bareName(was), own = bareName(now!);
	if (linkLookup && (!linkLookup(own) || (linkLookup(old) && old.toLowerCase() !== own.toLowerCase()))) return null;
	return [hit.indices![coreFirst + 1]![0], hit.indices![coreLast + 1]![1] - 1];
}

function clippedEdge(context: string, links: readonly string[], left: boolean): string {
	let room = context.length;
	for (const m of context.matchAll(LINK_TOKEN)) {
		if (left) {
			room = m.index;
			break;
		}
		room = context.length - m.index - m[0].length;
	}
	for (let n = room; n > 1; n--) {
		const fragment = left ? context.slice(0, n) : context.slice(-n);
		if (links.some((link) => n < link.length && (left ? link.endsWith(fragment) : link.startsWith(fragment)))) return fragment;
	}
	return "";
}

function linkParts(link: string): { name: string; heading: string; shown: string | null; typed: boolean } | null {
	const wiki = /^\[\[([^|#\]]*)(#[^|\]]*)?(?:\|([^\]]*))?\]\]$/.exec(link);
	let raw: string, heading: string, shown: string | null;
	if (wiki) [raw, heading, shown] = [wiki[1]!, wiki[2] ?? "", wiki[3] ?? null];
	else {
		const md = /^\[([^\]]*)\]\(([^)#\s<>]*)(#[^)]*)?\)$/.exec(link);
		if (!md) return null;
		try {
			raw = decodeURIComponent(md[2]!);
		} catch {
			return null;
		}
		[heading, shown] = [md[3] ?? "", md[1]!];
	}
	const trimmed = raw.trim(), name = trimmed.replace(/\.md$/i, "");
	return name === "" ? null : { name, heading, shown, typed: name !== trimmed };
}

const bareName = (name: string) => name.replace(/(?:\.md)?\s*\\$/i, "");
const endsIn = (a: string, b: string) => `/${a}`.toLowerCase().endsWith(`/${b}`.toLowerCase()) && (a.length === b.length || !/^[a-z][a-z\d+.-]*:/i.test(a));

function sameButName(a: { name: string; heading: string; shown: string | null }, b: { name: string; heading: string; shown: string | null }): boolean {
	if (a.heading !== b.heading) return false;
	if (a.shown === b.shown) return true;
	const isName = (shown: string | null, name: string) => shown !== null && (shown.trim() === name || shown.trim() === name.slice(name.lastIndexOf("/") + 1));
	return isName(a.shown, a.name) && isName(b.shown, b.name);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

export function refindCollapsed(list: readonly AttachmentData[], inserted: readonly InsertedText[], doc: () => string, cutLine: (id: string) => CutLine | undefined = () => undefined): readonly AttachmentData[] {
	let out: AttachmentData[] | null = null, text: string | null = null, built: FlatText | null = null;
	type TextGroup = NonNullable<ReturnType<typeof textTie>>;
	const restored = (a: TextGroup, found: AttachmentTarget): AttachmentData =>
		a.v === 3 ? packed({ ...a, target: { ...a.target, ...found } }) : { ...a, target: found };
	const whole: { i: number; a: TextGroup; found: AttachmentTarget }[] = [];
	for (let i = 0; i < list.length; i++) {
		const a = textTie(list[i]!);
		if (!a || a.target.from !== a.target.to) continue;
		const core = normalizeText(a.target.text).trim();
		if (core === "" || !inserted.some((t) => normalizeText(t.text).includes(core))) continue;
		const d = (text ??= doc());
		const exact = resolveTarget(a.target, d, () => (built ??= flatText(d)));
		const old = a.target.kind === "paragraph" ? undefined : cutLine(a.id);
		const found = exact ?? (a.target.kind === "paragraph" ? wholeLineMatch(a.target, d) : old ? movedLineMatch(a.target, d, (built ??= flatText(d)), inserted, old) : null);
		if (found && found.to > found.from && inserted.some((t) => t.from <= found.from && found.to <= t.to)) {
			if (exact) (out ??= list.slice())[i] = restored(a, found);
			else whole.push({ i, a, found });
		}
	}
	for (const w of whole) {
		const sources = new Set(whole.filter((v) => v.found.from === w.found.from).map((v) => sourceKey(v.a.target)));
		if (sources.size === 1) (out ??= list.slice())[w.i] = restored(w.a, w.found);
	}
	return out ?? list;
}

function sourceKey(t: AttachmentTarget): string {
	return JSON.stringify([t.text, t.before, t.after]);
}

export interface CutLine {
	left: string;
	right: string;
}

const cutLines = new Map<string, Map<string, CutLine>>();

export function keepCutLines(path: string, prior: readonly AttachmentData[], next: readonly AttachmentData[], old: { length: number; lineAt(pos: number): { from: number; text: string } }): void {
	let was: Map<string, AttachmentTarget> | null = null;
	for (const entry of next) {
		const a = textTie(entry);
		if (!a || a.target.kind !== "range" || a.target.from !== a.target.to) continue;
		was ??= new Map(prior.flatMap(entry => {
			const p = textTie(entry);
			return p ? [[p.id, p.target] as const] : [];
		}));
		const t = was.get(a.id);
		if (!t || t.from === t.to) continue;
		const line = t.to <= old.length ? old.lineAt(t.from) : null;
		const s = t.from - (line?.from ?? 0), e = t.to - (line?.from ?? 0);
		const kept = cutLines.get(path) ?? new Map<string, CutLine>();
		if (line && e <= line.text.length && normalizeText(line.text.slice(s, e)) === normalizeText(t.text)) {
			kept.set(a.id, { left: normalizeText(line.text.slice(0, s)).trimStart(), right: normalizeText(line.text.slice(e)).trimEnd() });
		} else kept.delete(a.id);
		if (kept.size > 0) cutLines.set(path, kept);
		else cutLines.delete(path);
	}
}

export function dropCutLines(path: string, list: readonly AttachmentData[]): void {
	const kept = cutLines.get(path);
	if (!kept) return;
	const collapsed = new Set(list.flatMap(entry => {
		const a = textTie(entry);
		return a && a.target.from === a.target.to ? [a.id] : [];
	}));
	for (const id of kept.keys()) if (!collapsed.has(id)) kept.delete(id);
	if (kept.size === 0) cutLines.delete(path);
}

export function cutLineOf(path: string): (id: string) => CutLine | undefined {
	return (id) => cutLines.get(path)?.get(id);
}

export interface TableCell {
	row: number;
	col: number;
	from: number;
	to: number;
}

export interface TableRows {
	from: number;
	to: number;
	ncol: number;
	rows: TableCell[][];
}

const SEPARATOR_CELL = /^:?-+:?$/;

function rowCells(src: string, from: number, to: number, base: number): { from: number; to: number }[] {
	let a = from, b = to;
	while (a < b && /\s/.test(src[a]!)) a++;
	while (b > a && /\s/.test(src[b - 1]!)) b--;
	if (a < b && src[a] === "|") a++;
	if (b > a && src[b - 1] === "|" && src[b - 2] !== "\\") b--;
	const out: { from: number; to: number }[] = [];
	let s = a;
	for (let i = a; i <= b; i++) {
		if (i < b && !(src[i] === "|" && src[i - 1] !== "\\")) continue;
		let x = s, y = i;
		while (x < y && /\s/.test(src[x]!)) x++;
		while (y > x && /\s/.test(src[y - 1]!)) y--;
		out.push({ from: base + x, to: base + y });
		s = i + 1;
	}
	return out;
}

export function tableRows(src: string, base: number): TableRows | null {
	const lines: { from: number; to: number }[] = [];
	for (let at = 0; ; ) {
		const nl = src.indexOf("\n", at), end = nl < 0 ? src.length : nl;
		lines.push({ from: at, to: end });
		if (nl < 0) break;
		at = nl + 1;
	}
	if (lines.length < 2) return null;
	const head = rowCells(src, lines[0]!.from, lines[0]!.to, 0), sep = rowCells(src, lines[1]!.from, lines[1]!.to, 0);
	if (head.length === 0 || sep.length !== head.length || !sep.every((c) => SEPARATOR_CELL.test(src.slice(c.from, c.to)))) return null;
	const ncol = head.length, rows: TableCell[][] = [];
	lines.forEach((l, i) => {
		if (i === 1) return;
		const row = rows.length;
		rows.push(rowCells(src, l.from, l.to, base).slice(0, ncol).map((c, col) => ({ row, col, from: c.from, to: c.to })));
	});
	return { from: base, to: base + src.length, ncol, rows };
}

const FENCE = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(```|~~~)/;
const tableLine = (l: string) => l.trim() !== "" && l.includes("|") && !/^\s*>/.test(l);

export function tableAround(doc: string, pos: number): TableRows | null {
	const lineAt = (p: number) => {
		const from = doc.lastIndexOf("\n", p - 1) + 1, nl = doc.indexOf("\n", p);
		return { from, to: nl < 0 ? doc.length : nl };
	};
	const here = lineAt(Math.min(pos, doc.length));
	if (!tableLine(doc.slice(here.from, here.to))) return null;
	const runLines = [here];
	for (let l = here; l.from > 0; ) {
		const up = lineAt(l.from - 1);
		if (!tableLine(doc.slice(up.from, up.to))) break;
		runLines.unshift(up);
		l = up;
	}
	for (let l = here; l.to < doc.length; ) {
		const down = lineAt(l.to + 1);
		if (!tableLine(doc.slice(down.from, down.to))) break;
		runLines.push(down);
		l = down;
	}
	let fences = 0;
	for (const m of doc.slice(0, runLines[0]!.from).split("\n")) if (FENCE.test(m)) fences++;
	if (fences % 2 === 1) return null;
	for (let h = 0; h + 1 < runLines.length; h++) {
		const a = runLines[h]!.from, t = tableRows(doc.slice(a, runLines[runLines.length - 1]!.to), a);
		if (t) return a <= here.from ? t : null;
	}
	return null;
}

export function tableCellIn(t: TableRows, from: number, to: number): TableCell | null {
	for (const row of t.rows) for (const c of row) if (c.to > c.from && from >= c.from && to <= c.to) return c;
	return null;
}

export function cellWords(doc: string, cell: { from: number; to: number }): { from: number; to: number }[] {
	const out: { from: number; to: number }[] = [];
	for (const m of doc.slice(cell.from, cell.to).matchAll(/\S+/g)) {
		const at = cell.from + m.index;
		let s = 0;
		for (const br of m[0].matchAll(/<br\s*\/?>/gi)) {
			if (br.index > s) out.push({ from: at + s, to: at + br.index });
			s = br.index + br[0].length;
		}
		if (s < m[0].length) out.push({ from: at + s, to: at + m[0].length });
	}
	return out;
}

export function drawnFrom(doc: string, cell: { from: number; to: number }, pos: number): number {
	const src = doc.slice(cell.from, cell.to), hidden = hiddenInCell(src), marks = marksInCell(src, hidden);
	for (let i = Math.max(0, pos - cell.from); i < src.length; i++) if (!hidden[i] && !marks[i]) return cell.from + i;
	return cell.to;
}

function marksInCell(src: string, hidden: Uint8Array): Uint8Array {
	const out = new Uint8Array(src.length), code = new Uint8Array(src.length);
	const plain = (i: number) => !hidden[i] && !(i > 0 && src[i - 1] === "\\" && hidden[i - 1] === 1);
	const runAt = (i: number) => {
		let j = i;
		while (j < src.length && src[j] === src[i] && plain(j)) j++;
		return j - i;
	};
	for (let i = 0; i < src.length;) {
		if (src[i] !== "`" || !plain(i)) { i++; continue; }
		const n = runAt(i);
		let j = i + n, close = -1;
		while (j < src.length && close < 0) {
			if (src[j] !== "`" || !plain(j)) { j++; continue; }
			const m = runAt(j);
			if (m === n) close = j;
			else j += m;
		}
		if (close < 0) { i += n; continue; }
		out.fill(1, i, i + n);
		out.fill(1, close, close + n);
		code.fill(1, i, close + n);
		i = close + n;
	}
	type Run = { ch: string; at: number; n: number };
	const space = (c: string | undefined) => c === undefined || /\s/.test(c);
	const inWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
	const open: Run[] = [];
	for (let i = 0; i < src.length;) {
		const c = src[i]!;
		if (code[i] || !/[*_~=]/.test(c) || !plain(i)) { i++; continue; }
		const n = runAt(i), before = src[i - 1], after = src[i + n];
		i += n;
		if ((c === "~" || c === "=") && n !== 2) continue;
		let opens = !space(after), closes = !space(before);
		if (c === "_") { opens &&= !inWord(before); closes &&= !inWord(after); }
		let left = n, at = i - n;
		for (let k = open.length - 1; closes && left > 0 && k >= 0; k--) {
			const o = open[k]!;
			if (o.ch !== c) continue;
			const m = Math.min(o.n, left);
			out.fill(1, o.at + o.n - m, o.at + o.n);
			out.fill(1, at, at + m);
			o.n -= m;
			left -= m;
			at += m;
			open.length = o.n > 0 ? k + 1 : k;
		}
		if (left > 0 && opens) open.push({ ch: c, at, n: left });
	}
	return out;
}

export function cellStart(doc: string, cell: { from: number; to: number }): number {
	const f = drawnFrom(doc, cell, cell.from);
	return f < cell.to ? f : cell.from;
}

export function startsUndrawn(doc: string, cell: { from: number; to: number }, from: number): boolean {
	return drawnFrom(doc, cell, from) !== from;
}

const ENTITY = /&(?:[A-Za-z][A-Za-z0-9]*|#\d+|#[xX][0-9a-fA-F]+);/g;

export function hiddenInCell(src: string): Uint8Array {
	const out = new Uint8Array(src.length);
	const mark = (a: number, b: number) => out.fill(1, a, b);
	for (const m of src.matchAll(/<\/?[A-Za-z][^<>]*>/g)) mark(m.index, m.index + m[0].length);
	for (const m of src.matchAll(ENTITY)) if (src[m.index - 1] !== "\\") mark(m.index + 1, m.index + m[0].length);
	for (const m of src.matchAll(/%%[\s\S]*?%%/g)) mark(m.index, m.index + m[0].length);
	for (const m of src.matchAll(/(!?)\[\[([^\]]*)\]\]/g)) {
		const open = m.index, inner = open + m[1]!.length + 2, end = open + m[0].length, bar = m[2]!.search(/\\?\|/);
		mark(open, inner);
		mark(end - 2, end);
		if (bar < 0) continue;
		if (m[1]) mark(inner + bar, end - 2);
		else mark(inner, inner + bar + (m[2]![bar] === "\\" ? 2 : 1));
	}
	for (const m of src.matchAll(/(!?)\[([^\]]*)\]\(([^)]*)\)/g)) {
		const text = m.index + m[1]!.length + 1;
		mark(m.index, text);
		mark(text + m[2]!.length, m.index + m[0].length);
	}
	for (let i = 0; i + 1 < src.length; i++) {
		if (src[i] !== "\\") continue;
		if (src[i + 1] !== "|" && /[!-/:-@[-`{-~]/.test(src[i + 1]!)) out[i] = 1;
		i++;
	}
	return out;
}

function alignInOrder(src: string, shown: string, hidden: Uint8Array, exact: boolean): Int32Array | null {
	const out = new Int32Array(src.length).fill(-1);
	let j = 0;
	for (let i = 0; i < src.length; i++) {
		if (hidden[i]) continue;
		if (j >= shown.length) {
			if (exact) return null;
			break;
		}
		if (src[i] === "\\" && src[i + 1] === "|" && shown[j] === "|") {
			out[i] = out[i + 1] = j++;
			i++;
		} else if (src[i] === shown[j]) out[i] = j++;
		else if (exact) return null;
	}
	return exact && j !== shown.length ? null : out;
}

const ALIGN_PAIRS = 1 << 21;
let lastAlign: { src: string; shown: string; out: Int32Array } | null = null;

export function alignShown(src: string, shown: string): Int32Array {
	if (lastAlign && lastAlign.src === src && lastAlign.shown === shown) return lastAlign.out;
	const out = alignCell(src, shown);
	lastAlign = { src, shown, out };
	return out;
}

function alignCell(src: string, shown: string): Int32Array {
	const n = src.length, m = shown.length, out = new Int32Array(n).fill(-1);
	if (src === shown) {
		for (let i = 0; i < n; i++) out[i] = i;
		return out;
	}
	const hidden = hiddenInCell(src);
	const exact = alignInOrder(src, shown, hidden, true);
	if (exact) return exact;
	if ((n + 1) * (m + 1) > ALIGN_PAIRS) return alignInOrder(src, shown, hidden, false)!;
	const R = n + m + 2, P = R, W = P * (n + 1) + R, w = m + 1;
	const choice = new Uint8Array((n + 1) * w);
	let next2 = [new Float64Array(w), new Float64Array(w), new Float64Array(w)];
	let next1 = [new Float64Array(w), new Float64Array(w), new Float64Array(w)];
	let row = [new Float64Array(w), new Float64Array(w), new Float64Array(w)];
	for (let i = n; i >= 0; i--) {
		for (let j = m; j >= 0; j--) {
			const step = j < m && i < n ? (src[i] === "\\" && src[i + 1] === "|" && shown[j] === "|" ? 2 : src[i] === shown[j] ? 1 : 0) : 0;
			const matched = (step === 2 ? next2[0]![j + 1]! : step === 1 ? next1[0]![j + 1]! : Infinity) + (hidden[i] ? P : 0);
			const skipSrc = i < n ? next1[1]![j]! : Infinity, skipShown = j < m ? W + row[2]![j + 1]! : Infinity;
			let packed = 0;
			for (let s = 0; s < 3; s++) {
				const b = skipSrc + (s === 1 ? 0 : 1), c = skipShown + (s === 2 ? 0 : 1);
				let best = i === n && j === m ? 0 : matched, pick = 0;
				if (b < best) { best = b; pick = 1; }
				if (c < best) { best = c; pick = 2; }
				row[s]![j] = best;
				packed |= pick << (2 * s);
			}
			choice[i * w + j] = packed;
		}
		[next2, next1, row] = [next1, row, next2];
	}
	for (let i = 0, j = 0, s = 0; i < n && j < m; ) {
		const pick = (choice[i * w + j]! >> (2 * s)) & 3;
		if (pick === 0) {
			out[i] = j;
			if (src[i] === "\\" && src[i + 1] === "|" && shown[j] === "|") out[++i] = j;
			i++;
			j++;
		} else if (pick === 1) i++;
		else j++;
		s = pick;
	}
	return out;
}

function pairSameKeys(ok: readonly string[], nk: readonly string[], out: number[], taken: boolean[]): void {
	const pair = (i: number, j: number) => { out[i] = j; taken[j] = true; };
	let p = 0, s = 0;
	for (; p < ok.length && p < nk.length && ok[p] === nk[p]; p++) pair(p, p);
	for (; p + s < ok.length && p + s < nk.length && ok[ok.length - 1 - s] === nk[nk.length - 1 - s]; s++) pair(ok.length - 1 - s, nk.length - 1 - s);
	const byKey = new Map<string, number[]>(), held = new Map<string, number>(), seen = new Map<string, number>();
	for (let j = p; j < nk.length - s; j++) { const l = byKey.get(nk[j]!); if (l) l.push(j); else byKey.set(nk[j]!, [j]); }
	for (let i = p; i < ok.length - s; i++) held.set(ok[i]!, (held.get(ok[i]!) ?? 0) + 1);
	for (let i = p; i < ok.length - s; i++) {
		const k = ok[i]!, l = byKey.get(k), n = seen.get(k) ?? 0;
		seen.set(k, n + 1);
		if (l && l.length === held.get(k)) pair(i, l[n]!);
	}
}

function pairByKey(ok: readonly string[], nk: readonly string[]): number[] {
	const out = new Array<number>(ok.length).fill(-1), taken = new Array<boolean>(nk.length).fill(false);
	pairSameKeys(ok, nk, out, taken);
	for (let i = 0; i < ok.length; i++) {
		if (out[i]! >= 0) continue;
		let hi = i;
		while (hi < ok.length && out[hi]! < 0) hi++;
		const nlo = i > 0 ? out[i - 1]! : -1, nhi = hi < ok.length ? out[hi]! : nk.length, free: number[] = [];
		for (let j = nlo + 1; j < nhi; j++) if (!taken[j]) free.push(j);
		if (nlo < nhi && free.length === hi - i) free.forEach((j, k) => { out[i + k] = j; taken[j] = true; });
		i = hi;
	}
	return out;
}

function cellMoved(oldDoc: string, ot: TableRows, oc: TableCell, newDoc: string, nt: TableRows): TableCell | null {
	const cellText = (doc: string, t: TableRows, r: number, c: number) => { const x = t.rows[r]?.[c]; return x ? doc.slice(x.from, x.to) : ""; };
	const same = ot.rows.length === nt.rows.length;
	const key = (doc: string, t: TableRows, c: number) => (same ? t.rows.map((_, r) => cellText(doc, t, r, c)).join("\u0000") : cellText(doc, t, 0, c));
	const cols = pairByKey(Array.from({ length: ot.ncol }, (_, c) => key(oldDoc, ot, c)), Array.from({ length: nt.ncol }, (_, c) => key(newDoc, nt, c)));
	const nc = cols[oc.col]!;
	if (nc < 0) return null;
	const kept = cols.map((j, c) => [c, j] as const).filter(([, j]) => j >= 0);
	const okeys = ot.rows.map((_, r) => kept.map(([c]) => cellText(oldDoc, ot, r, c)).join("\u0000"));
	const nkeys = nt.rows.map((_, r) => kept.map(([, j]) => cellText(newDoc, nt, r, j)).join("\u0000"));
	const rows = new Array<number>(ot.rows.length).fill(-1), taken = new Array<boolean>(nt.rows.length).fill(false);
	pairSameKeys(okeys, nkeys, rows, taken);
	if (rows[oc.row]! < 0) {
		let lo = oc.row - 1, hi = oc.row + 1;
		while (lo >= 0 && rows[lo]! < 0) lo--;
		while (hi < rows.length && rows[hi]! < 0) hi++;
		const nlo = lo >= 0 ? rows[lo]! : -1, nhi = hi < rows.length ? rows[hi]! : nt.rows.length;
		const oldGap = hi - lo - 1, free: number[] = [];
		for (let j = nlo + 1; j < nhi; j++) if (!taken[j]) free.push(j);
		if (nlo < nhi && free.length === oldGap) rows[oc.row] = free[oc.row - lo - 1]!;
	}
	const nr = rows[oc.row]!;
	const cell = nr >= 0 ? nt.rows[nr]?.[nc] : undefined;
	return cell && cell.to > cell.from ? cell : null;
}

export function refindInTables(before: readonly AttachmentData[], mapped: readonly AttachmentData[], oldDoc: () => string, newDoc: () => string, changes: ChangeDesc): readonly AttachmentData[] {
	let out: AttachmentData[] | null = null, od: string | null = null, nd: string | null = null;
	const prev = new Map<string, AttachmentRecord>();
	for (const a of before) if (!isOpaqueAttachment(a)) prev.set(a.id, a);
	for (let i = 0; i < mapped.length; i++) {
		const a = mapped[i]!;
		if (isOpaqueAttachment(a)) continue;
		const b = prev.get(a.id)?.target;
		if (!b || b.kind !== "range" || b.to <= b.from) continue;
		const standing = a.target.from !== a.target.to;
		if (standing && !edgeReached(b, changes)) continue;
		const o = (od ??= oldDoc()), ot = tableAround(o, b.from), oc = ot && tableCellIn(ot, b.from, b.to);
		if (!ot || !oc) continue;
		const n = (nd ??= newDoc()), nt = tableAround(n, Math.min(changes.mapPos(ot.from, -1), n.length));
		const nc = nt && cellMoved(o, ot, oc, n, nt);
		if (!nc) continue;
		const was = o.slice(oc.from, oc.to), now = n.slice(nc.from, nc.to), s0 = b.from - oc.from, s1 = b.to - oc.from;
		const old = startsUndrawn(o, oc, b.from), whole = s1 === was.length && (s0 === 0 || b.from === cellStart(o, oc));
		if (standing && (old || !whole || !CELL_TEXT.test(was.slice(s0)))) continue;
		let from = old ? nc.from : cellStart(n, nc), to = nc.to;
		if (!whole) {
			let p = 0, s = 0;
			while (p < was.length && p < now.length && was[p] === now[p]) p++;
			while (s < was.length && s < now.length && was[was.length - 1 - s] === now[now.length - 1 - s]) s++;
			const d = now.length - was.length, after = s1 <= p, ahead = s0 >= was.length - s;
			if (after && (!ahead || d === 0)) { from = nc.from + s0; to = nc.from + s1; }
			else if (ahead && !after) { from = nc.from + s0 + d; to = nc.from + s1 + d; }
		}
		if (!old && startsUndrawn(n, nc, from)) { const f = drawnFrom(n, nc, from); if (f < to) from = f; }
		if (standing && from === a.target.from && to === a.target.to) continue;
		(out ??= mapped.slice())[i] = { ...a, target: { ...a.target, from, to } };
	}
	return out ?? mapped;
}

const CELL_TEXT = /\s|[*_~=`$^[\]()<>\\%&]/;

function edgeReached(t: { from: number; to: number }, changes: ChangeDesc): boolean {
	let hit = false;
	changes.iterChangedRanges((fromA, toA) => {
		if ((fromA <= t.from && toA >= t.from) || (fromA <= t.to && toA >= t.to)) hit = true;
	});
	return hit;
}

export function cellEdgeReached(before: readonly AttachmentData[], changes: ChangeDesc, lineAt: (pos: number) => { from: number; text: string }): boolean {
	for (const a of before) {
		if (isOpaqueAttachment(a) || a.target.kind !== "range" || a.target.to <= a.target.from || !edgeReached(a.target, changes)) continue;
		const l = lineAt(a.target.from);
		if (l.text.includes("|") && CELL_TEXT.test(l.text.slice(a.target.from - l.from, a.target.to - l.from))) return true;
	}
	return false;
}

export function resolveAttachments(list: AttachmentData[], doc: string): { list: AttachmentData[]; status: Map<string, AttachmentStatus> } {
	const status = new Map<string, AttachmentStatus>();
	let out: AttachmentData[] | null = null;
	let built: FlatText | null = null;
	const flat = () => (built ??= flatText(doc));
	for (let i = 0; i < list.length; i++) {
		const a = list[i]!;
		const pin = tie(a);
		if (isOpaqueAttachment(a)) {
			if (pin && !isRide(pin)) {
				const target = resolveTarget(pin.target, doc, flat);
				status.set(pin.id, target ? "resolved" : "needs-reattachment");
				if (target && target !== pin.target) (out ??= list.slice())[i] = packed({ ...pin, target });
			} else status.set(a.id, "needs-reattachment");
			continue;
		}
		const target = resolveTarget(a.target, doc, flat);
		if (!target) { status.set(a.id, "needs-reattachment"); continue; }
		status.set(a.id, "resolved");
		if (target !== a.target) (out ??= list.slice())[i] = { ...a, target };
	}
	return { list: out ?? list, status };
}

export function followOffset(record: AttachmentRecord, refNow: { x: number; y: number } | null): { dx: number; dy: number } | null {
	if (!refNow || !finite(refNow.x) || !finite(refNow.y)) return null;
	return { dx: refNow.x - record.ref.x, dy: refNow.y - record.ref.y };
}

export function attachmentMembership(list: readonly AttachmentData[]): Map<string, string> {
	const members = new Map<string, string>();
	for (const a of list) if (!isOpaqueAttachment(a)) for (const id of a.strokeIds) members.set(id, a.id);
	return members;
}

export function attachmentSelection(list: readonly AttachmentData[], ids: readonly string[]): { attach: boolean; detach: boolean; groupIds: string[]; expandedIds: string[] } {
	const members = attachmentMembership(list), selected = [...new Set(ids)];
	const groupIds = [...new Set(selected.flatMap((id) => (members.has(id) ? [members.get(id)!] : [])))];
	const grouped = new Set(groupIds);
	const expandedIds = [...new Set([...selected, ...list.flatMap((a) => (!isOpaqueAttachment(a) && grouped.has(a.id) ? a.strokeIds : []))])];
	return {
		attach: selected.length > 0,
		detach: groupIds.length > 1 || (groupIds.length === 1 && selected.every((id) => members.has(id))),
		groupIds,
		expandedIds,
	};
}

function withRecord(list: readonly AttachmentData[], id: string, record: AttachmentRecord | null): AttachmentData[] {
	const at = list.findIndex((a) => a.id === id);
	if (at === -1) return record ? [...list, record] : list.slice();
	const out = list.slice();
	if (record) out[at] = record;
	else out.splice(at, 1);
	return out;
}

export function attachGroup(list: readonly AttachmentData[], record: AttachmentRecord): { list: AttachmentData[]; step: AttachStep | null } {
	const members = new Set(record.strokeIds);
	if (list.some((a) => !isOpaqueAttachment(a) && a.id !== record.id && a.strokeIds.some((id) => members.has(id)))) return { list: list.slice(), step: null };
	const before = list.find((a): a is AttachmentRecord => a.id === record.id && !isOpaqueAttachment(a)) ?? null;
	return { list: withRecord(list, record.id, record), step: { type: "attach", id: record.id, before, after: record } };
}

export function detachGroup(list: readonly AttachmentData[], id: string): { list: AttachmentData[]; step: AttachStep | null } {
	const before = list.find((a): a is AttachmentRecord => a.id === id && !isOpaqueAttachment(a)) ?? null;
	if (!before) return { list: list.slice(), step: null };
	return { list: withRecord(list, id, null), step: { type: "attach", id, before, after: null } };
}

export function applyAttachStep(list: readonly AttachmentData[], step: AttachStep): AttachmentData[] {
	return withRecord(list, step.id, step.after);
}

export function invertAttachStep(step: AttachStep): AttachStep {
	const s = step.settle;
	if (!s) return { type: "attach", id: step.id, before: step.after, after: step.before };
	const settle = { strokeIds: s.strokeIds, dx: s.dx.map((d) => -d), dy: s.dy.map((d) => -d), from: s.from.map((p, i) => ({ x: p.x + s.dx[i]!, y: p.y + s.dy[i]! })) };
	return { type: "attach", id: step.id, before: step.after, after: step.before, settle };
}

export function replaceMembers(list: readonly AttachmentData[], pieces: ReadonlyMap<string, readonly string[]>): AttachmentData[] {
	if (pieces.size === 0) return list.slice();
	return list.map((a) => {
		if (isOpaqueAttachment(a)) {
			const ride = tie(a);
			if (!ride || !isRide(ride) || !ride.strokeIds.some(id => pieces.has(id))) return a;
			const strokeIds = [...new Set(ride.strokeIds.flatMap(id => pieces.get(id) ?? [id]))];
			return packed({ ...ride, strokeIds });
		}
		if (!a.strokeIds.some((id) => pieces.has(id))) return a;
		return { ...a, strokeIds: [...new Set(a.strokeIds.flatMap((id) => (pieces.has(id) ? [...pieces.get(id)!] : [id])))] };
	});
}

export function insertSpaceMembers(list: readonly AttachmentData[], seam: number, firstLineY: ReadonlyMap<string, number>): { move: Set<string>; hold: Set<string> } {
	const move = new Set<string>(), hold = new Set<string>(), pins = pinsOf(list);
	for (const a of list) {
		if (isOpaqueAttachment(a)) {
			const ride = tie(a);
			if (ride && isRide(ride)) {
				const pin = pins.get(ride.target.image);
				if (ride.target.image) {
					const y = pin && firstLineY.get(pin.id);
					for (const id of ride.strokeIds) (y !== undefined && y >= seam ? move : hold).add(id);
				}
			}
			continue;
		}
		const y = firstLineY.get(a.id);
		for (const id of a.strokeIds) (y !== undefined && y >= seam ? move : hold).add(id);
	}
	return { move, hold };
}
