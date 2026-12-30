import { SLIDES_SIDECAR_SUFFIX } from "../slides/SlidesSections";
import { carryImageFiles, displacedPictures } from "../images/NoteImageFiles";
import { isBoardInkId } from "../board/BoardId";
import { isBlockPageId } from "../blocks/BlockIdentity";
import { keepLivePlaces, saysPlaces } from "../blocks/BlockPlaceSave";
import { cutClashes, cutLineOf, sharedLines } from "../blocks/BlockInkCut";
import type { InkStroke } from "../ink/Stroke";
import { PageData, parsePage, serializePage } from "../model/PageData";
import { ADOPTED_BY_KEY, outgoingDiverges, recoverExactPage, samePdfLinks } from "./PageStore";
import { isLiveSidecarName } from "./InkFolder";
import type { PreserveTag } from "./PageStoreAdopt";
import { isOneDriveCopyNameOf, isSyncToolCopyName, oneDriveCopyOf, syncToolCopyOf } from "./SyncToolCopies";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { tl } from "../i18n/tl";

export interface ForkRecord {
	readonly pageId: string;
	readonly path: string;
	readonly outgoingPath: string;
	readonly incomingPath: string;
	readonly at: number;
	readonly kept?: true;
	readonly writerUnknown?: true;
}

export interface ForkSide {
	readonly path: string;
	readonly strokes: number;
	readonly mtime: number;
	readonly readable: boolean;
}

export interface ForkAccount {
	readonly pageId: string;
	readonly path: string;
	readonly at: number;
	readonly mine: ForkSide;
	readonly theirs: ForkSide;
	readonly mineOnly: number;
	readonly theirsOnly: number;
	readonly needsDecision: boolean;
	readonly undecidable?: true;
}

export type ForkDecision = "keep-mine" | "take-theirs" | "keep-both";

export interface ForkOutcome {
	readonly kind: "applied" | "refused" | "ignored";
	readonly wrote: boolean;
	readonly stillListed: boolean;
	readonly why?: string;
}

export interface PdfRestoreGuard {
	verify(written?: boolean): Promise<void>;
	check(written?: boolean): void;
}

export interface ForkHost {
	pdfRestoreGuard?(pageId: string, data: PageData, livePath: string): Promise<PdfRestoreGuard | undefined>;
	read(path: string): Promise<string | null>;
	stat(path: string): Promise<{ mtime: number } | null>;
	saveNow(pageId: string, data: PageData): Promise<void>;
	flushPage?(pageId: string): Promise<boolean>;
	restore?(pageId: string, data: PageData, guard?: PdfRestoreGuard): Promise<void>;
	picturesFor?(rec: ForkRecord): {
		changed(): boolean;
		carry(text: string, check: () => void, expiry?: AbortSignal): Promise<void>;
	} | null;
	checkNoteRestore?(pageId: string, toFile?: boolean): void;
	servedPath?(pageId: string): Promise<string>;
	duplicateLocked?(pageId: string): boolean;
	deckHolds?(pageId: string): boolean;
	pdfInkHeld?(pageId: string, page: PageData): boolean;
	pdfPaneBusy?(pageId: string): boolean;
	rename?(from: string, to: string): Promise<void>;
	list?(folder: string): Promise<string[]>;
	nameFor?(pageId: string): Promise<string | null>;
	noteFor?(pageId: string): string | null;
	readonly deviceId?: string;
}

export interface ForkHostSources {
	pdfRestoreGuard?: ForkHost["pdfRestoreGuard"];
	adapter: {
		read(path: string): Promise<string>;
		stat(path: string): Promise<{ mtime: number } | null>;
		rename?(from: string, to: string): Promise<void>;
		list?(folder: string): Promise<{ files: string[] }>;
	};
	store: {
		saveNow(pageId: string, data: PageData): Promise<void>;
		flushPage?(pageId: string): Promise<boolean>;
		preserve(pageId: string, tag?: PreserveTag): Promise<string | null>;
		resolvePath?(pageId: string): Promise<string>;
		readonly scheduled?: ReadonlyMap<string, number>;
		fileMark?(pageId: string): string;
	};
	pathForNote?(pageId: string): string | null;
	pathForPdf?(pageId: string): Promise<string | null>;
	checkNoteRestore?: ForkHost["checkNoteRestore"];
	restoreOpen?(
		pageId: string, data: PageData, askBeforeHandOver?: () => void,
		handOverPdf?: (transfer: () => boolean) => Promise<boolean>
	): Promise<boolean>;
	duplicateLocked?(pageId: string): boolean;
	deckHolds?(pageId: string): boolean;
	pdfInkHeld?(pageId: string, page: PageData): boolean;
	pdfPaneBusy?(pageId: string): boolean;
	deviceId?: string;
	readonly asksAfterCopyItself?: true;
}

const pictureChecks = new WeakMap<PageData, () => Promise<void>>();
type PictureChoice = NonNullable<ReturnType<NonNullable<ForkHost["picturesFor"]>>>;
const pictureReads = new WeakMap<PictureChoice, {
	mark: () => string | undefined;
	verify: ReturnType<typeof displacedPictures>;
}>();

let blockSession: { busy(pageId: string): boolean; count(pageId: string): number; take(pageId: string, page: PageData): void } | null = null;

const blockCounts = new WeakMap<PageData, number>();

export function serveForkBlockSession(session: NonNullable<typeof blockSession>): void {
	blockSession = session;
}

export function forkHostFor(src: ForkHostSources): ForkHost {
	const list = src.adapter.list?.bind(src.adapter);
	const rename = src.adapter.rename?.bind(src.adapter);
	const pathForNote = src.pathForNote?.bind(src);
	const pathForPdf = src.pathForPdf?.bind(src);
	const resolvePath = src.store.resolvePath?.bind(src.store);
	const flushPage = src.store.flushPage?.bind(src.store);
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
		picturesFor: (rec) => {
			const mark = src.store.fileMark?.(rec.pageId);
			if (mark === undefined) return null;
			const verify = displacedPictures(src.adapter, rec.incomingPath, livePathBeside(rec), rec.pageId);
			const choice: PictureChoice = {
				changed: () => src.store.fileMark?.(rec.pageId) !== mark,
				carry: (text, check, expiry) => rec.kept && !isPdfInkId(rec.pageId) && !rec.pageId.endsWith(SLIDES_SIDECAR_SUFFIX)
					&& parsePage(text, rec.pageId).data.pageId === rec.pageId
					? verify(text).then(check) : carryImageFiles(src.adapter, rec.incomingPath, livePathBeside(rec), text, rec.pageId, check, rec.kept ? "keep-served" : undefined, expiry,
					resolvePath && !isPdfInkId(rec.pageId) && !rec.pageId.endsWith(SLIDES_SIDECAR_SUFFIX) ? () => resolvePath(rec.pageId) : undefined),
			};
			pictureReads.set(choice, { mark: () => src.store.fileMark?.(rec.pageId), verify });
			return choice;
		},
		read: (p) => src.adapter.read(p),
		stat: async (p) => {
			const s = await src.adapter.stat(p);
			return s ? { mtime: s.mtime } : null;
		},
		saveNow: (pageId, data) => src.store.saveNow(pageId, data),
		...(flushPage ? { flushPage: (pageId: string) => flushPage(pageId) } : {}),
		...(src.pdfRestoreGuard ? { pdfRestoreGuard: src.pdfRestoreGuard } : {}),
		...(src.checkNoteRestore ? { checkNoteRestore: src.checkNoteRestore.bind(src) } : {}),
		restore: async (pageId, data, guard) => {
			src.checkNoteRestore?.(pageId);
			const counts = src.asksAfterCopyItself ? null : (src.store.scheduled ?? null);
			if (!src.asksAfterCopyItself && (!counts || !resolvePath || !src.store.fileMark)) throw new Error("the store cannot say whether ink reached the page after its copy");
			const asked = counts ? (counts.get(pageId) ?? 0) : null;
			guard?.check();
			const kept = await src.store.preserve(pageId, "restore");
			if (guard) {
				if (!kept) throw new Error("PDF_RESTORE_BACKUP_MISSING");
				await guard.verify();
			}
			const mark = counts ? (src.store.fileMark?.(pageId) ?? null) : null;
			const readAgain = () => mark !== null && src.store.fileMark?.(pageId) !== mark;
			const askBeforeHandOver = () => {
				if (readAgain()) throw new Error("the page's file was read again after its copy");
				guard?.check();
			};
			if (pdfInkHeldBack(src, pageId, data)) throw new Error("the PDF's ink is held back from its file");
			if (isPdfInkId(pageId) && resolvePath) {
				setClaim(data, await liveClaim(src.adapter, await resolvePath(pageId)));
				if (guard) await guard.verify();
			}
			if (counts && resolvePath && !isPdfInkId(pageId) && !isBlockPageId(pageId) && !saysPlaces(data)) await takeLivePlaces(src.adapter, await resolvePath(pageId), data);
			if (counts && resolvePath && (await fileChangedSinceCopy(src.adapter, await resolvePath(pageId), kept))) throw new Error("the page's file changed after its copy");
			const verify = pictureChecks.get(data);
			if (verify) await verify();
			if (counts && (counts.get(pageId) ?? 0) !== asked) throw new Error("a save of the page was asked after its copy");
			if (readAgain()) throw new Error("the page's file was read again after its copy");
			if (guard) {
				await guard.verify();
				const handOverPdf = async (transfer: () => boolean) => {
					await guard.verify();
					if (presentationHolds(src, pageId) || src.pdfPaneBusy?.(pageId) || pdfInkHeldBack(src, pageId, data))
						throw new Error("PDF_RESTORE_INTERRUPTED");
					if (!transfer()) return false;
					await src.store.saveNow(pageId, data);
					return true;
				};
				if (await src.restoreOpen?.(pageId, data, askBeforeHandOver, handOverPdf)) return;
				await guard.verify();
				askBeforeHandOver();
			} else if (await src.restoreOpen?.(pageId, data, askBeforeHandOver)) return;
			if (verify) await verify();
			if (presentationHolds(src, pageId)) throw new Error("an open presentation holds the page");
			if (readAgain()) throw new Error("the page's file was read again after its copy");
			guard?.check();
			src.checkNoteRestore?.(pageId, true);
			if (isBlockPageId(pageId) && blockSession) {
				const read = blockCounts.get(data);
				if (blockSession.busy(pageId) || (read !== undefined && blockSession.count(pageId) !== read)) throw new Error("BLOCK_RESTORE_BUSY");
				blockSession.take(pageId, data);
			}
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

const ARTIFACT = /^(.+)\.conflict-external-(.+)-(outgoing|incoming)\.json$/;

const KEPT_COPY = /^(.+)\.conflict-(\d+(?:-\d+)?)\.json$/;

const MOVE_COPY = /^(.+)\.conflict-migration-(\d+(?:-\d+)?)\.json$/;

const FLUSH_COPY = /^(.+)\.flush-conflict-(\d+(?:-\d+)?)\.json$/;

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
		if (isBoardInkId(pageId)) continue;
		const key = `${pageId}::${token}`;
		const entry = pairs.get(key) ?? { pageId: pageId! };
		if (leg === "outgoing") entry.outgoing = `${folder}/${base}`;
		else entry.incoming = `${folder}/${base}`;
		pairs.set(key, entry);
	}
	const out: ForkRecord[] = [];
	const noteFor = host.noteFor?.bind(host);
	const oneDrive = noteFor && { names: new Set(names.map((n) => n.slice(n.lastIndexOf("/") + 1))), read: (n: string) => host.read(`${folder}/${n}`).catch(() => null), noteOwns: (id: string) => noteFor(id) !== null };
	for (const name of names) {
		const base = name.slice(name.lastIndexOf("/") + 1);
		const flush = FLUSH_COPY.exec(base);
		const m = KEPT_COPY.exec(base) ?? MOVE_COPY.exec(base) ?? flush;
		const pageId = m ? m[1]! : livePageOfSyncToolCopy(base) ?? (oneDrive ? await oneDriveCopyOf(base, oneDrive) : null);
		if (!pageId || isBoardInkId(pageId)) continue;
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
		const writer = await writerOf(host, e.outgoing);
		const swap = host.deviceId && writer !== null && writer !== host.deviceId && !isBlockPageId(e.pageId);
		if (swap) [e.outgoing, e.incoming] = [e.incoming, e.outgoing];
		out.push({
			...(writer === null || !host.deviceId ? { writerUnknown: true as const } : {}),
			pageId: e.pageId,
			path: e.pageId,
			outgoingPath: e.outgoing,
			incomingPath: e.incoming,
			at: st?.mtime ?? 0,
		});
	}
	return out;
}

function livePageOfSyncToolCopy(name: string): string | null {
	const id = syncToolCopyOf(name);
	return id !== null && isLiveSidecarName(`${id}.json`) ? id : null;
}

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

export async function refreshForks(host: ForkHost, folder: string): Promise<void> {
	for (const found of await scanForForks(host, folder)) {
		const key = pairKey(found);
		if (!forks.has(key)) {
			retired.delete(key);
			forks.set(key, found);
		}
	}
}

const forks = new Map<string, ForkRecord>();

function pairKey(rec: ForkRecord): string {
	const base = (p: string) => p.replace(/-(outgoing|incoming)\.json$/, "");
	const [a, b] = [base(rec.outgoingPath), base(rec.incomingPath)].sort();
	return `${rec.pageId}|${a}|${b}`;
}

const retired = new Set<string>();

const deciding = new Map<string, "fork" | "replace">();

export function beginReplace(pageId: string): (() => void) | null {
	if (deciding.has(pageId)) return null;
	deciding.set(pageId, "replace");
	return () => { deciding.delete(pageId); };
}

export function recordFork(rec: ForkRecord): void {
	const key = pairKey(rec);
	retired.delete(key);
	forks.set(key, rec);
}

export function listForks(): ForkRecord[] {
	return [...forks.values()].sort((a, b) => b.at - a.at);
}

export function forgetPair(rec: ForkRecord): void {
	const key = pairKey(rec);
	forks.delete(key);
	retired.add(key);
}

export function forgetFork(pageId: string): void {
	for (const [key, rec] of forks) {
		if (rec.pageId !== pageId) continue;
		forks.delete(key);
		retired.add(key);
	}
}

export function resetForks(): void {
	forks.clear();
	retired.clear();
}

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

const displayedPdf = Symbol();
type DisplayedAccount = ForkAccount & {
	[displayedPdf]?: { record: ForkRecord; pageId: string; outgoing: string; incoming: string; live?: string };
};

async function sideOf(host: ForkHost, pageId: string, path: string): Promise<{ side: ForkSide; text: string | null; page: PageData | null }> {
	const st = await host.stat(path).catch(() => null);
	let text: string | null = null;
	try {
		text = await host.read(path);
	} catch {
		text = null;
	}
	const parsed = text === null ? null : parsePage(text, pageId);
	const page = parsed && !parsed.damaged ? parsed.data : null;
	return {
		side: { path, strokes: page?.strokes.length ?? 0, mtime: st?.mtime ?? 0, readable: page !== null },
		text, page,
	};
}

export async function describeFork(host: ForkHost, rec: ForkRecord): Promise<ForkAccount> {
	const path = rec.path === rec.pageId ? ((await host.nameFor?.(rec.pageId).catch(() => null)) ?? rec.path) : rec.path;
	const pair = !rec.kept && isPdfInkId(rec.pageId) && !!host.pdfRestoreGuard;
	const [outgoing, incoming, mineRead, theirsRead] = await Promise.all([
		sideOf(host, rec.pageId, rec.outgoingPath),
		sideOf(host, rec.pageId, rec.incomingPath),
		pair ? null : pageAt(host, rec.pageId, rec.outgoingPath),
		pair ? null : pageAt(host, rec.pageId, rec.incomingPath),
	]);
	const mine = outgoing.side, theirs = incoming.side;
	const minePage = pair ? outgoing.page : mineRead;
	const theirsPage = pair ? incoming.page : theirsRead;
	const undecidable = await keptCopyUnreadable(host, rec);
	const both = !undecidable && minePage !== null && theirsPage !== null;
	const mineIds = new Set(minePage?.strokes.map((s) => s.id));
	const theirsIds = new Set(theirsPage?.strokes.map((s) => s.id));
	const mineOnly = both ? [...mineIds].filter((id) => !theirsIds.has(id)).length : 0;
	const theirsOnly = both ? [...theirsIds].filter((id) => !mineIds.has(id)).length : 0;
	const account: DisplayedAccount = {
		pageId: rec.pageId,
		path,
		at: rec.at,
		mine,
		theirs: undecidable ? { ...theirs, strokes: 0, readable: false } : theirs,
		mineOnly,
		theirsOnly,
		...(undecidable ? { undecidable: true as const } : {}),
		needsDecision:
			undecidable ||
			(both && (rec.kept ? outgoingDiverges(theirsPage, minePage) : outgoingDiverges(minePage, theirsPage))),
	};
	if (pair && account.needsDecision && outgoing.text !== null && incoming.text !== null) {
		const owned = (text: string, page: PageData | null) => {
			if (page?.surface !== "pdf" || page.pageId !== rec.pageId) return false;
			const raw: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
			return !!raw && typeof raw === "object" && "pageId" in raw && raw.pageId === rec.pageId;
		};
		if (owned(outgoing.text, outgoing.page) && owned(incoming.text, incoming.page)) {
			account[displayedPdf] = { record: rec, pageId: rec.pageId, outgoing: outgoing.text, incoming: incoming.text };
		}
	}
	return account;
}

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

export async function applyForkDecision(
	host: ForkHost,
	rec: ForkRecord,
	decision: ForkDecision,
	account?: ForkAccount
): Promise<ForkOutcome> {
	if (decision === "keep-both") {
		return { kind: "applied", wrote: false, stillListed: true };
	}
	if (retired.has(pairKey(rec))) return { kind: "ignored", wrote: false, stillListed: false };
	if (deciding.get(rec.pageId) === "replace") {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	if (deciding.has(rec.pageId)) {
		return { kind: "ignored", wrote: false, stillListed: forks.has(pairKey(rec)) };
	}
	deciding.set(rec.pageId, "fork");
	try {
		return await applyChangingDecision(host, rec, decision, account);
	} finally {
		deciding.delete(rec.pageId);
	}
}

function pdfPaneBusyOn(host: ForkHost, pageId: string): boolean {
	if (!isPdfInkId(pageId) || !host.pdfPaneBusy) return false;
	try {
		return host.pdfPaneBusy(pageId);
	} catch {
		return true;
	}
}

type SelectedPdfCopy = { readonly path: string; readonly text: string; readonly outgoing: boolean };

function guardSelectedCopy(host: ForkHost, rec: ForkRecord, copies: readonly SelectedPdfCopy[],
	delivery?: PdfRestoreGuard, unchanged?: string): PdfRestoreGuard {
	const check = (written?: boolean) => {
		delivery?.check(written);
		if (!rec.kept && forks.get(pairKey(rec)) !== rec) throw new Error("PDF_RESTORE_PAIR_CHANGED");
		for (const copy of copies) {
			if ((copy.outgoing ? rec.outgoingPath : rec.incomingPath) !== copy.path) throw new Error("PDF_RESTORE_PATH_CHANGED");
		}
	};
	return {
		check,
		async verify(written) {
			if (delivery) await delivery.verify(written);
			check(written);
			if (unchanged !== undefined) {
				if (await host.read(livePathBeside(rec)) !== unchanged) throw new Error("PDF_RESTORE_LIVE_CHANGED");
				check(written);
			}
			for (let i = copies.length - 1; i >= 0; i--) {
				const copy = copies[i]!;
				const current = await host.read(copy.path);
				check(written);
				if (current !== copy.text) throw new Error("PDF_RESTORE_COPY_CHANGED");
			}
		},
	};
}

async function applyChangingDecision(
	host: ForkHost,
	rec: ForkRecord,
	decision: "keep-mine" | "take-theirs",
	account?: DisplayedAccount
): Promise<ForkOutcome> {
	const pdfPair = !rec.kept && isPdfInkId(rec.pageId) && !!host.pdfRestoreGuard;
	if (pdfPair && forks.get(pairKey(rec)) !== rec) {
		return { kind: "ignored", wrote: false, stillListed: forks.has(pairKey(rec)) };
	}
	if (!rec.kept || decision !== "keep-mine") {
		try {
			host.checkNoteRestore?.(rec.pageId);
		} catch {
			return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
		}
	}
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
		return { kind: "refused", wrote: false, stillListed: true, why: "unreadable" };
	}
	const parsed = parsePage(text, rec.pageId);
	if (parsed.damaged) {
		return { kind: "refused", wrote: false, stillListed: true, why: "damaged" };
	}
	let restored: PageData = { ...recoverExactPage(parsed.data), pageId: rec.pageId };
	if (decision === "keep-mine" && isBlockPageId(rec.pageId) && !rec.kept) {
		const count = blockSession?.count(rec.pageId);
		const kept = await blockPageWithKeptStrokes(host, rec, restored);
		if (typeof kept === "string") return { kind: "refused", wrote: false, stillListed: true, why: kept };
		restored = kept;
		if (count !== undefined) blockCounts.set(restored, count);
	}
	let claimUnread = false;
	if (isPdfInkId(rec.pageId)) {
		try {
			setClaim(restored, await liveClaim(host, livePathBeside(rec)));
		} catch {
			claimUnread = true;
		}
	}
	const takePdf = pdfPair && decision === "take-theirs";
	const live: { text?: string | null } = {};
	const comparison = takePdf ? {
		...host,
		async read(path: string) {
			live.text = await host.read(path);
			return live.text;
		},
	} : host;
	const pictureKey = rec.kept && decision === "take-theirs" && restored.images.length && parsed.data.pageId === rec.pageId &&
		!isPdfInkId(rec.pageId) && !rec.pageId.endsWith(SLIDES_SIDECAR_SUFFIX) ? pairKey(rec) : undefined;
	const registered = pictureKey === undefined ? undefined : forks.get(pictureKey);
	const pictureChanged = () => pictureKey !== undefined &&
		((registered !== undefined && registered !== rec) || forks.get(pictureKey) !== registered || retired.has(pictureKey));
	const write = rec.kept
		? decision === "take-theirs" && !(await livePageHolds(host, rec, restored))
		: decision === "keep-mine" || !(await livePageHolds(comparison, rec, restored));
	const displayed = account?.[displayedPdf];
	if (takePdf && (claimUnread || live.text == null ||
		(displayed?.live !== undefined && (write || displayed.live !== live.text)))) {
		return { kind: "refused", wrote: false, stillListed: forks.has(pairKey(rec)), why: "not saved" };
	}
	const unchanged = takePdf && !write ? live.text ?? undefined : undefined;
	if (write && claimUnread) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	let beginReadback: (() => () => Promise<void>) | undefined;
	let confirmPictures: (() => Promise<void>) | undefined;
	if (pictureKey !== undefined) {
		const evidence = host.picturesFor?.(rec);
		if (!evidence) return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
		const owner = host.noteFor?.(rec.pageId);
		const check = (changed = evidence.changed()) => {
			if (pictureChanged()) throw new Error("changed");
			if (changed || host.noteFor?.(rec.pageId) !== owner || duplicateLockStands(host, rec) || presentationHolds(host, rec.pageId)) throw new Error("changed");
			host.checkNoteRestore?.(rec.pageId);
		};
		const verify = async () => {
			check();
			if (!(await servesBeside(host, rec))) throw new Error("changed");
			await evidence.carry(text, check);
			check();
		};
		try {
			await verify();
			await verify();
			if (write) {
				const read = pictureReads.get(evidence);
				if (!read || !host.servedPath) throw new Error("changed");
				pictureChecks.set(restored, verify);
				beginReadback = () => {
					const delivered = read.mark();
					if (delivered === undefined) throw new Error("changed");
					return async () => {
						await read.verify(text, restored);
						if (!(await servesBeside(host, rec))) throw new Error("changed");
						check(read.mark() !== delivered);
					};
				};
			}
		} catch {
			return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
		}
	}
	const pictures = write && rec.kept && restored.images.length && parsed.data.pageId !== rec.pageId
		? host.picturesFor?.(rec) : null;
	if (pictures) {
		if (!(await servesBeside(host, rec))) return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
		const deadline = new AbortController();
		let closed = false;
		let timer: number | undefined;
		const check = () => {
			if (closed || pictures.changed() || duplicateLockStands(host, rec) || presentationHolds(host, rec.pageId)
				|| pdfInkHeldBack(host, rec.pageId, restored) || pdfPaneBusyOn(host, rec.pageId)) throw new Error("busy");
			host.checkNoteRestore?.(rec.pageId);
		};
		try {
			check();
			await Promise.race([
				pictures.carry(text, check, deadline.signal),
				new Promise<void>(resolve => {
					timer = window.setTimeout(() => {
						closed = true;
						deadline.abort();
						resolve();
					}, 5000);
				}),
			]);
		} catch {
			/* empty */
		} finally {
			closed = true;
			window.clearTimeout(timer);
		}
	}
	if (write && !(await servesBeside(host, rec))) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	if (pictures?.changed()) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	if (write && duplicateLockStands(host, rec)) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	if (write && presentationHolds(host, rec.pageId)) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	if (write && pdfInkHeldBack(host, rec.pageId, restored)) {
		return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	}
	if (write && pdfPaneBusyOn(host, rec.pageId)) {
		return { kind: "refused", wrote: false, stillListed: true, why: "busy" };
	}
	if (write || pdfPair) {
		let guard: PdfRestoreGuard | undefined;
		const copies: SelectedPdfCopy[] = [];
		try {
			if (write && isPdfInkId(rec.pageId) && host.pdfRestoreGuard) {
				guard = await host.pdfRestoreGuard(rec.pageId, restored, livePathBeside(rec));
			}
			if (guard || pdfPair) {
				if (write && !host.restore) throw new Error("PDF_RESTORE_HOST_MISSING");
				const outgoing = decision === "keep-mine";
				copies.push({ path: leg, text, outgoing });
				if (!rec.kept) {
					const path = outgoing ? rec.incomingPath : rec.outgoingPath;
					const other = await host.read(path);
					if (other === null) throw new Error("PDF_RESTORE_PAIR_MISSING");
					copies.push({ path, text: other, outgoing: !outgoing });
					const shown = account?.[displayedPdf];
					if (!account || !shown || shown.record !== rec || shown.pageId !== rec.pageId ||
						account.mine.path !== rec.outgoingPath || account.theirs.path !== rec.incomingPath ||
						copies.some(copy => copy.text !== (copy.outgoing ? shown.outgoing : shown.incoming))) {
						throw new Error("PDF_RESTORE_COPY_CHANGED");
					}
				}
				guard = guardSelectedCopy(host, rec, copies, guard, unchanged);
				await guard.verify();
				if (unchanged !== undefined && displayed) displayed.live = unchanged;
				if (write) await host.restore!(rec.pageId, restored, guard);
			} else if (host.restore) await host.restore(rec.pageId, restored);
			else await host.saveNow(rec.pageId, restored);
			confirmPictures = beginReadback?.();
		} catch (err) {
			console.error("[handwriting] could not restore a revision", rec.pageId, err);
			return { kind: "refused", wrote: false, stillListed: true, why: pdfPaneBusyOn(host, rec.pageId) ? "busy" : "not saved" };
		}
		if (write && !(await livePageHolds(host, rec, restored))) {
			if (pdfPair && forks.get(pairKey(rec)) === rec) recordFork({ ...rec });
			return { kind: "refused", wrote: false, stillListed: !pdfPair || forks.has(pairKey(rec)), why: "not saved" };
		}
		if (guard) {
			const retirement = { copies, guard, renamed: false, sourceUnknown: false, noWrite: unchanged !== undefined };
			try {
				await guard.verify(true);
				guard.check(true);
				await markResolved(host, rec, retirement);
				return { kind: "applied", wrote: write, stillListed: false };
			} catch {
				if (!pdfPair) return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
				if (!write) {
					const key = pairKey(rec);
					if (retirement.renamed) {
						const current = await host.read(livePathBeside(rec)).catch(() => null);
						if (forks.get(key) === rec) forgetPair(rec);
						if (current === unchanged) {
							return { kind: "applied", wrote: false, stillListed: forks.has(key), why: "PDF_RESTORE_RETIREMENT_INCOMPLETE" };
						}
					} else if (retirement.sourceUnknown && forks.get(key) === rec) {
						forgetPair(rec);
					}
					return { kind: "refused", wrote: false, stillListed: forks.has(key), why: "not saved" };
				}
				const key = pairKey(rec);
				if (forks.get(key) === rec) {
					const missing = retirement.renamed || await Promise.all(
						[rec.outgoingPath, rec.incomingPath].map(path => host.stat(path).catch(() => undefined))
					).then(stats => stats.some(st => st === null));
					if (forks.get(key) === rec) {
						if (missing) forgetPair(rec);
						else recordFork({ ...rec });
					}
				}
				return { kind: "applied", wrote: true, stillListed: forks.has(key), why: "PDF_RESTORE_RETIREMENT_INCOMPLETE" };
			}
		}
	} else if (decision === "take-theirs") {
		try {
			host.checkNoteRestore?.(rec.pageId);
		} catch {
			return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
		}
		if (isBlockPageId(rec.pageId) && !rec.kept) return { kind: "applied", wrote: false, stillListed: true };
	}
	if (confirmPictures) {
		try {
			await confirmPictures();
		} catch {
			return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
		}
	}
	if (pictureChanged()) return { kind: "refused", wrote: false, stillListed: true, why: "not saved" };
	forgetPair(rec);
	await markResolved(host, rec);
	return { kind: "applied", wrote: write, stillListed: false };
}

async function markResolved(
	host: ForkHost, rec: ForkRecord, selected?: { copies: SelectedPdfCopy[]; guard: PdfRestoreGuard; renamed: boolean; sourceUnknown: boolean; noWrite: boolean }
): Promise<void> {
	if (!host.rename) {
		if (selected) throw new Error("PDF_RESTORE_RENAME_UNAVAILABLE");
		return;
	}
	const legs = selected ? selected.copies.map(copy => copy.path) :
		rec.kept ? [rec.incomingPath] : [rec.outgoingPath, rec.incomingPath];
	const resolved = (path: string) => path.replace(".conflict-external-", ".conflict-resolved-");
	if (selected && !rec.kept) {
		for (const leg of legs) {
			if (resolved(leg) === leg || await host.stat(resolved(leg)) !== null) throw new Error("PDF_RESTORE_NAME_OCCUPIED");
			selected.guard.check(true);
		}
	}
	for (const leg of legs) {
		const to = rec.kept
			? await resolvedKeptCopyName(host, rec, leg)
			: resolved(leg);
		if (selected) {
			const { guard } = selected;
			guard.check(true);
			if (leg !== selected.copies[0]?.path || to === leg || await host.stat(to) !== null) throw new Error("PDF_RESTORE_NAME_OCCUPIED");
			guard.check(true);
			await guard.verify(true);
			guard.check(true);
		} else if (to === leg) continue;
		try {
			await host.rename(leg, to);
		} catch (err) {
			if (selected?.noWrite && !selected.renamed && await host.read(to) === selected.copies[0]?.text) {
				selected.sourceUnknown = true;
				if (await host.stat(leg) === null) selected.renamed = true;
				else {
					const source = await host.read(leg);
					if (source === null) throw err;
					selected.renamed = source !== selected.copies[0]?.text;
				}
				selected.sourceUnknown = false;
			}
			if (selected) throw err;
			console.error("[handwriting] could not mark a decided fork", leg, err);
		}
		if (selected) {
			if (!rec.kept) selected.renamed = true;
			const { guard } = selected;
			const moved = await host.read(to);
			guard.check(true);
			const again = await host.stat(leg);
			guard.check(true);
			if (moved !== selected.copies[0]?.text || again !== null) throw new Error("PDF_RESTORE_RENAME_MISMATCH");
			selected.copies.shift();
		}
	}
	if (selected) {
		if (selected.noWrite) await selected.guard.verify(true);
		if (!rec.kept) selected.guard.check(true);
		forgetPair(rec);
	}
}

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

function livePathBeside(rec: ForkRecord): string {
	const slash = rec.outgoingPath.lastIndexOf("/");
	const folder = slash < 0 ? "" : rec.outgoingPath.slice(0, slash + 1);
	return `${folder}${rec.pageId}.json`;
}

async function servesBeside(host: ForkHost, rec: ForkRecord): Promise<boolean> {
	if (!host.servedPath) return true;
	try {
		return (await host.servedPath(rec.pageId)) === livePathBeside(rec);
	} catch {
		return false;
	}
}

function duplicateLockStands(host: ForkHost, rec: ForkRecord): boolean {
	if (!host.duplicateLocked) return false;
	try {
		return host.duplicateLocked(rec.pageId);
	} catch {
		return true;
	}
}

function presentationHolds(host: { deckHolds?(pageId: string): boolean }, pageId: string): boolean {
	if (!host.deckHolds) return false;
	try {
		return host.deckHolds(pageId);
	} catch {
		return true;
	}
}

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

async function fileChangedSinceCopy(adapter: ForkHostSources["adapter"], live: string, kept: string | null): Promise<boolean> {
	const now = (await adapter.stat(live)) === null ? null : await adapter.read(live);
	const then = kept === null ? null : await adapter.read(kept);
	return now !== then;
}

async function liveClaim(
	io: { read(path: string): Promise<string | null>; stat(path: string): Promise<unknown> },
	path: string
): Promise<{ paths: string[] | undefined } | null> {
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

async function takeLivePlaces(
	io: { read(path: string): Promise<string | null>; stat(path: string): Promise<unknown> },
	path: string,
	page: PageData
): Promise<void> {
	const text = (await io.stat(path)) === null ? null : await io.read(path);
	if (text !== null) keepLivePlaces(parsePage(text, page.pageId).data, page);
}

function setClaim(page: PageData, claim: { paths: string[] | undefined } | null): void {
	if (claim === null) return;
	if (claim.paths === undefined) delete page.pdfPaths;
	else page.pdfPaths = claim.paths;
}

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
		(!isPdfInkId(rec.pageId) || (samePdfLinks(onDisk, wanted) &&
			same([...(onDisk.pdfPaths ?? [])].sort(), [...(wanted.pdfPaths ?? [])].sort())))
	);
}

async function blockPageWithKeptStrokes(
	host: ForkHost, rec: ForkRecord, outgoing: PageData
): Promise<PageData | "unreadable" | "damaged" | "not saved"> {
	if (host.flushPage) {
		let flushed = false;
		try {
			flushed = await host.flushPage(rec.pageId);
		} catch {
			flushed = false;
		}
		if (!flushed) return "not saved";
	}
	const path = livePathBeside(rec);
	let text: string | null;
	try {
		text = (await host.stat(path)) === null ? null : await host.read(path);
	} catch {
		return "unreadable";
	}
	if (text === null) return outgoing;
	const live = parsePage(text, rec.pageId);
	if (live.damaged) return "damaged";
	let incoming: PageData;
	try {
		const raw = await host.read(rec.incomingPath);
		if (raw === null) return "unreadable";
		const parsed = parsePage(raw, rec.pageId);
		if (parsed.damaged) return "damaged";
		incoming = parsed.data;
	} catch {
		return "unreadable";
	}
	const before = new Set(incoming.strokes.map((s) => s.id));
	const now = new Set(live.data.strokes.map((s) => s.id));
	const kept = outgoing.strokes.filter((s) => !before.has(s.id) && !now.has(s.id));
	const { gone, held } = cutLines(rec.pageId, incoming.strokes, outgoing, kept, live.data.strokes);
	const carried = kept.filter((s) => !held.has(s.id));
	if (!carried.length) return { ...live.data, pageId: rec.pageId, strokes: [...live.data.strokes] };
	const stays = live.data.strokes.filter((s) => !gone.has(s.id));
	let fields = live.data.unknownByObject;
	for (const s of carried) {
		const own = outgoing.unknownByObject?.[s.id];
		if (!own || typeof own !== "object") continue;
		if (fields === live.data.unknownByObject) {
			fields = Object.assign(Object.create(null) as PageData["unknownByObject"], live.data.unknownByObject);
		}
		fields[s.id] = { ...own, ...live.data.unknownByObject[s.id] };
	}
	const box = boxHoldingKept(live.data.blockBox, outgoing.blockBox);
	return {
		...live.data, pageId: rec.pageId, strokes: [...stays, ...carried], unknownByObject: fields,
		...(box ? { blockBox: box } : {}),
	};
}

function cutLines(
	pageId: string, incoming: readonly InkStroke[], outgoing: PageData, kept: readonly InkStroke[], live: readonly InkStroke[],
): { gone: Set<string>; held: Set<string> } {
	const out = new Set(outgoing.strokes.map((s) => s.id));
	const saved = parsePage(serializePage({ ...outgoing, strokes: [...kept] }), pageId).data.strokes;
	const pairs = sharedLines(saved, incoming.filter((s) => !out.has(s.id)));
	const ours = new Map(live.map((s) => [s.id, s]));
	const before = new Set(incoming.map((s) => s.id));
	const left = incoming.filter((s) => !ours.has(s.id));
	const recut = new Set(sharedLines(live.filter((s) => !before.has(s.id)), left).map(([, line]) => line.id));
	const stays = new Set<string>();
	const held = new Set<string>();
	for (const [s, line] of pairs) {
		if (cutClashes(new Map([[line.id, line]]), [s], ours, recut.has(line.id) || !cutLineOf(s, [line]))) stays.add(line.id);
	}
	for (let size = -1; size !== held.size;) {
		size = held.size;
		for (const [s, line] of pairs) if (stays.has(line.id)) held.add(s.id);
		for (const [s, line] of pairs) if (held.has(s.id)) stays.add(line.id);
	}
	return { gone: new Set(pairs.map(([, line]) => line.id).filter((id) => !stays.has(id))), held };
}

function boxHoldingKept(live: PageData["blockBox"], out: PageData["blockBox"]): PageData["blockBox"] {
	if (!live || !out || live.locked) return live;
	const usable = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
	const width = usable(out.width) ? Math.max(live.width, out.width) : live.width;
	const height = usable(out.height) ? Math.max(live.height, out.height) : live.height;
	if (width === live.width && height === live.height) return live;
	const made = usable(live.madeWidth) ? live.madeWidth : live.width;
	return { ...live, width, height, ...(width > made ? { madeWidth: made } : {}) };
}

export const FORK_COPY_PLACEHOLDER = {
	commandName: tl("fix ink de-sync"),
	empty: tl("no ink de-sync to fix"),
	headline: tl("This note was edited on two devices and both versions were kept."),
	mine: tl("This device"),
	theirs: tl("The other device"),
	unreadable: tl("cannot be read"),
	keepMine: tl("Keep this device's ink"),
	takeTheirs: tl("Take the other"),
	keepBoth: tl("Do nothing"),
	refused: tl("Could not keep this device's ink"),
} as const;

export const FORK_COPY_DEFAULTS = {
	takeTheirsRefused: tl("Could not take the other device's ink"),
	versionA: "Version A",
	versionB: "Version B",
	keepVersionA: tl("Keep Version A"),
	keepVersionB: tl("Keep Version B"),
	keepVersionARefused: tl("Could not keep Version A"),
	keepVersionBRefused: tl("Could not keep Version B"),
} as const;

function cannotPlace(rec: ForkRecord): boolean {
	return rec.writerUnknown === true || rec.kept === true;
}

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

export function refusalFor(rec: ForkRecord, decision: ForkDecision): string {
	const d = FORK_COPY_DEFAULTS;
	if (cannotPlace(rec)) return decision === "take-theirs" ? d.keepVersionBRefused : d.keepVersionARefused;
	return decision === "take-theirs" ? d.takeTheirsRefused : FORK_COPY_PLACEHOLDER.refused;
}
