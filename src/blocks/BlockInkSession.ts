import { recolourStands } from "../ink/InkRecolour";
import type { InkStroke } from "../ink/Stroke";
import type { InkOp } from "../inline/InkHistory";
import type { StrokeShape } from "../inline/LassoTransform";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { BLOCK_EMPTY_ROWS, blockMadeWidth, saveBlockStrokes, unlockedBlockBox } from "./BlockGrow";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { afterBlockContact, blockContactDown, forgetBlockContacts } from "./BlockContacts";
import { isBlockInkOp, isBlockPageId } from "./BlockIdentity";
import { cutClashes, sameInk } from "./BlockInkCut";
import { isMovedDraftId, saveDraftsAtHide } from "./BlockMake";
import { clearBlockPermission, mayWriteBlock } from "./BlockOwnership";
import { serveForkBlockSession } from "../persistence/ForkResolution";
export { bindBlockPermission, mayWriteBlock } from "./BlockOwnership";
export { afterBlockContact, beginBlockContact, blockContactDown, endBlockContact } from "./BlockContacts";
export { isBlockInkOp } from "./BlockIdentity";

export interface BlockSaves {
	notePath?: () => string | null;
	schedule(pageId: string, data: PageData): void;
}

type BlockSavesFor = (sourcePath: string | undefined, joined: boolean) => BlockSaves;
let saves: BlockSavesFor | null = null;
let savesGiven: BlockSaves | BlockSavesFor | null = null;

export function blockStep(op: InkOp, sourcePath: string | undefined): InkOp {
	if (isBlockPageId(op.path)) for (const list of stepLists(op)) stepsWritten.set(list, blockWriteCount(op.path));
	return sourcePath ? { ...op, historyIdentity: inlineInk.captureHistoryIdentity(sourcePath) } : op;
}

const live = new Map<string, { page: PageData; rowUnits: number | undefined; sourcePath?: string; notePath?: () => string | null; cap?: number }>();

const drawn = new Map<string, Set<(page: PageData) => void>>();

const changes = new Map<string, number>();

const written = new Map<string, { asked: number; unread: number }>();

const stepsWritten = new WeakMap<object, number>();

export function setBlockSaves(next: BlockSaves | BlockSavesFor | null): void {
	if (next !== savesGiven || !next) {
		peerRemoved.clear();
		removedSteps.clear();
		localVersions = new WeakMap();
		singleMoves = new WeakMap();
	}
	savesGiven = next;
	saves = next === null ? null : typeof next === "function" ? (source, joined) => asOwnSaves(next(source, joined)) : () => asOwnSaves(next);
	if (next !== null) return;
	clearBlockPermission();
	for (const [id, batch] of reads) {
		const page = live.get(id)?.page;
		const base = batch.edit?.base;
		const keep = batch.keep;
		if (!base || !keep || !page || isMovedDraftId(id) || keptAtQuit.get(batch) === page) continue;
		const out = keepingAtQuit.get(batch);
		if (out?.page === page) void out.done.then((written) => written || keepPair(keep, id, page, base));
		else void keepPair(keep, id, page, base);
	}
	live.clear();
	reads.clear();
	changes.clear();
	forgetBlockContacts();
	written.clear();
	leftAt.clear();
	binnedBlocks.clear();
	restored = new WeakMap();
}

let ownSaves = 0;

function asOwnSaves(store: BlockSaves): BlockSaves {
	return {
		notePath: store.notePath,
		schedule(pageId, data) {
			ownSaves++;
			try {
				store.schedule(pageId, data);
			} finally {
				ownSaves--;
			}
		},
	};
}

export function blockWriteCount(pageId: string): number {
	return written.get(pageId)?.asked ?? 0;
}

export interface DirectBlockWrite {
	current(): boolean;
	end(): void;
}

export function beginDirectBlockWrite(pageId: string): DirectBlockWrite | null {
	if (ownSaves > 0) return null;
	let w = written.get(pageId);
	if (!w) written.set(pageId, (w = { asked: 0, unread: 0 }));
	const mine = w;
	const asked = ++mine.asked;
	mine.unread++;
	let ended = false;
	return {
		current: () => written.get(pageId) === mine && mine.asked === asked,
		end: () => {
			if (ended) return;
			ended = true;
			mine.unread--;
		},
	};
}

export function blockPenClosed(pageId: string): boolean {
	return (written.get(pageId)?.unread ?? 0) > 0;
}

let readRefusedAgain: ((pageId: string) => void) | undefined;

export function bindRefusedBlockRead(read: (pageId: string) => void): () => void {
	readRefusedAgain = read;
	return () => {
		if (readRefusedAgain === read) readRefusedAgain = undefined;
	};
}

export function blockReadRefusedNow(pageId: string): boolean {
	if (!reads.get(pageId)?.refused) return false;
	readRefusedAgain?.(pageId);
	return true;
}

export function blockInUse(pageId: string): boolean {
	return live.has(pageId) || drawn.has(pageId) || reads.has(pageId) || blockContactDown(pageId);
}

function stepLists(op: InkOp): readonly object[] {
	switch (op.type) {
		case "add":
		case "remove":
			return [op.strokes];
		case "replace":
			return [op.removed, op.inserted];
		case "move":
		case "transform":
		case "recolour":
			return [op.strokeIds];
		default:
			return [];
	}
}

function fromBeforeWrite(op: InkOp): boolean {
	const now = blockWriteCount(op.path);
	return stepLists(op).some((list) => (stepsWritten.get(list) ?? 0) !== now);
}

export function blockChangeCount(pageId: string): number {
	return changes.get(pageId) ?? 0;
}

interface BlockReads {
	keep?: (id: string, page: PageData, base: PageData) => void | Promise<boolean>;
	active: Set<BlockRead>;
	removal: number | undefined;
	restored: Set<string>;
	edit?: BlockRead;
	refused: boolean;
	conflict: boolean;
	accept?: () => void;
	locks: Array<boolean | "toggle">;
	unproved?: Map<string, RemovedSteps | undefined>;
	held?: InkOp[];
}

const reads = new Map<string, BlockReads>();
const readerAtEdit = new WeakMap<BlockRead, () => boolean>();
const needsLiveReader = new WeakSet<BlockReads>();
const writtenAtRead = new WeakMap<BlockRead, number>();
const awaitingSurvivor = new WeakSet<BlockReads>();
const keptAtQuit = new WeakMap<BlockReads, PageData>();
const keepingAtQuit = new WeakMap<BlockReads, { page: PageData; done: Promise<boolean> }>();

export function blockEditWaiting(): boolean {
	for (const [id, batch] of reads) {
		const page = live.get(id)?.page;
		if (batch.edit?.base && batch.keep && page && !isMovedDraftId(id) && keptAtQuit.get(batch) !== page) return true;
	}
	return false;
}

function keepPair(keep: NonNullable<BlockReads["keep"]>, id: string, page: PageData, base: PageData): Promise<boolean> {
	try {
		return Promise.resolve(keep(id, page, base)).then((written) => written === true, (err: unknown) => {
			console.error("[handwriting] a waiting block edit could not be kept", id, err);
			return false;
		});
	} catch (err) {
		console.error("[handwriting] a waiting block edit could not be kept", id, err);
		return Promise.resolve(false);
	}
}

export function keepWaitingBlockEdits(
	keeper?: (id: string, page: PageData, base: PageData, own: NonNullable<BlockReads["keep"]>) => void | Promise<boolean>,
	hide = false
): Promise<void> {
	if (hide) saveDraftsAtHide();
	const writes: Array<Promise<boolean>> = [];
	for (const [id, batch] of reads) {
		const page = live.get(id)?.page;
		const base = batch.edit?.base;
		const own = batch.keep;
		const keep: BlockReads["keep"] = own && keeper ? (pageId, edit, before) => keeper(pageId, edit, before, own) : own;
		if (!base || !keep || !page || isMovedDraftId(id) || keptAtQuit.get(batch) === page) continue;
		const out = keepingAtQuit.get(batch);
		const done = out?.page === page
			? out.done.then((written) => written || keepPair(keep, id, page, base))
			: keepPair(keep, id, page, base);
		const entry = { page, done };
		keepingAtQuit.set(batch, entry);
		void done.then((written) => {
			if (written && live.get(id)?.page === page) keptAtQuit.set(batch, page);
			if (keepingAtQuit.get(batch) === entry) keepingAtQuit.delete(batch);
		});
		writes.push(done);
	}
	if (!writes.length) return Promise.resolve();
	return Promise.allSettled(writes).then(() => undefined);
}

export function beginBlockRead(
	pageId: string, shown: PageData | undefined, removal?: number, keep?: BlockReads["keep"], closed?: () => boolean
): BlockRead {
	const read = blockReadStart(pageId, shown);
	writtenAtRead.set(read, blockWriteCount(pageId));
	let batch = reads.get(pageId);
	if (!batch) {
		batch = { removal, active: new Set(), restored: new Set(), refused: false, conflict: false, locks: [] };
		reads.set(pageId, batch);
	} else if (batch.removal !== removal) {
		batch.active.clear();
		peerRemoved.delete(pageId);
		removedSteps.delete(pageId);
		batch.unproved = undefined;
		batch.held = undefined;
		batch.removal = removal;
		batch.refused = true;
	}
	if (keep) batch.keep = keep;
	if (closed) readerAtEdit.set(read, closed);
	batch.active.add(read);
	return read;
}

export function finishBlockRead(
	pageId: string,
	read: BlockRead,
	page: PageData | null | undefined,
	accept?: () => void,
	reader?: {
		removal: number | undefined;
		current: () => boolean;
		closed: boolean;
		resume?: (waiting: (active?: BlockRead) => boolean) => Promise<void>;
		keepFile?: () => void;
	}
): boolean {
	const batch = reads.get(pageId);
	if (!batch?.active.delete(read)) return false;
	const closed = readerAtEdit.get(read);
	readerAtEdit.delete(read);
	const older = writtenAtRead.get(read) !== blockWriteCount(pageId);
	if (older) page = undefined;
	if (page === null) batch.refused = true;
	if (page && reader?.closed) {
		if (batch.edit && !batch.refused && !needsLiveReader.has(batch) && (reader.current() || !batch.accept)) {
			const count = blockChangeCount(pageId);
			const edit = batch.edit;
			const store = saves;
			batch.accept = () => {
				if (needsLiveReader.has(batch) || count !== blockChangeCount(pageId)) {
					needsLiveReader.add(batch);
					return;
				}
				const present = new Set(page.strokes.map((s) => s.id));
				if (!store || saves !== store || reads.get(pageId) !== batch || batch.edit !== edit ||
					batch.removal !== reader.removal || !reader.current() || page.pageId !== pageId ||
					page.surface !== "block" || edit.base?.pageId !== pageId || edit.base.surface !== "block" ||
					edit.base.strokes.some((s) => !present.has(s.id))) {
					batch.refused = true;
					return;
				}
				const shown = live.get(pageId)?.page;
				const conflict = blockPageRead(pageId, page, edit);
				noteTaken(pageId, batch, shown);
				if (!reader.current()) batch.refused = true;
				if (!batch.refused) needsLiveReader.delete(batch);
				batch.conflict ||= conflict;
				if (!batch.conflict && !batch.refused) accept?.();
			};
		}
	} else if (page) {
		const before = batch.removal !== undefined && !batch.refused && !batch.conflict && !batch.edit &&
			read.base === live.get(pageId)?.page ? read.base : undefined;
		if (before && !batch.active.size) notePeerRemoval(pageId, before, page);
		else peerRemoved.delete(pageId);
		const pending = before && batch.active.size && closed && !closed() && saves && reader &&
			reader.removal === batch.removal && reader.current() && read.count === blockChangeCount(pageId)
			? { before, closed, reader, store: saves } : undefined;
		const sizeBase = batch.locks.length && !batch.refused && batch.edit?.base === read.base &&
			read.base?.strokes === live.get(pageId)?.page.strokes ? read.base : undefined;
		batch.refused = false;
		const shown = live.get(pageId)?.page;
		const conflict = blockPageRead(pageId, page, batch.edit ?? read);
		if (conflict) reader?.keepFile?.();
		batch.conflict ||= conflict;
		noteTaken(pageId, batch, shown);
		if (sizeBase && !batch.conflict && batch.removal !== undefined && reader?.removal === batch.removal && reader.current()) {
			followSavedStrokes(pageId, sizeBase, page, true);
		}
		batch.accept = () => {
			if (needsLiveReader.has(batch) && !reader?.current()) return;
			needsLiveReader.delete(batch);
			if (pending && !batch.edit && !batch.conflict && !batch.refused && saves === pending.store &&
				batch.removal === pending.reader.removal && !pending.closed() && pending.reader.current() &&
				live.get(pageId)?.page === page && read.count === blockChangeCount(pageId)) {
				notePeerRemoval(pageId, pending.before, page);
			}
			if (!batch.conflict) accept?.();
		};
		if (batch.edit) batch.edit = { base: page, count: batch.edit.count };
	}
	if (batch.active.size === 0 && !batch.refused) {
		batch.accept?.();
		if (needsLiveReader.has(batch)) {
			batch.accept = undefined;
			if (awaitingSurvivor.has(batch)) return false;
			awaitingSurvivor.add(batch);
			const store = saves;
			const waiting = (active?: BlockRead) => !!store && store === saves && reads.get(pageId) === batch &&
				!!batch.edit && !batch.refused && needsLiveReader.has(batch) &&
				(active ? batch.active.has(active) : !batch.active.size);
			reader?.resume?.(waiting).catch((err) => console.error("[handwriting] a block read could not resume", pageId, err));
			return false;
		}
		if (batch.refused || reads.get(pageId) !== batch || batch.active.size) return false;
		const next = live.get(pageId);
		if (batch.edit && next && saves) {
			try {
				saves(next.notePath?.() ?? next.sourcePath, true).schedule(pageId, next.page);
			} catch (err) {
				console.error("[handwriting] a handwriting block change could not be saved", pageId, err);
			}
		}
		reads.delete(pageId);
		for (const [line, step] of batch.unproved ?? []) {
			if (!step) continue;
			let steps = removedSteps.get(pageId);
			if (!steps) removedSteps.set(pageId, (steps = new Map<string, RemovedSteps>()));
			if (!steps.has(line)) steps.set(line, step);
		}
		if (next) forgetReturned(pageId, next.page);
		for (const op of batch.held ?? []) peerStep(op);
	}
	return !older;
}

function blockWriter(pageId: string, store: BlockSaves | (() => BlockSaves), base: PageData): BlockSaves {
	const batch = reads.get(pageId);
	if (!batch) return typeof store === "function" ? store() : store;
	return {
		schedule() {
			batch.edit ??= { count: blockChangeCount(pageId), base };
			for (const read of batch.active) {
				if (readerAtEdit.get(read)?.()) needsLiveReader.add(batch);
			}
		},
	};
}

export interface BlockRead {
	count: number;
	base: PageData | undefined;
}

export function blockReadStart(pageId: string, shown: PageData | undefined): BlockRead {
	return { count: blockChangeCount(pageId), base: live.get(pageId)?.page ?? shown };
}

export function blockPageRead(pageId: string, page: PageData, read: BlockRead): boolean {
	const batch = reads.get(pageId);
	const was = live.get(pageId);
	if (!was || blockChangeCount(pageId) === read.count) {
		if (was) carryVersions(new Map(was.page.strokes.map((s) => [s.id, s])), page.strokes);
		retireReused(pageId, page);
		forgetReturned(pageId, page);
		live.set(pageId, { ...was, page, rowUnits: was?.rowUnits });
		drawEverywhere(pageId, page);
		return false;
	}
	if (saves === null || was.rowUnits === undefined) return true;
	const started = new Map(read.base?.strokes.map((s) => [s.id, s]));
	const ours = new Map(was.page.strokes.map((s) => [s.id, s]));
	const pageIds = new Set(page.strokes.map((s) => s.id));

	const joined: InkStroke[] = [];
	let conflict = false;
	let fileRight = 0;
	let restoredWidth = 0;
	const inserted = was.page.strokes.some((s) => !started.has(s.id));
	const separate = cutClashes(started, page.strokes, ours, inserted, (id) => batch?.restored.has(id));
	if (separate) conflict = true;
	for (const incoming of page.strokes) {
		const before = started.get(incoming.id);
		const local = ours.get(incoming.id);
		if (!before && separate) continue;
		if (before && !local) {
			if (!sameInk(before, incoming)) conflict = true;
			continue;
		}
		if (local && (!before || !sameInk(before, local))) {
			if ((!before || !sameInk(before, incoming)) && !sameInk(local, incoming)) conflict = true;
			joined.push(local);
			const stand = restored.get(local);
			if (stand) restoredWidth = Math.max(restoredWidth, restoredEdge(stand, was.rowUnits, was.page.blockBox?.width ?? 0));
		} else {
			joined.push(incoming);
			const right = incoming.bbox.x + incoming.bbox.width;
			if (Number.isFinite(right)) fileRight = Math.max(fileRight, right);
		}
	}
	const below = new Map<string | undefined, InkStroke[]>();
	let anchor: string | undefined;
	for (let i = was.page.strokes.length - 1; i >= 0; i--) {
		const s = was.page.strokes[i]!;
		const before = started.get(s.id);
		if (pageIds.has(s.id) && (!separate || before)) {
			anchor = s.id;
		} else if (!before || !sameInk(before, s) || batch?.restored.has(s.id)) {
			const group = below.get(anchor);
			if (group) group.push(s);
			else below.set(anchor, [s]);
		}
	}
	const ordered: InkStroke[] = [];
	const insert = (key?: string): void => {
		const group = below.get(key);
		if (group) for (let i = group.length - 1; i >= 0; i--) ordered.push(group[i]!);
	};
	for (const s of joined) {
		insert(s.id);
		ordered.push(s);
	}
	insert();
	const mine = was.page.blockBox?.locked === true;
	let onto = page;
	let fields: PageData["unknownByObject"] | undefined;
	for (const stroke of ordered) {
		const own = was.page.unknownByObject[stroke.id];
		if (ours.get(stroke.id) !== stroke || !own) continue;
		fields ??= Object.assign(Object.create(null) as PageData["unknownByObject"], page.unknownByObject);
		fields[stroke.id] = { ...own, ...page.unknownByObject[stroke.id] };
	}
	if (page.blockBox && batch?.locks.length) {
		let lock = page.blockBox.locked === true;
		for (const on of batch.locks) lock = on === "toggle" ? !lock : on;
		const kept = page.blockBox.locked && batch.locks.every((on) => on === true);
		const fitFile = !lock && !page.blockBox.locked && read.base?.strokes === was.page.strokes;
		const box = { ...(kept || fitFile ? page.blockBox : was.page.blockBox ?? page.blockBox) };
		if (lock) box.locked = true;
		else delete box.locked;
		onto = { ...page, blockBox: box };
	} else if (page.blockBox && mine !== (read.base?.blockBox?.locked === true) && mine !== (page.blockBox.locked === true)) {
		const box = mine && was.page.blockBox ? { ...was.page.blockBox } : { ...page.blockBox };
		if (mine) box.locked = true;
		else delete box.locked;
		onto = { ...page, blockBox: box };
	}
	if (fields) onto = { ...onto, unknownByObject: fields };
	let next: PageData;
	try {
		const ask = saves;
		const target = () => ask(was.notePath?.() ?? was.sourcePath, true);
		const liveWidth = was.page.blockBox?.width ?? 0;
		const limit = Math.max(was.cap ?? 0, liveWidth);
		const box = onto.blockBox;
		const room = batch && fileRight > 0 ? BLOCK_EMPTY_ROWS * was.rowUnits : 0;
		const width = Math.max(limit, fileRight + room);
		if (box && box.madeWidth !== undefined && !box.locked && was.page.blockBox && box.width > width) {
			onto = { ...onto, blockBox: { ...box, width: Math.max(width, box.madeWidth) } };
		}
		const floor = box?.locked ? 0 : Math.min(liveWidth, restoredWidth);
		next = saveBlockStrokes(withWidthFloor(blockWriter(pageId, target, page), floor), pageId, onto, ordered, was.rowUnits, limit);
	} catch (err) {
		console.error("[handwriting] a handwriting block read again could not be joined", pageId, err);
		if (batch) batch.refused = true;
		return true;
	}
	carryVersions(ours, ordered);
	retireReused(pageId, next);
	forgetReturned(pageId, next);
	live.set(pageId, { ...was, page: next });
	changes.set(pageId, blockChangeCount(pageId) + 1);
	drawEverywhere(pageId, next);
	return conflict;
}

export function liveBlockPage(pageId: string): PageData | undefined {
	return live.get(pageId)?.page;
}

export function blockEditWaitingOn(pageId: string): boolean {
	return reads.get(pageId)?.edit !== undefined;
}

export function takeBlockPage(pageId: string, page: PageData): void {
	const was = live.get(pageId);
	if (!was) return;
	live.set(pageId, { ...was, page });
	changes.set(pageId, blockChangeCount(pageId) + 1);
	drawEverywhere(pageId, page);
}

serveForkBlockSession({ busy: (id) => blockContactDown(id) || blockEditWaitingOn(id), count: blockChangeCount, take: takeBlockPage });

export function forgetBlockPage(pageId: string): void {
	live.delete(pageId);
	leftAt.delete(pageId);
	peerRemoved.delete(pageId);
	removedSteps.delete(pageId);
}

export function drawBlockChanges(pageId: string, redraw: (page: PageData) => void): () => void {
	let set = drawn.get(pageId);
	if (!set) {
		set = new Set();
		drawn.set(pageId, set);
	}
	set.add(redraw);
	const own = set;
	return () => {
		own.delete(redraw);
		if (own.size === 0 && drawn.get(pageId) === own) drawn.delete(pageId);
	};
}

function drawEverywhere(pageId: string, page: PageData): void {
	for (const redraw of [...(drawn.get(pageId) ?? [])]) redraw(page);
}

export function showBlockStrokes(pageId: string, base: PageData, strokes: InkStroke[]): void {
	drawEverywhere(pageId, { ...(live.get(pageId)?.page ?? base), strokes });
}

export function changeBlockStrokes(
	pageId: string,
	change: (strokes: InkStroke[]) => InkStroke[] | null,
	base?: PageData,
	rowUnits?: number,
	cap?: number,
	sourcePath?: string,
	scaled = false
): PageData | null {
	return changeStrokes(pageId, change, base, rowUnits, cap, false, sourcePath, scaled);
}

interface Stand {
	x: number;
	y: number;
	left: number;
	top: number;
	right: number;
	bottom: number;
}

function standOf(s: InkStroke): Stand {
	const m = moveMark(s);
	return { x: m.x, y: m.y, left: s.bbox.x, top: s.bbox.y, right: s.bbox.x + s.bbox.width, bottom: s.bbox.y + s.bbox.height };
}

function sameStand(a: Stand, b: Stand): boolean {
	const edgeSlack = BLOCK_MOVE_MARK_SLACK + 0.001;
	const near = (p: number, q: number) => Math.abs(p - q) <= edgeSlack;
	return sameMark(a, b) && near(a.left, b.left) && near(a.top, b.top) && near(a.right, b.right) && near(a.bottom, b.bottom);
}

let restored = new WeakMap<InkStroke, Stand>();

function versionOf(s: InkStroke): Stand {
	return restored.get(s) ?? standOf(s);
}

function carryVersions(known: ReadonlyMap<string, InkStroke>, after: readonly InkStroke[]): void {
	for (const s of after) {
		const prior = known.get(s.id);
		if (!prior || prior === s) continue;
		const version = restored.get(prior);
		if (version && sameStand(standOf(prior), standOf(s))) restored.set(s, version);
	}
}

function holdsVersion(others: ReadonlyMap<string, InkStroke>, s: InkStroke): boolean {
	const o = others.get(s.id);
	return o !== undefined && sameStand(standOf(o), standOf(s));
}

const leftAt = new Map<string, Map<string, Array<{ stand: Stand; width: number }>>>();

function recordOf(records: Array<{ stand: Stand; width: number }> | undefined, s: InkStroke): { stand: Stand; width: number } | undefined {
	const stand = versionOf(s);
	return records?.find((r) => sameStand(r.stand, stand));
}

function restoredEdge(stand: Stand, rows: number, width: number): number {
	const want = stand.right + BLOCK_EMPTY_ROWS * rows;
	return Math.round(want * 100) / 100 === width ? width : Math.min(want, width);
}

function backFloor(pageId: string, before: readonly InkStroke[], after: readonly InkStroke[], rows: number): number {
	const had = new Map(before.map((s) => [s.id, s]));
	const records = leftAt.get(pageId);
	let floor = 0;
	for (const s of after) {
		if (holdsVersion(had, s)) continue;
		const record = recordOf(records?.get(s.id), s);
		if (!record) continue;
		const edge = restoredEdge(record.stand, rows, record.width);
		if (Number.isFinite(edge) && edge > floor) floor = edge;
	}
	return floor;
}

function noteLeft(pageId: string, before: readonly InkStroke[], after: readonly InkStroke[], width: number | undefined): void {
	const now = new Map(after.map((s) => [s.id, s]));
	const had = new Map(before.map((s) => [s.id, s]));
	carryVersions(had, after);
	let records = leftAt.get(pageId);
	for (const s of after) {
		if (had.get(s.id) !== s) localVersions.set(s, { pageId, stroke: s, move: singleMoves.get(s) });
		if (holdsVersion(had, s)) continue;
		const list = records?.get(s.id);
		const r = recordOf(list, s);
		if (list && r) list.splice(list.indexOf(r), 1);
	}
	if (width === undefined || !Number.isFinite(width) || width <= 0) return;
	for (const s of before) {
		if (holdsVersion(now, s)) continue;
		if (!records) leftAt.set(pageId, (records = new Map<string, Array<{ stand: Stand; width: number }>>()));
		let list = records.get(s.id);
		if (!list) records.set(s.id, (list = []));
		const r = recordOf(list, s);
		if (r) r.width = width;
		else list.push({ stand: versionOf(s), width });
	}
}

function withWidthFloor(store: BlockSaves, floor: number): BlockSaves {
	if (floor <= 0) return store;
	return {
		schedule(id, next) {
			const box = next.blockBox;
			if (box && !box.locked && box.width < floor) {
				next.blockBox = { ...box, width: floor, madeWidth: blockMadeWidth(box) };
			}
			store.schedule(id, next);
		},
	};
}

function changeStrokes(
	pageId: string,
	change: (strokes: InkStroke[]) => InkStroke[] | null,
	base: PageData | undefined,
	rowUnits: number | undefined,
	cap: number | undefined,
	inkFloor: boolean,
	sourcePath?: string,
	scaled = false
): PageData | null {
	const was = live.get(pageId);
	const page = was?.page ?? base;
	const rows = rowUnits !== undefined && Number.isFinite(rowUnits) && rowUnits > 0 ? rowUnits : was?.rowUnits;
	const capNow = cap !== undefined && cap > 0 ? cap : was?.cap;
	if (!isBlockPageId(pageId) || saves === null || !page || rows === undefined) {
		console.warn("[handwriting] a handwriting block change was dropped: no store, page or row height", pageId);
		return null;
	}
	const batch = reads.get(pageId);
	if (batch?.refused) return null;
	const strokes = change(page.strokes.slice());
	if (strokes === null) return null;
	const floor = inkFloor ? backFloor(pageId, page.strokes, strokes, rows) : 0;
	const fitCap = floor > (capNow ?? 0) ? floor : capNow;
	const kept = scaled && page.blockBox !== undefined && capNow !== undefined && page.blockBox.width > capNow - 0.01 ? page.blockBox.width : 0;
	let next: PageData;
	let target: BlockSaves;
	try {
		if (!mayWriteBlock(pageId, sourcePath)) return null;
		target = saves(sourcePath, false);
		next = saveBlockStrokes(withWidthFloor(blockWriter(pageId, target, page), Math.max(floor, kept)), pageId, page, strokes, rows, fitCap);
	} catch (err) {
		console.error("[handwriting] a handwriting block change could not be saved", pageId, err);
		return null;
	}
	if (batch && inkFloor) {
		const present = new Set(page.strokes.map((s) => s.id));
		for (const stroke of strokes) if (!present.has(stroke.id)) batch.restored.add(stroke.id);
	}
	forgetReturned(pageId, next);
	if (peerRemoved.has(pageId)) for (const stroke of strokes) peerRemoved.get(pageId)?.delete(stroke.id);
	noteLeft(pageId, page.strokes, strokes, page.blockBox?.width);
	live.set(pageId, { page: next, rowUnits: rows, cap: capNow, sourcePath, notePath: target.notePath });
	changes.set(pageId, blockChangeCount(pageId) + 1);
	drawEverywhere(pageId, next);
	return next;
}

export function setBlockLock(
	pageId: string,
	on: boolean | "toggle",
	base?: PageData,
	rowUnits?: number,
	cap?: number | (() => number | null | undefined),
	sourcePath?: string
): boolean {
	if (!isBlockPageId(pageId) || saves === null || !mayWriteBlock(pageId, sourcePath) || reads.get(pageId)?.refused) return false;
	afterBlockContact(pageId, () => {
		const was = live.get(pageId);
		const page = was?.page ?? base;
		const box = page?.blockBox;
		if (saves === null || !page || !box || reads.get(pageId)?.refused) return;
		const lock = on === "toggle" ? box.locked !== true : on;
		if ((box.locked === true) === lock) return;
		const rows = rowUnits !== undefined && Number.isFinite(rowUnits) && rowUnits > 0 ? rowUnits : was?.rowUnits;
		const capAsked = typeof cap === "function" ? cap() : cap;
		const capNow = capAsked != null && capAsked > 0 ? capAsked : was?.cap;
		const fitted = rows === undefined ? null : lock ? { ...box, locked: true as const } : unlockedBlockBox(box, page.strokes, rows, capNow);
		if (fitted === null) {
			console.warn("[handwriting] a handwriting block's size lock was not changed: no row height", pageId);
			return;
		}
		const next: PageData = { ...page, blockBox: fitted };
		if (!mayWriteBlock(pageId, sourcePath)) return;
		const target = saves(sourcePath, false);
		reads.get(pageId)?.locks.push(on);
		blockWriter(pageId, target, page).schedule(pageId, next);
		live.set(pageId, { page: next, rowUnits: rows, cap: capNow, sourcePath, notePath: target.notePath });
		changes.set(pageId, blockChangeCount(pageId) + 1);
		drawEverywhere(pageId, next);
	});
	return true;
}

export function blockSizeLocked(pageId: string, shown?: PageData): boolean {
	return (live.get(pageId)?.page ?? shown)?.blockBox?.locked === true;
}

function putAt(list: InkStroke[], strokes: readonly InkStroke[], at: readonly number[] | undefined): InkStroke[] {
	if (!at || at.length !== strokes.length) return [...list, ...strokes];
	const order = strokes.map((s, i) => ({ s, at: at[i]! })).sort((a, b) => a.at - b.at);
	for (const { s, at: k } of order) list.splice(Math.min(Math.max(k, 0), list.length), 0, s);
	return list;
}

const cutFrom = new WeakMap<InkOp, ReadonlyMap<string, string>>();

export function eraseInto(list: InkStroke[], op: InkOp): InkStroke[] | null {
	if (op.type !== "replace") return null;
	const now = new Map(list.map((s) => [s.id, s]));
	const cut = new Map<string, InkStroke[]>();
	for (const s of op.removed) {
		const there = now.get(s.id);
		if (there && (there === s || savedAsStep(op.path, [there], [s]))) cut.set(s.id, []);
	}
	const from = cutFrom.get(op);
	for (const piece of op.inserted) {
		const source = from?.get(piece.id);
		if (source !== undefined) cut.get(source)?.push(piece);
	}
	const after = list.flatMap((s) => {
		const own = cut.get(s.id);
		if (own) cut.set(s.id, []);
		return own ?? [s];
	});
	const done = blockEraseOp(op.path, list, after);
	if (!done) return null;
	Object.assign(op, done);
	return after;
}

export function movedStroke(s: InkStroke, dx: number, dy: number): InkStroke {
	return {
		...s,
		points: s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
		bbox: { x: s.bbox.x + dx, y: s.bbox.y + dy, width: s.bbox.width, height: s.bbox.height },
	};
}

export function blockMoveShapes(strokes: readonly InkStroke[], dx: number, dy: number): { before: StrokeShape[]; after: StrokeShape[] } {
	const shape = (s: InkStroke): StrokeShape => ({ points: s.points.map((p) => ({ ...p })), width: s.width, bbox: { ...s.bbox } });
	return { before: strokes.map(shape), after: strokes.map((s) => shape(movedStroke(s, dx, dy))) };
}

export function moveMark(s: { readonly points: ReadonlyArray<{ x: number; y: number }>; readonly bbox: { x: number; y: number } }): { x: number; y: number } {
	const p = s.points[0];
	return p ? { x: p.x, y: p.y } : { x: s.bbox.x, y: s.bbox.y };
}

export const BLOCK_MOVE_MARK_SLACK = 0.005 + 1e-6;

function moveTarget(pageId: string, s: InkStroke, mark: { x: number; y: number }, dx: number, dy: number): Stand | undefined {
	const v = versionOf(s);
	if (!sameMark(v, mark)) return;
	const target = {
		x: v.x + dx, y: v.y + dy,
		left: v.left + dx, right: v.right + dx,
		top: v.top + dy, bottom: v.bottom + dy,
	};
	return leftAt.get(pageId)?.get(s.id)?.find((r) => sameStand(r.stand, target))?.stand;
}

export function blockMoveInto(
	list: InkStroke[],
	strokeIds: readonly string[],
	dx: number,
	dy: number,
	from?: ReadonlyArray<{ x: number; y: number }>
): InkStroke[] | null {
	return moveInto(list, strokeIds, dx, dy, from);
}

function moveInto(
	list: InkStroke[],
	strokeIds: readonly string[],
	dx: number,
	dy: number,
	from: ReadonlyArray<{ x: number; y: number }> | undefined,
	pageId?: string,
	to?: readonly StrokeShape[]
): InkStroke[] | null {
	if (to && to.length !== strokeIds.length) return null;
	const at = new Map(list.map((s) => [s.id, s]));
	const targets = new Map<string, Stand | undefined>();
	for (let i = 0; i < strokeIds.length; i++) {
		const s = at.get(strokeIds[i]!);
		if (!s) return null;
		const mark = from?.[i];
		const target = pageId && mark ? moveTarget(pageId, s, mark, dx, dy) : undefined;
		if (mark && !target && !sameMark(moveMark(s), mark)) return null;
		targets.set(s.id, target);
	}
	const shapes = to && new Map(strokeIds.map((id, i) => [id, to[i]!]));
	return list.map((s) => {
		if (!targets.has(s.id)) return s;
		const shape = shapes?.get(s.id);
		const moved = shape
			? { ...s, points: shape.points.map((p) => ({ ...p })), width: shape.width, bbox: { ...shape.bbox } }
			: movedStroke(s, dx, dy);
		if (strokeIds.length === 1) {
			const source = localVersions.get(s);
			if (pageId === undefined) {
				singleMoves.set(moved, { ids: strokeIds, original: source?.stroke ?? s, dx, dy });
			} else if (source?.pageId === pageId && source.move?.ids === strokeIds) {
				const move = source.move;
				if (dx === -move.dx && dy === -move.dy) singleMoves.set(moved, { ...move, dx, dy, undone: !move.undone });
			}
		}
		const version = targets.get(s.id);
		if (version) restored.set(moved, version);
		return moved;
	});
}

function sameMark(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
	return Math.abs(a.x - b.x) <= BLOCK_MOVE_MARK_SLACK && Math.abs(a.y - b.y) <= BLOCK_MOVE_MARK_SLACK;
}

export function blockShapeInto(
	list: InkStroke[],
	strokeIds: readonly string[],
	from: readonly StrokeShape[],
	to: readonly StrokeShape[]
): InkStroke[] | null {
	const at = new Map(list.map((s) => [s.id, s]));
	for (let i = 0; i < strokeIds.length; i++) {
		const s = at.get(strokeIds[i]!);
		const was = from[i];
		if (!s || !was || !to[i] || !sameMark(moveMark(s), moveMark(was))) return null;
	}
	const shapes = new Map(strokeIds.map((id, i) => [id, to[i]!]));
	return list.map((s) => {
		const shape = shapes.get(s.id);
		return shape ? { ...s, points: shape.points.map((p) => ({ ...p })), width: shape.width, bbox: { ...shape.bbox } } : s;
	});
}

export function blockRecolourInto(list: InkStroke[], strokeIds: readonly string[], from: readonly string[], to: readonly string[]): InkStroke[] | null {
	if (!recolourStands(list, strokeIds, from)) return null;
	const colours = new Map(strokeIds.map((id, i) => [id, to[i]!]));
	return list.map((s) => {
		const color = colours.get(s.id);
		return color === undefined ? s : { ...s, color };
	});
}

interface SingleMove {
	undone?: boolean;
	ids: readonly string[];
	original: InkStroke;
	dx: number;
	dy: number;
}

interface LocalVersion {
	pageId: string;
	stroke: InkStroke;
	move?: SingleMove;
}

let singleMoves = new WeakMap<InkStroke, SingleMove>();
let localVersions = new WeakMap<InkStroke, LocalVersion>();
const peerRemoved = new Map<string, Map<string, LocalVersion>>();

interface RemovedSteps {
	source: LocalVersion;
	saved: string;
	consumed?: WeakSet<object>;
	addition?: boolean;
}

const removedSteps = new Map<string, Map<string, RemovedSteps>>();

function savedLine(page: PageData, stroke: InkStroke): string {
	const line = emptyPage(page.pageId);
	line.strokes = [stroke];
	line.unknownByObject = page.unknownByObject;
	return serializePage(line, page.schemaVersion);
}

function savedAsStep(pageId: string, list: readonly InkStroke[], mine: readonly InkStroke[]): boolean {
	const page = live.get(pageId)?.page;
	if (!page) return false;
	const now = new Map(list.map((s) => [s.id, s]));
	return mine.every((s) => {
		const there = now.get(s.id);
		return there !== undefined && (there === s || savedLine(page, there) === savedLine(page, s));
	});
}

function retiredStep(id: string, before: PageData, s: InkStroke): RemovedSteps | undefined {
	const source = localVersions.get(s);
	if (source?.pageId !== id) return;
	const consumed = source.move?.undone ? new WeakSet<object>([source.move.ids]) : undefined;
	return { source, saved: savedLine(before, s), consumed };
}

function noteTaken(id: string, batch: BlockReads, shown: PageData | undefined): void {
	const now = live.get(id)?.page;
	if (!shown || !now || now === shown) return;
	const stays = new Set(now.strokes.map((s) => s.id));
	for (const s of shown.strokes) {
		if (!stays.has(s.id)) (batch.unproved ??= new Map()).set(s.id, retiredStep(id, shown, s));
	}
}

function retireReused(id: string, page: PageData): void {
	const unproved = reads.get(id)?.unproved;
	if (!unproved?.size) return;
	for (const s of page.strokes) {
		const step = unproved.get(s.id);
		if (!step) continue;
		let steps = removedSteps.get(id);
		if (!steps) removedSteps.set(id, (steps = new Map<string, RemovedSteps>()));
		steps.set(s.id, step);
		unproved.delete(s.id);
	}
}

function forgetReturned(id: string, page: PageData): void {
	const steps = removedSteps.get(id);
	if (!steps || page.pageId !== id || page.surface !== "block") return;
	for (const stroke of page.strokes) {
		const prior = steps.get(stroke.id);
		if (prior && prior.saved === savedLine(page, stroke)) {
			localVersions.set(stroke, prior.source);
			steps.delete(stroke.id);
		}
	}
	if (!steps.size) removedSteps.delete(id);
}

function followSavedStrokes(id: string, before: PageData, after: PageData, sizeOnly: boolean): Map<string, InkStroke> | undefined {
	const previous = new Map(before.strokes.map((s) => [s.id, s]));
	if (before.pageId !== id || after.pageId !== id || before.surface !== "block" || after.surface !== "block" ||
		previous.size !== before.strokes.length || new Set(after.strokes.map((s) => s.id)).size !== after.strokes.length) return;
	if (sizeOnly) {
		const retained = after.strokes.filter((s) => previous.has(s.id));
		if (before.strokes.some((s, i) => retained[i]?.id !== s.id)) return;
	}
	if (before.schemaVersion === after.schemaVersion) {
		for (const s of after.strokes) {
			const prior = previous.get(s.id);
			if (!prior || prior === s) continue;
			const source = localVersions.get(prior);
			if (source?.pageId === id && sameInk(prior, s) && savedLine(before, prior) === savedLine(after, s)) {
				localVersions.set(s, source);
			}
		}
	}
	return previous;
}

function notePeerRemoval(id: string, before: PageData, after: PageData): void {
	const previous = followSavedStrokes(id, before, after, false);
	if (!previous) {
		peerRemoved.delete(id);
		return;
	}
	if (after.strokes.some((s) => !previous.has(s.id))) {
		peerRemoved.delete(id);
		return;
	}
	const absent = new Map<string, LocalVersion>(peerRemoved.get(id));
	for (const s of after.strokes) {
		previous.delete(s.id);
		absent.delete(s.id);
	}
	for (const s of previous.values()) {
		const step = retiredStep(id, before, s);
		if (!step) continue;
		absent.set(s.id, step.source);
		let steps = removedSteps.get(id);
		if (!steps) removedSteps.set(id, (steps = new Map<string, RemovedSteps>()));
		steps.set(s.id, step);
	}
	if (absent.size) peerRemoved.set(id, absent);
	else peerRemoved.delete(id);
}

function peerStep(op: InkOp): boolean | undefined {
	const page = live.get(op.path)?.page;
	if (!saves || !page || page.surface !== "block" || page.pageId !== op.path) return;
	if (op.type !== "move" && op.type !== "add" && op.type !== "remove") return;
	const payload = op.type === "move" ? op.strokeIds : op.strokes;
	if (payload.length !== 1) return;
	const id = op.type === "move" ? op.strokeIds[0]! : op.strokes[0]!.id;
	const steps = removedSteps.get(op.path)?.get(id);
	if (!steps) return;

	if (steps.consumed?.has(payload)) return true;
	const lost = steps.source;
	const move = lost.move;
	if (op.type === "move") {
		if (!move || steps.consumed || move.ids !== op.strokeIds || op.from?.length !== 1 ||
			op.dx !== -move.dx || op.dy !== -move.dy) return;
	} else {
		if (op.type !== "remove" || steps.addition) return;
		if ((move?.original ?? lost.stroke) !== op.strokes[0]) return;
	}
	const current = peerRemoved.get(op.path)?.get(id);
	if ((current && current !== lost) ||
		(op.type === "remove" && move && !steps.consumed?.has(move.ids))) {
		return page.strokes.some((s) => s.id === id) ? false : undefined;
	}
	steps.consumed ??= new WeakSet<object>();
	steps.consumed.add(payload);
	if (op.type === "remove") steps.addition = true;
	return true;
}

function stepIds(op: InkOp): readonly string[] {
	switch (op.type) {
		case "add":
		case "remove":
			return op.strokes.map((s) => s.id);
		case "replace":
			return [...op.removed, ...op.inserted].map((s) => s.id);
		case "move":
		case "transform":
		case "recolour":
			return op.strokeIds;
		default:
			return [];
	}
}

export interface BinnedBlock {
	gone: boolean;
	refused?: () => void;
}

const binnedBlocks = new Map<string, BinnedBlock>();

export function binBlock(pageId: string): void {
	binnedBlocks.set(pageId, { gone: false });
}

export function binBlockEnded(pageId: string, gone: boolean): void {
	const bin = binnedBlocks.get(pageId);
	if (bin === undefined) return;
	if (gone) {
		binnedBlocks.set(pageId, { gone: true });
		return;
	}
	binnedBlocks.delete(pageId);
	try {
		bin.refused?.();
	} catch (err) {
		console.error("[handwriting] a handwriting block change could not be saved", pageId, err);
	}
}

export function binnedBlock(pageId: string): BinnedBlock | undefined {
	return binnedBlocks.get(pageId);
}

export function binnedBlockBack(pageId: string, bin: BinnedBlock | undefined): void {
	if (bin?.gone && binnedBlocks.get(pageId) === bin) binnedBlocks.delete(pageId);
}

const OUT_KEY = Symbol.for("handwriting.blockHistoryOut");
const keptAcrossLoads = (typeof window === "undefined" ? {} : window) as unknown as Record<symbol, WeakMap<object, boolean> | undefined>;
const outByStep = (keptAcrossLoads[OUT_KEY] ??= new WeakMap<object, boolean>());

export function applyBlockInkOp(op: InkOp, beforeEdit?: (pageId: string) => void): boolean {
	if (!isBlockInkOp(op)) return false;
	if ((op.type === "add" || op.type === "remove") && !outByStep.has(op.strokes)) outByStep.set(op.strokes, op.type === "add");
	const source = op.historyIdentity === undefined ? undefined : inlineInk.pathForHistoryIdentity(op.historyIdentity) ?? undefined;
	if (isMovedDraftId(op.path)) return true;
	if (!mayWriteBlock(op.path, source)) return false;
	if (binnedBlock(op.path)) return true;
	beforeEdit?.(op.path);
	applyBlockStep(op, source);
	return true;
}

function applyBlockStep(op: InkOp, source: string | undefined): boolean {
	const pageId = op.path;
	if (fromBeforeWrite(op)) return true;
	const batch = reads.get(pageId);
	if (batch?.refused) return true;
	const unproved = batch?.unproved;
	if (batch && unproved?.size && stepIds(op).some((id) => unproved.has(id))) {
		(batch.held ??= []).push(op);
		return true;
	}
	const handled = peerStep(op);
	if (handled !== undefined) return handled;
	const step = (change: (strokes: InkStroke[]) => InkStroke[] | null): boolean => {
		if (changeStrokes(pageId, change, undefined, undefined, undefined, true, source) === null) return false;
		if (op.type === "add" || op.type === "remove") outByStep.set(op.strokes, op.type === "remove");
		return true;
	};
	switch (op.type) {
		case "add":
			if (!outByStep.get(op.strokes)) return false;
			return step((list) => {
				const have = new Set(list.map((s) => s.id));
				if (op.strokes.some((s) => have.has(s.id))) return null;
				return putAt(list, op.strokes, op.indices);
			});
		case "remove":
			return step((list) => {
				if (!savedAsStep(pageId, list, op.strokes)) return null;
				const take = new Set(op.strokes.map((s) => s.id));
				const kept = list.filter((s) => !take.has(s.id));
				return kept.length === list.length - take.size ? kept : null;
			});
		case "replace":
			return step((list) => {
				if (!savedAsStep(pageId, list, op.removed)) return null;
				const take = new Set(op.removed.map((s) => s.id));
				const kept = list.filter((s) => !take.has(s.id));
				if (kept.length !== list.length - take.size) return null;
				const have = new Set(kept.map((s) => s.id));
				if (op.inserted.some((s) => have.has(s.id))) return null;
				return putAt(kept, op.inserted, op.insertedAt);
			});
		case "move":
			if (op.strokeIds.length === 0) return false;
			return step((list) => moveInto(list, op.strokeIds, op.dx, op.dy, op.from, pageId, op.after));
		case "transform":
			if (op.strokeIds.length === 0) return false;
			return step((list) => blockShapeInto(list, op.strokeIds, op.before, op.after));
		case "recolour":
			if (op.strokeIds.length === 0) return false;
			return step((list) => blockRecolourInto(list, op.strokeIds, op.before, op.after));
		default:
			return false;
	}
}

export function blockEraseOp(
	pageId: string,
	before: readonly InkStroke[],
	after: readonly InkStroke[],
	sources?: ReadonlyMap<string, string>
): InkOp | null {
	const afterIds = new Set(after.map((s) => s.id));
	const beforeIds = new Set(before.map((s) => s.id));
	const removed: InkStroke[] = [];
	const removedAt: number[] = [];
	before.forEach((s, i) => {
		if (!afterIds.has(s.id)) {
			removed.push(s);
			removedAt.push(i);
		}
	});
	const inserted: InkStroke[] = [];
	const insertedAt: number[] = [];
	after.forEach((s, i) => {
		if (!beforeIds.has(s.id)) {
			inserted.push(s);
			insertedAt.push(i);
		}
	});
	if (removed.length === 0 && inserted.length === 0) return null;
	const op: InkOp = { type: "replace", path: pageId, pageId, removed, removedAt, inserted, insertedAt };
	if (sources) cutFrom.set(op, sources);
	return op;
}
