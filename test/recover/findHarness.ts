// The read-only find command's contract as the cells hold it, and the rig the cells share.
import { expect, vi } from "vitest";
import { FakeAdapter } from "../../src/persistence/FakeAdapter";
import { emptyPage, serializePage, type PageData } from "../../src/model/PageData";
import type { InkStroke } from "../../src/ink/Stroke";
import { readPdfHead, type PdfHead } from "../../src/pdf/PdfHead";
import { pdfInkId } from "../../src/pdf/PdfIdentity";

/** The only vault calls the find command may make. */
export interface FindInkAdapter {
	/** Asked before each folder's listing: an absent folder is empty, one that cannot be asked about is not looked at. */
	exists(path: string): Promise<boolean>;
	list(path: string): Promise<{ files: string[]; folders: string[] }>;
	stat(path: string): Promise<{ mtime: number; size?: number } | null>;
	read(path: string): Promise<string>;
}

/** What the plugin knows that the disk does not say. */
export interface FindInkLookups {
	/** False until the startup census has run. */
	censusReady: boolean;
	/** Every note path the census found carrying the page id (the find strips a `.slides` suffix before asking). */
	notesFor: (pageId: string) => string[];
	/** One head read of the PDF at the path; null when no PDF is there. */
	pdfHeadAt: (path: string) => Promise<PdfHead | null>;
	/** "busy": a save is queued or running for the id; "wait": a timer holds the id (a delete grace, an id-move wait, a PDF delete, an owed leave). */
	pending?: (pageId: string) => "busy" | "wait" | null;
	/** True while a deleted PDF at the path is in its grace, whether or not that PDF was opened this session. */
	pdfWaiting?: (path: string) => boolean;
	/** The file the store serves for the page now, its pin first; asked only of a page with a live file in more than one ink folder. */
	shownPath?: (pageId: string) => Promise<string>;
}

/** Where a row's file is. "none-found": live-named, and no note (for PDF ink, no PDF of its own contents) was found that carries it; never a claim that nothing uses it. */
export type FoundWhere = "trash" | "kept" | "decided" | "none-found";

/** Which producer left the file. */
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
	/** The id inside the file first, else the id the name gives read from the right; null when neither gives one. */
	pageId: string | null;
	/** The id is a `.slides` presentation page. */
	presentation: boolean;
	/** PDF ink: the file's surface says so, else its id is a PDF ink id. */
	pdf: boolean;
	/** Note paths that carry the page id. */
	notes: string[];
	/** The PDF paths the file claims. */
	pdfPaths: string[];
	/** PDF ink whose claimed path now holds a PDF of other contents. */
	olderPdfVersion: boolean;
	/** Live-named PDF ink that claims a path, every claimed path read and holding no PDF. */
	pdfGone: boolean;
	/** A stamp of the text the list read (inkReadStamp); any changed byte is another stamp. Null when the read failed. */
	readStamp: string | null;
	/** False when the row may offer no button. */
	canPutBack: boolean;
	/** Null when the file could not be read as a page. */
	strokes: number | null;
	textBoxes: number;
	images: number;
	readable: boolean;
	/** Milliseconds: the name's stamp for a trash file, else the file time. */
	date: number;
}

export interface FindInkResult {
	/** False before the census: no row is given then. */
	ready: boolean;
	rows: FoundRow[];
	/** A folder that exists could not be listed, or could not be asked about: the rows are not every orphan. */
	unchecked: boolean;
}

/** What Show file may use; it is not the find's adapter. */
export interface ShowFileHost {
	isDesktopApp: boolean;
	/** The desktop app on a Mac: the button names Finder. */
	isMacOS?: boolean;
	/** The vault adapter's own full path for a vault path. */
	getFullPath: (path: string) => string;
	/** Desktop: opens the system file window on the file. */
	reveal: (fullPath: string) => void;
	/** Phone and tablet: shows the text. */
	show: (text: string) => void;
	copy: (text: string) => Promise<void>;
}

/** The words Alan typed for the list. */
export type FindInkTypedKey = "command" | "title" | "tagline" | "empty" | "restore" | "showFile" | "deletedAsk" | "deletedLine" | "hasInk" | "changed";
/** The words written to his rules for the list. */
export type FindInkRuleKey =
	| "unknownNote"
	| "unknownPdf"
	| "unreadable"
	| "olderPdf"
	| "twoNotes"
	| "unfinishedSave"
	| "slides"
	| "loading"
	| "moving"
	| "pdfGone"
	| "unchecked"
	| "showFileMac"
	| "copyPath"
	| "restoreDoes"
	| "restorePdfFirst"
	| "restoreNoteFirst"
	| "newNoteDoes"
	| "newNoteDoesUnnamed"
	| "today"
	| "yesterday";

export interface FindInkModule {
	findInkOffPage(adapter: FindInkAdapter, folders: readonly string[], lookups: FindInkLookups): Promise<FindInkResult>;
	showFile(row: FoundRow, host: ShowFileHost): Promise<void>;
	FIND_INK_WORDS: Readonly<Record<FindInkTypedKey, string>>;
	FIND_INK_RULE_WORDS: Readonly<Record<FindInkRuleKey, string>>;
	/** The row's name on top: its note's name, or the file name of the PDF its file claims. */
	rowName(row: FoundRow): string;
	/** The line under the row's name: its counts, then the deleted-at line on ink he deleted, then its reason or PDF moved or deleted. */
	rowLine(row: FoundRow): string;
	/** Why a row has no Restore; null when it has one. */
	rowReason(row: FoundRow): string | null;
	/** The row's reason, else `PDF moved or deleted` on a pdfGone row, else null. */
	rowHint(row: FoundRow): string | null;
	/** The line above the rows: the could-not-check line when unchecked, else the empty line when no row, else null. */
	listNotice(result: FindInkResult): string | null;
	/** The stamp of a file's text that FoundRow.readStamp holds; Replace stamps its own read with it. */
	inkReadStamp(text: string): Promise<string>;
}

const FIND_MODULE = "/src/recover/FindInk.ts";
let loadError = "";

/** The find module, or null while it is not built (the cells are red then). */
export async function loadFind(): Promise<FindInkModule | null> {
	try {
		return await vi.importActual<FindInkModule>(FIND_MODULE);
	} catch (e) {
		loadError = e instanceof Error ? e.message : String(e);
		return null;
	}
}

/** A FakeAdapter that lists one folder's own files and its subfolders, as the vault adapter does. */
export class ListingAdapter extends FakeAdapter {
	async list(path: string): Promise<{ files: string[]; folders: string[] }> {
		const prefix = `${path}/`;
		const under = [...this.files.keys(), ...this.dirs].filter((p) => p.startsWith(prefix));
		const files = [...this.files.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"));
		const folders = [...new Set(under.map((p) => p.slice(prefix.length)).filter((rest) => rest.includes("/")).map((rest) => `${prefix}${rest.slice(0, rest.indexOf("/"))}`))];
		for (const d of this.dirs) if (d.startsWith(prefix) && !d.slice(prefix.length).includes("/") && !folders.includes(d)) folders.push(d);
		if (files.length === 0 && folders.length === 0 && !this.dirs.has(path)) throw new Error(`ENOENT ${path}`);
		return { files, folders };
	}

	/** A folder that holds a file exists, as both hosts' adapters answer (FakeAdapter.stat answers it the same way). */
	async exists(path: string): Promise<boolean> {
		return (await super.exists(path)) || [...this.files.keys()].some((p) => p.startsWith(`${path}/`));
	}
}

export type CountedLookups = FindInkLookups & { headReads: string[] };

/** Lookups for a vault whose census has run: `notes` maps a page id to its notes, `pdfs` a PDF path to its bytes. */
export function lookups(notes: Record<string, string[]> = {}, pdfs: Record<string, Uint8Array> = {}, pending: Record<string, "busy" | "wait"> = {}): CountedLookups {
	const headReads: string[] = [];
	return {
		censusReady: true,
		notesFor: (id) => notes[id] ?? [],
		pdfHeadAt: async (path) => {
			headReads.push(path);
			const bytes = pdfs[path];
			return bytes ? readPdfHead({ whole: async () => bytes }) : null;
		},
		pending: (id) => pending[id] ?? null,
		headReads,
	};
}

/** A small PDF's bytes; a different label is different contents. */
export function pdfBytes(label: string): Uint8Array {
	return new TextEncoder().encode(`%PDF-1.7\n% ${label}\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`);
}

/** The ink id the plugin gives a PDF of these bytes. */
export function pdfIdOf(bytes: Uint8Array): Promise<string> {
	return pdfInkId(bytes);
}

/** Every file with its time and bytes, sorted. */
export function snapshot(disk: FakeAdapter): string[] {
	return [...disk.files.keys()].sort().map((p) => `${p} ${disk.mtimes.get(p) ?? ""} ${disk.files.get(p) ?? ""}`);
}

/** The find module; the cell fails while it is not built. */
export async function requireFind(): Promise<FindInkModule> {
	const mod = await loadFind();
	expect(mod, `the find command is built (src/recover/FindInk.ts): ${loadError}`).not.toBeNull();
	if (!mod) throw new Error("the find command is not built");
	return mod;
}

/** Runs the find over the disk through an adapter that can only list, stat and read; the disk must be unchanged after. */
export async function runFind(disk: ListingAdapter, folders: readonly string[], look: FindInkLookups): Promise<FindInkResult> {
	const before = snapshot(disk);
	const logAt = disk.log.length;
	const adapter: FindInkAdapter = Object.freeze({
		exists: (p: string) => disk.exists(p),
		list: (p: string) => disk.list(p),
		stat: (p: string) => disk.stat(p),
		read: (p: string) => disk.read(p),
	});
	const mod = await requireFind();
	const result = await mod.findInkOffPage(adapter, folders, look);
	expect(disk.log.slice(logAt), "the find made no write, rename or delete").toEqual([]);
	expect(snapshot(disk), "the find changed nothing on disk").toEqual(before);
	return result;
}

/** The one row for a path; the cell fails when there is none or more than one. */
export function rowFor(result: FindInkResult, path: string): FoundRow {
	const rows = result.rows.filter((r) => r.path === path);
	expect(rows.map((r) => r.path), `one row for ${path}; rows: ${result.rows.map((r) => r.path).join(", ")}`).toEqual([path]);
	const [row] = rows;
	if (!row) throw new Error(`no row for ${path}`);
	return row;
}

/** Every row's path, sorted: what is listed, so a cell can say what is left out. */
export function listed(result: FindInkResult): string[] {
	return result.rows.map((r) => r.path).sort();
}

export function stroke(id: string, x = 10): InkStroke {
	return {
		id,
		page: 1,
		tool: "pen",
		color: "#111111",
		width: 2,
		createdAt: 0,
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x, y: 10, width: 10, height: 10 },
	};
}

/** A page of the id with one stroke per name, plus any other fields. */
export function pageOf(id: string, names: string[], extra: Partial<PageData> = {}): PageData {
	return { ...emptyPage(id), strokes: names.map((n, i) => stroke(n, 10 + 5 * i)), ...extra };
}

export function pageText(id: string, names: string[], extra: Partial<PageData> = {}): string {
	return serializePage(pageOf(id, names, extra));
}

/** Every path on the disk, sorted. */
export function paths(disk: FakeAdapter): string[] {
	return [...disk.files.keys()].sort();
}

/** A date as the screen writes it, by hand: Dec 1, with the year when it is not this year (the clock's year). */
export function dayText(ms: number): string {
	const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
	const d = new Date(ms);
	const day = `${months[d.getMonth()]} ${d.getDate()}`;
	return d.getFullYear() === new Date().getFullYear() ? day : `${day}, ${d.getFullYear()}`;
}

/** A time as the screen writes it with no app moment, by hand: 11:16 AM, or 11:16:42 AM with seconds. */
export function timeText(ms: number, seconds = false): string {
	const d = new Date(ms);
	const two = (n: number): string => String(n).padStart(2, "0");
	return `${d.getHours() % 12 || 12}:${two(d.getMinutes())}${seconds ? `:${two(d.getSeconds())}` : ""} ${d.getHours() < 12 ? "AM" : "PM"}`;
}

/** His question on ink he deleted, by hand: the day and the time to the second it was deleted, then where it goes back to. */
export function deletedAskText(ms: number, name: string): string {
	return `You deleted this ink on ${dayText(ms)} at ${timeText(ms, true)}. Restore it to ${name}?`;
}
