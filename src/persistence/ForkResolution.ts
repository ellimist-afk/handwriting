import { PageData, parsePage, serializePage } from "../model/PageData";
import { ADOPTED_BY_KEY, outgoingDiverges, recoverExactPage } from "./PageStore";
import { isLiveSidecarName } from "./InkFolder";
import type { PreserveTag } from "./PageStoreAdopt";
import { isOneDriveCopyNameOf, isSyncToolCopyName, oneDriveCopyOf, syncToolCopyOf } from "./SyncToolCopies";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { tl } from "../i18n/tl";

/**
 * WHAT THE USER DOES ABOUT A FORK, once the store has preserved both sides.
 *
 * Adoption already keeps both revisions - `prepareExternalAdoption` writes the
 * outgoing and incoming artifacts before the incoming becomes the live page,
 * and `adoptExternal` hands their paths back on its result. Nothing then tells
 * the user, and nothing can: both artifacts live in the ink folder, which
 * Obsidian will not browse. Preservation without resolution is a safe dead
 * end, and this module is the resolution half.
 *
 * IT IS NOT A MERGE. Ruled at 14:15 that an honest user-facing
 * fork-resolution decision satisfies convergence and that automatic union is
 * not required; the union design was rejected at 16:35. Nothing here unions,
 * compares geometry, or decides anything on the user's behalf. It reports what
 * each side holds and applies the choice the user makes.
 *
 * A decision that changes the live page writes it through the host's
 * `restore` (copy the current page aside, then write through the open note)
 * and reads it back before claiming it happened; a decided pair is renamed so
 * it is not listed again. See `applyForkDecision`.
 */

/** One preserved fork, as `adoptExternal` reported it. */
export interface ForkRecord {
	readonly pageId: string;
	/** The note this page belongs to, for showing a person something they know. */
	readonly path: string;
	/** This device's revision at the moment the other one arrived. */
	readonly outgoingPath: string;
	/** The revision that arrived and became the live page. */
	readonly incomingPath: string;
	readonly at: number;
	/**
	 * A copy the store's save guard kept rather than an adoption pair: the
	 * other revision is `incomingPath`, a `<id>.conflict-<mtime>.json` the
	 * guard moved aside before writing this device's page, and `outgoingPath`
	 * is the live page itself. The other revision is then the one NOT on
	 * screen, so the question is the other way round, and a decision never
	 * renames the live page. See `scanForForks`.
	 *
	 * A kept copy records no writer either. On the device whose save guard
	 * kept it the live page is this device's, but a copy kept when the other
	 * device gave the note a new id holds THIS device's ink, and either file
	 * reads the other way round on the other device. So a kept copy is never
	 * labelled by device: Version A is the page as it is now, Version B the
	 * copy (see `cannotPlace`).
	 */
	readonly kept?: true;
	/**
	 * A scanned pair this device cannot place: no install is recorded as its
	 * writer, or this install has no device id. Which side is this device's
	 * cannot be told, so the screen names the sides Version A and Version B.
	 */
	readonly writerUnknown?: true;
}

/** What one side of a fork holds, or why it cannot be read. */
export interface ForkSide {
	readonly path: string;
	readonly strokes: number;
	readonly mtime: number;
	/**
	 * False when the artifact is gone, unreadable, or does not parse. The count
	 * is then meaningless and must not be shown as if it were a fact.
	 */
	readonly readable: boolean;
}

/** Enough to choose between two revisions, and nothing more. */
export interface ForkAccount {
	readonly pageId: string;
	readonly path: string;
	readonly at: number;
	/** This device's revision - the one that was displaced. */
	readonly mine: ForkSide;
	/** The other device's revision - the one now on screen. */
	readonly theirs: ForkSide;
	/** Stroke ids this device had that the arriving revision does not. */
	readonly mineOnly: number;
	/** Stroke ids the arriving revision brought that this device did not have. */
	readonly theirsOnly: number;
	/**
	 * Whether there is anything to decide.
	 *
	 * Adoption now writes a pair only when the incoming revision would lose
	 * something, but pairs written by older builds on every sync are still on
	 * disk: there the incoming is a superset, adopting was plainly right, and a
	 * question would be noise. That is the case the success-silence rule
	 * (`d50534a`) exists for and this must not undo it. Only a revision holding
	 * a stroke the other lacks is a fork a person needs to answer.
	 *
	 * False when either side is unreadable: nothing can be claimed about a
	 * count that could not be taken. The one exception is `undecidable`.
	 */
	readonly needsDecision: boolean;
	/**
	 * A kept copy whose bytes this build cannot read: damaged (a newer build's
	 * stroke) or a newer schema. It is listed so the ink in it is not hidden,
	 * its side reads as unreadable, and no decision here retires or restores
	 * it (`applyForkDecision` refuses both). It does not take its page's one
	 * place in the list (`ForkResolutionModal`).
	 */
	readonly undecidable?: true;
}

export type ForkDecision = "keep-mine" | "take-theirs" | "keep-both";

export interface ForkOutcome {
	/**
	 * `ignored`: another changing decision on the same page was running, or
	 * the pair was no longer listed. Nothing was read or written, and the
	 * surface says nothing.
	 */
	readonly kind: "applied" | "refused" | "ignored";
	/** True only when the decision actually wrote the live page. */
	readonly wrote: boolean;
	/** True when the fork stays listed afterwards, so it can be reached again. */
	readonly stillListed: boolean;
	readonly why?: string;
}

/**
 * The I/O this module needs, injected rather than imported, so the decision
 * logic can be executed in a test without a vault.
 */
export interface ForkHost {
	read(path: string): Promise<string | null>;
	stat(path: string): Promise<{ mtime: number } | null>;
	saveNow(pageId: string, data: PageData): Promise<void>;
	/**
	 * Make a revision the live page: keep a copy of the current live page
	 * first, then write through whichever open note or PDF holds the page, so
	 * screen, memory and disk agree. THROWS when the copy cannot be made, and
	 * then nothing is written. A host without it writes through `saveNow`.
	 */
	restore?(pageId: string, data: PageData): Promise<void>;
	/**
	 * The file the store reads and writes this page at. A decision judges and
	 * reads back the page beside the fork, but `restore` and `saveNow` write the
	 * page this names: when they differ, a decision that writes is refused
	 * before anything is copied or written. A host without it is taken to serve
	 * the page beside the fork.
	 */
	servedPath?(pageId: string): Promise<string>;
	/**
	 * Does a duplicate lock stand on a note carrying this page id, open or not?
	 * While one does, a note holding the page keeps the page the decision would
	 * replace and writes it back later (its next stroke, or the lock clearing),
	 * so the chosen ink would be left only in the fork's files. A decision that
	 * writes is then refused before anything is copied or written. A host
	 * without it is taken to have no lock; a question that throws is taken as
	 * a lock.
	 */
	duplicateLocked?(pageId: string): boolean;
	/**
	 * Does an open presentation hold this page: the live deck on it, a closed
	 * deck still writing it, or a deck loading the note that carries it? The
	 * deck keeps the page the decision would replace and its next save puts it
	 * back, so a decision that writes is refused before anything is copied or
	 * written. A host without it is taken to have no deck; a question that
	 * throws is taken as a deck.
	 */
	deckHolds?(pageId: string): boolean;
	/**
	 * Is a PDF's ink held back from its file: its read still in flight, or the
	 * file locked as damaged or as written by a newer version? The PDF store
	 * then writes nothing to the file and keeps ink drawn since in memory only,
	 * so a decision that writes is refused before anything is copied or
	 * written, and the same choice works once the file reads. Under the damaged
	 * lock alone, writing `page` loses nothing when the store owes the file no
	 * ink and every stroke it holds is in `page`: not held then. A host without
	 * it is taken to hold nothing back; a question that throws is taken as
	 * held.
	 */
	pdfInkHeld?(pageId: string, page: PageData): boolean;
	/** A pane on this PDF ink is mid-gesture (pen, erase, move, lasso or insert space); a question that throws is taken as busy. */
	pdfPaneBusy?(pageId: string): boolean;
	/**
	 * Rename a file. Used to mark a decided pair so no later scan lists it
	 * again; a host without it cannot make a decision stick past the session.
	 */
	rename?(from: string, to: string): Promise<void>;
	/** Filenames in the ink folder. Absent hosts simply cannot scan. */
	list?(folder: string): Promise<string[]>;
	/**
	 * The note or PDF a page id belongs to, or null when nothing open or
	 * known this session says. A scanned pair carries only the id, so this is
	 * how the list names it.
	 */
	nameFor?(pageId: string): Promise<string | null>;
	/** The note a page id belongs to, or null; never read from a page file's own PDF paths. */
	noteFor?(pageId: string): string | null;
	/**
	 * This install's id. A scanned pair written by a different install has its
	 * legs the other way round for this device (see `scanForForks`).
	 */
	readonly deviceId?: string;
}

/** What `forkHostFor` builds the plugin's fork host from. */
export interface ForkHostSources {
	adapter: {
		read(path: string): Promise<string>;
		stat(path: string): Promise<{ mtime: number } | null>;
		rename?(from: string, to: string): Promise<void>;
		list?(folder: string): Promise<{ files: string[] }>;
	};
	store: {
		saveNow(pageId: string, data: PageData): Promise<void>;
		/** Copy the current live page aside under the tag; throws when it cannot. */
		preserve(pageId: string, tag?: PreserveTag): Promise<string | null>;
		/** The file the page is read and written at; see `ForkHost.servedPath`. */
		resolvePath?(pageId: string): Promise<string>;
		/** Saves asked per page id, only counting up (`PageStore.scheduled`); `restore` refuses ink that reached the page after its copy. */
		readonly scheduled?: ReadonlyMap<string, number>;
		/** A mark of the page's live file as this session knows it (`PageStore.fileMark`); `restore` refuses a page read again after its copy. */
		fileMark?(pageId: string): string;
	};
	/** The note a page id belongs to, or null. */
	pathForNote?(pageId: string): string | null;
	/** The PDF a page id belongs to, or null. It may read the sidecar, so it is async. */
	pathForPdf?(pageId: string): Promise<string | null>;
	/** Hand a restored page to the open surface holding it; true when it wrote it. `askBeforeHandOver` throws to refuse, asked with no wait before a store takes the page. */
	restoreOpen?(pageId: string, data: PageData, askBeforeHandOver?: () => void): Promise<boolean>;
	/** A duplicate lock stands on a note carrying the page id; see `ForkHost.duplicateLocked`. */
	duplicateLocked?(pageId: string): boolean;
	/** An open presentation holds the page id; see `ForkHost.deckHolds`. */
	deckHolds?(pageId: string): boolean;
	/** A PDF's ink is held back from its file, for writing `page`; see `ForkHost.pdfInkHeld`. */
	pdfInkHeld?(pageId: string, page: PageData): boolean;
	/** A pane on this PDF ink is mid-gesture; see `ForkHost.pdfPaneBusy`. */
	pdfPaneBusy?(pageId: string): boolean;
	/** This install's id; see `ForkHost.deviceId`. */
	deviceId?: string;
	/** The caller asks itself after the copy whether ink reached the page; `restore` then makes neither of its asks. */
	readonly asksAfterCopyItself?: true;
}

/**
 * The fork host the plugin uses, in one place so the command and the cells
 * that exercise it build the same thing.
 */
export function forkHostFor(src: ForkHostSources): ForkHost {
	const list = src.adapter.list?.bind(src.adapter);
	const rename = src.adapter.rename?.bind(src.adapter);
	const pathForNote = src.pathForNote?.bind(src);
	const pathForPdf = src.pathForPdf?.bind(src);
	const resolvePath = src.store.resolvePath?.bind(src.store);
	const duplicateLocked = src.duplicateLocked?.bind(src);
	const deckHolds = src.deckHolds?.bind(src);
	const pdfInkHeld = src.pdfInkHeld?.bind(src);
	const pdfPaneBusy = src.pdfPaneBusy?.bind(src);
	return {
		...(pathForNote || pathForPdf
			? {
					nameFor: async (pageId: string) =>
						pathForNote?.(pageId) ?? (await pathForPdf?.(pageId).catch(() => null)) ?? null,
				}
			: {}),
		...(pathForNote ? { noteFor: (pageId: string) => pathForNote(pageId) } : {}),
		...(src.deviceId ? { deviceId: src.deviceId } : {}),
		...(rename ? { rename: (from: string, to: string) => rename(from, to) } : {}),
		read: (p) => src.adapter.read(p),
		stat: async (p) => {
			const s = await src.adapter.stat(p);
			return s ? { mtime: s.mtime } : null;
		},
		saveNow: (pageId, data) => src.store.saveNow(pageId, data),
		restore: async (pageId, data) => {
			// Saves asked of the page before its copy. Unless the caller asks itself, a store that cannot count them or name the page's file refuses, nothing written.
			const counts = src.asksAfterCopyItself ? null : (src.store.scheduled ?? null);
			if (!src.asksAfterCopyItself && (!counts || !resolvePath || !src.store.fileMark)) throw new Error("the store cannot say whether ink reached the page after its copy");
			const asked = counts ? (counts.get(pageId) ?? 0) : null;
			// The current live page can hold ink drawn after the fork, in no
			// other file. Copied first, and a failed copy stops the restore.
			// Named as a restore's copy, not Delete all's.
			const kept = await src.store.preserve(pageId, "restore");
			// Moves when this session reads the page's file again, as a take-up of another device's save does; taken after the copy's flush.
			const mark = counts ? (src.store.fileMark?.(pageId) ?? null) : null;
			const readAgain = () => mark !== null && src.store.fileMark?.(pageId) !== mark;
			// Handed to restoreOpen: a take-up inside its wait is not handed to the PDF store.
			const askBeforeHandOver = () => { if (readAgain()) throw new Error("the page's file was read again after its copy"); };
			// A PDF read that started while the copy was made (the live-reload poll, or a pane opening it) would land
			// under the strokes handed to the PDF store next and write them back merged. Asked again before they are
			// handed over: nothing is replaced or written, and the copy stays.
			if (pdfInkHeldBack(src, pageId, data)) throw new Error("the PDF's ink is held back from its file");
			// A PDF page's claim is the live file's, read again now: the copy above flushed any queued save, a rename's
			// included, so the list written is the list the file holds. Where it cannot be read, `data` as it stands; a
			// read that throws refuses the decision (the copy stays, as every refusal here).
			if (isPdfInkId(pageId) && resolvePath) {
				setClaim(data, await liveClaim(src.adapter, await resolvePath(pageId)));
			}
			// Ink saved to the page's file after its copy is not written over: nothing is written, and the copy stays.
			if (counts && resolvePath && (await fileChangedSinceCopy(src.adapter, await resolvePath(pageId), kept))) throw new Error("the page's file changed after its copy");
			// Ink handed to the store after its copy is not written over; asked again with no wait before the write.
			if (counts && (counts.get(pageId) ?? 0) !== asked) throw new Error("a save of the page was asked after its copy");
			// A page read again after its copy is neither handed to a note nor written, asked after the last wait before each; the copy stays.
			if (readAgain()) throw new Error("the page's file was read again after its copy");
			if (await src.restoreOpen?.(pageId, data, askBeforeHandOver)) return;
			// A presentation opened while the copy was made can hold the page by now, and its next save would put the
			// page back over this write. Asked again just before it: the write is not made, and the copy stays.
			if (presentationHolds(src, pageId)) throw new Error("an open presentation holds the page");
			if (readAgain()) throw new Error("the page's file was read again after its copy");
			await src.store.saveNow(pageId, data);
		},
		...(resolvePath ? { servedPath: (pageId: string) => resolvePath(pageId) } : {}),
		...(duplicateLocked ? { duplicateLocked: (pageId: string) => duplicateLocked(pageId) } : {}),
		...(deckHolds ? { deckHolds: (pageId: string) => deckHolds(pageId) } : {}),
		...(pdfInkHeld ? { pdfInkHeld: (pageId: string, page: PageData) => pdfInkHeld(pageId, page) } : {}),
		...(pdfPaneBusy ? { pdfPaneBusy: (pageId: string) => pdfPaneBusy(pageId) } : {}),
		...(list ? { list: async (folder: string) => (await list(folder)).files } : {}),
	};
}

/**
 * `<pageId>.conflict-external-<token>-outgoing.json`, and the incoming twin.
 * The shape `writeAdoptionPair` produces (`PageStore.ts`), and the only thing
 * on disk that identifies a preserved pair - there is no index, no manifest
 * and no persisted register anywhere in the plugin.
 */
const ARTIFACT = /^(.+)\.conflict-external-(.+)-(outgoing|incoming)\.json$/;

/**
 * `<pageId>.conflict-<mtime>.json`, or `-<n>` before `.json` when that name
 * was taken: what the save guard (`PageStore.freeConflictPath`) moves another
 * revision to before it writes this device's page. Digits right after
 * `.conflict-`, so an adoption pair, a resolved name and a tagged name never
 * match.
 */
const KEPT_COPY = /^(.+)\.conflict-(\d+(?:-\d+)?)\.json$/;

/**
 * `<pageId>.conflict-migration-<ms>.json`, or `-<n>` before `.json`: what
 * moving the ink folder (`InkFolder.ts`, at start-up) renames a file to when
 * the same page already has a file in the new folder. It holds that page's
 * ink from the old folder, beside the live page in the new one, so it is a
 * kept copy like any other.
 */
const MOVE_COPY = /^(.+)\.conflict-migration-(\d+(?:-\d+)?)\.json$/;

/**
 * `<pageId>.flush-conflict-<mtime>.json`, or `-<n>` before `.json`: what loading
 * a page (`PageStoreLoad.recoverFlushCarrier`) keeps a cut-off save's page as
 * when that save was built on other bytes than the live page. The live page
 * stands, so the copy can hold the newest strokes, and it is a kept copy like
 * any other. Its `.conflict-` follows `-`, not `.`, so the two patterns above
 * never take it, nor it them.
 */
const FLUSH_COPY = /^(.+)\.flush-conflict-(\d+(?:-\d+)?)\.json$/;

/**
 * Find preserved pairs by looking, because nothing else can find them.
 *
 * THE REGISTER ABOVE IS PER-SESSION and a fork outlives the session that made
 * it. There is no enumeration path anywhere in the plugin to fall back on:
 * `preservedAdoptions` is a private in-memory map for pair reuse, and every
 * existing folder sweep skips these files on purpose - `isLiveSidecarName`
 * excludes anything containing `.conflict-`. So without this scan the surface
 * would only ever show a fork to the one session that happened to be running
 * when it occurred, which for a sync that lands overnight is nobody.
 *
 * Read-only: it lists and pairs, and writes nothing. Pairs missing a leg are
 * skipped - one artifact alone is not a decision anyone can be offered.
 *
 * A COPY THE SAVE GUARD KEPT IS A FORK TOO. When a revision this device never
 * read is at the live path as a save lands - the other device's ink file
 * arriving after this device drew in the gap, or a newer build's file synced
 * in while the note is open - the guard keeps it byte for byte as
 * `<id>.conflict-<mtime>.json` and writes this device's page. Both revisions
 * are then on disk, and the other one is in a file nothing in Obsidian can
 * reach. Each such copy is listed against the live page beside it.
 *
 * A SYNC TOOL'S COPY IS ONE TOO. When Syncthing, Dropbox or iCloud finds two
 * devices changed the same ink file, it keeps one revision under its own
 * copy name (`SyncToolCopies.ts`) beside the live page. That copy holds the
 * other device's strokes, so it is listed the same way, for note and PDF
 * pages alike. A sync tool's copy of one of the plugin's own copies or pair
 * legs names no live page, so it is not listed against one.
 *
 * SO IS A CUT-OFF SAVE'S. When a save is cut off and its carrier turns out to
 * be built on other bytes than the live page, loading the page keeps the
 * carrier's page as `<id>.flush-conflict-<mtime>.json` and leaves the live page
 * as it is. That copy can hold the newest strokes, so it is listed the same
 * way, for note and PDF pages alike. Its own write can be cut off too, leaving
 * part of a page there and the whole one under the next free name: a copy of
 * that kind whose bytes do not parse is not listed, so no copy holding nothing
 * anyone can read is put on screen for good.
 */
export async function scanForForks(host: ForkHost, folder: string): Promise<ForkRecord[]> {
	if (!host.list) return [];
	let names: string[];
	try {
		names = await host.list(folder);
	} catch {
		return [];
	}
	const pairs = new Map<string, { pageId: string; outgoing?: string; incoming?: string }>();
	for (const name of names) {
		const base = name.slice(name.lastIndexOf("/") + 1);
		const m = ARTIFACT.exec(base);
		if (!m) continue;
		const [, pageId, token, leg] = m;
		const key = `${pageId}::${token}`;
		const entry = pairs.get(key) ?? { pageId: pageId! };
		if (leg === "outgoing") entry.outgoing = `${folder}/${base}`;
		else entry.incoming = `${folder}/${base}`;
		pairs.set(key, entry);
	}
	const out: ForkRecord[] = [];
	// A OneDrive copy (`oneDriveCopyOf`) is listed only where the host can ask whether a note owns its name.
	const noteFor = host.noteFor?.bind(host);
	const oneDrive = noteFor && { names: new Set(names.map((n) => n.slice(n.lastIndexOf("/") + 1))), read: (n: string) => host.read(`${folder}/${n}`).catch(() => null), noteOwns: (id: string) => noteFor(id) !== null };
	for (const name of names) {
		const base = name.slice(name.lastIndexOf("/") + 1);
		const flush = FLUSH_COPY.exec(base);
		const m = KEPT_COPY.exec(base) ?? MOVE_COPY.exec(base) ?? flush;
		const pageId = m ? m[1]! : livePageOfSyncToolCopy(base) ?? (oneDrive ? await oneDriveCopyOf(base, oneDrive) : null);
		if (!pageId) continue;
		const incoming = `${folder}/${base}`;
		if (flush && !(await parsesAsJson(host, incoming))) continue;
		const st = await host.stat(incoming).catch(() => null);
		out.push({
			pageId,
			path: pageId,
			outgoingPath: `${folder}/${pageId}.json`,
			incomingPath: incoming,
			at: st?.mtime ?? 0,
			kept: true,
		});
	}
	for (const e of pairs.values()) {
		if (!e.outgoing || !e.incoming) continue;
		const st = await host.stat(e.outgoing).catch(() => null);
		// A pair another install wrote: its "outgoing" leg is THAT device's
		// revision and its "incoming" leg is this one's, so this device reads
		// them the other way round. A pair with no writer recorded (written
		// before this existed), or one read on an install with no device id,
		// keeps its legs as they lie on disk and is marked as one this device
		// cannot place.
		const writer = await writerOf(host, e.outgoing);
		if (host.deviceId && writer !== null && writer !== host.deviceId) [e.outgoing, e.incoming] = [e.incoming, e.outgoing];
		out.push({
			...(writer === null || !host.deviceId ? { writerUnknown: true as const } : {}),
			pageId: e.pageId,
			// THE NOTE PATH IS NOT RECOVERABLE FROM THE FILENAME - the artifact
			// is named for the page id and nothing else. A fork registered live
			// this session carries the real path; a scanned one falls back to
			// the id, which is at least stable and searchable. `describeFork`
			// names it through `ForkHost.nameFor` when the host can.
			path: e.pageId,
			outgoingPath: e.outgoing,
			incomingPath: e.incoming,
			at: st?.mtime ?? 0,
		});
	}
	return out;
}

/** The live page a sync tool's copy was made from, or null when the copy is of anything else. */
function livePageOfSyncToolCopy(name: string): string | null {
	const id = syncToolCopyOf(name);
	return id !== null && isLiveSidecarName(`${id}.json`) ? id : null;
}

/** Do the file's bytes read and parse as JSON? A cut-off write of a whole page leaves bytes that do not. */
async function parsesAsJson(host: ForkHost, path: string): Promise<boolean> {
	try {
		const text = await host.read(path);
		if (text === null) return false;
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
}

/** The install that wrote a pair, from its outgoing leg, or null when none is recorded or it cannot be read. */
async function writerOf(host: ForkHost, outgoingPath: string): Promise<string | null> {
	try {
		const text = await host.read(outgoingPath);
		if (text === null) return null;
		const top = JSON.parse(text) as Record<string, unknown>;
		const writer = top[ADOPTED_BY_KEY];
		return typeof writer === "string" && writer.length > 0 ? writer : null;
	} catch {
		return null;
	}
}

/**
 * Merge scanned pairs into the register, without displacing a live record.
 *
 * A record made this session knows the note path; a scanned one only knows the
 * id. Where both exist the live one wins.
 */
export async function refreshForks(host: ForkHost, folder: string): Promise<void> {
	for (const found of await scanForForks(host, folder)) {
		const key = pairKey(found);
		if (!forks.has(key)) {
			// Listed again (a decided pair whose rename failed is still on disk
			// under its fork name): a decision on it is a decision again.
			retired.delete(key);
			forks.set(key, found);
		}
	}
}

// ---- the register -----------------------------------------------------------

/**
 * Forks this session has seen, ONE ENTRY PER PAIR.
 *
 * It was one per page, newest wins, so a later adoption on the same page
 * replaced a real fork's entry, and after a restart the scan kept whichever
 * pair it met first. A routine pair then hid a real one and the command said
 * there was nothing to fix. Every pair is kept; which of a page's pairs is put
 * to the user is the surface's choice (the newest one needing a decision).
 *
 * In memory on purpose. A fork is only actionable while the artifacts it names
 * are still on disk, and persisting the list would mean a second thing to keep
 * true about files this module does not own. A restart loses the list, not the
 * ink: both artifacts survive, and the next adoption on that page re-registers.
 */
const forks = new Map<string, ForkRecord>();

/**
 * One pair, whichever leg a record calls this device's: the two legs share
 * their name up to `-outgoing` / `-incoming`.
 */
function pairKey(rec: ForkRecord): string {
	const base = (p: string) => p.replace(/-(outgoing|incoming)\.json$/, "");
	const [a, b] = [base(rec.outgoingPath), base(rec.incomingPath)].sort();
	return `${rec.pageId}|${a}|${b}`;
}

/**
 * Pairs this session has taken off the list (decided, or forgotten): a
 * decision that still reaches one, from a modal opened before, does nothing.
 */
const retired = new Set<string>();

/** Page ids with a keep-mine or take-the-other running now. */
const deciding = new Set<string>();

/** Record a fork the store just preserved. The same pair again replaces its entry. */
export function recordFork(rec: ForkRecord): void {
	const key = pairKey(rec);
	retired.delete(key);
	forks.set(key, rec);
}

/** Every unresolved fork, newest first. */
export function listForks(): ForkRecord[] {
	return [...forks.values()].sort((a, b) => b.at - a.at);
}

/** Drop one pair, once the user has decided about it. */
export function forgetPair(rec: ForkRecord): void {
	const key = pairKey(rec);
	forks.delete(key);
	retired.add(key);
}

/** Drop every pair of one page. */
export function forgetFork(pageId: string): void {
	for (const [key, rec] of forks) {
		if (rec.pageId !== pageId) continue;
		forks.delete(key);
		retired.add(key);
	}
}

/** Test seam, and the teardown path. */
export function resetForks(): void {
	forks.clear();
	retired.clear();
}

// ---- describing -------------------------------------------------------------

/**
 * The fork an adoption produced, or null when it produced none.
 *
 * Pure, and separated from the poll wiring so the boundary can be executed:
 * an adoption that was held, was unavailable, or came back without both
 * artifacts registers nothing at all.
 */
export function forkFromAdoption(
	pageId: string | null,
	path: string,
	result: { outcome: string; outgoingPath?: string; incomingPath?: string },
	at: number
): ForkRecord | null {
	if (!pageId) return null;
	if (result.outcome !== "adopted") return null;
	if (!result.outgoingPath || !result.incomingPath) return null;
	return { pageId, path, outgoingPath: result.outgoingPath, incomingPath: result.incomingPath, at };
}

async function pageAt(host: ForkHost, pageId: string, path: string): Promise<PageData | null> {
	let text: string | null = null;
	try {
		text = await host.read(path);
	} catch {
		return null;
	}
	if (text === null) return null;
	const parsed = parsePage(text, pageId);
	if (parsed.damaged) return null;
	return parsed.data;
}

async function sideOf(host: ForkHost, pageId: string, path: string): Promise<ForkSide> {
	const st = await host.stat(path).catch(() => null);
	let text: string | null = null;
	try {
		text = await host.read(path);
	} catch {
		text = null;
	}
	if (text === null) return { path, strokes: 0, mtime: st?.mtime ?? 0, readable: false };
	const parsed = parsePage(text, pageId);
	// `damaged` means the bytes did not come back whole, so the stroke count is
	// whatever survived rather than what the file holds. Reporting it as a
	// count would be the lie this whole surface exists to stop telling.
	if (parsed.damaged) return { path, strokes: 0, mtime: st?.mtime ?? 0, readable: false };
	return { path, strokes: parsed.data.strokes.length, mtime: st?.mtime ?? 0, readable: true };
}

/**
 * What each side of a fork holds. Reads both artifacts; changes nothing.
 */
export async function describeFork(host: ForkHost, rec: ForkRecord): Promise<ForkAccount> {
	// A scanned record carries the page id where a path belongs. Name it from
	// the host when the host can; a record that already carries a real path,
	// and an id nothing knows, are left as they are.
	const path = rec.path === rec.pageId ? ((await host.nameFor?.(rec.pageId).catch(() => null)) ?? rec.path) : rec.path;
	const [mine, theirs, minePage, theirsPage] = await Promise.all([
		sideOf(host, rec.pageId, rec.outgoingPath),
		sideOf(host, rec.pageId, rec.incomingPath),
		pageAt(host, rec.pageId, rec.outgoingPath),
		pageAt(host, rec.pageId, rec.incomingPath),
	]);
	const undecidable = await keptCopyUnreadable(host, rec);
	const both = !undecidable && minePage !== null && theirsPage !== null;
	const mineIds = new Set(minePage?.strokes.map((s) => s.id));
	const theirsIds = new Set(theirsPage?.strokes.map((s) => s.id));
	const mineOnly = both ? [...mineIds].filter((id) => !theirsIds.has(id)).length : 0;
	const theirsOnly = both ? [...theirsIds].filter((id) => !mineIds.has(id)).length : 0;
	return {
		pageId: rec.pageId,
		path,
		at: rec.at,
		mine,
		theirs: undecidable ? { ...theirs, strokes: 0, readable: false } : theirs,
		mineOnly,
		theirsOnly,
		...(undecidable ? { undecidable: true as const } : {}),
		// The question preservation asked when it kept the pair: does this
		// device's revision hold anything the other lacks, by id or under the
		// same id in another form? A stroke the other device moved keeps its
		// id, so counting missing ids alone hid that pair from the list. The
		// legs are compared as parsed; the nested exact capture on the
		// outgoing leg is not a stroke and is not compared.
		// A kept copy asks the other way round: the live page stays as it is,
		// and what could be lost is ink only the copy holds.
		needsDecision:
			undecidable ||
			(both && (rec.kept ? outgoingDiverges(theirsPage, minePage) : outgoingDiverges(minePage, theirsPage))),
	};
}

/**
 * A kept copy that is on disk and that this build cannot read: it parses as
 * damaged (a newer build's stroke this build drops) or declares a newer
 * schema. Restoring it here would write less than the file holds, and
 * retiring it would hide the only copy of that ink. A copy that is gone is
 * not this: there is nothing left to keep.
 */
async function keptCopyUnreadable(host: ForkHost, rec: ForkRecord): Promise<boolean> {
	if (!rec.kept) return false;
	let text: string | null = null;
	try {
		text = await host.read(rec.incomingPath);
	} catch {
		return false;
	}
	if (text === null) return false;
	const parsed = parsePage(text, rec.pageId);
	return parsed.damaged === true || parsed.futureVersion !== undefined;
}

// ---- deciding ---------------------------------------------------------------

/**
 * Apply the user's decision.
 *
 * `keep-mine` makes this device's preserved revision the live page.
 * `take-theirs` makes the other device's revision the live page when the live
 * page is no longer that revision (after an earlier keep-mine, or ink drawn
 * since); when it already is, it writes nothing. `keep-both` writes nothing
 * and keeps the fork listed so the person can come back to it.
 *
 * A write goes through `restore` when the host has it: the current live page
 * is copied aside first, and the page goes through the open note, so the
 * screen, the session and the disk hold the same revision.
 *
 * A DECISION STICKS. `keep-mine` and `take-theirs` rename both legs of the
 * pair to a resolved name that no scan lists, on this device and on any other
 * that syncs the folder. The pair was only forgotten in memory before, so the
 * next run of the command listed the same fork again.
 *
 * NOTHING IS EVER DELETED. Both legs stay on disk under every decision, so a
 * decision made in error is still recoverable from the files.
 */
export async function applyForkDecision(
	host: ForkHost,
	rec: ForkRecord,
	decision: ForkDecision
): Promise<ForkOutcome> {
	if (decision === "keep-both") {
		return { kind: "applied", wrote: false, stillListed: true };
	}
	// ONE CHANGING DECISION AT A TIME PER PAGE, held here so it binds every
	// modal and every pair on that page. A change asked for while one runs on
	// the same page, or on a pair no longer listed, does nothing: no read, no
	// write, no rename, no notice, and it is not queued.
	if (retired.has(pairKey(rec))) return { kind: "ignored", wrote: false, stillListed: false };
	if (deciding.has(rec.pageId)) {
		return { kind: "ignored", wrote: false, stillListed: forks.has(pairKey(rec)) };
	}
	deciding.add(rec.pageId);
	try {
		return await applyChangingDecision(host, rec, decision);
	} finally {
		deciding.delete(rec.pageId);
	}
}

/** Is a pane on this PDF ink mid-gesture? A note id has no pane; a question that throws is taken as busy. */
function pdfPaneBusyOn(host: ForkHost, pageId: string): boolean {
	if (!isPdfInkId(pageId) || !host.pdfPaneBusy) return false;
	try {
		return host.pdfPaneBusy(pageId);
	} catch {
		return true;
	}
}

/** Keep mine or take the other, once the page is this decision's alone. */
async function applyChangingDecision(
	host: ForkHost,
	rec: ForkRecord,
	decision: "keep-mine" | "take-theirs"
): Promise<ForkOutcome> {
	// A kept copy this build cannot read is never retired or restored here,
	// and the live page is not read for it: refused before anything else.
	if (await keptCopyUnreadable(host, rec)) {
		return { kind: "refused", wrote: false, stillListed: true, why: "cannot be read" };
	}
	const leg = decision === "keep-mine" ? rec.outgoingPath : rec.incomingPath;
	let text: string | null = null;
	try {
		text = await host.read(leg);
	} catch {
		text = null;
	}
	if (text === null) {
		// The artifact is gone. Refuse rather than write something else, and
		// keep the fork listed: the other side is still there and still a
		// choice the user can make.
		return { kind: "refused", wrote: false, stillListed: true, why: "unreadable" };
	}
	const parsed = parsePage(text, rec.pageId);
	if (parsed.damaged) {
		// Fail closed, the store's own rule: a damaged parse hands back a
		// placeholder, and writing it would overwrite the live page with less
		// than either side actually holds.
		return { kind: "refused", wrote: false, stillListed: true, why: "damaged" };
	}
	// THE TWO ARTIFACTS ARE NOT THE SAME KIND OF OBJECT, so restoring is not a
	// symmetric action. The incoming leg is the other device's bytes verbatim;
	// the OUTGOING leg is a valid sidecar that additionally nests a whole
	// second copy of the page under `EXACT_OUTGOING_KEY`, so a recovery tool
	// can read back the unrounded capture. Unknown top-level keys ride through
	// `parsePage` by design, so writing `parsed.data` straight back would put
	// that nested copy into the user's live sidecar permanently - roughly
	// doubling it, for ever, silently. `recoverExactPage` is the reader the
	// store wrote for exactly this: it returns the nested capture when there is
	// one and the ordinary page otherwise, and the capture does not carry the
	// key itself.
	// A kept copy can come from another id (a note whose id the other device
	// changed keeps this device's ink under the old one): the page restored
	// here is this page, whatever id its bytes declare.
	// On a PDF page the decision changes the ink, never the claim: the paths the restored page names are the live
	// file's beside the fork (a copy kept from before a rename names the old path, and writing it moved the ink to
	// another PDF there). Where the live list cannot be read, the copy's own as before. Note pages as before.
	const restored = { ...recoverExactPage(parsed.data), pageId: rec.pageId };
	let claimUnread = false;
	if (isPdfInkId(rec.pageId)) {
		try {
			setClaim(restored, await liveClaim(host, livePathBeside(rec)));
		} catch {
			claimUnread = true;
		}
	}
	// Take the other with the other revision already live: nothing to write.
	// Keep mine on a kept copy (Keep Version A): the live page is the side
	// kept, so nothing is written and only the copy is retired.
	const write = rec.kept
		? decision === "take-theirs" && !(await livePageHolds(host, rec, restored))
		: decision === "keep-mine" || !(await livePageHolds(host, rec, restored));
	// The live claim could not be read (the read threw): what the write would name is unknown. Refused before
	// anything is copied, written, renamed or removed; the fork stays listed.
	if (write && claimUnread) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	// The write lands on the page the store serves, and the decision judges and
	// reads back the page beside the fork. When the store serves another file
	// (the page is in two ink folders and the copy in the other one is served),
	// the write would replace that page, strokes drawn since included, and then
	// read back the wrong file and say "not saved". Refused before anything is
	// copied, written, renamed or removed: the fork stays listed.
	if (write && !(await servesBeside(host, rec))) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	// While a duplicate lock stands on a note carrying the page, open or not, a
	// note holding it keeps the page this would replace and writes it back
	// later: the open note's next stroke, or the lock clearing. Refused here,
	// before anything is copied, written, renamed or removed: the fork stays
	// listed, and the same choice works once the lock is gone.
	if (write && duplicateLockStands(host, rec)) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	// The same while an open presentation holds the page: its next save puts the
	// page this would replace back. The same choice works once it is closed.
	if (write && presentationHolds(host, rec.pageId)) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	// The same while a PDF's ink is held back from its file (still being read,
	// or locked as damaged or newer): ink drawn since is in no file, and the
	// write would copy aside a file without it, replace it in the store and
	// write over a file the store keeps as it is. The same choice works once
	// the file reads. Under the damaged lock alone it goes through when the
	// store owes the file nothing and holds no stroke the restored page lacks.
	if (write && pdfInkHeldBack(host, rec.pageId, restored)) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	// A pen down on a pane on this PDF ink: refused before anything is copied, with Replace's busy line.
	if (write && pdfPaneBusyOn(host, rec.pageId)) {
		return { kind: "refused", wrote: false, stillListed: true, why: "busy" };
	}
	if (write) {
		try {
			if (host.restore) await host.restore(rec.pageId, restored);
			else await host.saveNow(rec.pageId, restored);
		} catch (err) {
			// The copy of the current page could not be made, or the write
			// threw: nothing is claimed, and the fork stays listed.
			console.error("[handwriting] could not restore a revision", rec.pageId, err);
			// A pane that went mid-gesture while the copy was made: the write route refused it, and the copy stays.
			return { kind: "refused", wrote: false, stillListed: true, why: pdfPaneBusyOn(host, rec.pageId) ? "busy" : "not saved" };
		}
		// A save that fails is caught by the store and queued for a retry, so
		// returning from the write does not mean the page is on disk. Reading
		// it back does: until the chosen revision is the live page, the
		// decision has not happened, and the fork stays listed.
		if (!(await livePageHolds(host, rec, restored))) {
			return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
		}
	}
	forgetPair(rec);
	await markResolved(host, rec);
	return { kind: "applied", wrote: write, stillListed: false };
}

/**
 * `<id>.conflict-external-<token>-<leg>.json` becomes
 * `<id>.conflict-resolved-<token>-<leg>.json`: the same file, under a name the
 * scan does not match. A kept copy `<id>.conflict-<mtime>.json` becomes
 * `<id>.conflict-resolved-<mtime>.json`, and a copy the folder move kept,
 * `<id>.conflict-migration-<ms>.json`, becomes
 * `<id>.conflict-resolved-migration-<ms>.json`, and a cut-off save's copy,
 * `<id>.flush-conflict-<mtime>.json`, becomes
 * `<id>.conflict-resolved-flush-<mtime>.json`; the other leg of each is the
 * live page and is never renamed. A sync tool's copy (`SyncToolCopies.ts`)
 * has no `.conflict-` part to rewrite, so it becomes
 * `<id>.conflict-resolved-sync-<mtime>.json` beside it, with `-<n>` added
 * while that name is taken. A failed rename keeps the decision for this session only; the
 * next run lists the fork again, which is safe.
 */
async function markResolved(host: ForkHost, rec: ForkRecord): Promise<void> {
	if (!host.rename) return;
	for (const leg of rec.kept ? [rec.incomingPath] : [rec.outgoingPath, rec.incomingPath]) {
		const to = rec.kept
			? await resolvedKeptCopyName(host, rec, leg)
			: leg.replace(".conflict-external-", ".conflict-resolved-");
		if (to === leg) continue;
		try {
			await host.rename(leg, to);
		} catch (err) {
			console.error("[handwriting] could not mark a decided fork", leg, err);
		}
	}
}

/** The name a decided kept copy is renamed to, or `leg` itself when there is none free. */
async function resolvedKeptCopyName(host: ForkHost, rec: ForkRecord, leg: string): Promise<string> {
	const own = leg
		.replace(/\.conflict-(?=\d+(?:-\d+)?\.json$)/, ".conflict-resolved-")
		.replace(/\.conflict-migration-(?=\d+(?:-\d+)?\.json$)/, ".conflict-resolved-migration-")
		.replace(/\.flush-conflict-(?=\d+(?:-\d+)?\.json$)/, ".conflict-resolved-flush-");
	const slash = leg.lastIndexOf("/");
	if (own !== leg || !(isSyncToolCopyName(leg.slice(slash + 1)) || isOneDriveCopyNameOf(leg.slice(slash + 1), rec.pageId))) return own;
	const stem = `${leg.slice(0, slash + 1)}${rec.pageId}.conflict-resolved-sync-${Math.round(rec.at)}`;
	for (let n = 1; n <= 99; n++) {
		const to = n === 1 ? `${stem}.json` : `${stem}-${n}.json`;
		if ((await host.stat(to).catch(() => null)) === null) return to;
	}
	return leg;
}

/** The live sidecar beside a pair: the store writes both legs next to it. */
function livePathBeside(rec: ForkRecord): string {
	const slash = rec.outgoingPath.lastIndexOf("/");
	const folder = slash < 0 ? "" : rec.outgoingPath.slice(0, slash + 1);
	return `${folder}${rec.pageId}.json`;
}

/**
 * Does the store read and write this page at the file beside the pair? A host
 * that cannot say is taken to; a lookup that throws is not.
 */
async function servesBeside(host: ForkHost, rec: ForkRecord): Promise<boolean> {
	if (!host.servedPath) return true;
	try {
		return (await host.servedPath(rec.pageId)) === livePathBeside(rec);
	} catch {
		return false;
	}
}

/**
 * Does a duplicate lock stand on a note carrying this page? A host that cannot
 * say is taken to have none; a question that throws is taken as a lock.
 */
function duplicateLockStands(host: ForkHost, rec: ForkRecord): boolean {
	if (!host.duplicateLocked) return false;
	try {
		return host.duplicateLocked(rec.pageId);
	} catch {
		return true;
	}
}

/**
 * Does an open presentation hold this page? A host that cannot say is taken to
 * have none; a question that throws is taken as a deck.
 */
function presentationHolds(host: { deckHolds?(pageId: string): boolean }, pageId: string): boolean {
	if (!host.deckHolds) return false;
	try {
		return host.deckHolds(pageId);
	} catch {
		return true;
	}
}

/**
 * Is a PDF's ink held back from its file, for writing `page`? A host that
 * cannot say is taken to hold nothing back; a question that throws is taken
 * as held.
 */
function pdfInkHeldBack(
	host: { pdfInkHeld?(pageId: string, page: PageData): boolean },
	pageId: string,
	page: PageData
): boolean {
	if (!host.pdfInkHeld) return false;
	try {
		return host.pdfInkHeld(pageId, page);
	} catch {
		return true;
	}
}

/** Do the live file at `live` and the copy `kept` (null: no file then) hold other bytes? A read that throws throws. */
async function fileChangedSinceCopy(adapter: ForkHostSources["adapter"], live: string, kept: string | null): Promise<boolean> {
	const now = (await adapter.stat(live)) === null ? null : await adapter.read(live);
	const then = kept === null ? null : await adapter.read(kept);
	return now !== then;
}

/**
 * The claim a PDF ink file at `path` makes: `{ paths }` with its top-level
 * `pdfPaths` list, or `paths` undefined when the key is absent. Read from the
 * raw JSON, so a damaged page whose text still parses keeps its list. Null
 * where it cannot be read, and the page is written as before: no file, text
 * that is not JSON, or a key that is not a list of strings. A read that throws
 * throws.
 */
async function liveClaim(
	io: { read(path: string): Promise<string | null>; stat(path: string): Promise<unknown> },
	path: string
): Promise<{ paths: string[] | undefined } | null> {
	// Stat first: the vault adapter's read throws on a missing file, and missing is not a failed read.
	if ((await io.stat(path)) === null) return null;
	const text = await io.read(path);
	if (text === null) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	if (!Object.prototype.hasOwnProperty.call(raw, "pdfPaths")) return { paths: undefined };
	const list: unknown = (raw as Record<string, unknown>).pdfPaths;
	if (!Array.isArray(list) || !list.every((p): p is string => typeof p === "string")) return null;
	return { paths: [...list] };
}

/** Puts a live claim on `page`: its list, or no `pdfPaths` key; a claim that could not be read leaves `page` as it is. */
function setClaim(page: PageData, claim: { paths: string[] | undefined } | null): void {
	if (claim === null) return;
	if (claim.paths === undefined) delete page.pdfPaths;
	else page.pdfPaths = claim.paths;
}

/**
 * Does the live sidecar now hold exactly this page's strokes, text boxes and
 * images, in this order and in this form? On a PDF page, the claim too: the
 * same paths, in any order (a save of the open PDF between the write and this
 * read writes the union, the same set).
 *
 * Ids alone are not enough: a lasso move keeps a stroke's id, so a moved
 * stroke read as the chosen revision and "Take the other" wrote nothing, and a
 * failed write read back as done. Both sides go through the codec, so the
 * unrounded capture this device restores matches its own rounded write.
 */
async function livePageHolds(host: ForkHost, rec: ForkRecord, page: PageData): Promise<boolean> {
	let text: string | null = null;
	try {
		text = await host.read(livePathBeside(rec));
	} catch {
		return false;
	}
	if (text === null) return false;
	const parsed = parsePage(text, rec.pageId);
	if (parsed.damaged) return false;
	const onDisk = parsePage(serializePage(parsed.data), rec.pageId).data;
	const wanted = parsePage(serializePage(page), rec.pageId).data;
	const same = (a: readonly unknown[], b: readonly unknown[]): boolean =>
		a.length === b.length && a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i]));
	return (
		same(onDisk.strokes, wanted.strokes) &&
		same(onDisk.textBoxes, wanted.textBoxes) &&
		same(onDisk.images, wanted.images) &&
		same(onDisk.attachments ?? [], wanted.attachments ?? []) &&
		(!isPdfInkId(rec.pageId) || same([...(onDisk.pdfPaths ?? [])].sort(), [...(wanted.pdfPaths ?? [])].sort()))
	);
}

// ---- copy -------------------------------------------------------------------

/**
 * EVERY USER-FACING STRING THIS SURFACE SHOWS, IN ONE PLACE. ALL TEN ARE NOW
 * APPROVED WORDS, 2026-09-09.
 *
 * They were written live from a rendered presentation of the screen; nothing here
 * is not this comment's to change. THE AUTHORITY IS THE RECORDED DECISION,
 * "2026-09-09 10:04 CDT ... ALL TEN FORK-SCREEN STRINGS ARE APPROVED". Read it
 * there before changing any string below.
 *
 * NEW: `commandName`, `empty`, `keepMine`, `refused`. KEPT AS DRAFTED:
 * `headline`, `unreadable`, `takeTheirs`, `keepBoth`.
 *
 * `headline` HAS A TRAILING PERIOD AND THE WHOLE ARC MATTERS, because two
 * entries on the record say the opposite of the state below.
 *
 * It shipped with one, and that period was NEVER IN THE APPROVED WORDS: the
 * sentence was typed bare and punctuated when this constant was formed. When
 * the two forms were put up one character apart, the perioded one was
 * labelled as the approved one, which was unclear, and the ruling then took
 * the periods OUT (2026-09-09 17:09 CDT). It came off.
 *
 * THEN IT WENT BACK THE SAME DAY, for consistency, and that is the state below
 * (2026-09-09 17:14 CDT). The reason bounds it: other messages on the same
 * delete-all command always carried trailing periods and had never been shown,
 * so the choice was consistency in the direction of RESTORING rather than
 * stripping more. The authority is that 17:14 decision, not this comment.
 *
 * DO NOT STRIP IT AGAIN ON THE STRENGTH OF THE 17:09 ENTRY. It is still on the
 * record, it still says the opposite, and it was correctly executed at the
 * time - this paragraph is the only thing standing between a later reader and
 * a third round trip.
 *
 * AND ONE RULED SENTENCE GOES THE OTHER WAY, deliberately: the ink-trash
 * restore line stays BARE, because it ends in a file path where a trailing
 * period reads as part of the path (2026-09-09 17:21 CDT). Not every approved string ends in a period, and a sweep that
 * assumed so would be wrong. `ForkCopyApproved.test.ts` pins the punctuated
 * set and that bare one separately, by name.
 *
 * `commandName` CARRIES NO "Handwriting:" PREFIX ON PURPOSE. The approved
 * words had one, and it comes out because Obsidian prefixes the plugin name
 * itself - it would have read "Handwriting: Handwriting: ..." - and no other
 * command in this plugin carries one. The word "note" was also removed on
 * learning the screen covers PDFs too: preservation runs on the pdf surface, `scanForForks`
 * pairs files by name (it opens a pair only to read which install wrote it),
 * so a PDF fork lists beside a note fork. Slides has no preservation route
 * and produces none.
 *
 * `mine` AND `theirs` ARE CORRECT AND WERE NEVER CHANGED. It was observed that
 * the revision labelled "The other device" is the one currently on screen, and
 * relayed as "the labels read backwards". They do not. Settled in one line:
 * read on the tablet, the revision from the desktop is the other device, and
 * the other device is the other device. Do not swap them.
 *
 * THE MARKER IS NOW GONE FROM EVERY STRING, AND IT IS ENFORCED RATHER THAN
 * PROMISED. The version of this docstring that shipped before said the marker
 * existed "so an unapproved string cannot reach a release build unnoticed" -
 * which was not true of anything that existed: no test asserted it, and the
 * build did not scan for it. `ForkCopyApproved.test.ts` is that gate now, over
 * this object and over every shipped source file.
 */
export const FORK_COPY_PLACEHOLDER = {
	/** Command palette entry that opens the list. */
	commandName: tl("fix ink de-sync"),
	/** Shown when the list is empty. */
	empty: tl("no ink de-sync to fix"),
	/**
	 * One line naming what happened, per fork.
	 *
	 * TRAILING PERIOD, RESTORED BY RULING - see the header. It is the only string
	 * in this object that has one, and the only one that ever did.
	 */
	headline: tl("This note was edited on two devices and both versions were kept."),
	/** Label for this device's preserved revision. */
	mine: tl("This device"),
	/** Label for the revision that arrived. */
	theirs: tl("The other device"),
	/** Shown against a side whose artifact cannot be read. */
	unreadable: tl("cannot be read"),
	/** The three decisions. */
	keepMine: tl("Keep this device's ink"),
	takeTheirs: tl("Take the other"),
	keepBoth: tl("Keep both"),
	/** After a refused keep-mine. */
	refused: tl("Could not keep this device's ink"),
} as const;

/**
 * Words the fork screen needs where the ten above cannot be true or do not
 * fit. Words for each were asked for on 2026-10-04 and none were given, so
 * these are DEFAULTS, not approved words: each is shown on screen and any may
 * change on sight. `ForkCopyApproved.test.ts` pins them as a second list,
 * apart from the approved ten.
 *
 * Version A and Version B name the two sides of a pair this device cannot
 * place - no install recorded as its writer (pairs written by 1.4.19 to
 * 1.4.21), no device id on this install, or any kept copy - where "This
 * device" could be false. A is the outgoing leg as it lies on disk, never
 * swapped, so the same file is Version A on every device that looks at it;
 * for a kept copy that is the page as it is now, and B is the copy.
 */
export const FORK_COPY_DEFAULTS = {
	/** After a refused take-the-other. */
	takeTheirsRefused: tl("Could not take the other device's ink"),
	/** Side labels for a pair this device cannot place. */
	versionA: "Version A",
	versionB: "Version B",
	/** Its first two buttons; the third is the approved "Keep both". */
	keepVersionA: tl("Keep Version A"),
	keepVersionB: tl("Keep Version B"),
	/** After a refused keep on such a pair. */
	keepVersionARefused: tl("Could not keep Version A"),
	keepVersionBRefused: tl("Could not keep Version B"),
} as const;

/** A pair whose sides cannot be named by device: see `FORK_COPY_DEFAULTS`. */
function cannotPlace(rec: ForkRecord): boolean {
	return rec.writerUnknown === true || rec.kept === true;
}

/** The two side labels and three button texts the fork screen shows for a pair. */
export function forkLabels(rec: ForkRecord): {
	mine: string;
	theirs: string;
	keepMine: string;
	takeTheirs: string;
	keepBoth: string;
} {
	const copy = FORK_COPY_PLACEHOLDER;
	if (!cannotPlace(rec)) {
		return { mine: copy.mine, theirs: copy.theirs, keepMine: copy.keepMine, takeTheirs: copy.takeTheirs, keepBoth: copy.keepBoth };
	}
	const d = FORK_COPY_DEFAULTS;
	return { mine: d.versionA, theirs: d.versionB, keepMine: d.keepVersionA, takeTheirs: d.keepVersionB, keepBoth: copy.keepBoth };
}

/** The notice after a refused decision on a pair. */
export function refusalFor(rec: ForkRecord, decision: ForkDecision): string {
	const d = FORK_COPY_DEFAULTS;
	if (cannotPlace(rec)) return decision === "take-theirs" ? d.keepVersionBRefused : d.keepVersionARefused;
	return decision === "take-theirs" ? d.takeTheirsRefused : FORK_COPY_PLACEHOLDER.refused;
}
