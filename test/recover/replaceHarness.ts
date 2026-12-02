// Replace's contract as the cells hold it, and the rig the cells share.
import { expect, vi } from "vitest";
import { PageStore } from "../../src/persistence/PageStore";
import type { ForkHostSources } from "../../src/persistence/ForkResolution";
import type { PageData } from "../../src/model/PageData";
import { ListingAdapter, lookups, snapshot, type FindInkLookups, type FoundRow } from "./findHarness";

/** The note in the active pane: Replace on a row with no note acts on it. */
export interface OpenNote {
	path: string;
	pageId: string | null;
	/** The pane shows the note's presentation, not its page. */
	presentation?: boolean;
}

/** Whether an open note with no page id can take ink now, or why it cannot. */
export type UnclaimedNoteState = "ready" | "two-notes" | "has-ink" | "not-finished";

/** The PDF in the active pane: Replace on PDF ink whose PDF is not found acts on it when it is of the row's family. */
export interface OpenPdf {
	path: string;
	/** The id the pane files this PDF's ink under. */
	pageId: string;
}

/** What Replace may use: the fork window's sources (its write goes the same route), plus the list's lookups and the pane. */
export interface ReplaceHost extends ForkHostSources {
	adapter: ForkHostSources["adapter"] & { rename(from: string, to: string): Promise<void> };
	lookups: FindInkLookups;
	openNote(): OpenNote | null;
	openPdf(): OpenPdf | null;
	/** Asks the question; true on yes. */
	confirm(question: string): Promise<boolean>;
	/** Ends a pen, erase or insert-space drag on the page, as Delete all does before its copy. */
	endGestures(pageId: string): Promise<void>;
	/** A pane on the PDF at this path is still opening, or sits on a blank opened before the vault's list was full. */
	pdfPaneUnsettled?(pdfPath: string): boolean;
	/** A pane on this PDF ink is not idle: a pen, erase, move, lasso or insert-space drag is still on it. */
	pdfPaneBusy?(pageId: string): boolean;
	/** An open note holding this page id has strokes in memory or a read lock. */
	noteHasMemoryInk?(pageId: string): boolean;
	/** Whether an open note with no page id can take ink now, or why it cannot. */
	unclaimedNoteState?(path: string): UnclaimedNoteState;
	/** Claims a page id for an open note that has none yet, returning the id or null. */
	claimNoteId?(path: string): Promise<string | null>;
}

/** Replaced: the page id written, and the copy kept of the page it replaced. Not replaced: why, or null when the answer was no. */
export type ReplaceResult = { replaced: true; pageId: string; kept: string | null } | { replaced: false; reason: string | null };

/** The words Replace shows that the list's tables do not hold. */
export type ReplaceWordKey =
	| "slidesNoNote"
	| "noteHasInk"
	| "pdfHasInk"
	| "pdfGone"
	| "noteNotFound"
	| "presentationOpen"
	| "pdfOpening"
	| "pdfBusy"
	| "notFinished";

export interface ReplaceModule {
	replaceRow(row: FoundRow, host: ReplaceHost): Promise<ReplaceResult>;
	/** The press's own has-ink rule, read only: the list asks it too. */
	holdsAnything(host: ReplaceHost, pageId: string): Promise<boolean>;
	REPLACE_WORDS: Readonly<Record<ReplaceWordKey, string>>;
}

const REPLACE_MODULE = "/src/recover/ReplaceInk.ts";
let loadError = "";

/** The replace module; the cell fails while it is not built. */
export async function requireReplace(): Promise<ReplaceModule> {
	let mod: ReplaceModule | null = null;
	try {
		mod = await vi.importActual<ReplaceModule>(REPLACE_MODULE);
	} catch (e) {
		loadError = e instanceof Error ? e.message : String(e);
	}
	expect(mod, `the replace command is built (src/recover/ReplaceInk.ts): ${loadError}`).not.toBeNull();
	if (!mod) throw new Error("the replace command is not built");
	return mod;
}

/** A listing disk that can let a sync replace a file right after a write lands on it. */
export class ReplaceDisk extends ListingAdapter {
	/** Called with each path a write or rename lands on; it may change the disk. */
	afterLand: (path: string) => void = () => {};
	override async write(path: string, data: string): Promise<void> {
		await super.write(path, data);
		this.afterLand(path);
	}
	override async rename(from: string, to: string): Promise<void> {
		await super.rename(from, to);
		this.afterLand(to);
	}
}

export interface RigOptions {
	notes?: Record<string, string[]>;
	pdfs?: Record<string, Uint8Array>;
	/** Read at each call, so a cell may change it while a question is open. */
	pending?: Record<string, "busy" | "wait">;
	open?: OpenNote | null;
	openPdf?: OpenPdf | null;
	/** What the open PDF's pane shows; its next save writes it. */
	paneHolds?: PageData;
	/** The answer to every question; a function may change the disk first. */
	answer?: boolean | ((question: string) => Promise<boolean>);
	decks?: Set<string>;
	duplicateLocked?: Set<string>;
	unsettledPdfs?: Set<string>;
	/** PDF ink ids a pane is mid-gesture on; read at each call, so a cell may change it during the Replace. */
	busyPdfIds?: Set<string>;
	/** What ending a live gesture does to the page. */
	onEndGestures?: (pageId: string) => Promise<void>;
	/** Page ids whose open note holds strokes in memory. */
	memoryInkIds?: Set<string>;
	/** State reported for an open note with no page id. */
	unclaimedState?: (path: string) => UnclaimedNoteState;
	/** Claims a page id for an open note that has none yet. */
	claimNote?: (path: string) => Promise<string | null>;
}

export interface Rig {
	disk: ReplaceDisk;
	store: PageStore;
	host: ReplaceHost;
	/** Every question asked, in order. */
	asked: string[];
	/** Calls in order, each with the disk log's length when it was made. */
	calls: string[];
	look: ReturnType<typeof lookups>;
	/** The open PDF's pane saves what it shows, as its next stroke would. */
	paneSave(): Promise<void>;
}

/** A host over a real page store on the disk; the open note's surface writes through the same store. */
export function rig(disk: ReplaceDisk, folder: string, now: () => number, opts: RigOptions = {}): Rig {
	const store = new PageStore({ vault: { adapter: disk } }, folder, now);
	const asked: string[] = [];
	const calls: string[] = [];
	const look = lookups(opts.notes ?? {}, opts.pdfs ?? {}, {});
	const pending = opts.pending ?? {};
	look.pending = (id) => pending[id] ?? null;
	const open = opts.open ?? null;
	const openPdf = opts.openPdf ?? null;
	let paneHolds = opts.paneHolds ?? null;
	let claimedId: string | null = null;
	const host: ReplaceHost = {
		adapter: disk,
		store,
		lookups: look,
		openNote: () => open,
		openPdf: () => openPdf,
		confirm: async (q) => {
			asked.push(q);
			calls.push(`confirm @${disk.log.length}`);
			const a = opts.answer ?? true;
			return typeof a === "function" ? a(q) : a;
		},
		endGestures: async (id) => {
			calls.push(`end ${id} @${disk.log.length}`);
			await opts.onEndGestures?.(id);
		},
		restoreOpen: async (id: string, data: PageData) => {
			// As the plugin's restoreOpen on a PDF: the pane takes the strokes (PdfInkStore.restoreRevision), the store's write follows.
			if (openPdf && openPdf.pageId === id) {
				calls.push(`pane ${id} @${disk.log.length}`);
				paneHolds = { ...(paneHolds ?? data), strokes: data.strokes.slice() };
				return false;
			}
			if (!open || (open.pageId ?? claimedId) !== id) return false;
			calls.push(`open ${id} @${disk.log.length}`);
			await store.saveNow(id, data);
			return true;
		},
		pathForNote: (id) => (opts.notes?.[id] ?? [])[0] ?? null,
		deckHolds: (id) => opts.decks?.has(id) ?? false,
		duplicateLocked: (id) => opts.duplicateLocked?.has(id) ?? false,
		pdfPaneUnsettled: (p) => opts.unsettledPdfs?.has(p) ?? false,
		pdfPaneBusy: (id) => opts.busyPdfIds?.has(id) ?? false,
		noteHasMemoryInk: (id) => opts.memoryInkIds?.has(id) ?? false,
		unclaimedNoteState: (p) => opts.unclaimedState?.(p) ?? "ready",
		claimNoteId: async (p) => {
			calls.push(`claim ${p} @${disk.log.length}`);
			const id = opts.claimNote ? await opts.claimNote(p) : null;
			if (id !== null) claimedId = id;
			return id;
		},
	};
	const paneSave = async (): Promise<void> => {
		if (openPdf && paneHolds) await store.saveNow(openPdf.pageId, paneHolds);
	};
	return { disk, store, host, asked, calls, look, paneSave };
}

/** Runs Replace and fails the cell if it wrote, renamed or deleted anything; returns the result. */
export async function replaceWritesNothing(mod: ReplaceModule, row: FoundRow, r: Rig): Promise<ReplaceResult> {
	const before = snapshot(r.disk);
	const logAt = r.disk.log.length;
	const result = await mod.replaceRow(row, r.host);
	expect(result.replaced, "refused").toBe(false);
	expect(r.disk.log.slice(logAt), "nothing written, renamed or deleted").toEqual([]);
	expect(snapshot(r.disk), "the disk is as it was").toEqual(before);
	return result;
}

/** The fields of a page file the cells read. */
export interface FileSays {
	pageId?: string;
	strokes?: { id: string }[];
	textBoxes?: { id: string }[];
	images?: { id: string }[];
	pdfPaths?: string[];
}

/** The page file at a path, as written. */
export function pageIn(disk: ReplaceDisk, path: string): FileSays {
	const text = disk.files.get(path);
	expect(text, `a file at ${path}`).toBeDefined();
	return JSON.parse(text ?? "{}") as FileSays;
}

/** The stroke ids of the page in a file. */
export function strokesIn(disk: ReplaceDisk, path: string): string[] {
	return (pageIn(disk, path).strokes ?? []).map((s) => s.id);
}

/** The page id a file declares inside it. */
export function idIn(disk: ReplaceDisk, path: string): string {
	return pageIn(disk, path).pageId ?? "";
}

/** Paths on the disk now that were not there before. */
export function added(disk: ReplaceDisk, before: string[]): string[] {
	return [...disk.files.keys()].filter((p) => !before.includes(p)).sort();
}
