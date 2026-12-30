import type { InlineInkStore, NoteRecord } from "../inline/InlineInkStore";
import type { InkOp } from "../inline/InkHistory";
import { isSafePageId, type PageData, type ImageData } from "../model/PageData";
import { runDetached } from "../util/Detached";
import { type PageStore, WRITE_ATTEMPTS, WRITE_RETRY_MS } from "../persistence/PageStore";
import { nextDepth, placed } from "./NoteImage";
import { ImageFileError, writeImageBytes } from "./NoteImageFiles";

import { isRide, tie, withTies, type TieChange } from "./NoteImageFollow";

type TieWriter = typeof import("../inline/InlineInkStorePersist").actedOnGroups;
let writeTies: TieWriter | undefined;

export function bindTieWriter(writer: TieWriter): void {
	writeTies = writer;
}

export interface ImageChange {
	translation?: { dx: number; dy: number };
	ties?: TieChange;
	restoring?: readonly string[];
	before: ImageData[];
	after: ImageData[];
}

type ChangeOp = Extract<InkOp, { type: "replace" }>;
type Pending = { store: PageStore; bytes: ArrayBuffer; verified?: string; writing?: { pageId: string } };
const incoming = new WeakMap<NoteRecord, Map<string, Pending>>();
const changed = new WeakMap<NoteRecord, Set<string>>();
export const storeOf = new WeakMap<NoteRecord, InlineInkStore>();
const empty: ImageData[] = [];

export function imagesOf(rec?: NoteRecord): ImageData[] {
	return rec?.images ?? rec?.basePage?.images ?? empty;
}

const same = (a: ImageData, b: ImageData) =>
	a.id === b.id && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.z === b.z;

function matchesSaved(saved: ImageData, original: ImageData): boolean {
	return same(saved, original) || same(saved, {
		...original,
		width: Math.round(original.width * 100) / 100,
		height: Math.round(original.height * 100) / 100,
	});
}

function checkedImageChange(rec: NoteRecord, change: ImageChange) {
	const prior = rec.attachments ?? rec.basePage?.attachments ?? [];
	const live = new Map(imagesOf(rec).map(i => [i.id, i]));
	const before = new Set(change.before.map(i => i.id));
	const after = new Map(change.after.map(i => [i.id, i]));
	for (const i of change.before) {
		const now = live.get(i.id);
		if (!now || !matchesSaved(now, i)) return null;
	}
	for (const i of change.after) if (!before.has(i.id) && live.has(i.id)) return null;
	for (const owner of change.ties?.owners ?? []) {
		if (before.has(owner.id) || after.has(owner.id)) continue;
		const now = live.get(owner.id);
		if (owner.placement ? !now || !matchesSaved(now, owner.placement) : now) return null;
	}
	const moving = new Set<string>();
	for (const i of change.before) {
		const dest = after.get(i.id);
		if (i.id && (!dest || !same(i, dest))) moving.add(i.id);
	}
	if (moving.size) {
		const covered = new Set(change.ties?.before.map(a => a.id));
		for (const a of prior) {
			const t = tie(a);
			if (t && moving.has(isRide(t) ? t.target.image : t.image) && !covered.has(t.id)) return null;
		}
	}
	if (!change.ties) return { prior, next: prior };
	if (!writeTies) return null;
	const next = withTies(prior, change.ties);
	if (!next) return null;
	const liveIds = new Set(rec.strokes.map(s => s.id));
	for (const id of change.restoring ?? []) {
		if (liveIds.has(id)) return null;
		liveIds.add(id);
	}
	for (const a of change.ties.after) {
		const ride = tie(a);
		if (ride && isRide(ride) && ride.strokeIds.some(id => !liveIds.has(id))) return null;
	}
	return { prior, next, record: writeTies };
}

export function imageChangeStands(rec: NoteRecord, change: ImageChange): boolean {
	return checkedImageChange(rec, change) !== null;
}

export function applyImageChange(rec: NoteRecord, change: ImageChange): boolean {
	const checked = checkedImageChange(rec, change);
	if (!checked) return false;
	const leaves = change.before.some(i => !change.after.some(kept => kept.id === i.id));
	if (leaves && rec.pageId) storeOf.get(rec)?.host?.inkTaken?.(rec.pageId);
	if (change.ties) {
		const { prior, next, record } = checked;
		if (!record) return false;
		const current = new Map(prior.map(a => [a.id, a]));
		change.ties.before.forEach((a, i, before) => { before[i] = current.get(a.id)!; });
		record(rec, prior, next);
		rec.attachments = next;
	}
	const replacements = new Map(change.after.map(i => [i.id, i]));
	const gone = new Set(change.before.map(i => i.id));
	const next: ImageData[] = [];
	for (const i of imagesOf(rec)) {
		if (!gone.has(i.id)) next.push(i);
		else if (replacements.has(i.id)) {
			next.push(replacements.get(i.id)!);
			replacements.delete(i.id);
		}
	}
	rec.images = next.concat([...replacements.values()]);
	const ids = changed.get(rec) ?? new Set<string>();
	for (const item of [...change.before, ...change.after]) {
		handed.get(rec)?.delete(item.id);
		ids.add(item.id);
	}
	changed.set(rec, ids);
	rec.mutationGeneration++;
	return true;
}

export function imageOp(path: string, images: ImageChange): ChangeOp {
	return { type: "replace", path, images, inserted: [], removed: [], insertedAt: [], removedAt: [] };
}

export function insertNoteImages(
	ink: InlineInkStore, identity: symbol, store: PageStore,
	items: readonly { image: ImageData; bytes: ArrayBuffer }[], save = true,
): ChangeOp | null {
	const path = ink.pathForHistoryIdentity(identity);
	if (path === null || !items.length) return null;
	const rec = ink.record(path), live = imagesOf(rec);
	const seen = new Set(live.map(i => i.id));
	let z = nextDepth(live);
	const pending = incoming.get(rec) ?? new Map<string, Pending>();
	const after: ImageData[] = [];
	for (const { image, bytes } of items) {
		const p = placed({ ...image, z: z++ });
		if (!isSafePageId(p.id) || seen.has(p.id) || pending.has(p.id) || !bytes.byteLength ||
			![p.x, p.y, p.width, p.height, p.z].every(Number.isFinite) || p.width <= 0 || p.height <= 0) return null;
		after.push(p);
		seen.add(p.id);
	}
	const change = { before: [], after };
	for (const { image, bytes } of items) pending.set(image.id, { store, bytes: bytes.slice(0) });
	incoming.set(rec, pending);
	applyImageChange(rec, change);
	if (save) ink.save(path);
	return { ...imageOp(path, change), historyIdentity: identity };
}

type Staged = {
	pageId: string;
	images: ImageData[];
	bytesLanded: boolean;
	carriers: WeakSet<ImageData[]>;
	handed: Receipt[];
};
const staged = new WeakMap<NoteRecord, Staged>();

const LANDING_POLL_MS = 100;

const wait = (ms: number) => new Promise<void>(done => window.setTimeout(done, ms));

export type StagedPublish = {
	stands(): boolean;
	dispatch(step: ChangeOp): void;
};

export type StagedSource = { image: ImageData; read(): Promise<ArrayBuffer> };

async function writeStagedOriginal(
	store: PageStore, pageId: string, id: string, source: StagedSource, owns: () => boolean,
): Promise<boolean> {
	const bytes = await source.read();
	if (!owns()) return false;
	if (!bytes.byteLength) throw new DOMException("", "NotReadableError");
	await writeImageBytes(store, pageId, id, bytes);
	return true;
}

export async function saveThenInsertNoteImages(
	ink: InlineInkStore, identity: symbol, store: PageStore,
	items: readonly StagedSource[], publish: StagedPublish,
): Promise<boolean> {
	const path = ink.pathForHistoryIdentity(identity);
	if (path === null || !items.length) return false;
	const rec = ink.record(path), host = ink.host, pageId = rec.pageId;
	if (!host || !pageId || staged.has(rec)) return false;
	const live = imagesOf(rec), pending = incoming.get(rec);
	const seen = new Set(live.map(i => i.id));
	let z = nextDepth(live);
	const images: ImageData[] = [], sources = new Map<string, StagedSource>();
	for (const item of items) {
		const p = placed({ ...item.image, z: z++ });
		if (!isSafePageId(p.id) || seen.has(p.id) || pending?.has(p.id) ||
			![p.x, p.y, p.width, p.height, p.z].every(Number.isFinite) || p.width <= 0 || p.height <= 0) return false;
		images.push(p);
		seen.add(p.id);
		sources.set(p.id, item);
	}
	const batch: Staged = { pageId, images, bytesLanded: false, carriers: new WeakSet(), handed: [] };
	const owns = () => {
		if (staged.get(rec) !== batch || ink.host !== host || rec.pageId !== pageId || rec.historyIdentity !== identity) return false;
		const now = ink.pathForHistoryIdentity(identity);
		return now !== null && ink.byPath.get(now) === rec && !rec.duplicateLocked && !rec.legacyLocked &&
			!rec.futureLocked && !rec.damagedLocked && !rec.claimRefused && !rec.reloading && !rec.loadInFlight;
	};
	const onDisk = () => batch.handed.some(({ page, landed }) => page.pageId === pageId && landed(page));
	const refuse = (): false => {
		if (staged.get(rec) === batch) staged.delete(rec);
		if (!batch.bytesLanded) return false;
		const queued = store.pending.get(pageId);
		if (queued && batch.carriers.has(queued.images)) {
			const ids = new Set(images.map(i => i.id));
			store.pending.set(pageId, { ...queued, images: queued.images.filter(i => !ids.has(i.id)) });
		}
		const now = ink.pathForHistoryIdentity(identity);
		if (now !== null && ink.byPath.get(now) === rec && rec.pageId === pageId && !rec.duplicateLocked &&
			!rec.legacyLocked && !rec.futureLocked && !rec.damagedLocked && !rec.loadInFlight) ink.save(now);
		return false;
	};
	staged.set(rec, batch);

	for (const image of images) {
		for (let attempt = 1; ; attempt++) {
			if (!owns()) return refuse();
			try {
				if (!await writeStagedOriginal(store, pageId, image.id, sources.get(image.id)!, owns)) return refuse();
				break;
			} catch (err) {
				console.error(err);
				if (attempt >= WRITE_ATTEMPTS) {
					if (owns()) {
						const told = notified.get(store) ?? new Set<string>();
						notified.set(store, told);
						if (!told.has(pageId)) {
							told.add(pageId);
							store.onWriteError?.(pageId, err instanceof ImageFileError ? err.path : String(err));
						}
					}
					return refuse();
				}
				await wait(WRITE_RETRY_MS);
			}
		}
	}
	if (!owns()) return refuse();
	notified.get(store)?.delete(pageId);

	batch.bytesLanded = true;
	const earlier = new Set(ink.firstWrites);
	const attempt = (async () => {
		ink.scheduleFirst(rec, true);
		await Promise.all([...ink.firstWrites].filter(w => !earlier.has(w)));
	})().catch((err: unknown) => console.error(err));
	for (let poll = 0; ; poll++) {
		await (poll ? wait(LANDING_POLL_MS) : Promise.race([attempt, wait(LANDING_POLL_MS)]));
		if (!owns()) return refuse();
		if (onDisk()) break;
		if (poll * LANDING_POLL_MS >= WRITE_ATTEMPTS * WRITE_RETRY_MS) return refuse();
	}
	if (!publish.stands()) return refuse();
	staged.delete(rec);
	const change = { before: [], after: images };
	const now = ink.pathForHistoryIdentity(identity)!;
	if (!applyImageChange(rec, change)) return refuse();
	publish.dispatch({ ...imageOp(now, change), historyIdentity: identity });
	ink.save(now);
	return true;
}

export function pendingBytes(rec: NoteRecord, id: string): ArrayBuffer | undefined {
	return incoming.get(rec)?.get(id)?.bytes;
}

type Receipt = { page: PageData; landed: (page: PageData) => boolean };
const handed = new WeakMap<NoteRecord, Map<string, Receipt>>();

function acknowledge(rec: NoteRecord, id: string): void {
	changed.get(rec)?.delete(id);
	handed.get(rec)?.delete(id);
	const source = incoming.get(rec)?.get(id);
	if (source?.verified === rec.pageId && imagesOf(rec).some(i => i.id === id)) incoming.get(rec)?.delete(id);
}

function checkReceipts(rec: NoteRecord): void {
	const receipts = handed.get(rec);
	if (!receipts) return;
	for (const [id, { page, landed }] of receipts) {
		if (rec.pageId === page.pageId && landed(page)) acknowledge(rec, id);
	}
}

export function imagesDirty(rec: NoteRecord): boolean {
	checkReceipts(rec);
	return !!changed.get(rec)?.size;
}

export function imagesHanded(rec: NoteRecord, page: PageData, landed?: Receipt["landed"]): void {
	const batch = staged.get(rec);
	if (batch && landed && batch.carriers.has(page.images)) batch.handed.push({ page, landed });
	const ids = changed.get(rec);
	if (!ids?.size) return;
	const receipts = handed.get(rec) ?? new Map<string, Receipt>();
	handed.set(rec, receipts);
	for (const id of ids) {
		const source = incoming.get(rec)?.get(id);
		if (source && source.verified !== page.pageId && imagesOf(rec).some(i => i.id === id)) continue;
		if (landed) receipts.set(id, { page, landed });
		else acknowledge(rec, id);
	}
}

export function forgetImageChanges(rec: NoteRecord): void {
	changed.delete(rec);
	handed.delete(rec);
	rec.images = undefined;
}

export function imageChangedHere(rec: NoteRecord, id: string): boolean {
	return changed.get(rec)?.has(id) ?? false;
}

const attachedFrom = new WeakMap<ImageData, ImageData>();
export function rememberAttach(change: ImageChange): void {
	const prior = new Map(change.before.map(i => [i.id, i]));
	for (const i of change.after) {
		const from = prior.get(i.id);
		if (from && from !== i) attachedFrom.set(i, from);
	}
}

export function reconcileImageChanges(rec: NoteRecord, held: readonly ImageData[], pinChanged: (id: string) => boolean): void {
	const ids = changed.get(rec);
	if (!ids?.size || !rec.basePage) return;
	const prior = new Map(held.map(i => [i.id, i]));
	const current = new Map(imagesOf(rec).map(i => [i.id, i]));
	const disk = new Map(rec.basePage.images.map(i => [i.id, i]));
	let takeFile = false;
	for (const id of ids) {
		const a = prior.get(id), b = current.get(id), other = disk.get(id);
		let from = b && attachedFrom.get(b);
		const walked = new Set<ImageData>();
		while (a && from && !matchesSaved(a, from) && !walked.has(from)) {
			walked.add(from);
			from = attachedFrom.get(from);
		}
		const flatten = a && from && matchesSaved(a, from) && (!other || !same(a, other) || pinChanged(id));
		if (flatten || (a && b ? same(a, b) : a === b)) {
			ids.delete(id);
			takeFile = true;
		}
	}
	if (takeFile) adoptImages(rec, rec.basePage.images);
}

export function adoptImages(rec: NoteRecord, disk: ImageData[]): void {
	checkReceipts(rec);
	const ids = changed.get(rec);
	if (!ids?.size) { rec.images = undefined; return; }
	rec.images = [...imagesOf(rec).filter(i => ids.has(i.id)), ...disk.filter(i => !ids.has(i.id))];
}

function unverified(rec: NoteRecord, id: string): boolean {
	const source = incoming.get(rec)?.get(id);
	return !!source && source.verified !== rec.pageId;
}

export function ownImages(rec: NoteRecord): ImageData[] {
	const shared = new Set(rec.basePage?.images.map(i => i.id));
	return imagesOf(rec).filter(i => !shared.has(i.id) && incoming.get(rec)?.has(i.id));
}

export function carryOwnImages(rec: NoteRecord, fresh: NoteRecord, images: ImageData[]): void {
	if (!images.length) return;
	const copies = new Map<string, Pending>();
	for (const { id } of images) {
		const { store, bytes } = incoming.get(rec)!.get(id)!;
		copies.set(id, { store, bytes });
	}
	incoming.set(fresh, copies);
	applyImageChange(fresh, { before: [], after: images });
}

export function imagesPending(rec: NoteRecord): boolean {
	return imagesOf(rec).some(i => unverified(rec, i.id));
}

export function savedImages(rec: NoteRecord): ImageData[] {
	const images = imagesOf(rec);
	const kept = incoming.get(rec)?.size ? images.filter(i => !unverified(rec, i.id)) : images;
	const batch = staged.get(rec);
	if (!batch?.bytesLanded || rec.pageId !== batch.pageId) return kept;
	const carrying = [...kept, ...batch.images];
	batch.carriers.add(carrying);
	return carrying;
}

const notified = new WeakMap<PageStore, Set<string>>();

export function prepareImages(ink: InlineInkStore, rec: NoteRecord, resume: () => void): void {
	const pageId = rec.pageId, host = ink.host, pending = incoming.get(rec);
	if (!pageId || !host || !pending?.size) return;
	checkReceipts(rec);
	for (const { id } of imagesOf(rec)) {
		const source = pending.get(id);
		if (!source || source.verified === pageId || source.writing?.pageId === pageId) continue;
		const ticket = { pageId };
		source.writing = ticket;
		const owns = () => source.writing === ticket && pending.get(id) === source &&
			ink.host === host && rec.pageId === pageId && ink.pathForHistoryIdentity(rec.historyIdentity) !== null &&
			!rec.duplicateLocked && !rec.legacyLocked && !rec.futureLocked && !rec.damagedLocked &&
			imagesOf(rec).some(i => i.id === id);
		const write = async () => {
			for (let attempt = 1; attempt <= WRITE_ATTEMPTS && owns(); attempt++) {
				try {
					await writeImageBytes(source.store, pageId, id, source.bytes);
				} catch (err) {
					console.error(err);
					if (!owns()) return;
					if (attempt < WRITE_ATTEMPTS) {
						await new Promise<void>(done => window.setTimeout(done, WRITE_RETRY_MS));
						continue;
					}
					const seen = notified.get(source.store) ?? new Set<string>();
					notified.set(source.store, seen);
					if (!seen.has(pageId)) {
						seen.add(pageId);
						source.store.onWriteError?.(pageId, err instanceof ImageFileError ? err.path : String(err));
					}
					return;
				}
				if (!owns()) return;
				source.verified = pageId;
				notified.get(source.store)?.delete(pageId);
				if (rec.loadInFlight) await rec.loadInFlight;
				if (owns()) resume();
				return;
			}
		};
		runDetached(write().finally(() => {
			if (source.writing === ticket) source.writing = undefined;
		}), "save note images");
	}
}
