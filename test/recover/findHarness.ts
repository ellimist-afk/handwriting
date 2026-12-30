import { expect, vi } from "vitest";
import { FakeAdapter } from "../../src/persistence/FakeAdapter";
import { emptyPage, serializePage, type PageData } from "../../src/model/PageData";
import type { InkStroke } from "../../src/ink/Stroke";
import { readPdfHead, type PdfHead } from "../../src/pdf/PdfHead";
import { pdfInkId } from "../../src/pdf/PdfIdentity";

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
	boardPaths?: string[];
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

export type FindInkTypedKey = "command" | "title" | "tagline" | "empty" | "restore" | "showFile" | "deletedAsk" | "deletedLine" | "hasInk" | "changed";
export type FindInkRuleKey =
	| "unknownNote"
	| "unknownPdf"
	| "unreadable"
	| "olderPdf"
	| "twoNotes"
	| "unfinishedSave"
	| "fromBlock"
	| "fromBlockIn"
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
	rowName(row: FoundRow): string;
	rowLine(row: FoundRow): string;
	rowReason(row: FoundRow): string | null;
	rowHint(row: FoundRow): string | null;
	listNotice(result: FindInkResult): string | null;
	inkReadStamp(text: string): Promise<string>;
}

const FIND_MODULE = "/src/recover/FindInk.ts";
let loadError = "";

export async function loadFind(): Promise<FindInkModule | null> {
	try {
		return await vi.importActual<FindInkModule>(FIND_MODULE);
	} catch (e) {
		loadError = e instanceof Error ? e.message : String(e);
		return null;
	}
}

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

	async exists(path: string): Promise<boolean> {
		return (await super.exists(path)) || [...this.files.keys()].some((p) => p.startsWith(`${path}/`));
	}
}

export type CountedLookups = FindInkLookups & { headReads: string[] };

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

export function pdfBytes(label: string): Uint8Array {
	return new TextEncoder().encode(`%PDF-1.7\n% ${label}\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`);
}

export function pdfIdOf(bytes: Uint8Array): Promise<string> {
	return pdfInkId(bytes);
}

export function snapshot(disk: FakeAdapter): string[] {
	return [...disk.files.keys()].sort().map((p) => `${p} ${disk.mtimes.get(p) ?? ""} ${disk.files.get(p) ?? ""}`);
}

export async function requireFind(): Promise<FindInkModule> {
	const mod = await loadFind();
	expect(mod, `the find command is built (src/recover/FindInk.ts): ${loadError}`).not.toBeNull();
	if (!mod) throw new Error("the find command is not built");
	return mod;
}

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

export function rowFor(result: FindInkResult, path: string): FoundRow {
	const rows = result.rows.filter((r) => r.path === path);
	expect(rows.map((r) => r.path), `one row for ${path}; rows: ${result.rows.map((r) => r.path).join(", ")}`).toEqual([path]);
	const [row] = rows;
	if (!row) throw new Error(`no row for ${path}`);
	return row;
}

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

export function pageOf(id: string, names: string[], extra: Partial<PageData> = {}): PageData {
	return { ...emptyPage(id), strokes: names.map((n, i) => stroke(n, 10 + 5 * i)), ...extra };
}

export function pageText(id: string, names: string[], extra: Partial<PageData> = {}): string {
	return serializePage(pageOf(id, names, extra));
}

export function paths(disk: FakeAdapter): string[] {
	return [...disk.files.keys()].sort();
}

export function dayText(ms: number): string {
	const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
	const d = new Date(ms);
	const day = `${months[d.getMonth()]} ${d.getDate()}`;
	return d.getFullYear() === new Date().getFullYear() ? day : `${day}, ${d.getFullYear()}`;
}

export function timeText(ms: number, seconds = false): string {
	const d = new Date(ms);
	const two = (n: number): string => String(n).padStart(2, "0");
	return `${d.getHours() % 12 || 12}:${two(d.getMinutes())}${seconds ? `:${two(d.getSeconds())}` : ""} ${d.getHours() < 12 ? "AM" : "PM"}`;
}

export function deletedAskText(ms: number, name: string): string {
	return `You deleted this ink on ${dayText(ms)} at ${timeText(ms, true)}. Restore it to ${name}?`;
}
