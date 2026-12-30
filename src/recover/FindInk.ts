import { isBoardInk } from "../board/BoardId";
import { isSafePageId, parsePage, type PageData } from "../model/PageData";
import { familyOf, isPdfInkId, pdfInkIdFromHead } from "../pdf/PdfIdentity";
import type { PdfHead } from "../pdf/PdfHead";
import { sha256 } from "../pdf/Sha256";
import { isLiveSidecarName, tmpPageId } from "../persistence/InkFolder";
import { isBoardCopyName, isSyncToolCopyName, oneDriveCopyOf, syncToolCopyOf } from "../persistence/SyncToolCopies";
import { SLIDES_SIDECAR_SUFFIX } from "../slides/SlidesSections";
import { isBlockPageId, noteIdOfBlock } from "../blocks/BlockIdentity";
import { tl } from "../i18n/tl";

export interface FindInkAdapter {
	exists(path: string): Promise<boolean>;
	list(path: string): Promise<{ files: string[]; folders: string[] }>;
	stat(path: string): Promise<{ mtime: number; size?: number } | null>;
	read(path: string): Promise<string>;
}

export interface FindInkLookups {
	censusReady: boolean;
	notesFor: (pageId: string) => string[];
	pdfHeadAt: (path: string) => Promise<PdfHead | null>;
	pending?: (pageId: string) => "busy" | "wait" | null;
	pdfWaiting?: (path: string) => boolean;
	shownPath?: (pageId: string) => Promise<string>;
	boardClaimed?: (inkId: string) => boolean;
	boardAt?: (inkId: string) => string | null;
	boardUnclaimed?: (inkId: string) => boolean;
	blockEmbedded?: (pageId: string) => Promise<boolean>;
	blockDrawn?: (pageId: string, page: PageData) => boolean;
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
	pdfGone: boolean;
	readStamp: string | null;
	canPutBack: boolean;
	strokes: number | null;
	textBoxes: number;
	images: number;
	readable: boolean;
	date: number;
	inkGone?: boolean;
	boardPaths?: string[];
	blockNewNote?: true;
	blockPage?: boolean;
}

export interface FindInkResult {
	ready: boolean;
	rows: FoundRow[];
	unchecked: boolean;
}

export interface ShowFileHost {
	isDesktopApp: boolean;
	isMacOS?: boolean;
	getFullPath: (path: string) => string;
	reveal: (fullPath: string) => void;
	show: (text: string) => void;
	copy: (text: string) => Promise<void>;
}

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

export const FIND_INK_RULE_WORDS = Object.freeze({
	unknownNote: tl("Missing note"),
	unknownPdf: tl("Missing PDF"),
	unreadable: tl("can't be read"),
	olderPdf: tl("older version of this PDF"),
	twoNotes: tl("two notes share this ink"),
	unfinishedSave: tl("Unfinished save"),
	fromBlock: tl("from a handwriting block"),
	fromBlockIn: tl("from a handwriting block in the note \"{name}\"", { name: "{name}" }),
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
	newNoteDoes: tl("Opens this ink in a new note: {name}", { name: "{name}" }),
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
	if (base.endsWith(".json.tmp")) return kept("tmp", tmpPageId(base));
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

export interface ReadPage {
	page: PageData | null;
	innerId: string | null;
	foreign: boolean;
	part?: PageData;
}

export function readPage(text: string, fallbackId: string): ReadPage {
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
	return { page: whole ? parsed.data : null, innerId, foreign: false, part: parsed.data };
}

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

function inkIds(page: PageData): Set<string> {
	return new Set([...page.strokes.map((s) => `stroke:${s.id}`), ...page.textBoxes.map((b) => `text:${b.id}`), ...page.images.map((i) => `picture:${i.id}`)]);
}

type HeadAnswer = { kind: "none" } | { kind: "threw" } | { kind: "family"; family: string };

export async function findInkOffPage(adapter: FindInkAdapter, folders: readonly string[], lookups: FindInkLookups): Promise<FindInkResult> {
	if (!lookups.censusReady) return { ready: false, rows: [], unchecked: false };
	const named: Named[] = [];
	let unchecked = false;
	const inkFolders = [...new Set(folders)];
	for (const folder of inkFolders) {
		const kept = await listFiles(adapter, folder);
		const trash = await listFiles(adapter, `${folder}/trash`);
		if (kept === null || trash === null) unchecked = true;
		const oneDrive = { names: new Set((kept ?? []).map(baseOf)), read: (name: string) => adapter.read(`${folder}/${name}`).catch(() => null), noteOwns: (id: string) => lookups.notesFor(id).length > 0 };
		for (const path of kept ?? []) {
			if (isBoardCopyName(baseOf(path))) {
				const of = boardOfOneDriveCopy(baseOf(path));
				if (of !== null) named.push({ path, where: "kept", kind: "sync-copy", nameId: of, stamp: null });
				continue;
			}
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
	const livePaths = new Map<string, string[]>();
	for (const n of named) if (n.kind === "live" && n.nameId !== null) livePaths.set(n.nameId, [...(livePaths.get(n.nameId) ?? []), n.path]);
	const served = new Map<string, string | null>();
	const servedAt = async (pageId: string): Promise<string | null> => {
		const at = livePaths.get(pageId) ?? [];
		if (at.length < 2) return at[0] ?? null;
		if (lookups.shownPath === undefined) return null;
		if (!served.has(pageId)) {
			const path = await lookups.shownPath(pageId).catch(() => null);
			served.set(pageId, path !== null && at.includes(path) ? path : null);
		}
		return served.get(pageId) ?? null;
	};
	const boardFiles = new Map<string, Promise<ReadPage | null>>();
	const boardFileOf = (id: string): Promise<ReadPage | null> => {
		const read = boardFiles.get(id) ?? boardFile(adapter, inkFolders, id, servedAt);
		boardFiles.set(id, read);
		return read;
	};
	const heldAt = (id: string, at: string | null): Promise<BoardHeld | undefined> => boardHeld(id, at, livePaths.keys(), lookups, boardFileOf);
	const onItsBoard = async (page: PageData): Promise<boolean> => {
		const asked = new Set<string>();
		for (const id of livePaths.keys()) {
			const at = isBoardInk(id) ? (lookups.boardAt?.(id) ?? null) : null;
			if (at === null || asked.has(at) || !page.boardPaths?.includes(at)) continue;
			asked.add(at);
			const held = await heldAt(id, at);
			if (held && boardInkLacking(page, held).length === 0) return true;
		}
		return false;
	};
	const rows: FoundRow[] = [];
	for (const n of named) {
		const row = await rowOf(adapter, lookups, n, headAt, inkFolders, servedAt, onItsBoard, heldAt);
		if (row) rows.push(row);
	}
	rows.sort((a, b) => b.date - a.date || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return { ready: true, rows, unchecked };
}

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
	if (pageId.endsWith(SLIDES_SIDECAR_SUFFIX)) return pageId.slice(0, -SLIDES_SIDECAR_SUFFIX.length);
	return noteIdOfBlock(pageId) ?? pageId;
}

const BOARD_COPY_KINDS: ReadonlySet<FoundKind> = new Set<FoundKind>(["conflict", "flush-conflict", "migration", "sync-copy", "adoption"]);

function boardOfOneDriveCopy(name: string): string | null {
	return /^(.+?\.board)-/.exec(name)?.[1] ?? null;
}

export interface BoardHeld {
	strokes: PageData["strokes"];
	erased: Set<string>;
	records: Set<string>;
	marksRead: boolean;
}

export async function boardHeld(
	id: string,
	at: string | null,
	ids: Iterable<string>,
	lookups: Pick<FindInkLookups, "boardAt" | "boardUnclaimed">,
	fileOf: (id: string) => Promise<ReadPage | null>
): Promise<BoardHeld | undefined> {
	const held: BoardHeld = { strokes: [], erased: new Set(), records: new Set(), marksRead: true };
	const others = at === null ? [] : [...ids].filter((one) => isBoardInk(one));
	for (const one of [...new Set([id, ...others])].sort().reverse()) {
		const claimed = one === id || lookups.boardAt?.(one) === at;
		if (!claimed && lookups.boardUnclaimed?.(one) !== true) continue;
		let file: ReadPage | null;
		try {
			file = await fileOf(one);
		} catch {
			return undefined;
		}
		if (file === null) continue;
		if (!claimed && !(at !== null && file.part?.surface === "canvas-board" && file.part.boardPaths?.includes(at))) continue;
		if (file.page === null) return undefined;
		for (const s of file.page.strokes) held.strokes.push(s);
		for (const mark of file.page.gone ?? []) if (!mark.live) held.erased.add(mark.id);
		for (const record of file.page.attachments ?? []) held.records.add(record.id);
		if (Object.hasOwn(file.page.unknownTop, "gone")) held.marksRead = false;
	}
	return held;
}

export function boardInkLacking(copy: PageData, live: BoardHeld): PageData["strokes"] {
	const settled = new Set([...live.strokes.map((s) => s.id), ...live.erased]);
	const lineOf = (s: PageData["strokes"][number]): string => `${s.createdAt}|${s.tool}|${s.color}|${s.width}`;
	const samples = new Set<string>();
	const lineTimes = new Map<string, Set<number>>();
	const lacking = copy.strokes.filter((s) => !settled.has(s.id));
	const drawnAt = new Set(lacking.map((s) => s.createdAt));
	for (const s of live.strokes) {
		if (!drawnAt.has(s.createdAt)) continue;
		const times = lineTimes.get(lineOf(s)) ?? new Set<number>();
		lineTimes.set(lineOf(s), times);
		for (const p of s.points) {
			times.add(p.t);
			samples.add(`${s.createdAt}|${p.t}|${p.x}|${p.y}|${p.pressure}`);
		}
	}
	return lacking.filter((s) => {
		if (s.points.some((p) => samples.has(`${s.createdAt}|${p.t}|${p.x}|${p.y}|${p.pressure}`))) return false;
		const times = lineTimes.get(lineOf(s));
		return times === undefined || s.points.some((p) => times.has(p.t));
	});
}

async function boardFile(adapter: FindInkAdapter, folders: readonly string[], id: string, servedAt: (pageId: string) => Promise<string | null>): Promise<ReadPage | null> {
	let path = await servedAt(id);
	for (const folder of folders) if (path === null && (await adapter.exists(`${folder}/${id}.json`))) path = `${folder}/${id}.json`;
	return path === null ? null : readPage(await adapter.read(path), id);
}

async function boardCopyRow(adapter: FindInkAdapter, boardAt: (inkId: string) => string | null, n: Named, nameId: string, heldAt: (id: string, at: string | null) => Promise<BoardHeld | undefined>): Promise<FoundRow | null> {
	const text = await adapter.read(n.path).catch(() => null);
	const read = text === null ? { page: null, innerId: null, foreign: false } : readPage(text, nameId);
	const pageId = read.innerId ?? nameId;
	const at = isBoardInk(pageId) ? boardAt(pageId) : null;
	const held = await heldAt(pageId, at);
	if (read.page !== null && held !== undefined && boardInkLacking(read.page, held).length === 0) return null;
	const date = (await adapter.stat(n.path).catch(() => null))?.mtime ?? 0;
	const row = boardRow(n, read, pageId, text === null ? null : await inkReadStamp(text));
	return { ...row, date, canPutBack: read.page !== null && at !== null && held?.marksRead === true, ...(at === null ? {} : { boardPaths: [at] }) };
}

async function rowOf(
	adapter: FindInkAdapter,
	lookups: FindInkLookups,
	n: Named,
	headAt: (path: string) => Promise<HeadAnswer>,
	folders: readonly string[],
	servedAt: (pageId: string) => Promise<string | null>,
	onItsBoard: (page: PageData) => Promise<boolean>,
	heldAt: (id: string, at: string | null) => Promise<BoardHeld | undefined>
): Promise<FoundRow | null> {
	const live = n.kind === "live";
	const nameId = n.nameId !== null && isSafePageId(n.nameId) ? n.nameId : null;
	if (n.where === "kept" && BOARD_COPY_KINDS.has(n.kind) && nameId !== null && isBoardInk(nameId) && lookups.boardAt !== undefined) return boardCopyRow(adapter, lookups.boardAt, n, nameId, heldAt);
	const boardTrash = n.where === "trash" && lookups.boardClaimed !== undefined;
	if (isBoardInk(n.nameId) && !(boardTrash && nameId !== null && !lookups.boardClaimed!(nameId))) return null;
	if ((live || n.kind === "tmp" || n.kind === "flush") && nameId !== null && lookups.pending?.(nameId)) return null;
	let shown: string | null = null;
	let unembedded = false;
	let served = false;
	if (live && nameId !== null && !isPdfInkId(nameId) && lookups.notesFor(noteIdOf(nameId)).length > 0) {
		shown = await servedAt(nameId);
		if (shown === null || shown === n.path) {
			if (!(await noNoteEmbeds(lookups, nameId))) return null;
			served = shown !== null;
			shown = null;
			unembedded = true;
		}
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
	if (shown !== null && text !== null && text === (await adapter.read(shown).catch(() => null))) return null;
	const pageId = read.innerId ?? nameId;
	const page = read.page;
	const board = isBoardInk(n.nameId) || isBoardInk(read.innerId, page);
	if (board && !(boardTrash && pageId !== null && !lookups.boardClaimed!(pageId))) return null;
	if (unembedded && (page?.surface !== "block" || (served && lookups.blockDrawn?.(nameId!, page) === true))) return null;
	if ((!live || hidden || unembedded) && page !== null && page.strokes.length === 0 && page.textBoxes.length === 0 && page.images.length === 0) return null;
	if (board) return page !== null && (await onItsBoard(page)) ? null : boardRow(n, read, pageId, text === null ? null : await inkReadStamp(text));
	const pdf = page?.surface === "pdf" || (pageId !== null && isPdfInkId(pageId));
	const pdfPaths = pdf && page ? [...(page.pdfPaths ?? [])] : [];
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
	if (live && pdf && (own || threw)) return null;
	const olderPdfVersion = !own && !threw && other;
	const pdfGone = live && pdf && pdfPaths.length > 0 && !other;
	const notes = pdf || pageId === null ? [] : lookups.notesFor(noteIdOf(pageId));
	const readable = page !== null;
	const stamp = n.where === "trash" ? trashStamp(n, read.innerId) : null;
	const date = stamp ?? (await adapter.stat(n.path).catch(() => null))?.mtime ?? 0;
	const readStamp = text === null ? null : await inkReadStamp(text);
	const inkGone = n.kind !== "trash-wipe" ? undefined : page !== null && pageId !== null && isSafePageId(pageId) && (await inkGoneFromPage(adapter, folders, pageId, page));
	const whole = readable && !olderPdfVersion && notes.length <= 1 && n.kind !== "tmp" && n.kind !== "flush" && n.kind !== "damaged";
	const block = pageId !== null && isBlockPageId(pageId);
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
		canPutBack: whole && !block,
		strokes: page ? page.strokes.length : null,
		textBoxes: page ? page.textBoxes.length : 0,
		images: page ? page.images.length : 0,
		readable,
		date,
		...(inkGone === undefined ? {} : { inkGone }),
		...(whole && block && !pdf && page?.surface === "block" ? { blockNewNote: true as const } : {}),
		...(page?.surface === "block" ? { blockPage: true } : {}),
	};
}

async function noNoteEmbeds(lookups: FindInkLookups, pageId: string): Promise<boolean> {
	if (!isBlockPageId(pageId) || lookups.blockEmbedded === undefined) return false;
	return !(await lookups.blockEmbedded(pageId).catch(() => true));
}

function boardRow(n: Named, read: ReadPage, pageId: string | null, readStamp: string | null): FoundRow {
	const page = read.page;
	return {
		path: n.path,
		where: n.where,
		kind: n.kind,
		pageId,
		presentation: false,
		pdf: false,
		notes: [],
		pdfPaths: [],
		olderPdfVersion: false,
		pdfGone: false,
		readStamp,
		canPutBack: false,
		strokes: page ? page.strokes.length : null,
		textBoxes: page ? page.textBoxes.length : 0,
		images: page ? page.images.length : 0,
		readable: page !== null,
		date: trashStamp(n, read.innerId) ?? 0,
		boardPaths: [...(page?.boardPaths ?? [])],
	};
}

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

function trashStamp(n: Named, inner: string | null): number | null {
	if (inner === null) return n.stamp;
	const base = baseOf(n.path);
	const stem = n.kind === "sync-copy" ? syncToolCopyOf(base) : base.slice(0, -".json".length);
	return stem === null ? n.stamp : (parseTrashStem(stem, inner).stamp ?? n.stamp);
}

const MONTHS = [tl("Jan"), tl("Feb"), tl("Mar"), tl("Apr"), tl("May"), tl("Jun"), tl("Jul"), tl("Aug"), tl("Sep"), tl("Oct"), tl("Nov"), tl("Dec")];
const WEEKDAYS = [tl("Sun"), tl("Mon"), tl("Tue"), tl("Wed"), tl("Thu"), tl("Fri"), tl("Sat")];
const DAY_MS = 24 * 60 * 60 * 1000;

export function dayOf(ms: number): string {
	const d = new Date(ms);
	const day = `${MONTHS[d.getMonth()] ?? ""} ${d.getDate()}`;
	return d.getFullYear() === new Date().getFullYear() ? day : `${day}, ${d.getFullYear()}`;
}

type AppMoment = (ms: number) => { format(spec: string): string };

function appMoment(): AppMoment | null {
	const m = typeof window !== "undefined" ? (window as { moment?: unknown }).moment : undefined;
	return typeof m === "function" ? (m as AppMoment) : null;
}

export function timeOf(ms: number, seconds = false): string {
	const m = appMoment();
	if (m !== null) return m(ms).format(seconds ? "LTS" : "LT");
	const d = new Date(ms);
	const two = (n: number): string => String(n).padStart(2, "0");
	return `${d.getHours() % 12 || 12}:${two(d.getMinutes())}${seconds ? `:${two(d.getSeconds())}` : ""} ${d.getHours() < 12 ? "AM" : "PM"}`;
}

function dayStart(ms: number): number {
	const d = new Date(ms);
	return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function dayHeading(ms: number): { day: string; date: string | null } {
	const back = Math.round((dayStart(Date.now()) - dayStart(ms)) / DAY_MS);
	const date = `${WEEKDAYS[new Date(ms).getDay()] ?? ""}, ${dayOf(ms)}`;
	if (back === 0) return { day: FIND_INK_RULE_WORDS.today, date };
	if (back === 1) return { day: FIND_INK_RULE_WORDS.yesterday, date };
	return { day: dayOf(ms), date: null };
}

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

export function deletedAsk(ms: number, name: string): string {
	return FIND_INK_WORDS.deletedAsk.replace("{date}", dayOf(ms)).replace("{time}", timeOf(ms, true)).replace("{name}", () => name);
}

export function hasInkLine(name: string): string {
	return FIND_INK_WORDS.hasInk.replace("{name}", () => name);
}

function count(n: number, one: string, many: string): string {
	return `${n} ${n === 1 ? one : many}`;
}

export function fileName(path: string): string {
	return baseOf(path);
}

export function noteName(path: string): string {
	const base = baseOf(path);
	const dot = base.lastIndexOf(".");
	return dot > 0 ? base.slice(0, dot) : base;
}

export function rowName(row: FoundRow): string {
	const board = row.boardPaths?.[row.boardPaths.length - 1];
	if (board !== undefined) return fileName(board);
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

export function readsAsDeleted(row: FoundRow): boolean {
	return row.kind === "trash-wipe" && row.inkGone !== false;
}

export function showsTime(row: FoundRow): boolean {
	return !readsAsDeleted(row);
}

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

export interface RowLook {
	hasInk: string | null;
	target: string | null;
	newNote: string | null;
}

export interface LookSources {
	lookups: FindInkLookups;
	holdsInk(pageId: string): Promise<boolean>;
	newNoteName(row: FoundRow): Promise<string | null>;
}

export function plainLook(row: FoundRow): RowLook {
	const own = (!row.pdf && row.notes.length === 1) || (row.canPutBack && row.boardPaths !== undefined);
	return { hasInk: null, target: own ? rowName(row) : null, newNote: null };
}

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

export function binnedBlockRow(row: FoundRow): boolean {
	return (
		row.where === "trash" && row.kind === "trash" && row.pageId !== null && isBlockPageId(row.pageId) &&
		row.blockPage === true && row.readable && !row.pdf && !row.presentation && row.notes.length <= 1
	);
}

export function blockNewNoteRow(row: FoundRow): boolean {
	return row.blockNewNote === true || binnedBlockRow(row);
}

export async function lookRow(row: FoundRow, src: LookSources): Promise<RowLook> {
	const look = plainLook(row);
	if (row.pageId === null) return look;
	if (blockNewNoteRow(row)) {
		if (row.notes.length === 1) look.newNote = await src.newNoteName(row).catch(() => null);
		return look;
	}
	if (!row.canPutBack) return look;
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

export function restoreDoes(row: FoundRow, look: RowLook): string | null {
	const target = look.target;
	if (target !== null) return FIND_INK_RULE_WORDS.restoreDoes.replace("{name}", () => target);
	if (row.pdf) return FIND_INK_RULE_WORDS.restorePdfFirst;
	return row.presentation ? null : FIND_INK_RULE_WORDS.restoreNoteFirst;
}

export function newNoteDoesParts(look: RowLook): { before: string; name: string | null; after: string } {
	if (look.newNote === null) return { before: FIND_INK_RULE_WORDS.newNoteDoesUnnamed, name: null, after: "" };
	const [before = "", after = ""] = FIND_INK_RULE_WORDS.newNoteDoes.split("{name}");
	return { before, name: look.newNote, after };
}

export function newNoteDoes(look: RowLook): string {
	const { before, name, after } = newNoteDoesParts(look);
	return `${before}${name ?? ""}${after}`;
}

export function rowReason(row: FoundRow): string | null {
	if (row.canPutBack) return null;
	if (row.boardPaths !== undefined && row.readable) return null;
	if (!row.readable || row.kind === "damaged") return FIND_INK_RULE_WORDS.unreadable;
	if (row.olderPdfVersion) return FIND_INK_RULE_WORDS.olderPdf;
	if (row.notes.length > 1) return FIND_INK_RULE_WORDS.twoNotes;
	if (row.kind === "tmp" || row.kind === "flush") return FIND_INK_RULE_WORDS.unfinishedSave;
	if (row.pageId !== null && isBlockPageId(row.pageId)) return FIND_INK_RULE_WORDS.fromBlock;
	return FIND_INK_RULE_WORDS.unreadable;
}

export function rowHint(row: FoundRow): string | null {
	const reason = rowReason(row);
	const note = row.notes[0];
	if (reason === FIND_INK_RULE_WORDS.fromBlock && note !== undefined) return FIND_INK_RULE_WORDS.fromBlockIn.replace("{name}", () => noteName(note));
	return reason ?? (row.pdfGone ? FIND_INK_RULE_WORDS.pdfGone : null);
}

export function listNotice(result: FindInkResult): string | null {
	if (result.unchecked) return FIND_INK_RULE_WORDS.unchecked;
	return result.rows.length === 0 ? FIND_INK_WORDS.empty : null;
}

export function showFileLabel(host: Pick<ShowFileHost, "isDesktopApp" | "isMacOS">): string {
	if (!host.isDesktopApp) return FIND_INK_RULE_WORDS.copyPath;
	return host.isMacOS === true ? FIND_INK_RULE_WORDS.showFileMac : FIND_INK_WORDS.showFile;
}

export async function showFile(row: FoundRow, host: ShowFileHost): Promise<void> {
	const full = host.getFullPath(row.path);
	if (host.isDesktopApp) {
		host.reveal(full);
		return;
	}
	host.show(full);
	await host.copy(full);
}
