import { carryImageFiles, displacedPictures } from "../images/NoteImageFiles";
import { parsePage, serializePage, type PageData } from "../model/PageData";
import { pdfLinkEntries, withPlainNumbers, withWrittenFields, writtenJson, type PdfLinkEntry } from "../model/PageMigrate";
import { familyOf, isPdfInkId, pdfInkIdFromHead } from "../pdf/PdfIdentity";
import { beginReplace, forkHostFor, type ForkHostSources } from "../persistence/ForkResolution";
import { ADOPTED_BY_KEY, EXACT_OUTGOING_KEY, samePdfLinks } from "../persistence/PageStore";
import type { PreserveTag } from "../persistence/PageStoreAdopt";
import { SLIDES_SIDECAR_SUFFIX } from "../slides/SlidesSections";
import { newBoardInkId } from "../board/BoardId";
import { BLOCK_PLACES_KEY, keepLivePlaces, placeRemoved, rawBlockPlaces, readBlockPlaces, saysPlaces } from "../blocks/BlockPlaceSave";
import { boardHeld, boardInkLacking, deletedAsk, FIND_INK_RULE_WORDS, FIND_INK_WORDS, fileName, inkReadStamp, noteName, readPage, readsAsDeleted, rowReason, type BoardHeld, type FindInkLookups, type FoundRow } from "./FindInk";
import { tl } from "../i18n/tl";

export interface OpenNote {
	path: string;
	pageId: string | null;
	presentation?: boolean;
}

export type UnclaimedNoteState = "ready" | "two-notes" | "has-ink" | "not-finished";

export interface OpenPdf {
	path: string;
	pageId: string;
}

export interface ReplaceHost extends ForkHostSources {
	adapter: ForkHostSources["adapter"] & { rename(from: string, to: string): Promise<void> };
	store: ForkHostSources["store"] & {
		preserve(pageId: string, tag?: PreserveTag): Promise<string | null>;
		resolvePath(pageId: string): Promise<string>;
		load(pageId: string, options: { restore?: boolean; inspectReplace?: (occupied?: boolean) => void; everyScratch?: boolean }): Promise<unknown>;
		fileMark(pageId: string): string;
		listIds?(prefix: string): Promise<string[]>;
	};
	lookups: FindInkLookups;
	openNote(): OpenNote | null;
	openPdf(): OpenPdf | null;
	confirm(question: string): Promise<boolean>;
	endGestures(pageId: string): Promise<void>;
	pdfPaneUnsettled?(pdfPath: string): boolean;
	pdfPaneBusy?(pageId: string): boolean;
	noteHasMemoryInk?(pageId: string): boolean;
	noteLoading?(pageId: string): boolean;
	unclaimedNoteState?(path: string): UnclaimedNoteState;
	claimNoteId?(path: string): Promise<string | null>;
	boardOwners?(): { rows: Record<string, string>; save(): void };
	inkInTrash?(ids: readonly string[]): Promise<ReadonlySet<string>>;
}

export type ReplaceResult = { replaced: true; pageId: string; kept: string | null } | { replaced: false; reason: string | null };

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

const PUT_BACK_MARK = ".put-back";

interface Plan {
	target: string | null;
	unclaimedNote: string | null;
	notePath?: string;
	displaced?: string;
	page: PageData;
	ask: string[];
	name: string;
	own: boolean;
	claim: string | null;
}

type Planned = { plan: Plan } | { refused: string };

const refuse = (reason: string): Planned => ({ refused: reason });

const paneBusy = (host: ReplaceHost, id: string): boolean => isPdfInkId(id) && host.pdfPaneBusy?.(id) === true;

export async function replaceRow(row: FoundRow, host: ReplaceHost): Promise<ReplaceResult> {
	const release = row.pageId === null ? undefined : beginReplace(row.pageId);
	if (release === null) return { replaced: false, reason: REPLACE_WORDS.notFinished };
	try {
		return await replaceFromRow(row, host);
	} finally {
		release?.();
	}
}

async function replaceFromRow(row: FoundRow, host: ReplaceHost): Promise<ReplaceResult> {
	if (row.boardPaths !== undefined) return restoreBoardCopy(row, host);
	const first = await planFor(row, host);
	if ("refused" in first) return { replaced: false, reason: first.refused };
	for (const question of first.plan.ask) if (!(await host.confirm(question))) return { replaced: false, reason: null };
	const now = first.plan.ask.length > 0 ? await planFor(row, host) : first;
	if ("refused" in now) return { replaced: false, reason: now.refused };
	if (
		now.plan.target !== first.plan.target ||
		now.plan.notePath !== first.plan.notePath ||
		now.plan.unclaimedNote !== first.plan.unclaimedNote ||
		now.plan.ask.some((q) => !first.plan.ask.includes(q))
	) {
		return { replaced: false, reason: FIND_INK_WORDS.changed };
	}
	return write(row, now.plan, host);
}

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
	if (!row.pdf && !row.presentation && page.images.length && planned.plan.target === page.pageId &&
		(row.kind === "conflict" || row.kind === "migration")) planned.plan.displaced = text;
	if (readsAsDeleted(row)) planned.plan.ask = [deletedAsk(row.date, planned.plan.name)];
	if (planned.plan.target !== null) {
		const why = await targetRefusal(host, planned.plan.target, row.pdf);
		if (why !== null) return refuse(why);
	}
	return planned;
}

function boardIdAfter(id: string): string {
	let next = newBoardInkId();
	for (let n = 1; n < 64 && next <= id; n++) next = newBoardInkId();
	return next;
}

async function restoreBoardCopy(row: FoundRow, host: ReplaceHost): Promise<ReplaceResult> {
	const look = host.lookups;
	const no = (reason: string): ReplaceResult => ({ replaced: false, reason });
	if (!look.censusReady) return no(FIND_INK_RULE_WORDS.loading);
	const id = row.pageId;
	if (!row.canPutBack || id === null || row.readStamp === null) return no(rowReason(row) ?? FIND_INK_RULE_WORDS.unreadable);
	if (look.pending?.(id) === "wait") return no(FIND_INK_RULE_WORDS.moving);
	let text: string;
	try {
		text = await host.adapter.read(row.path);
	} catch {
		return no(FIND_INK_WORDS.changed);
	}
	if ((await inkReadStamp(text)) !== row.readStamp) return no(FIND_INK_WORDS.changed);
	const copy = pageFrom(text, id);
	if (copy === null) return no(FIND_INK_RULE_WORDS.unreadable);
	const board = look.boardAt?.(id) ?? null;
	if (board === null) return no(FIND_INK_WORDS.changed);
	let held: BoardHeld | undefined;
	try {
		const ids = await host.store.listIds?.("");
		if (ids === undefined) return no(REPLACE_WORDS.notFinished);
		for (const one of new Set([id, ...ids])) {
			if (look.boardAt?.(one) === board && (await host.store.flushPage?.(one)) === false) return no(REPLACE_WORDS.notFinished);
		}
		held = await boardHeld(id, board, ids, look, async (one) => {
			const path = await host.store.resolvePath(one);
			return (await host.adapter.stat(path)) === null ? null : readPage(await host.adapter.read(path), one);
		});
	} catch {
		return no(REPLACE_WORDS.notFinished);
	}
	if (held === undefined || !held.marksRead) return no(REPLACE_WORDS.notFinished);
	const strokes = boardInkLacking(copy, held);
	if (strokes.length === 0 || look.boardAt?.(id) !== board) return no(FIND_INK_WORDS.changed);
	const { records } = held;
	const attachments = (copy.attachments ?? []).filter((a) => !records.has(a.id));
	const unknownTop = Object.create(null) as Record<string, unknown>;
	for (const [key, value] of Object.entries(copy.unknownTop)) if (key !== "gone") unknownTop[key] = value;
	const page: PageData = { ...copy, pageId: boardIdAfter(id), surface: "canvas-board", boardPaths: [board], strokes, attachments, unknownTop };
	delete page.gone;
	if (attachments.length === 0) delete page.attachments;
	const claims = host.boardOwners?.();
	if (claims === undefined) return no(REPLACE_WORDS.notFinished);
	claims.rows[page.pageId] = board;
	let whole = false;
	try {
		await host.store.saveNow(page.pageId, page);
		whole = await landed(host, page.pageId, page);
	} catch {
		whole = false;
	}
	const now = host.boardOwners?.() ?? claims;
	if (!whole) {
		const at = now.rows[page.pageId];
		if (at !== undefined && (at === board || at === now.rows[id])) {
			delete now.rows[page.pageId];
			now.save();
		}
		return no(REPLACE_WORDS.notFinished);
	}
	now.save();
	await markPutBack(host, row.path);
	return { replaced: true, pageId: page.pageId, kept: null };
}

function locked(host: ReplaceHost, id: string): boolean {
	return host.lookups.notesFor(id).length > 1 || host.duplicateLocked?.(id) === true;
}

function slidesPlan(src: string, page: PageData, host: ReplaceHost): Planned {
	const noteId = src.slice(0, -SLIDES_SIDECAR_SUFFIX.length);
	const notes = host.lookups.notesFor(noteId);
	if (notes.length === 0) return refuse(REPLACE_WORDS.slidesNoNote);
	if (notes.length > 1 || host.duplicateLocked?.(noteId) === true) return refuse(FIND_INK_RULE_WORDS.twoNotes);
	if (host.deckHolds?.(src) === true) return refuse(REPLACE_WORDS.presentationOpen);
	return { plan: { target: src, unclaimedNote: null, page, ask: [], name: `${noteName(notes[0] ?? "")} ${FIND_INK_RULE_WORDS.slides}`, own: true, claim: null } };
}

function notePlan(src: string, page: PageData, host: ReplaceHost): Planned {
	if (locked(host, src)) return refuse(FIND_INK_RULE_WORDS.twoNotes);
	const notes = host.lookups.notesFor(src);
	if (notes.length === 1) {
		return { plan: { target: src, unclaimedNote: null, page, ask: [], notePath: notes[0], name: noteName(notes[0] ?? ""), own: true, claim: null } };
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
	return { plan: { target, notePath: open.path, unclaimedNote: null, page, ask: [], name: noteName(open.path), own: target === src, claim: null } };
}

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

export async function holdsAnything(host: ReplaceHost, id: string): Promise<boolean> {
	if (host.lookups.pending?.(id) != null) return true;
	if (host.noteHasMemoryInk?.(id) === true) return true;
	return fileHoldsAnything(host, id);
}

async function fileHoldsAnything(host: ReplaceHost, id: string, expected?: string, onto?: PageData): Promise<boolean> {
	try {
		const path = await host.store.resolvePath(id);
		if (expected !== undefined && path !== expected) return true;
		if ((await host.adapter.stat(path)) === null) return false;
		const parsed = parsePage(await host.adapter.read(path), id);
		if (parsed.damaged || parsed.recovered || parsed.futureVersion !== undefined) return true;
		if (isPdfInkId(id) && Object.hasOwn(parsed.data.unknownTop, "pdfLinks") && pdfLinkEntries(parsed.data.unknownTop.pdfLinks) === null) return true;
		if (onto) keepLivePlaces(parsed.data, onto);
		return parsed.data.strokes.length > 0 || parsed.data.textBoxes.length > 0 || parsed.data.images.length > 0;
	} catch {
		return true;
	}
}

async function keepLiveLinks(host: ReplaceHost, id: string, page: PageData): Promise<boolean> {
	try {
		const path = await host.store.resolvePath(id);
		if ((await host.adapter.stat(path)) === null) return true;
		const text = await host.adapter.read(path);
		const parsed = parsePage(text, id);
		if (parsed.damaged || parsed.recovered || parsed.futureVersion !== undefined) return false;
		const live = withWrittenFields(parsed.data, writtenJson(text));
		const links = keptLinks(linkEntriesOf(live), linkEntriesOf(page));
		if (links === null) return false;
		let fields = keptFields(live, page);
		if (fields === null) return false;
		if (links !== undefined && links.some((entry) => "record" in entry)) {
			const list = links.map((entry) => ("link" in entry ? entry.link : entry.record));
			if (!Object.hasOwn(fields, "pdfLinks")) fields = { pdfLinks: list, ...fields };
			fields.pdfLinks = list;
			delete page.pdfLinks;
		} else if (links !== undefined) {
			page.pdfLinks = links.flatMap((entry) => ("link" in entry ? [entry.link] : []));
		}
		page.unknownTop = fields;
		return true;
	} catch {
		return false;
	}
}

async function leaveOutRemoved(host: ReplaceHost, page: PageData): Promise<void> {
	let list = rawBlockPlaces(page);
	try {
		for (const id of (await host.inkInTrash?.([...readBlockPlaces(list).known])) ?? []) {
			if ((await host.adapter.stat(await host.store.resolvePath(id))) === null) list = placeRemoved(list, id) ?? list;
		}
	} catch {
		return;
	}
	if (list.length === rawBlockPlaces(page).length) return;
	const { [BLOCK_PLACES_KEY]: _list, ...rest } = page.unknownTop;
	page.unknownTop = list.length > 0 ? { ...rest, [BLOCK_PLACES_KEY]: list } : rest;
}

function linkEntriesOf(page: PageData): PdfLinkEntry[] | null {
	if (Object.hasOwn(page.unknownTop, "pdfLinks")) return pdfLinkEntries(page.unknownTop.pdfLinks);
	return (page.pdfLinks ?? []).map((link) => ({ link }));
}

function entryId(entry: PdfLinkEntry): string | undefined {
	if ("link" in entry) return entry.link.id;
	const id = entry.record && typeof entry.record === "object" ? (entry.record as { id?: unknown }).id : undefined;
	return typeof id === "string" ? id : undefined;
}

function entryStrokes(entry: PdfLinkEntry): string[] {
	if ("link" in entry) return entry.link.strokeIds;
	const strokes = entry.record && typeof entry.record === "object" ? (entry.record as { strokeIds?: unknown }).strokeIds : undefined;
	return Array.isArray(strokes) ? strokes.filter((stroke): stroke is string => typeof stroke === "string") : [];
}

const readText = (value: unknown): string => JSON.stringify(withPlainNumbers(value));

const entryText = (entry: PdfLinkEntry): string => readText("link" in entry ? entry.link : entry.record);

function keptLinks(live: PdfLinkEntry[] | null, page: PdfLinkEntry[] | null): PdfLinkEntry[] | undefined | null {
	if (live === null || page === null) return null;
	if (live.length === 0) return undefined;
	const same = new Set(live.map(entryText));
	const byId = new Map<string, PdfLinkEntry>();
	for (const entry of live) {
		const id = entryId(entry);
		if (id !== undefined) byId.set(id, entry);
	}
	const taken = new Set(live.flatMap((entry) => ("link" in entry ? entry.link.strokeIds : [])));
	const named = new Set(live.flatMap(entryStrokes));
	const liveRecords = live.some((entry) => "record" in entry);
	const rest: PdfLinkEntry[] = [];
	for (const entry of page) {
		if (same.has(entryText(entry))) continue;
		const id = entryId(entry);
		const other = id === undefined ? undefined : byId.get(id);
		if (other !== undefined) {
			if ("link" in entry && "link" in other) continue;
			return null;
		}
		if ("record" in entry) {
			if (liveRecords || entryStrokes(entry).some((stroke) => named.has(stroke))) return null;
			rest.push(entry);
			continue;
		}
		const strokeIds = entry.link.strokeIds.filter((stroke) => !taken.has(stroke));
		if (strokeIds.length === entry.link.strokeIds.length) rest.push(entry);
		else if (strokeIds.length > 0) rest.push({ link: { ...entry.link, strokeIds } });
	}
	return [...live, ...rest];
}

function keptFields(live: PageData, page: PageData): Record<string, unknown> | null {
	const out = Object.create(null) as Record<string, unknown>;
	for (const [key, value] of Object.entries(page.unknownTop)) out[key] = value;
	for (const [key, value] of Object.entries(live.unknownTop)) {
		if (key === "pdfLinks" || key === EXACT_OUTGOING_KEY || key === ADOPTED_BY_KEY) continue;
		if (!Object.hasOwn(out, key)) out[key] = value;
		else if (readText(out[key]) === readText(value)) out[key] = value;
		else return null;
	}
	return out;
}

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
	if (parsed.recovered || parsed.damaged || parsed.futureVersion !== undefined) return null;
	if (!isPdfInkId(id)) return withoutPairFields(parsed.data);
	let written = writtenJson(text);
	if (written && typeof written === "object" && "flushBase" in written) written = (written as { page?: unknown }).page;
	return withoutPairFields(withWrittenFields(parsed.data, written));
}

export function withoutPairFields(page: PageData): PageData {
	const unknownTop = Object.create(null) as Record<string, unknown>;
	for (const [key, value] of Object.entries(page.unknownTop)) if (key !== EXACT_OUTGOING_KEY && key !== ADOPTED_BY_KEY) unknownTop[key] = value;
	return { ...page, unknownTop };
}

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
	const release = target === row.pageId ? undefined : beginReplace(target);
	if (release === null) return { replaced: false, reason: REPLACE_WORDS.notFinished };
	try {
		return await writeTarget(row, plan, host, target, own);
	} finally {
		release?.();
	}
}

async function writeTarget(row: FoundRow, plan: Plan, host: ReplaceHost, target: string, own: boolean): Promise<ReplaceResult> {
	const note = !row.pdf && !row.presentation;
	const owner = plan.notePath ?? plan.unclaimedNote;
	let served: string | undefined;
	let verifyPictures: ((written?: PageData) => Promise<void>) | undefined;
	const sameOwner = () => {
		if (!owner || locked(host, target)) return false;
		const path = host.pathForNote?.(target);
		if (path != null) return path === owner;
		const notes = host.lookups.notesFor(target);
		if (notes.length) return !host.pathForNote && notes.length === 1 && notes[0] === owner;
		const open = host.openNote();
		return open?.path === owner && !open.presentation && (open.pageId === target || (open.pageId === null && plan.unclaimedNote === owner));
	};
	const checkTarget = () => {
		if (note && !sameOwner()) throw new Error("changed");
		host.checkNoteRestore?.(target);
	};
	try {
		checkTarget();
		if (note) {
			served = await host.store.resolvePath(target);
			checkTarget();
		}
		const source = plan.displaced;
		if (source !== undefined && served) {
			const path = served;
			const inspect = displacedPictures(host.adapter, row.path, path, target);
			verifyPictures = async written => {
				if (await host.store.resolvePath(target) !== path) throw new Error("changed");
				await inspect(source, written);
				if (written && await host.store.resolvePath(target) !== path) throw new Error("changed");
				checkTarget();
			};
			await verifyPictures();
			await verifyPictures();
		}
	} catch {
		return { replaced: false, reason: REPLACE_WORDS.notFinished };
	}
	await host.endGestures(target);
	let kept: string | null = null;
	let inked = false;
	let busy = false;
	let waiting = false;
	let unread = false;
	let mark: string | null = null;
	const checkNote = (id: string, toFile: boolean, occupied: boolean) => {
		if (id !== target || !sameOwner()) throw new Error("changed");
		host.checkNoteRestore?.(id, toFile);
		if (host.noteLoading?.(id)) throw new Error("loading");
		const pending = host.lookups.pending?.(id);
		if (pending === "wait") {
			waiting = true;
			throw new Error("pending");
		}
		if (occupied || pending != null || host.noteHasMemoryInk?.(id) || host.store.fileMark(id) !== mark) {
			inked = true;
			throw new Error("occupied");
		}
	};
	const fork = forkHostFor({
		...host,
		asksAfterCopyItself: true,
		store: {
			saveNow: note ? async (id, data) => {
				if (verifyPictures) await verifyPictures();
				checkNote(id, true, await fileHoldsAnything(host, id, served, data));
				return host.store.saveNow(id, data);
			} : (id, data) => host.store.saveNow(id, data),
			preserve: async (id) => (kept = await host.store.preserve(id, "restore")),
			resolvePath: (id) => host.store.resolvePath(id),
		},
		restoreOpen: async (id, data) => {
			if (isPdfInkId(id) && !(await keepLiveLinks(host, id, data))) {
				inked = true;
				throw new Error("the PDF's links cannot be put with the page's");
			}
			if (host.store.fileMark(id) !== mark) {
				inked = true;
				throw new Error("the page's file was saved during the copy");
			}
			checkTarget();
			await host.endGestures(id);
			if (note) {
				if (verifyPictures) await verifyPictures();
				checkNote(id, false, await fileHoldsAnything(host, id, served, data));
				return (await host.restoreOpen?.(id, data, () => checkNote(id, false, false))) ?? false;
			}
			if (host.lookups.pending?.(id) === "wait") {
				waiting = true;
				throw new Error("a wait holds the page");
			}
			if (paneBusy(host, id)) {
				busy = true;
				throw new Error("a pane on the PDF is mid-gesture");
			}
			if (host.noteLoading?.(id) === true) throw new Error("a note load is in flight");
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
		checkTarget();
		if (note) {
			mark = host.store.fileMark(target);
			try {
				await host.store.load(target, { restore: false, inspectReplace: occupied => checkNote(target, false, !!occupied) });
			} catch (err) {
				if (!inked) throw err;
				return { replaced: false, reason: REPLACE_WORDS.noteHasInk };
			}
		} else unread = ((await host.store.load(target, { restore: false, everyScratch: true })) as { transient?: boolean } | null)?.transient === true;
		mark = host.store.fileMark(target);
		if (await fileHoldsAnything(host, target, served)) return { replaced: false, reason: isPdfInkId(target) ? REPLACE_WORDS.pdfHasInk : REPLACE_WORDS.noteHasInk };
		if (unread) return { replaced: false, reason: REPLACE_WORDS.notFinished };
		if (note && own && saysPlaces(page)) await leaveOutRemoved(host, page);
		const inkReachedTarget = () => host.store.fileMark(target) !== mark || host.noteHasMemoryInk?.(target);
		if (plan.page.images.length) {
			const path = await host.store.resolvePath(target);
			const checkPictures = () => {
				checkTarget();
				if (inkReachedTarget()) throw new Error("the page holds ink");
			};
			checkPictures();
			if (verifyPictures) await verifyPictures();
			else await carryImageFiles(host.adapter, row.path, path, plan.page, target, checkPictures);
			if (note) {
				if (await fileHoldsAnything(host, target, served)) return { replaced: false, reason: REPLACE_WORDS.noteHasInk };
				if (!sameOwner()) return { replaced: false, reason: FIND_INK_WORDS.changed };
			}
		}
		checkTarget();
		if (inkReachedTarget()) return { replaced: false, reason: isPdfInkId(target) ? REPLACE_WORDS.pdfHasInk : REPLACE_WORDS.noteHasInk };
		await fork.restore(target, page).catch((e: unknown) => {
			if (!inked) throw e;
		});
		if (inked) return { replaced: false, reason: isPdfInkId(target) ? REPLACE_WORDS.pdfHasInk : REPLACE_WORDS.noteHasInk };
	} catch {
		return { replaced: false, reason: waiting ? FIND_INK_RULE_WORDS.moving : busy ? REPLACE_WORDS.pdfBusy : REPLACE_WORDS.notFinished };
	}
	const delivered = verifyPictures && host.store.fileMark(target);
	if (!(await landed(host, target, page))) return { replaced: false, reason: FIND_INK_WORDS.changed };
	if (verifyPictures) {
		try {
			await verifyPictures(page);
			checkTarget();
			if (host.store.fileMark(target) !== delivered) throw new Error("changed");
		} catch {
			return { replaced: false, reason: FIND_INK_WORDS.changed };
		}
	}
	if (own && row.kind !== "live") await markPutBack(host, row.path);
	return { replaced: true, pageId: target, kept };
}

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
		(!isPdfInkId(id) || (samePdfLinks(onDisk, wanted) &&
			same([...(onDisk.pdfPaths ?? [])].sort(), [...(wanted.pdfPaths ?? [])].sort())))
	);
}

async function markPutBack(host: ReplaceHost, path: string): Promise<void> {
	try {
		let dest = `${path}${PUT_BACK_MARK}`;
		for (let n = 2; (await host.adapter.stat(dest)) !== null; n++) dest = `${path}${PUT_BACK_MARK}-${n}`;
		await host.adapter.rename(path, dest);
	} catch {
		/* empty */
	}
}
