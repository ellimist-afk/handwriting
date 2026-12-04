// New note on a found note row: a new empty note gets a new page id, then the row's ink under it; nothing that exists is written.
import type { TFile } from "obsidian";
import type { HandwritingPlugin } from "../main";
import { newPageId, parsePage, serializePage, type PageData } from "../model/PageData";
import { forkHostFor, type ForkHostSources } from "../persistence/ForkResolution";
import { FIND_INK_RULE_WORDS, FIND_INK_WORDS, inkReadStamp, rowReason, type FindInkLookups, type FoundRow } from "./FindInk";
import { withoutPairFields } from "./ReplaceInk";
import { tl } from "../i18n/tl";

/** What Recover may use: the fork window's sources, the list's lookups, and the vault's new-note calls. */
export interface RecoverHost extends ForkHostSources {
	store: ForkHostSources["store"] & {
		resolvePath(pageId: string): Promise<string>;
		/** Reads the page into the store; `restore: false` leaves the trash alone. */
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

/** The words New note shows that the list's tables do not hold. */
export const RECOVER_WORDS = Object.freeze({
	newNote: tl("New note"),
	/** After the old note's name, or after the untitled name and the row's day. */
	ending: ".recover",
	untitled: tl("Untitled"),
	notOpened: tl("Your ink is in a new note, {name}.", { name: "{name}" }),
	notFinished: tl("New note did not finish. Close and re-open the list to try again."),
});

/** The line for a note made with the ink on it but not opened. */
export function notOpenedLine(name: string): string {
	return RECOVER_WORDS.notOpened.replace("{name}", () => name);
}

/** How long the new note's id may take to read before the note is left closed. */
const ID_READ_BOUND_MS = 5000;

/** The list draws Recover on a row it can put back that is note ink, not PDF or slides ink. */
export function canRecover(row: FoundRow): boolean {
	return row.canPutBack && !row.pdf && !row.presentation;
}

const notRecovered = (reason: string): RecoverResult => ({ recovered: false, reason });

/** Recover on a row: refused with nothing made, or a new note with the row's ink under its new id, opened once its id reads. */
export async function recoverRow(row: FoundRow, host: RecoverHost): Promise<RecoverResult> {
	const look = host.lookups;
	if (!look.censusReady) return notRecovered(FIND_INK_RULE_WORDS.loading);
	if (!canRecover(row) || row.pageId === null || row.readStamp === null) return notRecovered(rowReason(row) ?? FIND_INK_RULE_WORDS.unreadable);
	const held = look.pending?.(row.pageId) ?? null;
	if (held === "wait" || (row.kind === "live" && held !== null)) return notRecovered(FIND_INK_RULE_WORDS.moving);
	let text: string;
	try {
		text = await host.adapter.read(row.path);
	} catch {
		return notRecovered(FIND_INK_WORDS.changed);
	}
	if ((await inkReadStamp(text)) !== row.readStamp) return notRecovered(FIND_INK_WORDS.changed);
	const page = pageFrom(text, row.pageId);
	if (page === null) return notRecovered(FIND_INK_RULE_WORDS.unreadable);
	const oldNote = row.notes.length === 1 ? (row.notes[0] ?? null) : null;
	const name = `${oldNote !== null ? shortName(oldNote) : `${RECOVER_WORDS.untitled} ${dayName(row.date)}`}${RECOVER_WORDS.ending}`;
	let path: string;
	let pageId: string;
	try {
		path = await freePath(host, host.newNoteFolder(oldNote), name);
		await host.createNote(path);
		const proposed = host.newPageId();
		const claimed = await host.claimId(path, proposed);
		if (claimed.futureVersion !== undefined || claimed.pageId !== proposed) return notRecovered(RECOVER_WORDS.notFinished);
		pageId = proposed;
	} catch {
		return notRecovered(RECOVER_WORDS.notFinished);
	}
	if (!(await writeInk(host, pageId, page))) return notRecovered(RECOVER_WORDS.notFinished);
	if (!(await host.idReads(path, pageId, ID_READ_BOUND_MS))) return { recovered: true, path, pageId, line: notOpenedLine(shortName(path)) };
	await host.openNote(path);
	return { recovered: true, path, pageId, line: null };
}

/** The file name without its folder or extension. */
function shortName(path: string): string {
	const base = path.slice(path.lastIndexOf("/") + 1);
	const dot = base.lastIndexOf(".");
	return dot > 0 ? base.slice(0, dot) : base;
}

/** The row's day in the list, written year-month-day in local time. */
function dayName(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The name New note would give the row's new note now, read only; null when the row has no one old note to name it for. */
export async function newNoteName(row: FoundRow, host: Pick<RecoverHost, "adapter" | "newNoteFolder">): Promise<string | null> {
	const oldNote = row.notes.length === 1 ? (row.notes[0] ?? null) : null;
	if (oldNote === null) return null;
	return shortName(await freePath(host, host.newNoteFolder(oldNote), `${shortName(oldNote)}${RECOVER_WORDS.ending}`));
}

/** The first name in the folder no file has: the name, then the name with -2, -3, and on. */
async function freePath(host: Pick<RecoverHost, "adapter">, folder: string, name: string): Promise<string> {
	const dir = folder === "" || folder === "/" ? "" : `${folder.replace(/\/+$/, "")}/`;
	for (let n = 1; n < 1000; n++) {
		const path = `${dir}${n === 1 ? name : `${name}-${n}`}.md`;
		if ((await host.adapter.stat(path)) === null) return path;
	}
	throw new Error("no free name for the new note");
}

/** Writes the page under the new id through the fork window's route and reads it back; false when it did not land. */
async function writeInk(host: RecoverHost, pageId: string, page: PageData): Promise<boolean> {
	const fork = forkHostFor(host);
	if (fork.restore === undefined) return false;
	const data: PageData = { ...page, pageId };
	try {
		await host.store.load(pageId, { restore: false });
		await fork.restore(pageId, data);
	} catch {
		return false;
	}
	return landed(host, pageId, data);
}

/** The page in a source file, as the list read it: a carrier's page from inside it; null when not whole. */
function pageFrom(text: string, id: string): PageData | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
	} catch {
		return null;
	}
	if (raw && typeof raw === "object" && "flushBase" in raw) raw = (raw as { page?: unknown }).page;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const parsed = parsePage(JSON.stringify(raw), id);
	return parsed.recovered || parsed.damaged || parsed.futureVersion !== undefined ? null : withoutPairFields(parsed.data);
}

/** The new id's file holds the page's strokes, text boxes, pictures and groups as written. */
async function landed(host: RecoverHost, id: string, page: PageData): Promise<boolean> {
	let text: string;
	try {
		text = await host.adapter.read(await host.store.resolvePath(id));
	} catch {
		return false;
	}
	const parsed = parsePage(text, id);
	if (parsed.damaged) return false;
	const onDisk = parsePage(serializePage(parsed.data), id).data;
	const wanted = parsePage(serializePage(page), id).data;
	const same = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i]));
	return (
		same(onDisk.strokes, wanted.strokes) &&
		same(onDisk.textBoxes, wanted.textBoxes) &&
		same(onDisk.images, wanted.images) &&
		same(onDisk.attachments ?? [], wanted.attachments ?? [])
	);
}

/** True once Obsidian reads the note's id as this id; false when the bound passes first. */
function idReadsIn(plugin: HandwritingPlugin, path: string, pageId: string, boundMs: number): Promise<boolean> {
	if (plugin.notePageId(path) === pageId) return Promise.resolve(true);
	const cache = plugin.app.metadataCache;
	return new Promise<boolean>((done) => {
		let finished = false;
		const end = (read: boolean): void => {
			if (finished) return;
			finished = true;
			cache.offref(ref);
			window.clearTimeout(timer);
			done(read);
		};
		const ref = cache.on("changed", (file: TFile) => {
			if (file.path === path && plugin.notePageId(path) === pageId) end(true);
		});
		const timer = window.setTimeout(() => end(plugin.notePageId(path) === pageId), boundMs);
	});
}

/** The host Recover runs on in the plugin: Replace's write sources, and the vault's own new-note calls. */
export function recoverHostFor(plugin: HandwritingPlugin, sources: ForkHostSources & Pick<RecoverHost, "store" | "lookups">): RecoverHost {
	const app = plugin.app;
	return {
		...sources,
		newNoteFolder: (oldNotePath) => app.fileManager.getNewFileParent(oldNotePath ?? app.workspace.getActiveFile()?.path ?? "").path,
		createNote: async (path) => {
			await app.vault.create(path, "");
		},
		claimId: (path, proposedId) => plugin.claimNotePageId(path, proposedId),
		newPageId: () => newPageId(),
		idReads: (path, pageId, boundMs) => idReadsIn(plugin, path, pageId, boundMs),
		openNote: async (path) => {
			const file = app.vault.getFileByPath(path);
			if (file) await app.workspace.getLeaf("tab").openFile(file);
		},
	};
}
