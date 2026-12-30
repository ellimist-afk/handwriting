import { expect, vi } from "vitest";
import { TFile } from "obsidian";
import { PageStore } from "../../src/persistence/PageStore";
import type { ForkHostSources } from "../../src/persistence/ForkResolution";
import { claimMarkdown } from "../../src/inline/InlineClaim";
import { lookups, type FindInkLookups, type FoundRow, type ListingAdapter } from "./findHarness";

export interface RecoverHost extends ForkHostSources {
	store: ForkHostSources["store"] & {
		resolvePath(pageId: string): Promise<string>;
		load(pageId: string, options: { restore?: boolean }): Promise<unknown>;
	};
	lookups: FindInkLookups;
	newNoteFolder(oldNotePath: string | null): string;
	pages: PageStore;
	noteOpen(pageId: string): boolean;
	current(path: string, file: TFile): boolean;
	createNote(path: string): Promise<TFile>;
	claimId(path: string, proposedId: string, file: TFile): Promise<{ pageId: string; futureVersion?: number; written?: boolean; content?: string }>;
	newPageId(): string;
	idReads(path: string, pageId: string, boundMs: number): Promise<boolean>;
	openNote(path: string, file: TFile): Promise<void>;
}

export type RecoverResult = { recovered: true; path: string; pageId: string; line: string | null } | { recovered: false; reason: string };

export interface RecoverModule {
	recoverRow(row: FoundRow, host: RecoverHost): Promise<RecoverResult>;
	canRecover(row: FoundRow): boolean;
	notOpenedLine(name: string): string;
	newNoteName(row: FoundRow, host: RecoverHost): Promise<string | null>;
	RECOVER_WORDS: Readonly<Record<"newNote" | "ending" | "untitled" | "notOpened" | "notFinished", string>>;
}

const RECOVER_MODULE = "/src/recover/RecoverInk.ts";
let loadError = "";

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
	pending?: Record<string, "busy" | "wait">;
	censusReady?: boolean;
	folder?: string;
	ids?: string[];
	claim?: (path: string, proposedId: string) => Promise<{ pageId: string; futureVersion?: number }>;
	idReads?: boolean;
	failSave?: boolean;
}

export interface RecoverRig {
	disk: ListingAdapter;
	store: PageStore;
	host: RecoverHost;
	calls: string[];
	opened: string[];
	bounds: number[];
	folderAsks: Array<string | null>;
}

export function idLineIn(text: string): string | null {
	const m = /^handwriting-page-id:\s*"?([^"\r\n]+)"?\s*$/m.exec(text);
	return m ? (m[1] ?? null) : null;
}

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
	const created = new Map<string, { file: TFile; mtime: number | undefined }>();
	const current = (path: string, file: TFile) => {
		const entry = created.get(path);
		return entry?.file === file && file.path === path && disk.files.has(path) && entry.mtime === disk.mtimes.get(path);
	};
	const host: RecoverHost = {
		pages: store,
		current,
		noteOpen: id => opened.some(path => idLineIn(disk.files.get(path) ?? "") === id),
		adapter: disk,
		store: {
			saveNow: async (id, data) => {
				calls.push(`save ${id}`);
				if (opts.failSave) throw new Error("the disk refused the write");
				await store.saveNow(id, data);
			},
			preserve: (id, tag) => store.preserve(id, tag),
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
			const file = Object.assign(Object.create(TFile.prototype) as TFile, { path });
			created.set(path, { file, mtime: disk.mtimes.get(path) });
			return file;
		},
		claimId: async (path, proposed, file) => {
			calls.push(`claim ${path}`);
			const text = await disk.read(path);
			if (!current(path, file) || text !== "") throw new Error("changed before claim");
			if (opts.claim) return opts.claim(path, proposed);
			const r = claimMarkdown(text, proposed);
			const written = r.futureVersion === undefined && r.changed;
			if (written) {
				await disk.write(path, r.content);
				created.set(path, { file, mtime: disk.mtimes.get(path) });
			}
			return { pageId: r.pageId, futureVersion: r.futureVersion, content: r.content, written };
		},
		newPageId: () => ids.shift() ?? `page-minted-${++minted}`,
		idReads: async (path, id, bound) => {
			calls.push(`idReads ${path}`);
			bounds.push(bound);
			if (opts.idReads !== undefined) return opts.idReads;
			return (await disk.exists(path)) && idLineIn(await disk.read(path)) === id;
		},
		openNote: async (path, file) => {
			if (!current(path, file)) throw new Error("changed before open");
			calls.push(`open ${path}`);
			opened.push(file.path);
		},
	};
	return { disk, store, host, calls, opened, bounds, folderAsks };
}
