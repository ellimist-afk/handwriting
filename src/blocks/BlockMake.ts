import { emptyPage, type PageData } from "../model/PageData";
import { blockPageId, noteIdOfBlock } from "./BlockIdentity";
import { BLOCK_MIN_ROWS } from "./BlockEmbed";
import { markPlaced } from "./BlockPlaceSave";
import type { BlockPictureOutcome } from "./BlockSvgWriter";

export interface BlockMakeHost {
	readPageId(notePath: string): string | null;
	claimId(notePath: string, proposedId: string): Promise<{ pageId: string; futureVersion?: number }>;
	newPageId(): string;
	inkFileNames(): Promise<string[]>;
	namesBesideNote(notePath: string): Promise<string[]>;
	savePage(pageId: string, page: PageData, notePath: string): Promise<boolean>;
	pictureOutcome(pageId: string): Promise<BlockPictureOutcome>;
	noteHolding(noteId: string, notePath: string): string | null;
	sleep(ms: number): Promise<void>;
	placedIds?(notePath: string): readonly string[];
	placesRead?(notePath: string): Promise<unknown>;
	refusal?(notePath: string): Promise<BlockRefusal | null>;
	duplicateLocked?(notePath: string): boolean;
	randomValues?: (into: Uint32Array<ArrayBuffer>) => void;
}

export type BlockRefusal = "page-id-shared" | "note-gone" | "newer-format" | "frontmatter-unreadable";

export const ID_HELD_BOUND_MS = 3000;
const ID_HELD_POLL_MS = 50;

export interface BlockSize {
	width: number;
	rowPx: number;
}

export const BLOCK_STRIP_ROWS = (1 + Math.sqrt(5)) / 2;

export interface MadeBlock {
	pageId: string;
	svgPath: string;
}

export class BlockMakeFailed extends Error {}

export class NewerFormatFailed extends BlockMakeFailed {}

class IdNotFoundYet extends BlockMakeFailed {}

export class BlockPictureFailed extends Error {}

const making = new Map<string, Set<number>>();

export const BLOCK_NUMBER_LOW = 100000;
export const BLOCK_NUMBER_HIGH = 999999;
const BLOCK_NUMBER_DRAWS = 32;

function newBlockNumber(random: BlockMakeHost["randomValues"], taken: (n: number) => boolean): number {
	if (random !== undefined) {
		const span = BLOCK_NUMBER_HIGH - BLOCK_NUMBER_LOW + 1;
		const limit = 2 ** 32 - (2 ** 32 % span);
		const draw = new Uint32Array(1);
		let n = BLOCK_NUMBER_LOW;
		for (let tries = 0; tries < BLOCK_NUMBER_DRAWS; tries++) {
			random(draw);
			const value = draw[0] ?? limit;
			if (value >= limit) continue;
			n = BLOCK_NUMBER_LOW + (value % span);
			if (!taken(n)) return n;
		}
		for (let step = 1; step < span; step++) {
			const next = BLOCK_NUMBER_LOW + ((n - BLOCK_NUMBER_LOW + step) % span);
			if (!taken(next)) return next;
		}
	}
	let n = 1;
	while (taken(n)) n++;
	return n;
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function withoutExtension(path: string): string {
	const slash = path.lastIndexOf("/");
	const dot = path.lastIndexOf(".");
	return dot > slash + 1 ? path.slice(0, dot) : path;
}

export function blockNumbersUsed(noteId: string, notePath: string, inkNames: readonly string[], besideNote: readonly string[]): Set<number> {
	const used = new Set<number>();
	const ink = new RegExp(`^${escapeRegExp(noteId)}\\.block([1-9][0-9]*)[.+-]`);
	const base = withoutExtension(notePath.slice(notePath.lastIndexOf("/") + 1));
	const svg = new RegExp(`^${escapeRegExp(base)}\\.block([1-9][0-9]*)(?:-[0-9]+)?\\.svg$`, "i");
	for (const name of inkNames) {
		const m = ink.exec(name);
		if (m) used.add(Number(m[1]));
	}
	for (const name of besideNote) {
		const m = svg.exec(name);
		if (m) used.add(Number(m[1]));
	}
	return used;
}

function withPlacedNumbers(used: Set<number>, noteId: string, placedIds: readonly string[]): Set<number> {
	for (const id of placedIds) {
		const n = noteIdOfBlock(id) === noteId ? Number(id.slice(id.lastIndexOf(".block") + 6)) : Number.NaN;
		if (Number.isInteger(n)) used.add(n);
	}
	return used;
}

export function newBlockPage(pageId: string, size: BlockSize): PageData {
	const page = emptyPage(pageId);
	page.surface = "block";
	const px = BLOCK_STRIP_ROWS * size.rowPx;
	const strip = Number.isFinite(px) && px > 0 ? px : 0;
	page.blockBox = strip > 0
		? { width: strip + size.width, height: size.rowPx * BLOCK_MIN_ROWS, strip }
		: { width: size.width, height: size.rowPx * BLOCK_MIN_ROWS };
	return page;
}

async function noteIdFor(host: BlockMakeHost, notePath: string): Promise<string> {
	const held = host.readPageId(notePath);
	if (held !== null) return held;
	const claimed = await host.claimId(notePath, host.newPageId());
	if (claimed.futureVersion !== undefined) throw new BlockMakeFailed("the note declares a newer Handwriting format");
	return claimed.pageId;
}

export async function makeBlock(host: BlockMakeHost, notePath: string, size: BlockSize, initial?: (id: string) => PageData): Promise<MadeBlock> {
	const ok = (n: number): boolean => Number.isFinite(n) && n > 0;
	if (!ok(size.width) || !ok(size.rowPx)) throw new BlockMakeFailed("the note's text width or line height could not be read");
	const noteId = await noteIdFor(host, notePath);
	for (let waited = 0; host.noteHolding(noteId, notePath) !== notePath; waited += ID_HELD_POLL_MS) {
		if (waited >= ID_HELD_BOUND_MS) throw new BlockMakeFailed("the note's page id is not found as this note's");
		await host.sleep(ID_HELD_POLL_MS);
	}
	await host.placesRead?.(notePath);
	const used = withPlacedNumbers(blockNumbersUsed(noteId, notePath, await host.inkFileNames(), await host.namesBesideNote(notePath)), noteId, host.placedIds?.(notePath) ?? []);
	if (host.noteHolding(noteId, notePath) !== notePath) throw new BlockMakeFailed("the note's page id is not found as this note's");
	const held = making.get(noteId) ?? new Set<number>();
	making.set(noteId, held);
	const n = newBlockNumber(host.randomValues, (k) => used.has(k) || held.has(k));
	const pageId = blockPageId(noteId, n);
	if (pageId === null) throw new BlockMakeFailed("the note's page id cannot name a block");
	held.add(n);
	const picture = host.pictureOutcome(pageId);
	if (!(await host.savePage(pageId, initial?.(pageId) ?? newBlockPage(pageId, size), notePath))) throw new BlockMakeFailed("its page was not saved");
	const outcome = await picture;
	if (outcome.kind === "written") return { pageId, svgPath: outcome.path };
	if (outcome.kind === "skipped") throw new BlockMakeFailed(`its picture was not written: ${outcome.why}`);
	throw new BlockPictureFailed();
}

interface Draft {
	notePath: () => string | null;
	page: PageData;
	waiting?: PageData;
	claiming: boolean;
	saved?: string;
	locked?: (notePath: string) => boolean;
	host?: DraftSaveHost;
	asked?: string;
	running?: Promise<void>;
	failed?: { tries: number; timer: number | null; since: number };
	dropped?: boolean;
	ownId?: boolean;
	used?: ReadonlySet<number>;
	claim?: Promise<{ pageId: string; futureVersion?: number }>;
}

const drafts = new Map<string, Draft>();
const draftListeners = new Set<(draftId: string, pageId: string, page: PageData) => void>();
const movedFrom = new Set<string>();

export const DRAFT_SAVE_RETRIES = 3;
export const DRAFT_SAVE_RETRY_MS = 30_000;
let closing = false;

export interface DraftSaveHost {
	canSave(pageId: string, notePath: string): boolean;
	save(pageId: string, page: PageData, notePath: string): void;
	claimId(notePath: string, proposedId: string): Promise<{ pageId: string; futureVersion?: number }>;
	freeNumber(noteId: string, notePath: string): Promise<number>;
	numberHeld?(pageId: string, notePath: string): Promise<boolean>;
	sleep(ms: number): Promise<void>;
	notSaved?(notePath: string, err: unknown): void;
	quiet?(notePath: string): boolean;
	namesBesideNote?: (notePath: string) => Promise<string[]>;
	placedIds?: (notePath: string) => readonly string[];
	randomValues?: BlockMakeHost["randomValues"];
	pageThere?: (pageId: string) => Promise<boolean>;
	wroteId?(noteId: string, notePath: string): boolean;
	sendNow?(notePath: string): void;
}

export async function makeDraft(
	host: Pick<BlockMakeHost, "readPageId" | "newPageId" | "inkFileNames" | "namesBesideNote" | "placedIds" | "refusal" | "duplicateLocked" | "randomValues">,
	notePath: () => string | null,
	size: BlockSize
): Promise<{ pageId: string; page: PageData }> {
	const ok = (n: number): boolean => Number.isFinite(n) && n > 0;
	if (!ok(size.width) || !ok(size.rowPx)) throw new BlockMakeFailed("the note's text width or line height could not be read");
	const path = notePath();
	if (path === null) throw new BlockMakeFailed("the note is not there");
	const refused = (await host.refusal?.(path)) ?? null;
	if (refused !== null) throw new BlockMakeFailed(refused);
	const held = host.readPageId(path);
	const noteId = held ?? host.newPageId();
	const used = withPlacedNumbers(
		held === null ? new Set<number>() : blockNumbersUsed(noteId, path, await host.inkFileNames(), await host.namesBesideNote(path)),
		noteId,
		host.placedIds?.(path) ?? []
	);
	const taken = making.get(noteId) ?? new Set<number>();
	making.set(noteId, taken);
	const n = newBlockNumber(host.randomValues, (k) => used.has(k) || taken.has(k));
	const pageId = blockPageId(noteId, n);
	if (pageId === null) throw new BlockMakeFailed("the note's page id cannot name a block");
	taken.add(n);
	const page = markPlaced(newBlockPage(pageId, size));
	drafts.set(pageId, { notePath, page, claiming: false, ownId: held === null, used, ...(host.duplicateLocked ? { locked: (p: string) => host.duplicateLocked!(p) } : {}) });
	return { pageId, page };
}

export function isDraftBlock(pageId: string): boolean {
	const draft = drafts.get(pageId);
	return draft !== undefined && draft.saved === undefined;
}

export function isDroppedDraft(pageId: string): boolean {
	return drafts.get(pageId)?.dropped === true;
}

export function draftHeldBy(pageId: string, notePath: string | undefined): boolean {
	if (notePath === undefined || !isDraftBlock(pageId)) return false;
	const draft = drafts.get(pageId)!;
	return !draft.dropped && draft.notePath() === notePath && !(draft.locked?.(notePath) ?? false);
}

export function holdsDraft(notePath: string): boolean {
	return [...drafts.keys()].some((id) => draftHeldBy(id, notePath));
}

export function isMovedDraftId(pageId: string): boolean {
	return movedFrom.has(pageId);
}

export function onDraftSaved(run: (draftId: string, pageId: string, page: PageData) => void): () => void {
	draftListeners.add(run);
	return () => void draftListeners.delete(run);
}

export function draftSaved(draftId: string, pageId: string, page: PageData): void {
	const draft = drafts.get(draftId);
	if (draft === undefined || draft.saved !== undefined) return;
	draft.saved = pageId;
	draft.waiting = undefined;
	if (pageId !== draftId) movedFrom.add(draftId);
	endFailedSave(draft);
	for (const run of [...draftListeners]) run(draftId, pageId, page);
}

function owes(draft: Draft): boolean {
	return draft.waiting !== undefined && draft.saved === undefined && draft.dropped !== true;
}

function endFailedSave(draft: Draft): void {
	if (draft.failed && draft.failed.timer !== null) window.clearTimeout(draft.failed.timer);
	draft.failed = undefined;
}

export function holdDraftSave(host: DraftSaveHost, pageId: string, page: PageData, notePath: string): void {
	const draft = drafts.get(pageId);
	if (draft === undefined || draft.saved !== undefined || draft.dropped || noteIdOfBlock(pageId) === null) return;
	draft.waiting = page;
	draft.host = host;
	draft.asked = notePath;
	if (draft.claiming) return;
	void trySave(pageId, draft);
}

function claimFor(draft: Draft, host: DraftSaveHost, notePath: string, noteId: string): Promise<{ pageId: string; futureVersion?: number }> {
	if (draft.claim) return draft.claim;
	const claim = host.claimId(notePath, noteId);
	draft.claim = claim;
	const done = (): void => {
		if (draft.claim === claim) draft.claim = undefined;
	};
	claim.then(done, done);
	return claim;
}

function trySave(pageId: string, draft: Draft): Promise<void> {
	const host = draft.host!;
	const notePath = draft.asked!;
	const noteId = noteIdOfBlock(pageId)!;
	draft.claiming = true;
	const run = async (): Promise<void> => {
		const path = (): string => draft.notePath() ?? notePath;
		const claimed = host.canSave(pageId, path()) ? { pageId: noteId } : await claimFor(draft, host, path(), noteId);
		if (claimed.futureVersion !== undefined) throw new NewerFormatFailed("the note declares a newer Handwriting format");
		let target = pageId;
		if (claimed.pageId !== noteId || (await host.numberHeld?.(pageId, path())) === true) {
			const moved = blockPageId(claimed.pageId, await host.freeNumber(claimed.pageId, path()));
			if (moved === null) throw new BlockMakeFailed("the note's page id cannot name a block");
			target = moved;
		}
		for (let waited = 0; !host.canSave(target, path()); waited += ID_HELD_POLL_MS) {
			if (waited >= ID_HELD_BOUND_MS) throw new IdNotFoundYet("the note's page id is not found as this note's");
			await host.sleep(ID_HELD_POLL_MS);
		}
		const kept = draft.waiting;
		if (kept === undefined || draft.saved !== undefined || draft.dropped) return;
		const saved = target === pageId ? kept : { ...kept, pageId: target };
		host.save(target, saved, path());
		draftSaved(pageId, target, saved);
	};
	const running: Promise<void> = run()
		.then(
			() => endFailedSave(draft),
			(err: unknown) => {
				console.error(`[handwriting] the handwriting block was not saved: ${err instanceof Error ? err.message : String(err)}`);
				if (!owes(draft)) return;
				armRetry(pageId, draft);
				sayNotSaved(draft, err);
			}
		)
		.finally(() => {
			draft.claiming = false;
			if (draft.running === running) draft.running = undefined;
		});
	draft.running = running;
	return running;
}

function sayNotSaved(draft: Draft, err: unknown): void {
	if (draft.waiting!.strokes.length === 0) return;
	if (err instanceof IdNotFoundYet && performance.now() - draft.failed!.since < DRAFT_SAVE_RETRY_MS) return;
	draft.host!.notSaved?.(draft.notePath() ?? draft.asked!, err);
}

function armRetry(pageId: string, draft: Draft): void {
	const failed = draft.failed ?? { tries: 0, timer: null, since: performance.now() };
	draft.failed = failed;
	if (failed.timer !== null) window.clearTimeout(failed.timer);
	failed.timer = null;
	if (failed.tries >= DRAFT_SAVE_RETRIES || closing) return;
	failed.timer = window.setTimeout(() => {
		failed.timer = null;
		if (closing || draft.claiming || !owes(draft) || drafts.get(pageId) !== draft) return;
		if (!(draft.host!.quiet?.(draft.notePath() ?? draft.asked!) ?? true)) {
			armRetry(pageId, draft);
			return;
		}
		failed.tries++;
		void trySave(pageId, draft);
	}, DRAFT_SAVE_RETRY_MS);
}

export function draftSaveOwed(): boolean {
	for (const draft of drafts.values()) if (owes(draft)) return true;
	return false;
}

export async function saveDraftsAtClose(): Promise<boolean> {
	closing = true;
	for (const [pageId, draft] of [...drafts]) {
		if (draft.failed && draft.failed.timer !== null) {
			window.clearTimeout(draft.failed.timer);
			draft.failed.timer = null;
		}
		if (draft.running) await draft.running;
		if (owes(draft) && !draft.claiming && draft.host) await trySave(pageId, draft);
	}
	const owed = draftSaveOwed();
	drafts.clear();
	return owed;
}

export async function saveDraftsAtQuit(): Promise<void> {
	for (const [pageId, draft] of [...drafts]) {
		if (draft.running) await draft.running;
		if (owes(draft) && !draft.claiming && draft.host) await trySave(pageId, draft);
	}
}

export function saveDraftsAtHide(): void {
	for (const [pageId, draft] of [...drafts]) {
		if (!owes(draft) || !draft.host?.sendNow) continue;
		saveAtHide(pageId, draft).catch((err: unknown) => {
			console.error(`[handwriting] the handwriting block was not saved at hide: ${err instanceof Error ? err.message : String(err)}`);
		});
	}
}

async function saveAtHide(pageId: string, draft: Draft): Promise<void> {
	const host = draft.host!;
	const path = (): string => draft.notePath() ?? draft.asked!;
	const noteId = noteIdOfBlock(pageId)!;
	const byTry = async (): Promise<void> => {
		if (draft.running) await draft.running;
		else if (owes(draft) && !draft.claiming) await trySave(pageId, draft);
		if (draft.saved !== undefined) host.sendNow!(path());
	};
	const { namesBesideNote, placedIds, pageThere, randomValues } = host;
	if (draft.locked?.(path())) return;
	if (!namesBesideNote || !pageThere) return byTry();
	const look = { namesBesideNote, placedIds, pageThere };
	let held = noteId;
	if (!host.canSave(pageId, path())) {
		const claimed = await claimFor(draft, host, path(), noteId).catch(() => claimFor(draft, host, path(), noteId));
		if (claimed.futureVersion !== undefined) return byTry();
		held = claimed.pageId;
	}
	let target: string | null = pageId;
	if (held !== noteId || (await blockNumberSeen(look, pageId, path()))) {
		target = await freeIdSeen(look, randomValues, held, path(), held === noteId ? draft.used : undefined);
	}
	if (draft.dropped || draft.locked?.(path())) return;
	const kept = draft.waiting;
	if (kept !== undefined && draft.saved === undefined) {
		const own = target !== null && (host.canSave(target, path()) || (draft.ownId === true && (held === noteId || host.wroteId?.(held, path()) === true)));
		if (target === null || !own) return byTry();
		const saved = target === pageId ? kept : { ...kept, pageId: target };
		host.save(target, saved, path());
		draftSaved(pageId, target, saved);
	}
	if (draft.saved !== undefined) host.sendNow!(path());
}

export function dropDraft(pageId: string): void {
	const draft = drafts.get(pageId);
	if (draft === undefined || draft.saved !== undefined) return;
	draft.dropped = true;
	draft.waiting = undefined;
	endFailedSave(draft);
}

export async function freeBlockNumber(host: Pick<BlockMakeHost, "inkFileNames" | "namesBesideNote" | "placedIds" | "placesRead" | "randomValues">, noteId: string, notePath: string): Promise<number> {
	await host.placesRead?.(notePath);
	const used = withPlacedNumbers(blockNumbersUsed(noteId, notePath, await host.inkFileNames(), await host.namesBesideNote(notePath)), noteId, host.placedIds?.(notePath) ?? []);
	const taken = making.get(noteId) ?? new Set<number>();
	making.set(noteId, taken);
	const n = newBlockNumber(host.randomValues, (k) => used.has(k) || taken.has(k));
	taken.add(n);
	return n;
}

export async function blockNumberHeld(host: Pick<BlockMakeHost, "inkFileNames" | "namesBesideNote" | "placedIds" | "placesRead">, pageId: string, notePath: string): Promise<boolean> {
	const noteId = noteIdOfBlock(pageId);
	const n = Number(pageId.slice(pageId.lastIndexOf(".block") + 6));
	if (noteId === null || !Number.isInteger(n)) return false;
	await host.placesRead?.(notePath);
	return withPlacedNumbers(blockNumbersUsed(noteId, notePath, await host.inkFileNames(), await host.namesBesideNote(notePath)), noteId, host.placedIds?.(notePath) ?? []).has(n);
}

export async function blockNumberSeen(
	host: Pick<BlockMakeHost, "namesBesideNote" | "placedIds"> & { pageThere(pageId: string): Promise<boolean> },
	pageId: string,
	notePath: string
): Promise<boolean> {
	const noteId = noteIdOfBlock(pageId);
	const n = Number(pageId.slice(pageId.lastIndexOf(".block") + 6));
	if (noteId === null || !Number.isInteger(n)) return true;
	if (withPlacedNumbers(blockNumbersUsed(noteId, notePath, [], await host.namesBesideNote(notePath)), noteId, host.placedIds?.(notePath) ?? []).has(n)) return true;
	return host.pageThere(pageId);
}

async function freeIdSeen(
	look: Parameters<typeof blockNumberSeen>[0],
	random: BlockMakeHost["randomValues"],
	noteId: string,
	notePath: string,
	listed?: ReadonlySet<number>
): Promise<string | null> {
	const taken = making.get(noteId) ?? new Set<number>();
	making.set(noteId, taken);
	const held = new Set<number>(listed);
	for (;;) {
		const n = newBlockNumber(random, (k) => held.has(k) || taken.has(k));
		const id = blockPageId(noteId, n);
		if (id === null) return null;
		if (!(await blockNumberSeen(look, id, notePath)) && !taken.has(n)) {
			taken.add(n);
			return id;
		}
		held.add(n);
	}
}

export function openDrafts(): void {
	closing = false;
	drafts.clear();
	movedFrom.clear();
}

export function clearDrafts(): void {
	closing = true;
	for (const [pageId, draft] of [...drafts]) {
		if (draft.failed && draft.failed.timer !== null) {
			window.clearTimeout(draft.failed.timer);
			draft.failed.timer = null;
		}
		if (!owes(draft)) drafts.delete(pageId);
	}
	draftListeners.clear();
}
