// Recover ink: lists every ink file no note or PDF is showing, through list, stat and read only.
import { isSafePageId, parsePage, type PageData } from "../model/PageData";
import { familyOf, isPdfInkId, pdfInkIdFromHead } from "../pdf/PdfIdentity";
import type { PdfHead } from "../pdf/PdfHead";
import { sha256 } from "../pdf/Sha256";
import { isLiveSidecarName } from "../persistence/InkFolder";
import { isSyncToolCopyName, oneDriveCopyOf, syncToolCopyOf } from "../persistence/SyncToolCopies";
import { SLIDES_SIDECAR_SUFFIX } from "../slides/SlidesSections";
import { tl } from "../i18n/tl";

/** The only vault calls the find may make. */
export interface FindInkAdapter {
	exists(path: string): Promise<boolean>;
	list(path: string): Promise<{ files: string[]; folders: string[] }>;
	stat(path: string): Promise<{ mtime: number; size?: number } | null>;
	read(path: string): Promise<string>;
}

/** What the plugin knows that the disk does not say. */
export interface FindInkLookups {
	censusReady: boolean;
	notesFor: (pageId: string) => string[];
	pdfHeadAt: (path: string) => Promise<PdfHead | null>;
	pending?: (pageId: string) => "busy" | "wait" | null;
	/** True while a deleted PDF at the path is in its grace, opened this session or not. */
	pdfWaiting?: (path: string) => boolean;
	/** The file the store serves for the page now, its pin first; asked only of a page with a live file in more than one ink folder. */
	shownPath?: (pageId: string) => Promise<string>;
}

export type FoundWhere = "trash" | "kept" | "decided" | "none-found";

export type FoundKind =
	| "trash"
	| "trash-wipe"
	| "trash-tmp"
	| "trash-flush"
	| "trash-superseded"
	| "trash-external"
	| "conflict"
	| "migration"
	| "flush-conflict"
	| "adoption"
	| "superseded"
	| "damaged"
	| "tmp"
	| "flush"
	| "sync-copy"
	| "decided"
	| "split-copy"
	| "live";

export interface FoundRow {
	path: string;
	where: FoundWhere;
	kind: FoundKind;
	pageId: string | null;
	presentation: boolean;
	pdf: boolean;
	notes: string[];
	pdfPaths: string[];
	olderPdfVersion: boolean;
	/** Live-named PDF ink that claims a path, every claimed path read and holding no PDF. */
	pdfGone: boolean;
	/** inkReadStamp of the text the list read; null when the read failed. */
	readStamp: string | null;
	canPutBack: boolean;
	strokes: number | null;
	textBoxes: number;
	images: number;
	readable: boolean;
	date: number;
	/** On a -wipe row: ink in its copy is gone from its page now. Unset reads as gone. */
	inkGone?: boolean;
}

export interface FindInkResult {
	ready: boolean;
	rows: FoundRow[];
	/** A folder that is there could not be listed or asked about: the rows are not every orphan. */
	unchecked: boolean;
}

/** What Show file may use; it is not the find's adapter. */
export interface ShowFileHost {
	isDesktopApp: boolean;
	/** The desktop app on a Mac: the button names Finder. */
	isMacOS?: boolean;
	getFullPath: (path: string) => string;
	reveal: (fullPath: string) => void;
	show: (text: string) => void;
	copy: (text: string) => Promise<void>;
}

/** The list's screen words, kept word for word as typed. */
export const FIND_INK_WORDS = Object.freeze({
	command: tl("Ink recovery window (recover lost ink)"),
	title: tl("Recover ink"),
	tagline: tl("Orphaned ink: ink that is not on a note or PDF right now."),
	empty: tl("There is no ink to recover."),
	restore: tl("Restore"),
	showFile: tl("Show file in explorer"),
	deletedAsk: tl("You deleted this ink on {date} at {time}. Restore it to {name}?", { date: "{date}", time: "{time}", name: "{name}" }),
	deletedLine: tl("You deleted this ink at {time}", { time: "{time}" }),
	hasInk: tl("{name} already has ink.", { name: "{name}" }),
	changed: tl("Ink has changed since you opened the list. Close and re-open the list to update."),
});

/** The words written to his rules for the list. */
export const FIND_INK_RULE_WORDS = Object.freeze({
	unknownNote: tl("Missing note"),
	unknownPdf: tl("Missing PDF"),
	unreadable: tl("can't be read"),
	olderPdf: tl("older version of this PDF"),
	twoNotes: tl("two notes share this ink"),
	unfinishedSave: tl("Unfinished save"),
	slides: tl("slides"),
	loading: tl("Obsidian is still loading your notes. Try again in a moment."),
	moving: tl("This ink is still being moved. Try again in a moment."),
	pdfGone: tl("PDF moved or deleted"),
	unchecked: tl("Some ink could not be read. Close and re-open the list to try again."),
	showFileMac: tl("Show file in Finder"),
	copyPath: tl("Copy file path"),
	restoreDoes: tl("Puts this ink back on {name}.", { name: "{name}" }),
	restorePdfFirst: tl("Open the PDF first. Then this puts the ink back on it."),
	restoreNoteFirst: tl("Open a note first. Then this puts the ink on it."),
	newNoteDoes: tl("Opens this ink in a new note, {name}.", { name: "{name}" }),
	newNoteDoesUnnamed: tl("Opens this ink in a new note."),
	today: tl("Today"),
	yesterday: tl("Yesterday"),
});

const TRASH_TAGS: Readonly<Record<string, FoundKind>> = {
	wipe: "trash-wipe",
	tmp: "trash-tmp",
	flush: "trash-flush",
	superseded: "trash-superseded",
	external: "trash-external",
};

const ADOPTION = /^(.+)\.conflict-external-.+-(?:outgoing|incoming)\.json$/;
const FLUSH_COPY = /^(.+)\.flush-conflict-\d+(?:-\d+)?\.json$/;
const MOVE_COPY = /^(.+)\.conflict-migration-\d+(?:-\d+)?\.json$/;
const KEPT_COPY = /^(.+)\.conflict-\d+(?:-\d+)?\.json$/;
const MARKERS: readonly [marker: string, kind: FoundKind][] = [
	[".conflict-resolved-", "decided"],
	[".flush-conflict-", "flush-conflict"],
	[".superseded-", "superseded"],
	[".damaged-", "damaged"],
	[".conflict-", "conflict"],
];
const DIGITS = /^\d+$/;
const TAG_WORD = /^[a-z]+$/;

/** A file's place and maker, read from its name. */
interface Named {
	path: string;
	where: FoundWhere;
	kind: FoundKind;
	nameId: string | null;
	stamp: number | null;
}

function baseOf(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/** `<id>-<ms>[-<n>][-<tag>]`, read from the right; with the id inside known, read after it. */
function parseTrashStem(stem: string, inner: string | null): { id: string | null; stamp: number | null; tag: string } {
	let rest = stem;
	let tag = "";
	const cut = rest.lastIndexOf("-");
	if (cut > 0 && TAG_WORD.test(rest.slice(cut + 1))) {
		tag = rest.slice(cut + 1);
		rest = rest.slice(0, cut);
	}
	if (inner !== null && rest.startsWith(`${inner}-`)) {
		const m = /^(\d+)(?:-\d+)?$/.exec(rest.slice(inner.length + 1));
		if (m) return { id: inner, stamp: Number(m[1]), tag };
	}
	const parts = rest.split("-");
	const n = parts.length;
	const last = parts[n - 1] ?? "";
	const before = parts[n - 2] ?? "";
	if (n >= 3 && DIGITS.test(last) && DIGITS.test(before) && Number(last) >= 2 && Number(last) < Number(before)) {
		return { id: parts.slice(0, n - 2).join("-"), stamp: Number(before), tag };
	}
	if (n >= 2 && DIGITS.test(last)) return { id: parts.slice(0, n - 1).join("-"), stamp: Number(last), tag };
	return { id: null, stamp: null, tag };
}

function nameTrash(path: string): Named | null {
	const base = baseOf(path);
	if (!base.endsWith(".json")) return null;
	if (isSyncToolCopyName(base) || base.includes(".sync-conflict-")) {
		const of = syncToolCopyOf(base);
		const parsed = of === null ? null : parseTrashStem(of, null);
		return { path, where: "trash", kind: "sync-copy", nameId: parsed?.id ?? of, stamp: parsed?.stamp ?? null };
	}
	const parsed = parseTrashStem(base.slice(0, -".json".length), null);
	return { path, where: "trash", kind: TRASH_TAGS[parsed.tag] ?? "trash", nameId: parsed.id, stamp: parsed.stamp };
}

function nameKept(path: string): Named | null {
	const base = baseOf(path);
	const kept = (kind: FoundKind, nameId: string | null): Named => ({ path, where: kind === "decided" ? "decided" : "kept", kind, nameId, stamp: null });
	if (base.endsWith(".json.tmp")) return kept("tmp", base.slice(0, -".json.tmp".length));
	if (base.endsWith(".json.flush")) return kept("flush", base.slice(0, -".json.flush".length));
	if (!base.endsWith(".json")) return null;
	if (isSyncToolCopyName(base) || base.includes(".sync-conflict-")) return kept("sync-copy", syncToolCopyOf(base));
	if (base.includes(".conflict-resolved-")) return kept("decided", base.slice(0, base.indexOf(".conflict-resolved-")));
	const m = ADOPTION.exec(base);
	if (m) return kept("adoption", m[1] ?? null);
	const flush = FLUSH_COPY.exec(base);
	if (flush) return kept("flush-conflict", flush[1] ?? null);
	const moved = MOVE_COPY.exec(base);
	if (moved) return kept("migration", moved[1] ?? null);
	const copy = KEPT_COPY.exec(base);
	if (copy) return kept("conflict", copy[1] ?? null);
	for (const [marker, kind] of MARKERS) if (base.includes(marker)) return kept(kind, base.slice(0, base.indexOf(marker)));
	if (isLiveSidecarName(base)) return { path, where: "none-found", kind: "live", nameId: base.slice(0, -".json".length), stamp: null };
	return null;
}

interface ReadPage {
	page: PageData | null;
	innerId: string | null;
	/** It parses as JSON but is not a page. */
	foreign: boolean;
}

/** The page in a file: a carrier's page is read from inside it; a newer build's or a lossy page is not readable here. */
function readPage(text: string, fallbackId: string): ReadPage {
	let raw: unknown;
	try {
		raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
	} catch {
		return { page: null, innerId: null, foreign: false };
	}
	let body = text;
	if (raw && typeof raw === "object" && "flushBase" in raw) {
		const inner = (raw as { page?: unknown }).page;
		raw = inner;
		body = JSON.stringify(inner);
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { page: null, innerId: null, foreign: true };
	const o = raw as Record<string, unknown>;
	if (typeof o.schemaVersion !== "number" || typeof o.pageId !== "string") return { page: null, innerId: null, foreign: true };
	const innerId = isSafePageId(o.pageId) ? o.pageId : null;
	const parsed = parsePage(body, innerId ?? fallbackId);
	const whole = !parsed.recovered && !parsed.damaged && parsed.futureVersion === undefined;
	return { page: whole ? parsed.data : null, innerId, foreign: false };
}

/** Gone: a stroke, text box or picture in the copy, by id, is in none of the page's live ink files, or there is no live file. Not gone: an empty copy, a call that throws, a live file that is not a whole page. */
async function inkGoneFromPage(adapter: FindInkAdapter, folders: readonly string[], pageId: string, copy: PageData): Promise<boolean> {
	const wanted = inkIds(copy);
	if (wanted.size === 0) return false;
	const held = new Set<string>();
	let anyLive = false;
	for (const folder of folders) {
		const path = `${folder}/${pageId}.json`;
		let text: string;
		try {
			if (!(await adapter.exists(path))) continue;
			text = await adapter.read(path);
		} catch {
			return false;
		}
		const live = readPage(text, pageId).page;
		if (live === null) return false;
		anyLive = true;
		for (const id of inkIds(live)) held.add(id);
	}
	if (!anyLive) return true;
	for (const id of wanted) if (!held.has(id)) return true;
	return false;
}

/** Every stroke, text box and picture id in a page, each kind kept apart. */
function inkIds(page: PageData): Set<string> {
	return new Set([...page.strokes.map((s) => `stroke:${s.id}`), ...page.textBoxes.map((b) => `text:${b.id}`), ...page.images.map((i) => `picture:${i.id}`)]);
}

type HeadAnswer = { kind: "none" } | { kind: "threw" } | { kind: "family"; family: string };

/** Lists every ink file no note or PDF is showing; it writes, renames and deletes nothing. */
export async function findInkOffPage(adapter: FindInkAdapter, folders: readonly string[], lookups: FindInkLookups): Promise<FindInkResult> {
	if (!lookups.censusReady) return { ready: false, rows: [], unchecked: false };
	const named: Named[] = [];
	let unchecked = false;
	const inkFolders = [...new Set(folders)];
	for (const folder of inkFolders) {
		const kept = await listFiles(adapter, folder);
		const trash = await listFiles(adapter, `${folder}/trash`);
		if (kept === null || trash === null) unchecked = true;
		// A OneDrive copy (`oneDriveCopyOf`) is a kept sync-copy of its live page.
		const oneDrive = { names: new Set((kept ?? []).map(baseOf)), read: (name: string) => adapter.read(`${folder}/${name}`).catch(() => null), noteOwns: (id: string) => lookups.notesFor(id).length > 0 };
		for (const path of kept ?? []) {
			const n = nameKept(path);
			const of = n?.kind === "live" ? await oneDriveCopyOf(baseOf(path), oneDrive) : null;
			if (n) named.push(of === null ? n : { path, where: "kept", kind: "sync-copy", nameId: of, stamp: null });
		}
		for (const path of trash ?? []) {
			const n = nameTrash(path);
			if (n) named.push(n);
		}
	}
	const heads = new Map<string, HeadAnswer>();
	// One head read per PDF path, one at a time.
	const headAt = async (path: string): Promise<HeadAnswer> => {
		const known = heads.get(path);
		if (known) return known;
		let answer: HeadAnswer;
		try {
			const head = await lookups.pdfHeadAt(path);
			answer = head ? { kind: "family", family: familyOf(await pdfInkIdFromHead(head.head, head.byteLength)) } : { kind: "none" };
		} catch {
			answer = { kind: "threw" };
		}
		heads.set(path, answer);
		return answer;
	};
	// A page with a live file in more than one ink folder: the one the store serves, asked once per page.
	const livePaths = new Map<string, string[]>();
	for (const n of named) if (n.kind === "live" && n.nameId !== null) livePaths.set(n.nameId, [...(livePaths.get(n.nameId) ?? []), n.path]);
	const served = new Map<string, string | null>();
	const servedAt = async (pageId: string): Promise<string | null> => {
		const at = livePaths.get(pageId) ?? [];
		if (at.length < 2 || lookups.shownPath === undefined) return null;
		if (!served.has(pageId)) {
			const path = await lookups.shownPath(pageId).catch(() => null);
			served.set(pageId, path !== null && at.includes(path) ? path : null);
		}
		return served.get(pageId) ?? null;
	};
	const rows: FoundRow[] = [];
	for (const n of named) {
		const row = await rowOf(adapter, lookups, n, headAt, inkFolders, servedAt);
		if (row) rows.push(row);
	}
	rows.sort((a, b) => b.date - a.date || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return { ready: true, rows, unchecked };
}

/** A folder's own files: none when it is not there; null when it is there, or may be, and could not be listed. */
async function listFiles(adapter: FindInkAdapter, folder: string): Promise<string[] | null> {
	let present: boolean;
	try {
		present = await adapter.exists(folder);
	} catch {
		return null;
	}
	if (!present) return [];
	try {
		return (await adapter.list(folder)).files;
	} catch {
		return null;
	}
}

function noteIdOf(pageId: string): string {
	return pageId.endsWith(SLIDES_SIDECAR_SUFFIX) ? pageId.slice(0, -SLIDES_SIDECAR_SUFFIX.length) : pageId;
}

async function rowOf(
	adapter: FindInkAdapter,
	lookups: FindInkLookups,
	n: Named,
	headAt: (path: string) => Promise<HeadAnswer>,
	folders: readonly string[],
	servedAt: (pageId: string) => Promise<string | null>
): Promise<FoundRow | null> {
	const live = n.kind === "live";
	const nameId = n.nameId !== null && isSafePageId(n.nameId) ? n.nameId : null;
	// A file a save or a wait still holds is left out.
	if ((live || n.kind === "tmp" || n.kind === "flush") && nameId !== null && lookups.pending?.(nameId)) return null;
	// A live page whose note is found is on its page; its live file in another ink folder, not the one served, is a hidden copy.
	let shown: string | null = null;
	if (live && nameId !== null && !isPdfInkId(nameId) && lookups.notesFor(noteIdOf(nameId)).length > 0) {
		shown = await servedAt(nameId);
		if (shown === null || shown === n.path) return null;
	}
	const hidden = shown !== null;
	let text: string | null;
	try {
		text = await adapter.read(n.path);
	} catch {
		text = null;
	}
	const read = text === null ? { page: null, innerId: null, foreign: false } : readPage(text, nameId ?? "unknown");
	if (live && read.foreign) return null;
	// A hidden copy byte for byte the served one is no row.
	if (shown !== null && text !== null && text === (await adapter.read(shown).catch(() => null))) return null;
	const pageId = read.innerId ?? nameId;
	const page = read.page;
	// A copy that holds no stroke, text box or picture is no row; one that cannot be read still is.
	if ((!live || hidden) && page !== null && page.strokes.length === 0 && page.textBoxes.length === 0 && page.images.length === 0) return null;
	const pdf = page?.surface === "pdf" || (pageId !== null && isPdfInkId(pageId));
	const pdfPaths = pdf && page ? [...(page.pdfPaths ?? [])] : [];
	// Live PDF ink a PDF deletion still holds by its path is left out, as any wait is.
	if (live && pdf && pdfPaths.some((p) => lookups.pdfWaiting?.(p) === true)) return null;
	let own = false;
	let other = false;
	let threw = false;
	for (const p of pdfPaths) {
		const answer = await headAt(p);
		if (answer.kind === "threw") threw = true;
		else if (answer.kind === "family") {
			if (pageId !== null && answer.family === familyOf(pageId)) {
				own = true;
				break;
			}
			other = true;
		}
	}
	// PDF ink is live while a PDF of its own contents stands at a path it claims; a head read that throws holds it as a wait does.
	if (live && pdf && (own || threw)) return null;
	const olderPdfVersion = !own && !threw && other;
	// Live PDF ink that reached here found no PDF of its own and no read threw; with no other PDF either, every path is empty.
	const pdfGone = live && pdf && pdfPaths.length > 0 && !other;
	const notes = pdf || pageId === null ? [] : lookups.notesFor(noteIdOf(pageId));
	const readable = page !== null;
	const stamp = n.where === "trash" ? trashStamp(n, read.innerId) : null;
	const date = stamp ?? (await adapter.stat(n.path).catch(() => null))?.mtime ?? 0;
	const readStamp = text === null ? null : await inkReadStamp(text);
	const inkGone = n.kind !== "trash-wipe" ? undefined : page !== null && pageId !== null && isSafePageId(pageId) && (await inkGoneFromPage(adapter, folders, pageId, page));
	return {
		path: n.path,
		where: hidden ? "kept" : n.where,
		kind: hidden ? "split-copy" : n.kind,
		pageId,
		presentation: pageId !== null && pageId.endsWith(SLIDES_SIDECAR_SUFFIX),
		pdf,
		notes,
		pdfPaths,
		olderPdfVersion,
		pdfGone,
		readStamp,
		canPutBack: readable && !olderPdfVersion && notes.length <= 1 && n.kind !== "tmp" && n.kind !== "flush" && n.kind !== "damaged",
		strokes: page ? page.strokes.length : null,
		textBoxes: page ? page.textBoxes.length : 0,
		images: page ? page.images.length : 0,
		readable,
		date,
		...(inkGone === undefined ? {} : { inkGone }),
	};
}

/** SHA-256 of the text's UTF-8 bytes, in hex: the platform digest where there is one, else the shipped one. */
export async function inkReadStamp(text: string): Promise<string> {
	const bytes = new TextEncoder().encode(text);
	let digest: Uint8Array | null = null;
	const subtle = typeof window !== "undefined" ? (window as { crypto?: Crypto }).crypto?.subtle : undefined;
	if (typeof subtle?.digest === "function") {
		try {
			digest = new Uint8Array(await subtle.digest("SHA-256", bytes.slice().buffer));
		} catch {
			digest = null;
		}
	}
	return Array.from(digest ?? sha256(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A trash file's date is the stamp in its name. */
function trashStamp(n: Named, inner: string | null): number | null {
	if (inner === null) return n.stamp;
	const base = baseOf(n.path);
	const stem = n.kind === "sync-copy" ? syncToolCopyOf(base) : base.slice(0, -".json".length);
	return stem === null ? n.stamp : (parseTrashStem(stem, inner).stamp ?? n.stamp);
}

const MONTHS = [tl("Jan"), tl("Feb"), tl("Mar"), tl("Apr"), tl("May"), tl("Jun"), tl("Jul"), tl("Aug"), tl("Sep"), tl("Oct"), tl("Nov"), tl("Dec")];
const WEEKDAYS = [tl("Sun"), tl("Mon"), tl("Tue"), tl("Wed"), tl("Thu"), tl("Fri"), tl("Sat")];
const DAY_MS = 24 * 60 * 60 * 1000;

/** A day as the list writes it: Nov 24, with the year when it is not this year. */
export function dayOf(ms: number): string {
	const d = new Date(ms);
	const day = `${MONTHS[d.getMonth()] ?? ""} ${d.getDate()}`;
	return d.getFullYear() === new Date().getFullYear() ? day : `${day}, ${d.getFullYear()}`;
}

type AppMoment = (ms: number) => { format(spec: string): string };

/** Obsidian's own moment, where the app gives one: it writes times in the app's language and format. */
function appMoment(): AppMoment | null {
	const m = typeof window !== "undefined" ? (window as { moment?: unknown }).moment : undefined;
	return typeof m === "function" ? (m as AppMoment) : null;
}

/** A time in Obsidian's own format (LT, or LTS with seconds); where no app gives one, 11:16 AM or 11:16:42 AM. */
export function timeOf(ms: number, seconds = false): string {
	const m = appMoment();
	if (m !== null) return m(ms).format(seconds ? "LTS" : "LT");
	const d = new Date(ms);
	const two = (n: number): string => String(n).padStart(2, "0");
	return `${d.getHours() % 12 || 12}:${two(d.getMinutes())}${seconds ? `:${two(d.getSeconds())}` : ""} ${d.getHours() < 12 ? "AM" : "PM"}`;
}

/** Local midnight of the day the time falls on. */
function dayStart(ms: number): number {
	const d = new Date(ms);
	return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** The heading over a day's rows: Today or Yesterday with its weekday and date after it, else the date alone. */
export function dayHeading(ms: number): { day: string; date: string | null } {
	const back = Math.round((dayStart(Date.now()) - dayStart(ms)) / DAY_MS);
	const date = `${WEEKDAYS[new Date(ms).getDay()] ?? ""}, ${dayOf(ms)}`;
	if (back === 0) return { day: FIND_INK_RULE_WORDS.today, date };
	if (back === 1) return { day: FIND_INK_RULE_WORDS.yesterday, date };
	return { day: dayOf(ms), date: null };
}

/** The rows under their days, newest on top; rows of one day keep the order they came in. */
export function dayGroups(rows: readonly FoundRow[]): { day: string; date: string | null; rows: FoundRow[] }[] {
	const groups: { start: number; day: string; date: string | null; rows: FoundRow[] }[] = [];
	for (const row of [...rows].sort((a, b) => b.date - a.date)) {
		const start = dayStart(row.date);
		const last = groups[groups.length - 1];
		if (last !== undefined && last.start === start) last.rows.push(row);
		else groups.push({ start, ...dayHeading(row.date), rows: [row] });
	}
	return groups.map(({ day, date, rows: dayRows }) => ({ day, date, rows: dayRows }));
}

/** His question before Restore on ink he deleted: the day and the time to the second, then where it goes back to. */
export function deletedAsk(ms: number, name: string): string {
	return FIND_INK_WORDS.deletedAsk.replace("{date}", dayOf(ms)).replace("{time}", timeOf(ms, true)).replace("{name}", () => name);
}

/** The line in place of Restore on a row whose own note or PDF has ink now. */
export function hasInkLine(name: string): string {
	return FIND_INK_WORDS.hasInk.replace("{name}", () => name);
}

function count(n: number, one: string, many: string): string {
	return `${n} ${n === 1 ? one : many}`;
}

/** A file's name with its ending: a PDF row's name. */
export function fileName(path: string): string {
	return baseOf(path);
}

/** A note's name, without its ending. */
export function noteName(path: string): string {
	const base = baseOf(path);
	const dot = base.lastIndexOf(".");
	return dot > 0 ? base.slice(0, dot) : base;
}

/** The row's name on top: its note's name, or the file name of the PDF its file claims; slides after a presentation's. */
export function rowName(row: FoundRow): string {
	const lastClaim = row.pdfPaths[row.pdfPaths.length - 1];
	const name = row.pdf
		? lastClaim !== undefined
			? fileName(lastClaim)
			: FIND_INK_RULE_WORDS.unknownPdf
		: row.notes.length > 0
			? row.notes.map(noteName).join(", ")
			: FIND_INK_RULE_WORDS.unknownNote;
	return row.presentation ? `${name} ${FIND_INK_RULE_WORDS.slides}` : name;
}

/** Ink he deleted: a -wipe row whose copy holds ink gone from its page. */
export function readsAsDeleted(row: FoundRow): boolean {
	return row.kind === "trash-wipe" && row.inkGone !== false;
}

/** Ink he deleted carries its time in its line; every other row shows its time on the right. */
export function showsTime(row: FoundRow): boolean {
	return !readsAsDeleted(row);
}

/** The line under the row's name: its counts, then the deleted-at line on ink he deleted, then its reason or PDF moved or deleted. */
export function rowLine(row: FoundRow): string {
	const parts: string[] = [];
	if (row.readable && row.strokes !== null) {
		const counts = [
			row.strokes > 0 ? count(row.strokes, tl("stroke"), tl("strokes")) : "",
			row.textBoxes > 0 ? count(row.textBoxes, tl("text box"), tl("text boxes")) : "",
			row.images > 0 ? count(row.images, tl("picture"), tl("pictures")) : "",
		].filter((c) => c !== "");
		if (counts.length > 0) parts.push(counts.join(", "));
	}
	if (!showsTime(row)) parts.push(FIND_INK_WORDS.deletedLine.replace("{time}", timeOf(row.date, true)));
	const hint = rowHint(row);
	if (hint !== null) parts.push(hint);
	return parts.join(" · ");
}

/** What the list read for a row when it opened. */
export interface RowLook {
	/** The row's own note or PDF holds ink now: its name, for the line shown in place of Restore. */
	hasInk: string | null;
	/** The note or PDF Restore puts the ink back on, by name, when the list found it. */
	target: string | null;
	/** The name New note would give the new note now; null when the row has no old note to name it for. */
	newNote: string | null;
}

/** What the list's look may ask. */
export interface LookSources {
	lookups: FindInkLookups;
	/** The page holds ink now, by the rule Restore's press refuses on. */
	holdsInk(pageId: string): Promise<boolean>;
	/** The name New note would give the row's new note now, read only. */
	newNoteName(row: FoundRow): Promise<string | null>;
}

/** The look with nothing read: a note row's own note by name, nothing more. */
export function plainLook(row: FoundRow): RowLook {
	const own = !row.pdf && row.notes.length === 1;
	return { hasInk: null, target: own ? rowName(row) : null, newNote: null };
}

/** The path among the row's claims where a PDF of its own contents stands now; null when none, or when a read threw. */
export async function ownPdfPath(row: FoundRow, lookups: FindInkLookups): Promise<string | null> {
	if (!row.pdf || row.pageId === null) return null;
	const family = familyOf(row.pageId);
	try {
		for (const path of row.pdfPaths) {
			const head = await lookups.pdfHeadAt(path);
			if (head !== null && familyOf(await pdfInkIdFromHead(head.head, head.byteLength)) === family) return path;
		}
	} catch {
		return null;
	}
	return null;
}

/** Reads, never writes: whether the row's own note or PDF has ink now, the name Restore puts it back on, and New note's name. */
export async function lookRow(row: FoundRow, src: LookSources): Promise<RowLook> {
	const look = plainLook(row);
	if (!row.canPutBack || row.pageId === null) return look;
	let checked: string | null = null;
	if (row.pdf) {
		const at = await ownPdfPath(row, src.lookups);
		if (at !== null) {
			look.target = fileName(at);
			checked = row.pageId;
		}
	} else if (!row.presentation && row.notes.length === 1) {
		checked = row.pageId;
	}
	if (checked !== null && look.target !== null && (await src.holdsInk(checked).catch(() => false))) look.hasInk = look.target;
	if (!row.pdf && !row.presentation && row.notes.length === 1) look.newNote = await src.newNoteName(row).catch(() => null);
	return look;
}

/** The line beside Restore: where it puts the ink back, or what to open first; null where neither is known. */
export function restoreDoes(row: FoundRow, look: RowLook): string | null {
	const target = look.target;
	if (target !== null) return FIND_INK_RULE_WORDS.restoreDoes.replace("{name}", () => target);
	if (row.pdf) return FIND_INK_RULE_WORDS.restorePdfFirst;
	return row.presentation ? null : FIND_INK_RULE_WORDS.restoreNoteFirst;
}

/** The line beside New note: the new note's name, or a new note when the row has no old note. */
export function newNoteDoes(look: RowLook): string {
	const newNote = look.newNote;
	return newNote !== null ? FIND_INK_RULE_WORDS.newNoteDoes.replace("{name}", () => newNote) : FIND_INK_RULE_WORDS.newNoteDoesUnnamed;
}

/** Why a row has no Restore; null when it has one. */
export function rowReason(row: FoundRow): string | null {
	if (row.canPutBack) return null;
	if (!row.readable || row.kind === "damaged") return FIND_INK_RULE_WORDS.unreadable;
	if (row.olderPdfVersion) return FIND_INK_RULE_WORDS.olderPdf;
	if (row.notes.length > 1) return FIND_INK_RULE_WORDS.twoNotes;
	if (row.kind === "tmp" || row.kind === "flush") return FIND_INK_RULE_WORDS.unfinishedSave;
	return FIND_INK_RULE_WORDS.unreadable;
}

/** The line under the row's line: its reason, else PDF moved or deleted, else none. */
export function rowHint(row: FoundRow): string | null {
	return rowReason(row) ?? (row.pdfGone ? FIND_INK_RULE_WORDS.pdfGone : null);
}

/** The line above the rows: the could-not-check line, else the empty-list line when no row, else none. */
export function listNotice(result: FindInkResult): string | null {
	if (result.unchecked) return FIND_INK_RULE_WORDS.unchecked;
	return result.rows.length === 0 ? FIND_INK_WORDS.empty : null;
}

/** Show file's button: the file window's name on the desktop (Finder on a Mac), Copy file path on a phone or tablet. */
export function showFileLabel(host: Pick<ShowFileHost, "isDesktopApp" | "isMacOS">): string {
	if (!host.isDesktopApp) return FIND_INK_RULE_WORDS.copyPath;
	return host.isMacOS === true ? FIND_INK_RULE_WORDS.showFileMac : FIND_INK_WORDS.showFile;
}

/** Show file: the desktop opens the file window on the row's file; a phone or tablet shows its full path and copies it. */
export async function showFile(row: FoundRow, host: ShowFileHost): Promise<void> {
	const full = host.getFullPath(row.path);
	if (host.isDesktopApp) {
		host.reveal(full);
		return;
	}
	host.show(full);
	await host.copy(full);
}
