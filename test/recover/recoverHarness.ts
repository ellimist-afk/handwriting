// Recover's contract as the cells hold it, and the rig the cells share.
import { expect, vi } from "vitest";
import { PageStore } from "../../src/persistence/PageStore";
import type { ForkHostSources } from "../../src/persistence/ForkResolution";
import { claimMarkdown } from "../../src/inline/InlineClaim";
import { lookups, type FindInkLookups, type FoundRow, type ListingAdapter } from "./findHarness";

/** What Recover may use: the fork window's sources, the list's lookups, and the vault's new-note calls. */
export interface RecoverHost extends ForkHostSources {
	store: ForkHostSources["store"] & {
		resolvePath(pageId: string): Promise<string>;
		load(pageId: string, options: { restore?: boolean }): Promise<unknown>;
	};
	lookups: FindInkLookups;
	/** The folder Obsidian puts a new note in, asked with the old note's path when there is one; "" or "/" for the vault's root. */
	newNoteFolder(oldNotePath: string | null): string;
	/** Makes an empty note at the path. */
	createNote(path: string): Promise<void>;
	/** Writes the note's id line: the id the note holds after, and a newer format's number. */
	claimId(path: string, proposedId: string): Promise<{ pageId: string; futureVersion?: number }>;
	newPageId(): string;
	/** True once the note's id reads as this id, false past the bound. */
	idReads(path: string, pageId: string, boundMs: number): Promise<boolean>;
	openNote(path: string): Promise<void>;
}

/** Recovered: the new note, its id, and the line to show when it was not opened. Not recovered: the line to show. */
export type RecoverResult = { recovered: true; path: string; pageId: string; line: string | null } | { recovered: false; reason: string };

export interface RecoverModule {
	recoverRow(row: FoundRow, host: RecoverHost): Promise<RecoverResult>;
	canRecover(row: FoundRow): boolean;
	notOpenedLine(name: string): string;
	/** The name New note would give the row's new note now, read only; null for a row with no old note. */
	newNoteName(row: FoundRow, host: RecoverHost): Promise<string | null>;
	RECOVER_WORDS: Readonly<Record<"newNote" | "ending" | "untitled" | "notOpened" | "notFinished", string>>;
}

const RECOVER_MODULE = "/src/recover/RecoverInk.ts";
let loadError = "";

/** The recover module; the cell fails while it is not built. */
export async function requireRecover(): Promise<RecoverModule> {
	let mod: RecoverModule | null = null;
	try {
		mod = await vi.importActual<RecoverModule>(RECOVER_MODULE);
	} catch (e) {
		loadError = e instanceof Error ? e.message : String(e);
	}
	expect(mod, `the recover command is built (src/recover/RecoverInk.ts): ${loadError}`).not.toBeNull();
	if (!mod) throw new Error("the recover command is not built");
	return mod;
}

export interface RecoverRigOptions {
	notes?: Record<string, string[]>;
	/** Read at each call. */
	pending?: Record<string, "busy" | "wait">;
	censusReady?: boolean;
	/** The folder Obsidian gives for a new note. */
	folder?: string;
	/** The ids handed out in order. */
	ids?: string[];
	/** In place of the id line's write. */
	claim?: (path: string, proposedId: string) => Promise<{ pageId: string; futureVersion?: number }>;
	/** The answer to the id-read wait; by default the note's own id line. */
	idReads?: boolean;
	/** The ink file's write throws. */
	failSave?: boolean;
}

export interface RecoverRig {
	disk: ListingAdapter;
	store: PageStore;
	host: RecoverHost;
	/** Calls in order. */
	calls: string[];
	opened: string[];
	/** The bound each id-read wait was given. */
	bounds: number[];
	/** The old note's path each folder ask was given. */
	folderAsks: Array<string | null>;
}

/** The id an id line in a note's text names, or null. */
export function idLineIn(text: string): string | null {
	const m = /^handwriting-page-id:\s*"?([^"\r\n]+)"?\s*$/m.exec(text);
	return m ? (m[1] ?? null) : null;
}

/** A host over a real page store on the disk; notes are Markdown files on the same disk. */
export function recoverRig(disk: ListingAdapter, folder: string, now: () => number, opts: RecoverRigOptions = {}): RecoverRig {
	const store = new PageStore({ vault: { adapter: disk } }, folder, now);
	const calls: string[] = [];
	const opened: string[] = [];
	const bounds: number[] = [];
	const folderAsks: Array<string | null> = [];
	const look = lookups(opts.notes ?? {}, {}, {});
	const pending = opts.pending ?? {};
	look.pending = (id) => pending[id] ?? null;
	if (opts.censusReady === false) look.censusReady = false;
	const ids = [...(opts.ids ?? [])];
	let minted = 0;
	const host: RecoverHost = {
		adapter: disk,
		store: {
			saveNow: async (id, data) => {
				calls.push(`save ${id}`);
				if (opts.failSave) throw new Error("the disk refused the write");
				await store.saveNow(id, data);
			},
			preserve: (id) => store.preserve(id),
			resolvePath: (id) => store.resolvePath(id),
			fileMark: (id) => store.fileMark(id),
			scheduled: store.scheduled,
			load: (id, options) => store.load(id, options),
		},
		lookups: look,
		restoreOpen: async () => false,
		newNoteFolder: (oldNotePath) => {
			folderAsks.push(oldNotePath);
			return opts.folder ?? "";
		},
		createNote: async (path) => {
			calls.push(`create ${path}`);
			if (await disk.exists(path)) throw new Error(`File already exists: ${path}`);
			await disk.write(path, "");
		},
		claimId: async (path, proposed) => {
			calls.push(`claim ${path}`);
			if (opts.claim) return opts.claim(path, proposed);
			const r = claimMarkdown(await disk.read(path), proposed);
			if (r.futureVersion === undefined && r.changed) await disk.write(path, r.content);
			return { pageId: r.pageId, ...(r.futureVersion !== undefined ? { futureVersion: r.futureVersion } : {}) };
		},
		newPageId: () => ids.shift() ?? `page-minted-${++minted}`,
		idReads: async (path, id, bound) => {
			calls.push(`idReads ${path}`);
			bounds.push(bound);
			if (opts.idReads !== undefined) return opts.idReads;
			return (await disk.exists(path)) && idLineIn(await disk.read(path)) === id;
		},
		openNote: async (path) => {
			calls.push(`open ${path}`);
			opened.push(path);
		},
	};
	return { disk, store, host, calls, opened, bounds, folderAsks };
}
