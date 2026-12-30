import { pieceParents } from "./InkPieceParents";
import { isRide, packed, pinsOf, shownImages, tie } from "../images/NoteImageFollow";
import { adoptImages, imageChangedHere, reconcileImageChanges, imagesDirty, imagesHanded, imagesOf, imagesPending, prepareImages, savedImages, forgetImageChanges, ownImages, carryOwnImages } from "../images/NoteImageStore";
import { frontmatterBlockText, hasEmptyFrontmatterBlock, hasFrontmatterBlock, IdKeyNotWritableError, UnreadableFrontmatterError } from "./InlineClaim";
import { emptyPage, parsePage, newId, newPageId, PageData } from "../model/PageData";
import { type ExternalAdoptionPrep, type PageStore } from "../persistence/PageStore";
import { forkFromAdoption, recordFork } from "../persistence/ForkResolution";
import { runDetached } from "../util/Detached";
import { traceInkDropped } from "../diag/NoteTraceRows";
import { notifyInkChanged, notifyInkReread } from "./InkEvents";
import { alreadyMoved, forgetMove, stillOccupied } from "./NoteRename";
import { installMethods } from "./InstallMethods";
import { takeColumnRef } from "../ink/ColumnRef";
import { isOpaqueAttachment, liveAttachments, NOTE_LINK, type AttachmentRecord } from "./InkAttachments";
import { scaleStroke } from "../objects/Selection";
import { changesHanded, changesHandedTo, cutSource, forgetHanded, handedGroups, lastVerifiedText, observeSave, retireSave, takeLandedChanges, unsavedChanges } from "./InlineInkStoreCommit";
import { SLIDES_SIDECAR_SUFFIX } from "../slides/SlidesSections";
import { ADOPTION_QUIET_MS, ADOPTION_RUN_GAP_MS, ADOPTION_STILL_FAILING, type ExternalAdoptionHeldReason, type ExternalAdoptionResult, INK_FILE_MISSING, inkFingerprint, type NoteRecord, InlineInkStore } from "./InlineInkStore";
import { linesAsFiled, linesGone, linesHanded, linesRead } from "./MovedLines";
import { tl } from "../i18n/tl";
import { BLOCK_PLACES_KEY, rawBlockPlaces } from "../blocks/BlockPlaceSave";

type ReplacementPaste = Parameters<NonNullable<InlineInkStore["host"]>["claimId"]>[2];

declare module "./InlineInkStore" {
	interface InlineInkStore {
		reloadExternal(path: string): Promise<boolean>;
		adoptExternal(path: string, canAdopt?: () => boolean): Promise<ExternalAdoptionResult>;
		keepSpare(paths: readonly string[], strokes: PageData["strokes"], fontRefPx: number | null, home: string): void;
		adoptionPending(path: string): number;
		adoptionFound(path: string): void;
		noteAdoptionFailure(rec: NoteRecord, fileMissing?: boolean): void;
		cacheStats(): { notes: number; strokes: number; points: number };
		restoreRevision(pageId: string, page: PageData): Promise<string | null>;
		refuseRestoreWithImagesPending(pageId: string): void;
		noteRestoreBlock(pageId: string | null, repairs: Iterable<{ path: string }>, toFile?: boolean, unrelated?: (file: { path: string }) => boolean): "claiming" | "damaged" | "reading" | "shared" | "writable" | null;
		save(path: string, paste?: ReplacementPaste): void;
		persist(path: string, rec: NoteRecord, paste?: ReplacementPaste): void;
		trackPersist(work: Promise<void>, label: string): void;
		claim(path: string, rec: NoteRecord, paste?: ReplacementPaste): Promise<void>;
		claimNoteId(path: string): Promise<string | null>;
		retryRefusedClaim(path: string, readNote?: () => Promise<string>, idKeyCached?: boolean, noFrontmatter?: boolean): void;
		claimAgainAtClose(): void;
		claimOwed(): boolean;
		snapshot(rec: NoteRecord): PageData | null;
		schedule(rec: NoteRecord): void;
		scheduleFirst(rec: NoteRecord, verified?: boolean): void;
		settle(maxWaitMs?: number): Promise<boolean>;
		noteOnce(rec: NoteRecord, message: string): void;
		noticeTransient(rec: NoteRecord): void;
		handleRename(oldPath: string, newPath: string): void;
		dropRenamesTouching(path: string): void;
		consumeRename(from: string, to: string): boolean;
		handleDelete(path: string): void;
		markDuplicateLocked(path: string, otherPath: string): void;
		clearDuplicateLock(path: string, filesMoved?: boolean): void;
		isDuplicateLocked(path: string): boolean;
		duplicateLockedOn(pageId: string): boolean;
		handleDeclaimed(path: string): void;
		heldOwnClaim(path: string): string | null;
		rewriteOwnClaim(path: string, lookAgain: () => void): void;
		carryOwnInk(path: string, rec: NoteRecord): void;
		reassignPage(copyPath: string, newId: string, ownerPath: string, sharedId?: string, ownerIdle?: () => boolean): "rescheduled-owner" | "owner-retained" | "old-queue-orphaned";
		scheduleLoaded(path: string, rec: NoteRecord): void;
	}
}

const ADOPTION_UNAVAILABLE: ExternalAdoptionResult = { outcome: "unavailable", changed: false };

interface AdoptionMark { serial: number; base: PageData; edits: number }
const adoptionMarks = new WeakMap<NoteRecord, AdoptionMark>();
let adoptionSerial = 0;

function adoptionPending(this: InlineInkStore, path: string): number {
	const rec = this.byPath.get(path), mark = rec && adoptionMarks.get(rec);
	if (!rec || !mark) return 0;
	if (rec.basePage === mark.base && (rec.attachOnlyEdits ?? 0) === mark.edits) return mark.serial;
	adoptionMarks.delete(rec);
	return 0;
}

function adoptionFound(this: InlineInkStore, path: string): void {
	const rec = this.byPath.get(path);
	if (rec) adoptionMarks.delete(rec);
}

const TRANSIENT_NOTICE =
	tl("Handwriting: this note's ink file could not be read yet. New ink on it is not saved until it loads.");

export const RESOLVED_NOTICE = tl("Handwriting: duplicate resolved. Ink on this note saves again.");

function adoptionHeld(reason: ExternalAdoptionHeldReason): ExternalAdoptionResult {
	return { outcome: "held", changed: false, reason };
}

function admissionAllowed(canAdopt: (() => boolean) | undefined): boolean {
	try {
		return canAdopt?.() === true;
	} catch {
		return false;
	}
}

function freezePage(page: PageData): PageData {
	return typeof structuredClone === "function"
		? structuredClone(page)
		: (JSON.parse(JSON.stringify(page)) as PageData);
}

function hasChoice(rec: NoteRecord): boolean {
	return (rec.choices?.canvas ?? null) !== null || (rec.choices?.paper ?? null) !== null;
}

function hasPlaces(rec: NoteRecord): boolean {
	return (rec.blockPlaces?.length ?? 0) > 0;
}

type Group = NonNullable<NoteRecord["attachments"]>[number];

const liftAfterRead = new WeakMap<NoteRecord, object>();

const clearReading = new WeakMap<NoteRecord, Promise<void>>();

const clearAfterRead = new WeakMap<NoteRecord, object>();

const movedAwayRuns = new WeakSet<Promise<void>>();

const groupEditsSaved = new WeakMap<NoteRecord, number>();

const groupsActed = new WeakMap<NoteRecord, Set<string>>();

export function actedOnGroups(rec: NoteRecord, before: readonly Group[], after: readonly Group[]): void {
	const was = new Map(before.map((g) => [g.id, g]));
	const now = new Set<string>();
	let set = groupsActed.get(rec);
	const add = (id: string): void => {
		if (!set) groupsActed.set(rec, (set = new Set()));
		set.add(id);
	};
	for (const g of after) {
		now.add(g.id);
		if (was.get(g.id) !== g) add(g.id);
	}
	for (const id of was.keys()) if (!now.has(id)) add(id);
}

function groupsSaved(rec: NoteRecord): void {
	groupEditsSaved.set(rec, rec.attachOnlyEdits ?? 0);
	groupsActed.delete(rec);
}

export function groupsUnsaved(rec: NoteRecord): boolean {
	return (rec.attachOnlyEdits ?? 0) > (groupEditsSaved.get(rec) ?? 0) || (groupsActed.get(rec)?.size ?? 0) > 0;
}

export function groupChangedHere(rec: NoteRecord): (id: string) => boolean {
	const acted = groupsActed.get(rec);
	const handed = handedGroups(rec);
	return (id) => (acted?.has(id) ?? false) || handed.has(id);
}

function groupsOverFile(rec: NoteRecord, session: readonly Group[], file: readonly Group[], loaded?: PageData): Group[] {
	const before = loaded?.attachments ?? [];
	const acted = groupChangedHere(rec);
	const managed = new Set<string>();
	function membership(list: readonly Group[]) {
		const owners = new Map<string, Group>();
		for (const g of list) {
			const t = tie(g);
			if (t && isRide(t)) for (const id of t.strokeIds) {
				managed.add(id);
				owners.set(id, g);
			}
			else if (!isOpaqueAttachment(g)) for (const id of g.strokeIds) owners.set(id, g);
		}
		return owners;
	}
	const old = membership(before), here = membership(session), disk = membership(file);
	const picture = (g?: Group) => {
		const t = g && tie(g);
		return t && isRide(t) ? t.target.image : undefined;
	};
	const unknown = new Set(file.filter(g => isOpaqueAttachment(g) && !tie(g)).map(g => g.id));
	const filePins = pinsOf(file), heldPins = pinsOf(session), oldPins = pinsOf(before);
	const localImages = new Map(imagesOf(rec).map(i => [i.id, i]));
	const start = new Map(loaded?.images.map(i => [i.id, i]));
	const original = (loaded?.images ?? []).map(i => imageChangedHere(rec, i.id) ? localImages.get(i.id) ?? i : i);
	const pinChanged = (id: string) => !sameValue(oldPins.get(id), filePins.get(id));
	if (loaded) reconcileImageChanges(rec, loaded.images, pinChanged);
	const images = imagesOf(rec), present = new Set(images.map(i => i.id));
	const pins: Group[] = [];
	for (const i of images) {
		const prior = oldPins.get(i.id), ours = heldPins.get(i.id), theirs = filePins.get(i.id);
		const touched = (ours && acted(ours.id)) || (prior && acted(prior.id));
		const local = imageChangedHere(rec, i.id) || (touched && sameValue(start.get(i.id), i) && !pinChanged(i.id));
		const pin = local ? ours : theirs;
		if (pin && !unknown.has(pin.id)) pins.push(packed(pin));
	}

	const positions = (list: readonly PageData["images"][number][], groups: readonly Group[]) =>
		new Map(shownImages(list, groups).map(i => [i.id, i]));
	const final = positions(images, pins), fromFile = positions(rec.basePage?.images ?? [], file);
	const fromHere = positions(original, session);
	const members = new Map<Group, string[]>(), local = new Set(session);
	const parents = managed.size && loaded ? pieceParents(loaded.strokes, rec.basePage?.strokes ?? []) : new Map<string, string>();
	const held = new Set(loaded?.strokes.map(s => s.id));
	const fileIds = new Set(rec.basePage?.strokes.map(s => s.id));
	for (const s of rec.strokes) {
		const id = s.id, source = parents.get(id) ?? id;
		if (!managed.has(source) && !managed.has(id)) continue;
		managed.add(id);
		const prior = old.get(source), ours = here.get(source), theirs = disk.get(id);
		const changed = ((ours && acted(ours.id)) || (prior && acted(prior.id))) && !sameValue(ours, prior);
		const uncontested = !held.has(source) ? !theirs :
			picture(prior) === picture(theirs) && (picture(prior) !== undefined || prior?.id === theirs?.id);
		const useLocal = changed && (uncontested || !fileIds.has(id)) && !(ours && unknown.has(ours.id));
		const owner = useLocal ? ours : theirs;
		if (!owner) continue;
		const ids = members.get(owner);
		if (ids) ids.push(id);
		else members.set(owner, [id]);
	}

	const other = (list: readonly Group[]) => list.flatMap((g): Group[] => {
		if (tie(g)) return [];
		if (isOpaqueAttachment(g)) return [g];
		const strokeIds = g.strokeIds.filter(id => !managed.has(id));
		if (strokeIds.length === g.strokeIds.length) return [g];
		return strokeIds.length ? [{ ...g, strokeIds }] : [];
	});
	const rest = otherGroups(rec, other(session), other(file), id => acted(id) && !unknown.has(id));
	const out = new Map(rest.map(g => [g.id, g]));
	for (const pin of pins) out.set(pin.id, pin);
	for (const [g, strokeIds] of members) {
		if (!isOpaqueAttachment(g)) {
			const existing = out.get(g.id);
			if (existing && !isOpaqueAttachment(existing)) strokeIds.push(...existing.strokeIds);
			out.set(g.id, { ...g, strokeIds });
			continue;
		}
		const t = tie(g);
		if (!t || !isRide(t)) continue;
		const image = t.target.image;
		let ride = { ...t, strokeIds };
		if (image && !present.has(image)) {
			if (!t.shown?.dx && !t.shown?.dy && !rec.strokes.some(s => s.lineAnchor && strokeIds.includes(s.id))) continue;
			ride = { ...ride, target: { ...t.target, image: "" } };
		} else if (image) {
			const to = final.get(image);
			const from = local.has(g) ? imageChangedHere(rec, image) ? to : fromHere.get(image) : fromFile.get(image);
			if (from && to && (from.x !== to.x || from.y !== to.y)) {
				ride.shown = { ...t.shown, dx: (t.shown?.dx ?? 0) + (to.x - from.x), dy: (t.shown?.dy ?? 0) + (to.y - from.y) };
			}
		}
		if (out.has(ride.id)) ride.id = newId("att");
		out.set(ride.id, packed(ride));
	}
	const merged: Group[] = [];
	for (const g of file) {
		const next = out.get(g.id);
		if (next) { merged.push(next); out.delete(g.id); }
	}
	merged.push(...out.values());
	if (sameValue(merged, file)) groupsSaved(rec);
	return merged;
}

function otherGroups(rec: NoteRecord, session: readonly Group[], file: readonly Group[], changedHere: (id: string) => boolean): Group[] {
	const live = new Set(rec.strokes.map(s => s.id));
	const mine = new Map(session.map(g => [g.id, g]));
	const held = new Set((rec.basePage?.strokes ?? []).map((s) => s.id));
	const kept = (g: Group): string[] => (isOpaqueAttachment(g) ? [] : g.strokeIds.filter((id) => rec.localStrokeIds.has(id) && live.has(id) && !held.has(id)));
	const out: Group[] = [];
	const split: AttachmentRecord[] = [];
	const seen = new Set<string>();
	for (const g of file) {
		if (seen.has(g.id)) continue;
		seen.add(g.id);
		const m = mine.get(g.id);
		if (changedHere(g.id)) {
			if (m) out.push(m);
			continue;
		}
		const ours = m ? kept(m) : [];
		if (!m || ours.length === 0 || isOpaqueAttachment(m) || isOpaqueAttachment(g)) out.push(g);
		else if (samePlacing(m, g)) {
			const theirs = new Set(g.strokeIds);
			const members = [...m.strokeIds.filter((id) => ours.includes(id) || theirs.has(id)), ...g.strokeIds.filter((id) => !m.strokeIds.includes(id))];
			out.push({ ...g, strokeIds: members.filter((id) => live.has(id)) });
		} else {
			out.push(g);
			split.push({ ...m, strokeIds: ours });
		}
	}
	for (const g of session) {
		if (seen.has(g.id)) continue;
		seen.add(g.id);
		if (changedHere(g.id)) out.push(g);
		else if (!isOpaqueAttachment(g)) {
			const ours = kept(g);
			if (ours.length > 0) out.push(ours.length === g.strokeIds.length ? g : { ...g, strokeIds: ours });
		}
	}
	if (split.length > 0) {
		const taken = new Set([...out, ...session, ...file].map((g) => g.id));
		for (const g of split) {
			let id = newId("att");
			while (taken.has(id)) id = newId("att");
			taken.add(id);
			out.push({ ...g, id });
		}
	}
	return claimedStaysHere(out, changedHere);
}

function claimedStaysHere(list: Group[], changedHere: (id: string) => boolean): Group[] {
	const claimed = new Set<string>();
	for (const g of list) if (!isOpaqueAttachment(g) && changedHere(g.id)) for (const id of g.strokeIds) claimed.add(id);
	if (claimed.size === 0) return list;
	const out: Group[] = [];
	for (const g of list) {
		if (isOpaqueAttachment(g) || changedHere(g.id) || !g.strokeIds.some((id) => claimed.has(id))) {
			out.push(g);
			continue;
		}
		const left = g.strokeIds.filter((id) => !claimed.has(id));
		if (left.length > 0) out.push({ ...g, strokeIds: left });
	}
	return out;
}

function samePlacing(a: AttachmentRecord, b: AttachmentRecord): boolean {
	const bare = (r: AttachmentRecord): Partial<AttachmentRecord> => {
		const rest: Partial<AttachmentRecord> = { ...r, target: { ...r.target, from: 0, to: 0 } };
		delete rest.strokeIds;
		delete rest.shown;
		delete rest[NOTE_LINK];
		return rest;
	};
	return sameValue(bare(a), bare(b));
}

function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const ka = Object.keys(a), kb = Object.keys(b);
	if (ka.length !== kb.length) return false;
	for (const k of ka) if (!sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
	return true;
}

const mergeOwed = new WeakSet<NoteRecord>();

const heldPage = new WeakMap<NoteRecord, PageData>();

const missingOnce = new WeakSet<NoteRecord>();

export function holdFirstAbsence(rec: NoteRecord): void {
	if (missingOnce.has(rec)) return;
	missingOnce.add(rec);
	rec.damagedLocked = true;
}

export function owesClear(rec: NoteRecord): boolean {
	return mergeOwed.has(rec);
}

export function hasOwedRead(store: InlineInkStore): boolean {
	for (const rec of store.byPath.values()) if (mergeOwed.has(rec)) return true;
	return false;
}

function rememberHeldPage(store: InlineInkStore, rec: NoteRecord): void {
	if (!store.host || !rec.pageId) return;
	takeLandedChanges(rec, store.host.sidecarLanded?.bind(store.host));
	const text = lastVerifiedText(rec, store.host);
	if (text !== undefined) heldPage.set(rec, parsePage(text, rec.pageId).data);
	else if (heldPage.get(rec)?.pageId !== rec.pageId) {
		const read = rec.basePage;
		heldPage.set(rec, read?.pageId === rec.pageId ? freezePage(read) : emptyPage(rec.pageId));
	}
}

export function beforeAdoption(store: InlineInkStore, rec: NoteRecord): PageData | undefined {
	if (heldPage.has(rec)) rememberHeldPage(store, rec);
	retireSave(rec);
	const origin = heldPage.get(rec);
	return origin?.pageId === rec.pageId ? origin : undefined;
}

function mergeHeldPage(rec: NoteRecord, loaded: PageData): void {
	const held = heldPage.get(rec);
	if (!rec.duplicateLocked) heldPage.delete(rec);
	if (rec.attachments === undefined && !imagesDirty(rec)) return;
	const before = held?.pageId === loaded.pageId ? held : loaded;
	rec.attachments = groupsOverFile(rec, rec.attachments ?? before.attachments ?? [], rec.basePage?.attachments ?? [], before);
}

export function healOwedMerge(rec: NoteRecord, loaded: PageData | null): boolean | null {
	if (!mergeOwed.has(rec)) return null;
	mergeOwed.delete(rec);
	missingOnce.delete(rec);
	if (!rec.lastAdoptFound) {
		heldPage.delete(rec);
		retireSave(rec);
		return null;
	}
	if (loaded) mergeHeldPage(rec, loaded);
	return rec.localStrokeIds.size > 0 || imagesDirty(rec) || groupsUnsaved(rec) || handedGroups(rec).size > 0;
}

export function firstReadMerge(rec: NoteRecord): void {
	const held = heldPage.get(rec);
	if (held && held.pageId === rec.pageId) return mergeHeldPage(rec, held);
	if (rec.attachments !== undefined) rec.attachments = groupsOverFile(rec, rec.attachments, rec.basePage?.attachments ?? []);
}

export function pathNow(store: InlineInkStore, path: string, rec: NoteRecord): string | null {
	if (store.byPath.get(path) === rec) return path;
	for (const [p, r] of store.byPath) if (r === rec) return p;
	return null;
}

export interface ShownBeforeRead {
	strokes: string;
	groups: readonly Group[];
	shown: string;
	ref: number | null;
}

export function shownBeforeRead(store: InlineInkStore, path: string, rec: NoteRecord): ShownBeforeRead {
	const groups = store.attachments(path);
	const ref = store.fontRefPx(path);
	return { strokes: inkFingerprint(rec.strokes), groups, shown: JSON.stringify([groups, ref, imagesOf(rec)]), ref };
}

export interface ReadTold {
	strokesChanged: boolean;
	ink: boolean;
	reread: boolean;
}

export function tellWhatTheReadChanged(store: InlineInkStore, now: string, rec: NoteRecord, before: ShownBeforeRead, changed = false): ReadTold {
	const strokesChanged = inkFingerprint(rec.strokes) !== before.strokes;
	const ink = changed || strokesChanged || store.attachments(now) !== before.groups;
	const reread = strokesChanged || JSON.stringify([store.attachments(now), store.fontRefPx(now), imagesOf(rec)]) !== before.shown;
	if (ink) notifyInkChanged(now);
	if (reread) notifyInkReread(now);
	return { strokesChanged, ink, reread };
}

async function saveOwnOverFile(store: InlineInkStore, path: string, rec: NoteRecord, id: string, lift: object, filesMoved: boolean): Promise<void> {
	const before = shownBeforeRead(store, path, rec);
	const loaded = rec.basePage;
	rec.load = "loading";
	const current = () => rec.pageId === id && pathNow(store, path, rec) !== null;
	await store.trackLoad(rec, async () => {
		try {
			const changed = await store.adoptSidecar(rec, id, current);
			if (current() && liftAfterRead.get(rec) === lift && !rec.lastAdoptFound && !filesMoved && store.host?.sidecarSeen?.(id) !== false) holdFirstAbsence(rec);
			return changed;
		} catch (err) {
			if (!current()) return false;
			console.error("[handwriting] ink file read after a duplicate lock rejected", err);
			store.holdUnreadQuietly(rec);
			return false;
		} finally {
			rec.load = "yes";
		}
	});
	clearReading.delete(rec);
	if (!current()) return;
	if (liftAfterRead.get(rec) === lift) {
		liftAfterRead.delete(rec);
		unlock(rec);
	}
	const now = pathNow(store, path, rec);
	if (now === null) return;
	if (rec.basePage === loaded && rec.damagedLocked) mergeOwed.add(rec);
	else {
		mergeOwed.delete(rec);
		missingOnce.delete(rec);
	}
	if (loaded !== null && rec.basePage !== loaded) mergeHeldPage(rec, loaded);
	tellWhatTheReadChanged(store, now, rec, before);
	if (rec.duplicateLocked || rec.pageId !== id || rec.damagedLocked || rec.legacyLocked || rec.futureLocked) {
		tellUnreadOwed(store, rec);
		return;
	}
	store.host?.notify(RESOLVED_NOTICE);
	const own = rec.localStrokeIds.size > 0 || imagesDirty(rec) || groupsUnsaved(rec) || handedGroups(rec).size > 0;
	const shownOnly = filesMoved && !rec.lastAdoptFound && (rec.strokes.length > 0 || imagesOf(rec).length > 0);
	if (own || shownOnly) store.persist(now, rec);
}

function tellUnreadOwed(store: InlineInkStore, rec: NoteRecord): void {
	const unsaved = (unsavedChanges(rec)?.size ?? 0) > 0 || imagesDirty(rec) || groupsUnsaved(rec);
	if (!rec.duplicateLocked && rec.damagedLocked && rec.damageSilent) {
		takeLandedChanges(rec, store.host?.sidecarLanded?.bind(store.host));
		if (unsaved || handedGroups(rec).size > 0) store.noticeTransient(rec);
	}
}

async function clearWhenRead(store: InlineInkStore, path: string, rec: NoteRecord, reading: Promise<void>, wait: object, filesMoved: boolean): Promise<void> {
	await reading.catch(() => undefined);
	if (clearReading.get(rec) === reading) clearReading.delete(rec);
	if (rec.loadInFlight) await rec.loadInFlight;
	if (clearAfterRead.get(rec) !== wait) return;
	clearAfterRead.delete(rec);
	const now = pathNow(store, path, rec);
	if (now === null || !rec.duplicateLocked) return;
	if (rec.damagedLocked || rec.legacyLocked || rec.futureLocked) {
		unlock(rec);
		tellUnreadOwed(store, rec);
		return;
	}
	store.clearDuplicateLock(now, filesMoved);
}


	async function reloadExternal(this: InlineInkStore, path: string): Promise<boolean> {
		const rec = this.byPath.get(path);
		if (!rec || rec.load !== "yes") return false;
		if (rec.loadInFlight || rec.claimInFlight) return false;
		if (rec.damagedLocked || rec.legacyLocked || rec.futureLocked || rec.duplicateLocked) {
			return false;
		}
		const previousImages = JSON.stringify(imagesOf(rec));
		const before = inkFingerprint(rec.strokes);
		rec.localStrokeIds.clear();
		changesHanded(rec);
		forgetHanded(rec);
		rec.reloading = true;
		const keptBase = rec.basePage;
		rec.basePage = null;
		await this.loadRecord(path, rec, { basePage: keptBase });
		if (rec.basePage !== keptBase) {
			rec.attachments = undefined;
			groupsSaved(rec);
		}
		return inkFingerprint(this.strokes(path)) !== before || JSON.stringify(imagesOf(rec)) !== previousImages;
	}

	async function adoptExternal(this: InlineInkStore, path: string, canAdopt?: () => boolean): Promise<ExternalAdoptionResult> {
		const rec = this.byPath.get(path);
		const host = this.host;
		if (!rec) return ADOPTION_UNAVAILABLE;
		if (!host) return adoptionHeld("missing-capability");
		const prepare = host.prepareExternalAdoption?.bind(host);
		const accept = host.acceptExternalAdoption?.bind(host);
		if (!prepare || !accept) return adoptionHeld("missing-capability");
		if (rec.load !== "yes" || rec.loadInFlight || rec.claimInFlight) {
			return adoptionHeld("unsettled");
		}
		if (rec.damagedLocked && !rec.legacyLocked && !rec.futureLocked && !rec.duplicateLocked) {
			if (!admissionAllowed(canAdopt)) return adoptionHeld("admission-changed");
			const changed = await this.retryDamaged(rec);
			if (rec.damagedLocked) return adoptionHeld("existing-lock");
			return { outcome: "adopted", changed };
		}
		if (rec.damagedLocked || rec.legacyLocked || rec.futureLocked || rec.duplicateLocked) {
			return adoptionHeld("existing-lock");
		}
		if (!admissionAllowed(canAdopt)) return adoptionHeld("admission-changed");
		const id = rec.pageId;
		const outgoing = this.snapshot(rec);
		if (!id || !outgoing) return adoptionHeld("no-snapshot");
		const generation = rec.mutationGeneration;
		const basePage = rec.basePage;
		const frozen = freezePage(outgoing);
		const capturedJson = JSON.stringify(frozen);
		const previousImages = JSON.stringify(imagesOf(rec));
		const before = inkFingerprint(rec.strokes);
		let prep: ExternalAdoptionPrep;
		try {
			prep = await prepare(id, linesAsFiled(rec, frozen));
		} catch (err) {
			console.error("[handwriting] could not preserve both versions of this note's ink", path, err);
			this.noteAdoptionFailure(rec);
			return adoptionHeld("io-failure");
		}
		if (prep.kind === "unavailable") {
			if (prep.reason === "no-live-sidecar") this.noteAdoptionFailure(rec, true);
			else if (prep.reason === "incoming-unusable") this.noteAdoptionFailure(rec);
			return adoptionHeld("preservation-unavailable");
		}
		if (prep.kind === "stale") {
			rec.adoptionFailingSince = null;
			return adoptionHeld("stale");
		}
		if (
			this.byPath.get(path) !== rec ||
			rec.pageId !== id ||
			rec.basePage !== basePage ||
			rec.mutationGeneration !== generation ||
			rec.load !== "yes" ||
			rec.loadInFlight ||
			rec.claimInFlight ||
			rec.damagedLocked ||
			rec.legacyLocked ||
			rec.futureLocked ||
			rec.duplicateLocked
		) {
			rec.adoptionFailingSince = null;
			return adoptionHeld("unsettled");
		}
		const current = this.snapshot(rec);
		if (!current || JSON.stringify(current) !== capturedJson) {
			rec.adoptionFailingSince = null;
			return adoptionHeld("unsettled");
		}
		if (!admissionAllowed(canAdopt)) {
			rec.adoptionFailingSince = null;
			return adoptionHeld("admission-changed");
		}
		accept(prep.prepared);
		const choicesBefore = this.choicesKey(path);
		adoptImages(rec, prep.prepared.data.images);
		rec.basePage = prep.prepared.data;
		takeColumnRef(rec, prep.prepared.data);
		linesRead(this, path, rec, id, prep.prepared.data, null);
		rec.strokes = prep.prepared.data.strokes.slice();
		rec.localStrokeIds.clear();
		changesHanded(rec);
		forgetHanded(rec);
		rec.choices = undefined;
		const placesBefore = rec.blockPlaces;
		rec.blockPlaces = undefined;
		if (placesBefore !== undefined || rawBlockPlaces(rec.basePage).length) this.emitBlockPlaces(path);
		rec.attachments = undefined;
		groupsSaved(rec);
		if (prep.prepared.data.attachments?.length) {
			adoptionMarks.set(rec, { serial: ++adoptionSerial, base: prep.prepared.data, edits: rec.attachOnlyEdits ?? 0 });
		} else adoptionMarks.delete(rec);
		if (this.choicesKey(path) !== choicesBefore) this.emitChoices(path);
		const incomingRef = prep.prepared.data.fontRefPx;
		if (incomingRef !== undefined && incomingRef > 0) rec.fontRefPx = incomingRef;
		rec.adoptionNoticed = false;
		rec.adoptionFailingSince = null;
		const adopted: ExternalAdoptionResult = {
			outcome: "adopted",
			changed: inkFingerprint(rec.strokes) !== before || JSON.stringify(imagesOf(rec)) !== previousImages,
			outgoingPath: prep.prepared.outgoingPath,
			incomingPath: prep.prepared.incomingPath,
		};
		const fork = forkFromAdoption(id, path, adopted, Date.now());
		if (fork) recordFork(fork);
		return adopted;
	}

	function keepSpare(this: InlineInkStore, paths: readonly string[], strokes: PageData["strokes"], fontRefPx: number | null, home: string): void {
		if (strokes.length === 0) return;
		const keepHome = (): void => {
			console.error("[handwriting] no spare copy could be written for ink no note could take; it is saved into", home, "instead of beside", paths);
			this.commitGesture(home, strokes);
			notifyInkReread(home);
		};
		const host = this.host;
		const prepare = host?.prepareExternalAdoption?.bind(host);
		if (!host || !prepare) {
			keepHome();
			return;
		}
		const kept = strokes.map((s) => structuredClone(s));
		const keep = async (): Promise<void> => {
			for (const path of paths) {
				const id = this.byPath.get(path)?.pageId ?? host.readPageId(path);
				if (!id) continue;
				const page = emptyPage(id);
				page.surface = "inline";
				page.strokes = kept;
				if (fontRefPx !== null) page.fontRefPx = fontRefPx;
				for (let attempt = 0; attempt < 2; attempt++) {
					let prep: ExternalAdoptionPrep;
					try {
						prep = await prepare(id, page);
					} catch (err) {
						console.error("[handwriting] could not keep a spare copy of ink beside", path, err);
						break;
					}
					if (prep.kind === "stale") continue;
					if (prep.kind !== "prepared" || !prep.prepared.outgoingPath || !prep.prepared.incomingPath) break;
					recordFork({ pageId: id, path, outgoingPath: prep.prepared.outgoingPath, incomingPath: prep.prepared.incomingPath, at: Date.now() });
					return;
				}
			}
			keepHome();
		};
		this.trackPersist(keep(), `keep a spare copy of ink beside ${paths.join(" or ")}`);
	}

	function noteAdoptionFailure(this: InlineInkStore, rec: NoteRecord, fileMissing = false): void {
		if (rec.adoptionNoticed) return;
		const now = Date.now();
		if (
			rec.adoptionFailingSince !== null &&
			rec.adoptionLastFailureAt !== null &&
			now - rec.adoptionLastFailureAt > ADOPTION_RUN_GAP_MS
		) {
			rec.adoptionFailingSince = null;
		}
		rec.adoptionLastFailureAt = now;
		if (rec.adoptionFailingSince === null) {
			rec.adoptionFailingSince = now;
			return;
		}
		if (now - rec.adoptionFailingSince < ADOPTION_QUIET_MS) return;
		rec.adoptionNoticed = true;
		this.host?.notify(fileMissing ? INK_FILE_MISSING : ADOPTION_STILL_FAILING);
	}

	function cacheStats(this: InlineInkStore): { notes: number; strokes: number; points: number } {
		let strokes = 0;
		let points = 0;
		for (const rec of this.byPath.values()) {
			strokes += rec.strokes.length;
			for (const s of rec.strokes) points += s.points.length;
		}
		return { notes: this.byPath.size, strokes, points };
	}

	async function restoreRevision(this: InlineInkStore, pageId: string, page: PageData): Promise<string | null> {
		this.refuseRestoreWithImagesPending(pageId);
		for (const [path, rec] of this.byPath) {
			if (rec.pageId !== pageId || rec.load !== "yes") continue;
			if (rec.damagedLocked || rec.legacyLocked || rec.futureLocked || rec.duplicateLocked) return null;
			forgetImageChanges(rec);
			rec.basePage = page;
			takeColumnRef(rec, page);
			rec.strokes = page.strokes.slice();
			this.renewHistoryIdentity(path);
			rec.localStrokeIds.clear();
			heldApart.delete(rec);
			changesHanded(rec);
			forgetHanded(rec);
			rec.attachments = undefined;
			groupsSaved(rec);
			rec.mutationGeneration++;
			const snap = this.snapshot(rec);
			const host = this.host;
			if (snap && host) {
				if (host.scheduleSidecarNow) await host.scheduleSidecarNow(pageId, snap);
				else host.scheduleSidecar(pageId, snap);
			}
			notifyInkChanged(path);
			return path;
		}
		return null;
	}

	function refuseRestoreWithImagesPending(this: InlineInkStore, pageId: string): void {
		for (const rec of this.byPath.values()) {
			if (rec.pageId === pageId && imagesPending(rec)) throw new Error("a note on the page holds a picture not saved yet");
		}
	}

	function noteRestoreBlock(this: InlineInkStore, pageId: string | null, repairs: Iterable<{ path: string }> = [], toFile = false, unrelated?: (file: { path: string }) => boolean) {
		for (const file of repairs) if (!unrelated?.(file)) return "shared";
		for (const rec of claimingWrites.get(this) ?? []) {
			if (!rec.pageId || rec.pageId === pageId) return "claiming";
		}
		let held = false;
		for (const rec of this.byPath.values()) {
			const claiming = rec.claimInFlight !== null || rec.claimFollowUpArmed;
			if (claiming && (rec.pageId === pageId || !rec.pageId)) return "claiming";
			if (pageId === null || rec.pageId !== pageId) continue;
			if (held) return "shared";
			held = true;
			if (rec.damagedLocked) return "damaged";
			if (rec.load !== "yes" || rec.loadInFlight !== null) return "reading";
			if (holdsSaveBack(rec)) return "claiming";
			if (toFile && !rec.legacyLocked && !rec.futureLocked && !rec.duplicateLocked) return "writable";
		}
		if (pageId !== null) this.refuseRestoreWithImagesPending(pageId);
		return null;
	}

	function save(this: InlineInkStore, path: string, paste?: ReplacementPaste): void {
		this.persist(path, this.record(path), paste);
		notifyInkChanged(path);
	}

	function persist(this: InlineInkStore, path: string, rec: NoteRecord, paste?: ReplacementPaste): void {
		if (!this.host) return;
		if (rec.damagedLocked && rec.damageSilent) this.noticeTransient(rec);
		if (!rec.pageId && rec.strokes.length === 0 && imagesOf(rec).length === 0 && !rec.basePage && !hasChoice(rec) && !hasPlaces(rec)) return;
		if (rec.legacyLocked) {
			this.noteOnce(
				rec,
				tl("Handwriting: this note has a canvas page from an older layout. Ink drawn on it in the editor is not saved.")
			);
			return;
		}
		if (rec.futureLocked) {
			this.noteOnce(
				rec,
				tl("Handwriting: this page was written by a newer version of Handwriting. Ink drawn on it is not saved.")
			);
			return;
		}
		if (rec.loadInFlight) {
			this.trackPersist(
				rec.loadInFlight.then(() => this.persist(path, rec)),
				`persist inline ink after loading ${path}`
			);
			return;
		}
		if (!rec.pageId && (rec.claimRefused || (rec.damagedLocked && imagesPending(rec)))) return;
		if (!rec.pageId && !rec.claimInFlight) {
			rec.claimInFlight = this.claim(path, rec, paste).finally(() => {
				rec.claimInFlight = null;
			});
		}
		if (rec.claimInFlight) {
			if (!rec.claimFollowUpArmed) {
				rec.claimFollowUpArmed = true;
				const claims = claimingWrites.get(this) ?? new Set<NoteRecord>();
				claimingWrites.set(this, claims);
				claims.add(rec);
				this.trackPersist(
					rec.claimInFlight.then(() => {
						rec.claimFollowUpArmed = false;
						this.scheduleFirst(rec);
					}).finally(() => claims.delete(rec)),
					`save inline ink after claiming ${path}`
				);
			}
			return;
		}
		this.schedule(rec);
	}

	function trackPersist(this: InlineInkStore, work: Promise<void>, label: string): void {
		const pending = work.finally(() => this.pendingPersists.delete(pending));
		this.pendingPersists.add(pending);
		runDetached(pending, label);
	}

export interface PageIdClaimWatcher { before(path: string, pageId: string): void; after(path: string, pageId: string, written: boolean): void }

let claimWatcher: PageIdClaimWatcher | null = null;

export function onPageIdClaim(watch: PageIdClaimWatcher | null): void {
	claimWatcher = watch;
}

function tellClaimWatcher(tell: (watch: PageIdClaimWatcher) => void): void {
	if (!claimWatcher) return;
	try { tell(claimWatcher); } catch (err) { console.error("[handwriting] page id claim watcher failed", err); }
}

interface OwnClaim { id: string; tries: number; writing: boolean }
const ownClaims = new WeakMap<NoteRecord, OwnClaim>();
const claimingWrites = new WeakMap<InlineInkStore, Set<NoteRecord>>();
const OWN_CLAIM_TRIES = 3;

export type IdWriteStop = "newer-format" | "frontmatter-unreadable" | "id-not-written";

export function sayInkNotSaved(store: InlineInkStore, rec: NoteRecord, why: IdWriteStop): void {
	if (why === "newer-format") store.noteOnce(rec, tl("Handwriting: this note declares a newer Handwriting format. Ink drawn on it is not saved."));
	else if (why === "frontmatter-unreadable") store.noteOnce(rec, tl("Handwriting: Obsidian cannot read this note's frontmatter, so its ink is not being saved. Fix the frontmatter to save it."));
	else store.noteOnce(rec, tl("Handwriting: could not write the page id into this note, so its ink is not being saved."));
}

interface FailedClaim { tries: number; timer: number | null }
const failedClaims = new WeakMap<NoteRecord, FailedClaim>();
const CLAIM_RETRIES = 3;
const CLAIM_RETRY_MS = 30_000;
const closingFor = new WeakMap<InlineInkStore, object>();

function closing(store: InlineInkStore): boolean {
	return store.host !== null && closingFor.get(store) === store.host;
}

function heldByFailedClaim(rec: NoteRecord): boolean {
	if (!failedClaims.has(rec) || rec.pageId || rec.claimRefused) return false;
	return rec.strokes.length > 0 || imagesOf(rec).length > 0 || rec.basePage !== null || hasChoice(rec) || hasPlaces(rec);
}

function dropFailedClaim(rec: NoteRecord): void {
	const failed = failedClaims.get(rec);
	if (failed && failed.timer !== null) window.clearTimeout(failed.timer);
	failedClaims.delete(rec);
}

function armClaimRetry(store: InlineInkStore, path: string, rec: NoteRecord): void {
	const failed: FailedClaim = failedClaims.get(rec) ?? { tries: 0, timer: null };
	failedClaims.set(rec, failed);
	if (failed.timer !== null) window.clearTimeout(failed.timer);
	failed.timer = null;
	if (failed.tries >= CLAIM_RETRIES || closing(store)) return;
	failed.timer = window.setTimeout(() => {
		failed.timer = null;
		const now = pathNow(store, path, rec);
		if (now === null || rec.claimInFlight || closing(store) || !heldByFailedClaim(rec)) return;
		if (!(store.host?.panesQuiet?.(now) ?? true)) {
			armClaimRetry(store, now, rec);
			return;
		}
		failed.tries++;
		store.persist(now, rec);
	}, CLAIM_RETRY_MS);
}

function claimAgainAtClose(this: InlineInkStore): void {
	if (!this.host || closing(this)) return;
	closingFor.set(this, this.host);
	for (const [path, rec] of [...this.byPath]) {
		if (mergeOwed.has(rec) && rec.damagedLocked && !rec.duplicateLocked && !rec.loadInFlight && (this.host.panesQuiet?.(path) ?? true)) {
			this.trackPersist(this.retryDamaged(rec).then(() => undefined, (err: unknown) => {
				console.error("[handwriting] read held ink at close failed", err);
			}), "close-reread");
		}
		const failed = failedClaims.get(rec);
		if (!failed) continue;
		if (failed.timer !== null) window.clearTimeout(failed.timer);
		failed.timer = null;
		if (!rec.claimInFlight && heldByFailedClaim(rec) && (this.host.panesQuiet?.(path) ?? true)) this.persist(path, rec);
	}
}

function claimOwed(this: InlineInkStore): boolean {
	for (const rec of this.byPath.values()) if (heldByFailedClaim(rec)) return true;
	return false;
}

	async function claim(this: InlineInkStore, path: string, rec: NoteRecord, paste?: ReplacementPaste): Promise<void> {
		if (!this.host) return;
		const proposed = newPageId();
		let written = false;
		tellClaimWatcher((watch) => watch.before(path, proposed));
		try {
			const result = paste ? await this.host.claimId(path, proposed, paste) : await this.host.claimId(path, proposed);
			dropFailedClaim(rec);
			if (result.futureVersion !== undefined) {
				rec.futureLocked = true;
				sayInkNotSaved(this, rec, "newer-format");
				return;
			}
			rec.pageId = result.pageId;
			written = result.pageId === proposed;
			if (written) ownClaims.set(rec, { id: proposed, tries: 0, writing: false });
			if (result.pageId !== proposed) {
				const before = shownBeforeRead(this, path, rec);
				try {
					await this.adoptSidecar(rec, result.pageId);
				} catch (readErr) {
					this.holdUnreadQuietly(rec);
					if (!rec.duplicateLocked) this.noticeTransient(rec);
					console.error("[handwriting] inline claim failed", readErr);
					return;
				}
				if (!rec.duplicateLocked && rec.damagedLocked && rec.damageSilent) this.noticeTransient(rec);
				const now = pathNow(this, path, rec);
				if (now !== null) tellWhatTheReadChanged(this, now, rec, before);
			}
		} catch (err) {
			if (err instanceof UnreadableFrontmatterError) {
				rec.claimRefused = true;
				sayInkNotSaved(this, rec, "frontmatter-unreadable");
				return;
			}
			console.error("[handwriting] inline claim failed", err);
			if (err instanceof IdKeyNotWritableError) {
				rec.claimRefused = true;
				rec.claimRefusedOn = err.frontmatter;
				rec.claimRefusedOnCache = err.onlyCached;
			}
			sayInkNotSaved(this, rec, "id-not-written");
			if (!rec.pageId && !(err instanceof IdKeyNotWritableError)) armClaimRetry(this, path, rec);
		} finally {
			tellClaimWatcher((watch) => watch.after(path, proposed, written));
		}
	}

	function heldOwnClaim(this: InlineInkStore, path: string): string | null {
		const rec = this.byPath.get(path), own = rec && ownClaims.get(rec);
		if (!rec || !own || rec.pageId !== own.id || rec.duplicateLocked) return null;
		if (rec.strokes.length === 0 && imagesOf(rec).length === 0 && savedImages(rec).length === 0) return null;
		return own.id;
	}

	function rewriteOwnClaim(this: InlineInkStore, path: string, lookAgain: () => void): void {
		const rec = this.byPath.get(path), own = rec && ownClaims.get(rec);
		if (!this.host || !rec || !own || own.writing || this.heldOwnClaim(path) === null) return;
		if (own.tries >= OWN_CLAIM_TRIES) {
			sayInkNotSaved(this, rec, "id-not-written");
			return;
		}
		own.tries++;
		own.writing = true;
		let written = false;
		let spent = true;
		tellClaimWatcher((watch) => watch.before(path, own.id));
		const write = this.host.claimId(path, own.id).then(
			(result) => {
				const ours = result.pageId === own.id && result.futureVersion === undefined;
				if (ours && result.written === false) spent = false;
				else written = ours;
			},
			(err) => {
				if (err instanceof UnreadableFrontmatterError) spent = false;
				else console.error("[handwriting] writing the page id back failed", err);
			}
		).finally(() => {
			own.writing = false;
			if (!spent) own.tries--;
			tellClaimWatcher((watch) => watch.after(path, own.id, written));
			if (spent && !written) lookAgain();
		});
		this.trackPersist(write, `save inline ink after claiming ${path}`);
	}

	async function claimNoteId(this: InlineInkStore, path: string): Promise<string | null> {
		const rec = this.byPath.get(path);
		if (!this.host || !rec || rec.pageId !== null || rec.load !== "yes" || rec.loadInFlight !== null) return null;
		if (rec.claimInFlight !== null || rec.claimRefused) return null;
		if (rec.damagedLocked || rec.legacyLocked || rec.futureLocked || rec.duplicateLocked || rec.strokes.length > 0 || imagesOf(rec).length > 0) return null;
		const run = this.claim(path, rec).finally(() => {
			if (rec.claimInFlight === run) rec.claimInFlight = null;
		});
		rec.claimInFlight = run;
		await run;
		if (this.byPath.get(path) !== rec) return null;
		return rec.pageId;
	}

	function retryRefusedClaim(this: InlineInkStore, path: string, readNote?: () => Promise<string>, idKeyCached?: boolean, noFrontmatter = false): void {
		const rec = this.byPath.get(path);
		if (!rec || !rec.claimRefused || rec.pageId) return;
		const refusedOn = rec.claimRefusedOn;
		const resume = (): void => {
			if (this.byPath.get(path) !== rec || !rec.claimRefused || rec.pageId || rec.claimRefusedOn !== refusedOn) return;
			rec.claimRefused = false;
			rec.claimRefusedOn = null;
			rec.claimRefusedOnCache = false;
			rec.noticed = false;
			this.persist(path, rec);
		};
		if (noFrontmatter) {
			if (!readNote) return;
			this.trackPersist(
				Promise.resolve()
					.then(readNote)
					.then(
						(text) => {
							const rows = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split("\n");
							const close = rows[0]?.trimEnd() === "---" ? rows.findIndex((row, i) => i > 0 && row.trimEnd() === "---") : -1;
							const empty = close > 0 && rows.slice(1, close).every((row) => row.trim() === "" || row.trim().startsWith("#"));
							if (empty && (!hasFrontmatterBlock(text) || hasEmptyFrontmatterBlock(text))) resume();
						},
						() => undefined
					),
				`look again at the page id key of ${path}`
			);
			return;
		}
		if (refusedOn === null || !readNote || (rec.claimRefusedOnCache && idKeyCached === false)) {
			resume();
			return;
		}
		this.trackPersist(
			Promise.resolve()
				.then(readNote)
				.then(
					(text) => {
						if (frontmatterBlockText(text) !== refusedOn) resume();
					},
					() => resume()
				),
			`look again at the page id key of ${path}`
		);
	}

	function snapshot(this: InlineInkStore, rec: NoteRecord): PageData | null {
		if (!this.host || !rec.pageId) return null;
		if (rec.legacyLocked || rec.futureLocked || rec.damagedLocked) return null;
		if (rec.duplicateLocked) return null;
		const images = savedImages(rec);
		if (!images.length && !rec.basePage && imagesPending(rec) && !rec.strokes.length &&
			!rec.localStrokeIds.size && !unsavedChanges(rec)?.size && !hasChoice(rec) && !hasPlaces(rec)) return null;
		const base = rec.basePage ?? emptyPage(rec.pageId);
		const fontRefPx = base.fontRefPx ?? rec.fontRefPx;
		const columnRefPx = base.columnRefPx ?? rec.columnRefPx;
		const page: PageData = {
			...base,
			pageId: rec.pageId,
			surface: "inline",
			strokes: rec.strokes,
			images,
			...(fontRefPx !== undefined ? { fontRefPx } : {}),
			...(columnRefPx !== undefined ? { columnRefPx } : {}),
			...(rec.attachments !== undefined ? { attachments: [...rec.attachments] } : {}),
		};
		const c = rec.choices;
		if (c && (c.canvas !== undefined || c.paper !== undefined)) {
			page.unknownTop = { ...base.unknownTop };
			if (c.canvas !== undefined) {
				delete page.unknownTop.noteCanvas;
				if (c.canvas === null) delete page.noteCanvas;
				else page.noteCanvas = c.canvas;
			}
			if (c.paper !== undefined) {
				delete page.unknownTop.notePaper;
				if (c.paper === null) delete page.notePaper;
				else page.notePaper = c.paper;
			}
		}
		if (rec.blockPlaces !== undefined) {
			page.unknownTop = { ...page.unknownTop };
			if (rec.blockPlaces.length) page.unknownTop[BLOCK_PLACES_KEY] = [...rec.blockPlaces];
			else delete page.unknownTop[BLOCK_PLACES_KEY];
		}
		return page;
	}

const duplicateNotices = new WeakMap<NoteRecord, { text: string; last: number }>();
const retryOnOpen = new WeakMap<NoteRecord, () => void>();

export function retryCopyWhenOpened(rec: NoteRecord, action?: () => void): void {
	if (action) retryOnOpen.set(rec, action);
	else {
		const retry = retryOnOpen.get(rec);
		retryOnOpen.delete(rec);
		if (rec.duplicateLocked) retry?.();
	}
}

export function refuseCopyInput(store: InlineInkStore, path: string): boolean {
	const rec = store.byPath.get(path);
	if (!rec || !store.isDuplicateLocked(path)) return false;
	const notice = duplicateNotices.get(rec);
	if (notice && Date.now() - notice.last >= 10_000) {
		notice.last = Date.now();
		store.host?.notify(notice.text);
	}
	return true;
}

const heldCopies = new WeakMap<NoteRecord, string>();
const acceptance = new WeakMap<NoteRecord, number>();
let sequence = 0;

function holdAddition(rec: NoteRecord, id: string): void {
	if (!heldCopies.has(rec)) acceptance.set(rec, ++sequence);
	heldCopies.set(rec, id);
}

const recoveries = new WeakMap<NoteRecord, { separate?: boolean; id?: string; generation: number; verified?: boolean }>();
const copying = new WeakMap<NoteRecord, Promise<void>>();
const changedPlacement = new WeakSet<NoteRecord>();

export async function preserveCopy(store: InlineInkStore, pages: PageStore, rec: NoteRecord, shared: string): Promise<void> {
	if (heldCopies.get(rec) !== shared || !ownInk(rec).own.length) return;
	const state = recoveries.get(rec) ?? { generation: rec.mutationGeneration };
	state.separate = true;
	recoveries.set(rec, state);
	await saveWaitingInk(store, pages, rec, shared, Date.now() + 500);
}

const keptInk = new WeakMap<NoteRecord, { shared: string; generation: number }>();

const lockedApart = new WeakSet<NoteRecord>();
const goesApart = (rec: NoteRecord): boolean => rec.duplicateLocked && (
	(lockedApart.has(rec) && !lockedClones.has(rec)) ||
	(!heldCopies.has(rec) && !carried.has(rec) && !unlinked.has(rec) && !recoveries.has(rec) && !!unsavedChanges(rec)?.size));

export function lockCopyApart(store: InlineInkStore, path: string, otherPath: string): void {
	const rec = store.record(path);
	lockedApart.add(rec);
	store.markDuplicateLocked(path, otherPath);
	keepUnwritableInk(store, rec);
}

export async function keepHeldInk(pages: PageStore, rec: NoteRecord, shared: string): Promise<void> {
	if (heldCopies.get(rec) !== shared || unlinked.has(rec) || recoveries.get(rec)?.id || !ownInk(rec).own.length) return;
	const history = rec.historyIdentity, generation = rec.mutationGeneration;
	const kept = keptInk.get(rec);
	if (apartPage(rec)?.generation === generation || (kept?.shared === shared && kept.generation === generation)) return;
	await pages.appendCopyInk(shared, base => {
		if (rec.historyIdentity !== history || rec.mutationGeneration !== generation || heldCopies.get(rec) !== shared) return null;
		return addOwnInk(rec, shared, base);
	}, Date.now() + 500, { separate: true }).then((result) => {
		if (!result) return;
		keptInk.set(rec, { shared, generation });
		heldApart.set(rec, { id: result.id, generation });
		if (rec.duplicateLocked) keptApart.set(rec, { id: result.id, generation });
	}).catch((err: unknown) => console.error("[handwriting] could not save the copy's waiting ink", err));
}

export function resumeConfirmedCopy(store: InlineInkStore, pages: PageStore, path: string, shared: string): void {
	const rec = store.byPath.get(path);
	if (!rec || heldCopies.get(rec) !== shared || rec.pageId !== shared || rec.duplicateLocked) return;
	store.trackPersist(saveWaitingInk(store, pages, rec, shared, Date.now() + 500, true), "saveWaitingInk");
}
const lockedClones = new WeakMap<NoteRecord, { shared: string; clone: string; pages: PageStore; used: boolean; link?: () => void }>();
const unlinked = new WeakMap<NoteRecord, { page: PageData; retry: () => void }>();
const cloneWrites = new WeakMap<NoteRecord, Promise<void>>();

function unlock(rec: NoteRecord): void {
	rec.duplicateLocked = false;
	unlinked.delete(rec);
	lockedClones.delete(rec);
}

export function retryVerifiedCopy(rec: NoteRecord): boolean {
	const pending = unlinked.get(rec);
	if (!pending) return false;
	pending.retry();
	return true;
}

export function confirmCopyLink(rec: NoteRecord, id: string): void {
	const pending = unlinked.get(rec);
	if (pending?.page.pageId !== id) return;
	unlinked.delete(rec);
	lockedClones.delete(rec);
	heldCopies.delete(rec);
	if (!rec.duplicateLocked) return;
	rec.pageId = id;
	rec.basePage = pending.page;
	rec.strokes = [...pending.page.strokes];
	rec.attachments = pending.page.attachments;
	rec.duplicateLocked = false;
}
interface Carry {
	shared: string;
	afterSave?: (id?: string) => Promise<void>;
}
const leaving = new WeakMap<NoteRecord, Carry>();
const carried = new WeakMap<NoteRecord, Carry>();

export function holdCopyClaim(store: InlineInkStore, path: string, shared: string): void {
	const rec = store.byPath.get(path);
	if (rec) holdAddition(rec, shared);
}

export async function keepCopyClone(store: InlineInkStore, path: string, shared: string, clone: string, pages: PageStore, link?: () => void): Promise<boolean> {
	const rec = store.byPath.get(path);
	if (!rec || (rec.pageId && rec.pageId !== shared)) return false;
	lockedClones.set(rec, { shared, clone, pages, used: false, link });
	if (heldCopies.get(rec) !== shared || !ownInk(rec).own.length) return false;
	const write = writeWaitingInk(store, pages, rec, shared, Date.now() + 500, false).finally(() => cloneWrites.delete(rec));
	cloneWrites.set(rec, write);
	await write;
	return true;
}

export async function afterCopySave(store: InlineInkStore, path: string | null, shared: string, afterSave: NonNullable<Carry["afterSave"]>): Promise<boolean> {
	const rec = path ? store.byPath.get(path) : undefined;
	if (rec && carried.get(rec)?.shared === shared) {
		carried.set(rec, { shared, afterSave });
		return true;
	}
	if (!rec || rec.pageId !== shared || heldCopies.get(rec) !== shared) {
		await afterSave();
		return false;
	}
	leaving.set(rec, { shared, afterSave });
	return true;
}

function carryIfNeeded(store: InlineInkStore, rec: NoteRecord): boolean {
	if (leaving.get(rec)?.shared !== rec.pageId) return false;
	const path = pathNow(store, "", rec);
	if (!path || store.host?.readPageId(path) === rec.pageId) return false;
	store.handleDeclaimed(path);
	return true;
}

function finishCarry(store: InlineInkStore, rec: NoteRecord, id: string): void {
	const carry = carried.get(rec);
	if (!carry || id === carry.shared) return;
	carried.delete(rec);
	if (carry.afterSave) store.trackPersist(carry.afterSave(id), `copy ${id}`);
}

const holdsSaveBack = (rec: NoteRecord): boolean => unlinked.has(rec) || carried.has(rec) || (!!rec.pageId && heldCopies.get(rec) === rec.pageId);

export function copySavePending(store: InlineInkStore): boolean {
	for (const rec of store.byPath.values()) {
		if (holdsSaveBack(rec) || unwritableOwed(rec)) return true;
	}
	return false;
}

export function resumeCopySaves(store: InlineInkStore): void {
	for (const rec of store.byPath.values()) {
		if (rec.pageId && heldCopies.get(rec) === rec.pageId) store.schedule(rec);
	}
}

export function resumeOwnSave(store: InlineInkStore, path: string, id: string, alone: () => boolean): void {
	const rec = store.byPath.get(path);
	if (!rec || rec.pageId !== id || heldCopies.get(rec) !== id) return;
	if (rec.duplicateLocked || rec.legacyLocked || rec.futureLocked || rec.damagedLocked || !alone()) return;
	store.persist(path, rec);
}

function ownInk(rec: NoteRecord, base?: PageData) {
	const shared = new Set((rec.basePage?.strokes ?? []).map(s => s.id));
	for (const stroke of base?.strokes ?? []) shared.add(stroke.id);
	const own = rec.strokes.filter(s => {
		if (!rec.localStrokeIds.has(s.id)) return false;
		const seen = new Set<string>();
		for (let id: string | undefined = s.id; id !== undefined && !seen.has(id); id = cutSource(rec, id)) {
			if (shared.has(id)) return false;
			seen.add(id);
		}
		return true;
	});
	const source = rec.attachments ?? rec.basePage?.attachments ?? [];
	const groups: AttachmentRecord[] = [];
	if (!own.length || !source.length) return { own, groups };

	const byId = new Map(own.map(s => [s.id, s]));
	const ownIds = new Set(byId.keys());
	const taken = new Set([...(rec.basePage?.attachments ?? []), ...(base?.attachments ?? [])].map(g => g.id));
	const reserved = new Set([...taken, ...source.map(g => g.id)]);
	for (const original of source) {
		if (isOpaqueAttachment(original)) continue;
		const [group] = liveAttachments([original], ownIds);
		if (!group || isOpaqueAttachment(group)) continue;
		if (group.strokeIds.length === original.strokeIds.length && !taken.has(group.id)) {
			taken.add(group.id);
			groups.push(group);
			continue;
		}

		let id = newId("att");
		while (reserved.has(id)) id = newId("att");
		reserved.add(id);
		const member = byId.get(group.strokeIds[0]!)!;
		const point = member.points[0]!;
		groups.push({ ...group, id, probe: { id: member.id, x: point.x, y: point.y } });
	}
	return { own, groups };
}

function addOwnInk(rec: NoteRecord, id: string, current: PageData | null): PageData | null {
	const font = rec.basePage?.fontRefPx ?? rec.fontRefPx;
	const base: PageData = current ?? {
		...emptyPage(id), surface: "inline",
		fontRefPx: font, columnRefPx: rec.basePage?.columnRefPx ?? rec.columnRefPx,
	};
	const { own, groups } = ownInk(rec, base);
	if (!own.length) return null;
	const k = font && base.fontRefPx && font > 0 && base.fontRefPx > 0 ? base.fontRefPx / font : 1;
	const strokes = k === 1 ? own : own.map(s => {
		const copy = { ...s, points: s.points.map(p => ({ ...p })) };
		scaleStroke(copy, k);
		return copy;
	});
	const next = { ...base, strokes: [...base.strokes, ...strokes] };
	if (groups.length) {
		const scaled = k === 1 ? groups : groups.map(g => ({
			...g,
			ref: { x: g.ref.x * k, y: g.ref.y * k },
			probe: { ...g.probe, x: g.probe.x * k, y: g.probe.y * k },
			shown: g.shown && { dx: g.shown.dx * k, dy: g.shown.dy * k },
		}));
		next.attachments = [...(base.attachments ?? []), ...scaled];
	}
	return next;
}

function saveWaitingInk(store: InlineInkStore, pages: PageStore, rec: NoteRecord, shared: string, deadline: number, resume = false): Promise<void> {
	const previous = copying.get(rec);
	if (previous) return previous;
	const operation = writeWaitingInk(store, pages, rec, shared, deadline, resume).finally(() => copying.delete(rec));
	copying.set(rec, operation);
	return operation;
}

async function writeWaitingInk(store: InlineInkStore, pages: PageStore, rec: NoteRecord, shared: string, deadline: number, resume: boolean): Promise<void> {
	const history = rec.historyIdentity, generation = rec.mutationGeneration;
	const old = recoveries.get(rec);
	if (old?.id && !old.separate && old.generation !== generation) {
		if (!heldApart.has(rec)) heldApart.set(rec, { id: old.id, generation: old.generation });
		recoveries.delete(rec);
	}
	const state = recoveries.get(rec) ?? { generation };
	if (state.id ? state.verified || state.generation !== generation : state.verified && heldApart.get(rec)?.generation === generation) return;
	if (!state.id) state.generation = generation;
	recoveries.set(rec, state);
	const current = () => rec.historyIdentity === history && rec.mutationGeneration === generation;
	const destination = (): ReturnType<NonNullable<NonNullable<InlineInkStore["host"]>["copySaveHold"]>> => {
		if (goesApart(rec) || (carried.get(rec)?.shared ?? heldCopies.get(rec)) !== shared || (rec.pageId && rec.pageId !== shared)) return null;
		const path = pathNow(store, "", rec);
		if (state.separate) return { used: false, clone: undefined };
		if (!path) return null;
		const locked = rec.duplicateLocked && lockedClones.get(rec);
		if (locked && locked.shared === shared) return locked;
		return store.host?.copySaveHold?.(() => path, shared, true) ?? { used: false };
	};
	try {
		for (;;) {
			const hold = destination();
			if (!hold) return;
			const id = hold.clone ?? shared;
			let redirected = false;
			const result = await pages.appendCopyInk(id, (base, unread) => {
				if (unread && !state.separate && !state.id && heldApart.has(rec)) {
					keepHeldInkAtHide(store, path => store.byPath.get(path) !== rec, (_id, _page, queue) => queue());
					if ((state.verified = heldApart.get(rec)!.generation === rec.mutationGeneration)) return null;
				}
				if (!current()) return null;
				const latest = destination();
				if (!latest || (latest.clone ?? shared) !== id) {
					redirected = true;
					return null;
				}
				if (id === shared && (rec.duplicateLocked || latest.owner) && rawBlockPlaces(base).length > 0) {
					if (!rec.duplicateLocked) keepHeldInkAtHide(store, path => store.byPath.get(path) !== rec, (_id, _page, queue) => queue());
					if (heldApart.get(rec)?.generation === rec.mutationGeneration) return null;
					lockedApart.add(rec);
					if (!rec.duplicateLocked) store.markDuplicateLocked(pathNow(store, "", rec)!, latest.owner!);
					keepUnwritableInk(store, rec);
					return null;
				}
				if (resume && JSON.stringify(base?.attachments ?? []) !== JSON.stringify(rec.basePage?.attachments ?? [])) {
					changedPlacement.add(rec);
					return null;
				}
				return addOwnInk(rec, id, base);
			}, deadline, state);
			if (!current()) return;
			if (redirected) continue;
			if (result?.unassigned) {
				state.verified = true;
				return;
			}
			if (state.separate || !destination() || (!result && ownInk(rec).own.length > 0)) return;
			if (result && hold.clone) {
				const latest = destination();
				if (!latest || latest.clone !== result.id) return;
				latest.used = true;
				if ("link" in latest && typeof latest.link === "function") {
					const mark = pages.fileMark(result.id);
					const link = latest.link;
					const retry = () => {
						if (current() && pages.fileMark(result.id) === mark && !pages.hasQueuedWrite(result.id)) link();
					};
					unlinked.set(rec, { page: result.page, retry });
					if (!rec.duplicateLocked) retry();
				}
			}
			if (resume && result) {
				const path = pathNow(store, "", rec);
				if (!path || store.host?.readPageId(path) !== shared || rec.duplicateLocked ||
					pages.hasQueuedWrite(shared) || rec.pageId !== shared) return;
				result.taken?.();
				rec.basePage = result.page;
				rec.strokes = [...result.page.strokes];
				rec.attachments = result.page.attachments;
				notifyInkChanged(path);
			}
			await carried.get(rec)?.afterSave?.(id);
			heldCopies.delete(rec);
			carried.delete(rec);
			return;
		}
	} catch (err) {
		console.error("[handwriting] could not save the copy's waiting ink", err);
	}
}

export async function closeCopySaves(store: InlineInkStore, pages: PageStore, hide?: { underRepair: UnderRepair; keep: HideKeep }): Promise<void> {
	let claiming = false;
	for (const rec of [...store.byPath.values()]) {
		if (carryIfNeeded(store, rec)) claiming = true;
	}
	if (claiming) await store.settle();
	for (const rec of store.byPath.values()) keepUnwritableInk(store, rec);
	if (hide) keepHeldInkAtHide(store, hide.underRepair, hide.keep);
	const deadline = Date.now() + 500;
	const saves = new Map<string, Promise<void>>();
	const records = [...store.byPath.values()].sort((a, b) => (acceptance.get(a) ?? 0) - (acceptance.get(b) ?? 0));
	for (const rec of records) {
		if (retryVerifiedCopy(rec) || (hide && onlyWaits(pathNow(store, "", rec) ?? "", rec, hide.underRepair))) continue;
		const shared = carried.get(rec)?.shared ?? heldCopies.get(rec);
		if (!shared) continue;
		const previous = saves.get(shared) ?? Promise.resolve();
		saves.set(shared, previous.then(() => saveWaitingInk(store, pages, rec, shared, deadline)));
	}
	await Promise.all(saves.values());
}

const readingCopied = new WeakSet<NoteRecord>();

function unwritable(rec: NoteRecord): boolean {
	return rec.legacyLocked || rec.futureLocked || rec.damagedLocked || readingCopied.has(rec) || (!rec.pageId && rec.claimRefused);
}

const keptApart = new WeakMap<NoteRecord, { id: string; generation: number }>();
const apartPage = (rec: NoteRecord) => keptApart.get(rec) ?? (lockedApart.has(rec) ? heldApart.get(rec) : undefined);

function unwritableOwed(rec: NoteRecord): boolean {
	if (!goesApart(rec) && (!unwritable(rec) || rec.duplicateLocked || heldCopies.has(rec) || carried.has(rec) || unlinked.has(rec))) return false;
	if (apartPage(rec)?.generation === rec.mutationGeneration) return false;
	return ownInk(rec).own.length > 0;
}

function keepUnwritableInk(store: InlineInkStore, rec: NoteRecord, keep?: HideKeep): void {
	const host = store.host;
	if (!host || !unwritableOwed(rec)) return;
	const id = apartPage(rec)?.id ?? newPageId();
	const page = addOwnInk(rec, id, null);
	if (!page) return;
	const generation = rec.mutationGeneration;
	keptApart.set(rec, { id, generation });
	const queue = (): void => {
		if (keptApart.get(rec)?.generation === generation) host.scheduleSidecar(id, page);
	};
	if (keep) keep(id, page, queue);
	else queue();
}

export type HideKeep = (pageId: string, page: PageData, queue: () => void) => void;

export function keepUnwritableInkAtHide(store: InlineInkStore, keep: HideKeep): void {
	for (const rec of store.byPath.values()) keepUnwritableInk(store, rec, keep);
}

const heldApart = new WeakMap<NoteRecord, { id: string; generation: number }>();

type UnderRepair = (path: string, pageId: string) => boolean;

const onlyWaits = (path: string, rec: NoteRecord, underRepair: UnderRepair): boolean => !!rec.pageId && heldCopies.get(rec) === rec.pageId &&
	!rec.duplicateLocked && !unlinked.has(rec) && !underRepair(path, rec.pageId);

export function keepHeldInkAtHide(store: InlineInkStore, underRepair: UnderRepair, keep: HideKeep): void {
	const host = store.host;
	if (!host) return;
	for (const [path, rec] of store.byPath) {
		if (!onlyWaits(path, rec, underRepair)) continue;
		const kept = heldApart.get(rec);
		if (kept?.generation === rec.mutationGeneration) continue;
		const id = kept?.id ?? newPageId();
		const page = addOwnInk(rec, id, null);
		if (!page) continue;
		const generation = rec.mutationGeneration;
		heldApart.set(rec, { id, generation });
		keep(id, page, () => {
			if (heldApart.get(rec)?.generation === generation) host.scheduleSidecar(id, page);
		});
	}
}

function pageToHandOff(store: InlineInkStore, rec: NoteRecord): PageData | null {
	if (!rec.pageId || !store.host || (changedPlacement.has(rec) && heldCopies.get(rec) === rec.pageId) || unlinked.has(rec) || recoveries.get(rec)?.separate || carryIfNeeded(store, rec)) return null;
	const locked = rec.duplicateLocked && lockedClones.get(rec);
	if (locked && locked.shared === rec.pageId) {
		holdAddition(rec, locked.shared);
		store.trackPersist(saveWaitingInk(store, locked.pages, rec, locked.shared, Date.now() + 500), `copy ${locked.clone}`);
		return null;
	}
	const page = store.snapshot(rec);
	if (!page) return null;
	const hold = store.host.copySaveHold?.(() => pathNow(store, "", rec), rec.pageId, heldCopies.get(rec) === rec.pageId);
	if (hold) {
		holdAddition(rec, rec.pageId);
		return null;
	}
	return page;
}

	function schedule(this: InlineInkStore, rec: NoteRecord): void {
		if (!rec.duplicateLocked && !rec.legacyLocked && !rec.futureLocked && !rec.damagedLocked) {
			prepareImages(this, rec, () => this.scheduleFirst(rec, true));
		}
		const page = pageToHandOff(this, rec);
		if (!this.host || !page) return;
		observeSave(rec, this.host, page);
		changesHandedTo(rec, page, this.host.sidecarLanded?.bind(this.host), groupsActed.get(rec));
		imagesHanded(rec, page, this.host.sidecarLanded?.bind(this.host));
		groupsSaved(rec);
		changesHanded(rec);
		linesHanded(this, rec, page);
		this.host.scheduleSidecar(page.pageId, page);
		finishCarry(this, rec, page.pageId);
		heldCopies.delete(rec);
	}

	function scheduleFirst(this: InlineInkStore, rec: NoteRecord, verified = false): void {
		if (!verified && !rec.duplicateLocked && !rec.legacyLocked && !rec.futureLocked && !rec.damagedLocked) {
			prepareImages(this, rec, () => this.scheduleFirst(rec, true));
		}
		const page = pageToHandOff(this, rec);
		if (!this.host || !page || !rec.pageId) return;
		heldCopies.delete(rec);
		observeSave(rec, this.host, page);
		changesHandedTo(rec, page, this.host.sidecarLanded?.bind(this.host), groupsActed.get(rec));
		imagesHanded(rec, page, this.host.sidecarLanded?.bind(this.host));
		groupsSaved(rec);
		changesHanded(rec);
		linesHanded(this, rec, page);
		if (!this.host.scheduleSidecarNow) {
			this.host.scheduleSidecar(page.pageId, page);
			finishCarry(this, rec, page.pageId);
			return;
		}
		const write = this.host.scheduleSidecarNow(page.pageId, page).then(() => finishCarry(this, rec, page.pageId)).catch((err) => {
			console.error("[handwriting] first sidecar write failed", err);
		});
		this.firstWrites.add(write);
		runDetached(
			write.finally(() => this.firstWrites.delete(write)),
			"finish tracking the first inline sidecar write"
		);
	}

	async function settle(this: InlineInkStore, maxWaitMs = 2000): Promise<boolean> {
		let expire: (v: boolean) => void = () => {};
		const deadline = new Promise<boolean>((r) => {
			expire = r;
		});
		const timer = window.setTimeout(() => expire(true), maxWaitMs);
		try {
			for (let pass = 0; pass < 4; pass++) {
				const inFlight: Promise<unknown>[] = [...this.firstWrites, ...this.pendingPersists];
				for (const rec of this.byPath.values()) {
					if (rec.claimInFlight) inFlight.push(rec.claimInFlight);
					if (rec.loadInFlight) inFlight.push(rec.loadInFlight);
				}
				if (inFlight.length === 0) return true;
				const timedOut = await Promise.race([
					Promise.all(inFlight).then(() => false),
					deadline,
				]);
				if (timedOut) return false;
			}
			return false;
		} finally {
			window.clearTimeout(timer);
		}
	}

	function noteOnce(this: InlineInkStore, rec: NoteRecord, message: string): void {
		if (rec.noticed) return;
		rec.noticed = true;
		this.host?.notify(message);
	}

	function noticeTransient(this: InlineInkStore, rec: NoteRecord): void {
		if (rec.transientNoticed) return;
		rec.transientNoticed = true;
		rec.damageSilent = false;
		this.noteOnce(rec, TRANSIENT_NOTICE);
	}

	function handleRename(this: InlineInkStore, oldPath: string, newPath: string): void {
		if (alreadyMoved(this, oldPath, newPath)) return;
		const source = this.byPath.get(oldPath);
		if (source && oldPath !== newPath && this.byPath.has(newPath) &&
			stillOccupied(this, oldPath, newPath, source.historyIdentity)) return;
		this.dropRenamesTouching(oldPath);
		this.renames.set(oldPath, newPath);
		while (this.renames.size > InlineInkStore.RENAMES_CAP) this.renames.delete(this.renames.keys().next().value!);
		const rec = this.byPath.get(oldPath);
		if (!rec) return;
		this.byPath.delete(oldPath);
		this.byPath.set(newPath, rec);
	}

	function dropRenamesTouching(this: InlineInkStore, path: string): void {
		for (const [from, to] of this.renames) if (from === path || to === path) this.renames.delete(from);
	}

	function consumeRename(this: InlineInkStore, from: string, to: string): boolean {
		if (this.renames.get(from) !== to) return false;
		this.renames.delete(from);
		return true;
	}

	function handleDelete(this: InlineInkStore, path: string): void {
		forgetMove(this, path);
		const gone = this.byPath.get(path);
		if (gone) this.retireHistoryIdentity(gone.historyIdentity);
		if (gone) linesGone(gone);
		const had = this.byPath.delete(path);
		this.dropRenamesTouching(path);
		if (had) notifyInkChanged(path);
	}

	function markDuplicateLocked(this: InlineInkStore, path: string, otherPath: string): void {
		const rec = this.record(path);
		const lifting = liftAfterRead.delete(rec);
		const waiting = clearAfterRead.delete(rec);
		if (rec.duplicateLocked && !lifting && !waiting) return;
		if (!lifting && !waiting) rememberHeldPage(this, rec);
		rec.duplicateLocked = true;
		const text = tl("Handwriting: this note and \"{otherPath}\" carry the same handwriting-page-id, so they point at the same ink file. Ink on both is read-only until that is resolved. Delete the handwriting-page-id line from the copy (its next stroke gets a fresh id), or delete one of the notes.", { otherPath });
		duplicateNotices.set(rec, { text, last: Date.now() });
		this.noteOnce(rec, text);
	}

	function clearDuplicateLock(this: InlineInkStore, path: string, filesMoved = false): void {
		const rec = this.byPath.get(path);
		if (!rec || !rec.duplicateLocked || liftAfterRead.has(rec) || clearAfterRead.has(rec)) return;
		rec.noticed = false;
		const reading = clearReading.get(rec) ?? rec.loadInFlight?.then(() => undefined) ?? cloneWrites.get(rec);
		if (reading) {
			const wait = {};
			clearAfterRead.set(rec, wait);
			const moved = filesMoved || movedAwayRuns.has(reading);
			this.trackPersist(clearWhenRead(this, path, rec, reading, wait, moved), `clear ${path} once the read under way is over`);
			return;
		}
		const id = rec.pageId;
		if (this.host && id && rec.load === "yes" && !rec.damagedLocked && !rec.legacyLocked && !rec.futureLocked) {
			const lift = {};
			liftAfterRead.set(rec, lift);
			const run = saveOwnOverFile(this, path, rec, id, lift, filesMoved);
			if (filesMoved) movedAwayRuns.add(run);
			clearReading.set(rec, run);
			this.trackPersist(run, `read ${path} again before saving the ink drawn on it while locked`);
			return;
		}
		if (rec.damagedLocked || rec.legacyLocked || rec.futureLocked) {
			unlock(rec);
			tellUnreadOwed(this, rec);
			return;
		}
		unlock(rec);
		this.host?.notify(RESOLVED_NOTICE);
		if (rec.strokes.length > 0 || imagesDirty(rec) || rec.localStrokeIds.size > 0) this.persist(path, rec);
	}

	function isDuplicateLocked(this: InlineInkStore, path: string): boolean {
		const rec = this.byPath.get(path);
		return rec !== undefined && rec.duplicateLocked && !liftAfterRead.has(rec) && !clearAfterRead.has(rec);
	}

	function duplicateLockedOn(this: InlineInkStore, pageId: string): boolean {
		const ids = pageId.endsWith(SLIDES_SIDECAR_SUFFIX) ? [pageId, pageId.slice(0, -SLIDES_SIDECAR_SUFFIX.length)] : [pageId];
		for (const [path, rec] of this.byPath) {
			if (!rec.duplicateLocked) continue;
			if (rec.pageId !== null && ids.includes(rec.pageId)) return true;
			const own = this.host?.readPageId(path) ?? null;
			if (own !== null && ids.includes(own)) return true;
		}
		return false;
	}

	function handleDeclaimed(this: InlineInkStore, path: string): void {
		const rec = this.byPath.get(path);
		if (!rec || !rec.pageId) return;
		this.retireHistoryIdentity(rec.historyIdentity);
		this.byPath.delete(path);
		traceInkDropped(rec.duplicateLocked === true);
		const carry = leaving.get(rec) ?? (heldCopies.get(rec) === rec.pageId ? { shared: rec.pageId } : undefined);
		if (rec.duplicateLocked || carry) this.carryOwnInk(path, rec);
		const fresh = this.byPath.get(path);
		if (fresh && carry) carried.set(fresh, carry);
		notifyInkChanged(path);
	}

	function carryOwnInk(this: InlineInkStore, path: string, rec: NoteRecord): void {
		const { own, groups: textGroups } = ownInk(rec);
		const imported = ownImages(rec);
		if (own.length === 0 && !imported.length) return;
		const copied = new Set(imported.map(i => i.id));
		const ties: Group[] = [];
		for (const g of rec.attachments ?? rec.basePage?.attachments ?? []) {
			if (!isOpaqueAttachment(g)) continue;
			const t = tie(g);
			if (!t) continue;
			if (!isRide(t)) {
				if (copied.has(t.image)) ties.push(g);
			} else if (!t.target.image || copied.has(t.target.image)) ties.push(g);
			else {
				ties.push(packed({ ...t, target: { ...t.target, image: "" } }));
			}
		}
		const groups = [...textGroups, ...liveAttachments(ties, new Set(own.map(s => s.id)))];
		const fresh = this.record(path);
		fresh.fontRefPx = rec.basePage?.fontRefPx ?? rec.fontRefPx;
		fresh.columnRefPx = rec.basePage?.columnRefPx ?? rec.columnRefPx;
		fresh.historyIdentity = rec.historyIdentity;
		fresh.strokes = own;
		carryOwnImages(rec, fresh, imported);
		for (const s of own) fresh.localStrokeIds.add(s.id);
		if (groups.length > 0) {
			fresh.attachments = groups;
			actedOnGroups(fresh, [], groups.filter(isOpaqueAttachment));
		}
		fresh.mutationGeneration++;
		this.trackPersist(
			this.ensureLoaded(path).then(() => undefined),
			`load ${path} for the ink carried off its shared page id`
		);
		this.persist(path, fresh);
	}

	function reassignPage(this: InlineInkStore,
		copyPath: string,
		newId: string,
		ownerPath: string,
		sharedId?: string,
		ownerIdle?: () => boolean
	): "rescheduled-owner" | "owner-retained" | "old-queue-orphaned" {
		const rec = this.byPath.get(copyPath);
		const original = this.byPath.get(ownerPath);
		const base = original?.basePage;
		const host = this.host;
		const owesNothing = (): boolean => {
			if (!original || original === rec || !sharedId || original.pageId !== sharedId ||
				this.byPath.get(ownerPath) !== original || !base || original.basePage !== base ||
				base.pageId !== sharedId || base.surface !== "inline" || !original.lastAdoptFound ||
				original.load !== "yes" || original.reloading || original.loadInFlight || original.claimInFlight ||
				original.claimFollowUpArmed || original.claimRefused || original.duplicateLocked ||
				original.legacyLocked || original.damagedLocked || original.futureLocked) return false;

			if (original.mutationGeneration !== 0 || original.localStrokeIds.size || unsavedChanges(original)?.size ||
				original.choices || original.blockPlaces || original.attachments || original.attachOnlyEdits || groupsUnsaved(original) ||
				handedGroups(original).size || base.images.length || base.textBoxes.length ||
				original.fontRefPx !== undefined || original.columnRefPx !== undefined ||
				original.strokes.length !== base.strokes.length ||
				original.strokes.some((stroke, i) => stroke !== base.strokes[i])) return false;

			if (!host || this.host !== host || closing(this) || this.firstWrites.size || this.pendingPersists.size ||
				ownClaims.has(original) || failedClaims.has(original) || heldCopies.has(original) ||
				lockedClones.has(original) || leaving.has(original) || carried.has(original) ||
				liftAfterRead.has(original) || clearReading.has(original) || clearAfterRead.has(original) ||
				mergeOwed.has(original) || adoptionMarks.has(original) || original.adoptionFailingSince !== null ||
				host.panesQuiet?.(ownerPath) === false) return false;
			return ownerIdle?.() === true;
		};
		const pristine = !!rec && rec.pageId === sharedId && owesNothing();
		if (rec) {
			const unread = !rec.pageId && rec.load === "yes" && (rec.strokes.length > 0 || imagesOf(rec).length > 0);
			confirmCopyLink(rec, newId);
			rec.pageId = newId;
			unlock(rec);
			rec.claimRefused = rec.claimRefusedOnCache = false;
			rec.claimRefusedOn = null;
			if (unread) {
				readingCopied.add(rec);
				this.holdUnreadQuietly(rec);
				const read = this.ensureLoaded(copyPath).then(() => undefined).finally(() => void readingCopied.delete(rec));
				this.trackPersist(read, `read the copied ink file of ${copyPath}`);
			} else if (rec.load === "yes" && !rec.basePage && rec.strokes.length && sharedId) this.schedule(rec);
			else this.scheduleLoaded(copyPath, rec);
		}
		const owner = this.byPath.get(ownerPath);
		if (owner && owner.pageId) {
			if (pristine && owner === original && this.byPath.get(copyPath) === rec && rec?.pageId === newId && owesNothing()) {
				return "owner-retained";
			}
			this.scheduleLoaded(ownerPath, owner);
			return "rescheduled-owner";
		}
		return "old-queue-orphaned";
	}

	function scheduleLoaded(this: InlineInkStore, path: string, rec: NoteRecord): void {
		if (rec.loadInFlight) {
			this.persist(path, rec);
			return;
		}
		if (rec.load !== "yes") return;
		if (rec.basePage === null) {
			rec.load = "no";
			if (rec.strokes.length > 0 || imagesOf(rec).length > 0) {
				this.trackPersist(
					this.ensureLoaded(path).then(() => this.persist(path, rec)),
					`persist inline ink after reloading ${path}`
				);
			}
			return;
		}
		this.schedule(rec);
	}

export function installInlineInkStorePersist(proto: InlineInkStore): void {
	installMethods(proto, {
		reloadExternal,
		adoptExternal,
		keepSpare,
		adoptionPending,
		adoptionFound,
		noteAdoptionFailure,
		cacheStats,
		restoreRevision,
		refuseRestoreWithImagesPending,
		noteRestoreBlock,
		save,
		persist,
		trackPersist,
		claim,
		claimNoteId,
		retryRefusedClaim,
		claimAgainAtClose,
		claimOwed,
		snapshot,
		schedule,
		scheduleFirst,
		settle,
		noteOnce,
		noticeTransient,
		handleRename,
		dropRenamesTouching,
		consumeRename,
		handleDelete,
		markDuplicateLocked,
		clearDuplicateLock,
		isDuplicateLocked,
		duplicateLockedOn,
		handleDeclaimed,
		heldOwnClaim,
		rewriteOwnClaim,
		carryOwnInk,
		reassignPage,
		scheduleLoaded,
	});
}
