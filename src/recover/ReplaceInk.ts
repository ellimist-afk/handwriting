// Replace on a found row: puts its ink onto an empty page through the open note or PDF.
import { parsePage, serializePage, type PageData } from "../model/PageData";
import { familyOf, isPdfInkId, pdfInkIdFromHead } from "../pdf/PdfIdentity";
import { forkHostFor, type ForkHostSources } from "../persistence/ForkResolution";
import { ADOPTED_BY_KEY, EXACT_OUTGOING_KEY } from "../persistence/PageStore";
import type { PreserveTag } from "../persistence/PageStoreAdopt";
import { SLIDES_SIDECAR_SUFFIX } from "../slides/SlidesSections";
import { deletedAsk, FIND_INK_RULE_WORDS, FIND_INK_WORDS, fileName, inkReadStamp, noteName, readsAsDeleted, rowReason, type FindInkLookups, type FoundRow } from "./FindInk";
import { tl } from "../i18n/tl";

/** The note in the active pane. */
export interface OpenNote {
	path: string;
	pageId: string | null;
	/** The pane shows the note's presentation, not its page. */
	presentation?: boolean;
}

/** Whether an open note with no page id can take ink now, or why it cannot. */
export type UnclaimedNoteState = "ready" | "two-notes" | "has-ink" | "not-finished";

/** The PDF in the active pane, and the id its pane files ink under. */
export interface OpenPdf {
	path: string;
	pageId: string;
}

/** What Replace may use: the fork window's sources, the list's lookups and the active pane. */
export interface ReplaceHost extends ForkHostSources {
	adapter: ForkHostSources["adapter"] & { rename(from: string, to: string): Promise<void> };
	store: ForkHostSources["store"] & {
		/** Copies the page's file to the trash under the tag; Restore's copy is not named as a Delete all copy. */
		preserve(pageId: string, tag?: PreserveTag): Promise<string | null>;
		resolvePath(pageId: string): Promise<string>;
		/** Reads the page into the store; `restore: false` leaves the trash alone. */
		load(pageId: string, options: { restore?: boolean }): Promise<unknown>;
		/** A mark of the page's live file that moves when a save of it is asked or lands, or new bytes are read. */
		fileMark(pageId: string): string;
	};
	lookups: FindInkLookups;
	openNote(): OpenNote | null;
	openPdf(): OpenPdf | null;
	/** Asks the question; true on yes. */
	confirm(question: string): Promise<boolean>;
	/** Ends a pen, erase or insert-space drag on the page. */
	endGestures(pageId: string): Promise<void>;
	/** A pane on the PDF at this path is still opening, or on a blank opened before the vault's list was full. */
	pdfPaneUnsettled?(pdfPath: string): boolean;
	/** A pane on this PDF ink is not idle: a pen, erase, move, lasso or insert-space drag is still on it. */
	pdfPaneBusy?(pageId: string): boolean;
	/** An open note holding this page id has strokes in memory or a read lock, or the PDF store's record for it holds strokes. */
	noteHasMemoryInk?(pageId: string): boolean;
	/** An open note holding this page id has its load still in flight. */
	noteLoading?(pageId: string): boolean;
	/** Whether an open note with no page id can take ink now, or why it cannot. */
	unclaimedNoteState?(path: string): UnclaimedNoteState;
	/** Claims a page id for an open note that has none yet, returning the id or null. */
	claimNoteId?(path: string): Promise<string | null>;
}

/** Replaced: the page id written and the copy kept of the page it replaced. Not replaced: the line to show, or null on a no. */
export type ReplaceResult = { replaced: true; pageId: string; kept: string | null } | { replaced: false; reason: string | null };

/** The words Replace shows that the list's tables do not hold. */
export const REPLACE_WORDS = Object.freeze({
	slidesNoNote: tl("The note for this presentation's ink was not found."),
	noteHasInk: tl("This note already has ink. Handwriting can't overwrite your ink."),
	pdfHasInk: tl("This PDF already has ink. Handwriting can't overwrite your ink."),
	pdfGone: tl("The PDF for this ink was not found. Open the PDF, then run Recover ink again."),
	noteNotFound: tl("No note is open currently."),
	presentationOpen: tl("A presentation is open. Close the presentation and try again."),
	pdfOpening: tl("The PDF is still opening. Try again in a few seconds."),
	pdfBusy: tl("Ink is still being drawn. Try again in a few seconds."),
	notFinished: tl("Restore did not finish. Close and re-open the list to try again."),
});

/** After `.json`: the list, the load and the conflicts window read no such name. */
const PUT_BACK_MARK = ".put-back";

interface Plan {
	target: string | null;
	unclaimedNote: string | null;
	page: PageData;
	ask: string[];
	/** The note or PDF the ink goes back to, by name, for the question. */
	name: string;
	/** Back onto the row's own id: the source is marked once the page reads back. */
	own: boolean;
	/** The open PDF's path, for a PDF row whose PDF is at none of its paths. */
	claim: string | null;
}

type Planned = { plan: Plan } | { refused: string };

const refuse = (reason: string): Planned => ({ refused: reason });

/** A pane on this PDF ink is mid-gesture. */
const paneBusy = (host: ReplaceHost, id: string): boolean => isPdfInkId(id) && host.pdfPaneBusy?.(id) === true;

/** Replace on a row: refused with nothing written, or the page written, read back, and an own-id source marked. */
export async function replaceRow(row: FoundRow, host: ReplaceHost): Promise<ReplaceResult> {
	const first = await planFor(row, host);
	if ("refused" in first) return { replaced: false, reason: first.refused };
	for (const question of first.plan.ask) if (!(await host.confirm(question))) return { replaced: false, reason: null };
	const now = first.plan.ask.length > 0 ? await planFor(row, host) : first;
	if ("refused" in now) return { replaced: false, reason: now.refused };
	// A target that moved, or a question the yes did not answer, while the question was open.
	if (
		now.plan.target !== first.plan.target ||
		now.plan.unclaimedNote !== first.plan.unclaimedNote ||
		now.plan.ask.some((q) => !first.plan.ask.includes(q))
	) {
		return { replaced: false, reason: FIND_INK_WORDS.changed };
	}
	return write(row, now.plan, host);
}

/** Refusal for a target id that is held, mid-gesture or already holding content. */
async function targetRefusal(host: ReplaceHost, target: string, pdf: boolean): Promise<string | null> {
	if (host.lookups.pending?.(target) === "wait") return FIND_INK_RULE_WORDS.moving;
	if (paneBusy(host, target)) return REPLACE_WORDS.pdfBusy;
	if (host.noteLoading?.(target) === true) return REPLACE_WORDS.notFinished;
	if (await holdsAnything(host, target)) return pdf ? REPLACE_WORDS.pdfHasInk : REPLACE_WORDS.noteHasInk;
	return null;
}

async function planFor(row: FoundRow, host: ReplaceHost): Promise<Planned> {
	const look = host.lookups;
	if (!look.censusReady) return refuse(FIND_INK_RULE_WORDS.loading);
	if (!row.canPutBack || row.pageId === null || row.readStamp === null) return refuse(rowReason(row) ?? FIND_INK_RULE_WORDS.unreadable);
	const src = row.pageId;
	const live = row.kind === "live";
	const held = look.pending?.(src) ?? null;
	if (held === "wait" || (live && held !== null)) return refuse(FIND_INK_RULE_WORDS.moving);
	let text: string;
	try {
		text = await host.adapter.read(row.path);
	} catch {
		return refuse(FIND_INK_WORDS.changed);
	}
	if ((await inkReadStamp(text)) !== row.readStamp) return refuse(FIND_INK_WORDS.changed);
	const page = pageFrom(text, src);
	if (page === null) return refuse(FIND_INK_RULE_WORDS.unreadable);
	let planned: Planned;
	if (row.pdf) planned = await pdfPlan(row, src, page, host);
	else if (row.presentation) planned = slidesPlan(src, page, host);
	else planned = notePlan(src, page, host);
	if ("refused" in planned) return planned;
	if (readsAsDeleted(row)) planned.plan.ask = [deletedAsk(row.date, planned.plan.name)];
	if (planned.plan.target !== null) {
		const why = await targetRefusal(host, planned.plan.target, row.pdf);
		if (why !== null) return refuse(why);
	}
	return planned;
}

function locked(host: ReplaceHost, id: string): boolean {
	return host.lookups.notesFor(id).length > 1 || host.duplicateLocked?.(id) === true;
}

/** Slides ink goes back only to its own slides page, with its note found and no open presentation holding it. */
function slidesPlan(src: string, page: PageData, host: ReplaceHost): Planned {
	const noteId = src.slice(0, -SLIDES_SIDECAR_SUFFIX.length);
	const notes = host.lookups.notesFor(noteId);
	if (notes.length === 0) return refuse(REPLACE_WORDS.slidesNoNote);
	if (notes.length > 1 || host.duplicateLocked?.(noteId) === true) return refuse(FIND_INK_RULE_WORDS.twoNotes);
	if (host.deckHolds?.(src) === true) return refuse(REPLACE_WORDS.presentationOpen);
	return { plan: { target: src, unclaimedNote: null, page, ask: [], name: `${noteName(notes[0] ?? "")} ${FIND_INK_RULE_WORDS.slides}`, own: true, claim: null } };
}

/** Note ink goes back to its own note; with no note found, onto the open note's empty page. */
function notePlan(src: string, page: PageData, host: ReplaceHost): Planned {
	if (locked(host, src)) return refuse(FIND_INK_RULE_WORDS.twoNotes);
	const notes = host.lookups.notesFor(src);
	if (notes.length === 1) {
		return { plan: { target: src, unclaimedNote: null, page, ask: [], name: noteName(notes[0] ?? ""), own: true, claim: null } };
	}
	const open = host.openNote();
	if (open === null) return refuse(REPLACE_WORDS.noteNotFound);
	if (open.presentation === true) return refuse(REPLACE_WORDS.presentationOpen);
	if (open.pageId === null) {
		const state = host.unclaimedNoteState?.(open.path) ?? "not-finished";
		if (state === "two-notes") return refuse(FIND_INK_RULE_WORDS.twoNotes);
		if (state === "has-ink") return refuse(REPLACE_WORDS.noteHasInk);
		if (state !== "ready") return refuse(REPLACE_WORDS.notFinished);
		return { plan: { target: null, unclaimedNote: open.path, page, ask: [], name: noteName(open.path), own: false, claim: null } };
	}
	const target = open.pageId;
	if (isPdfInkId(target) || target.endsWith(SLIDES_SIDECAR_SUFFIX)) return refuse(REPLACE_WORDS.noteNotFound);
	if (locked(host, target)) return refuse(FIND_INK_RULE_WORDS.twoNotes);
	return { plan: { target, unclaimedNote: null, page, ask: [], name: noteName(open.path), own: target === src, claim: null } };
}

/** What is at a PDF path: no PDF, a read that threw, or a PDF of this family. */
type Head = { at: "none" } | { at: "threw" } | { at: "family"; family: string };

async function familyAt(host: ReplaceHost, path: string): Promise<Head> {
	try {
		const head = await host.lookups.pdfHeadAt(path);
		return head ? { at: "family", family: familyOf(await pdfInkIdFromHead(head.head, head.byteLength)) } : { at: "none" };
	} catch {
		return { at: "threw" };
	}
}

const isFamily = (head: Head, family: string): boolean => head.at === "family" && head.family === family;

/** PDF ink goes back to its own ink file while its PDF is at a path it claims; with none there, onto the open PDF of its family. */
async function pdfPlan(row: FoundRow, src: string, page: PageData, host: ReplaceHost): Promise<Planned> {
	const family = familyOf(src);
	let ownPath: string | null = null;
	let other = false;
	for (const p of row.pdfPaths) {
		const at = await familyAt(host, p);
		if (at.at === "threw") return refuse(FIND_INK_RULE_WORDS.moving);
		if (isFamily(at, family)) {
			ownPath = p;
			break;
		}
		if (at.at === "family") other = true;
	}
	if (ownPath !== null) {
		if (host.pdfPaneUnsettled?.(ownPath) === true) return refuse(REPLACE_WORDS.pdfOpening);
		return { plan: { target: src, unclaimedNote: null, page, ask: [], name: fileName(ownPath), own: true, claim: null } };
	}
	if (other) return refuse(FIND_INK_RULE_WORDS.olderPdf);
	const open = host.openPdf();
	if (open === null || familyOf(open.pageId) !== family || !isFamily(await familyAt(host, open.path), family)) return refuse(REPLACE_WORDS.pdfGone);
	if (host.pdfPaneUnsettled?.(open.path) === true) return refuse(REPLACE_WORDS.pdfOpening);
	const own = open.pageId === src;
	return { plan: { target: open.pageId, unclaimedNote: null, page, ask: [], name: fileName(open.path), own, claim: open.path } };
}

/** The target's page holds ink, a text box or a picture, strokes in memory, a newer format, a queued save, or cannot be read. */
export async function holdsAnything(host: ReplaceHost, id: string): Promise<boolean> {
	if (host.lookups.pending?.(id) != null) return true;
	if (host.noteHasMemoryInk?.(id) === true) return true;
	return fileHoldsAnything(host, id);
}

/** The target's live file holds ink, a text box or a picture, a newer format, or cannot be read. */
async function fileHoldsAnything(host: ReplaceHost, id: string): Promise<boolean> {
	try {
		const path = await host.store.resolvePath(id);
		if ((await host.adapter.stat(path)) === null) return false;
		const parsed = parsePage(await host.adapter.read(path), id);
		if (parsed.damaged || parsed.recovered || parsed.futureVersion !== undefined) return true;
		return parsed.data.strokes.length > 0 || parsed.data.textBoxes.length > 0 || parsed.data.images.length > 0;
	} catch {
		return true;
	}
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

/** The page without a sync pair copy's nested capture and writer fields; every other unknown top-level field stays. */
export function withoutPairFields(page: PageData): PageData {
	const unknownTop = Object.create(null) as Record<string, unknown>;
	for (const [key, value] of Object.entries(page.unknownTop)) if (key !== EXACT_OUTGOING_KEY && key !== ADOPTED_BY_KEY) unknownTop[key] = value;
	return { ...page, unknownTop };
}

/** Ends gestures, writes through the fork window's route, reads the page back, then marks an own-id copy in place. */
async function write(row: FoundRow, plan: Plan, host: ReplaceHost): Promise<ReplaceResult> {
	let target = plan.target;
	let own = plan.own;
	if (target === null) {
		if (plan.unclaimedNote === null || !host.claimNoteId) return { replaced: false, reason: REPLACE_WORDS.notFinished };
		target = await host.claimNoteId(plan.unclaimedNote);
		if (target === null) return { replaced: false, reason: REPLACE_WORDS.notFinished };
		if (isPdfInkId(target) || target.endsWith(SLIDES_SIDECAR_SUFFIX)) return { replaced: false, reason: REPLACE_WORDS.noteNotFound };
		if (locked(host, target)) return { replaced: false, reason: FIND_INK_RULE_WORDS.twoNotes };
		const why = await targetRefusal(host, target, row.pdf);
		if (why !== null) return { replaced: false, reason: why };
		own = target === row.pageId;
	}
	await host.endGestures(target);
	let kept: string | null = null;
	let inked = false;
	let busy = false;
	let waiting = false;
	let mark: string | null = null;
	const fork = forkHostFor({
		...host,
		asksAfterCopyItself: true,
		store: {
			saveNow: (id, data) => host.store.saveNow(id, data),
			preserve: async (id) => (kept = await host.store.preserve(id, "restore")),
			resolvePath: (id) => host.store.resolvePath(id),
		},
		// Asked again after the copy: a wait that started, or a pane that went mid-gesture, meanwhile is not handed the ink.
		restoreOpen: async (id, data) => {
			// A save to the page's file since its read before the copy is not written over.
			if (host.store.fileMark(id) !== mark) {
				inked = true;
				throw new Error("the page's file was saved during the copy");
			}
			// A gesture begun during the copy ends first, so the asks below see what it puts back; then only microtasks to the swap.
			await host.endGestures(id);
			if (host.lookups.pending?.(id) === "wait") {
				waiting = true;
				throw new Error("a wait holds the page");
			}
			if (paneBusy(host, id)) {
				busy = true;
				throw new Error("a pane on the PDF is mid-gesture");
			}
			// A note load that started meanwhile is not handed the ink.
			if (host.noteLoading?.(id) === true) throw new Error("a note load is in flight");
			// Ink that reached the page meanwhile is not written over.
			if (host.lookups.pending?.(id) != null || host.noteHasMemoryInk?.(id) === true) {
				inked = true;
				throw new Error("the page holds ink");
			}
			return (await host.restoreOpen?.(id, data)) ?? false;
		},
	});
	const page: PageData = { ...plan.page, pageId: target };
	if (plan.claim !== null) page.pdfPaths = [plan.claim];
	if (fork.restore === undefined) return { replaced: false, reason: REPLACE_WORDS.notFinished };
	try {
		// The store learns the page on disk first, so its save does not keep the file again beside the copy.
		await host.store.load(target, { restore: false });
		// The file's mark as it is read below.
		mark = host.store.fileMark(target);
		// Asked again before the copy: ink the load just finished from an unfinished save is not written over.
		if (await fileHoldsAnything(host, target)) return { replaced: false, reason: isPdfInkId(target) ? REPLACE_WORDS.pdfHasInk : REPLACE_WORDS.noteHasInk };
		await fork.restore(target, page).catch((e: unknown) => {
			if (!inked) throw e;
		});
		if (inked) return { replaced: false, reason: isPdfInkId(target) ? REPLACE_WORDS.pdfHasInk : REPLACE_WORDS.noteHasInk };
	} catch {
		return { replaced: false, reason: waiting ? FIND_INK_RULE_WORDS.moving : busy ? REPLACE_WORDS.pdfBusy : REPLACE_WORDS.notFinished };
	}
	if (!(await landed(host, target, page))) return { replaced: false, reason: FIND_INK_WORDS.changed };
	if (own && row.kind !== "live") await markPutBack(host, row.path);
	return { replaced: true, pageId: target, kept };
}

/** The live file holds the page's strokes, text boxes, pictures and groups as written, and a PDF page its claim. */
async function landed(host: ReplaceHost, id: string, page: PageData): Promise<boolean> {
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
		same(onDisk.attachments ?? [], wanted.attachments ?? []) &&
		(!isPdfInkId(id) || same([...(onDisk.pdfPaths ?? [])].sort(), [...(wanted.pdfPaths ?? [])].sort()))
	);
}

/** Renames the source in place with the mark after `.json`, the first free name; a failed rename leaves it listed. */
async function markPutBack(host: ReplaceHost, path: string): Promise<void> {
	try {
		let dest = `${path}${PUT_BACK_MARK}`;
		for (let n = 2; (await host.adapter.stat(dest)) !== null; n++) dest = `${path}${PUT_BACK_MARK}-${n}`;
		await host.adapter.rename(path, dest);
	} catch {
		// The page is written; the source stays a row.
	}
}
