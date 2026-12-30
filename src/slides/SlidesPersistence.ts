import type { SlideEdit, SlideInkState, SlideRecorder, SlideRecovery } from "./SlidesRecovery";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import type { InkStroke } from "../ink/Stroke";
import { emptyPage, type PageData } from "../model/PageData";
import { forkFromAdoption, recordFork } from "../persistence/ForkResolution";
import type { ExternalAdoptionPrep, LoadResult, PreparedExternalAdoption } from "../persistence/PageStore";
import {
	deckSectionText,
	keptSlides,
	normaliseSectionText,
	noteMatchesDeck,
	noteMatchKind,
	pageOfSlide,
	remapSlides,
	remapStrokes,
	renderedNoteText,
	sectionHash,
	slideOfPage,
	slidesSidecarId,
	splitSlideSections,
	type StoredSlide,
} from "./SlidesSections";
import { installMethods } from "../inline/InstallMethods";
import { log, type SlidesDeck } from "./SlidesInkSurface";
import { tl } from "../i18n/tl";
import { timerHost } from "../util/RuntimeScheduler";

declare module "./SlidesInkSurface" {
	interface SlidesDeck {
		startInitialLoad(): Promise<void>;
		loadSidecar(): Promise<void>;
		finishLoad(): void;
		adoptSidecar(sidecarId: string, replaceAdopted?: boolean, keepErased?: boolean, noFile?: () => void, road?: ReloadRoad): Promise<{ remapped: number; hashesChanged: number } | null>;
		noteMemoryOnly(why: string, plain?: string, notice?: string): void;
		persist(): void;
		snapshot(): PageData | null;
		save(immediate: boolean): void;
		noticeSaveFailure(): void;
		noticeReadOnly(message: string): void;
		noticeTransient(): void;
		stale(): boolean;
		inFlightWork(): Promise<unknown>[];
		reloadCandidateSidecarId(): string | null;
		reloadExternal(sidecarId: string): Promise<boolean>;
		strokeFingerprint(): string;
		noteIdChanged(path: string, wasLocked: boolean, known?: string, keepHeld?: boolean, slidesTaken?: boolean): void;
		followPageId(pageId: string): void;
		carryOwnStrokes(pageId?: string, dropAll?: boolean): void;
		handOverInk(sidecarId: string, landed: boolean): void;
		receiveInk(ink: HandedInk): void;
		takeHandedInk(): boolean;
		liftHeld(): boolean;
		readOwedLift(): Promise<void>;
	}
}

export interface HandedInk {
	sidecarId: string;
	strokes: InkStroke[];
	dropped: string[];
	landed: boolean;
}

export type ReloadRoad = { read: LoadResult; repairAttempt?: DeckRepair } | { pairAgain: () => Promise<LoadResult | null> };

const handedInk = new WeakMap<SlidesDeck, HandedInk[]>();

const syncedInk = new WeakMap<SlidesDeck, Map<string, InkStroke>>();

const lastDrop = new WeakMap<SlidesDeck, { gone: InkStroke[]; anchors: Map<string, number> }>();

const liftOwed = new WeakSet<SlidesDeck>();

const liftNoticed = new WeakSet<SlidesDeck>();

const lockStood = new WeakSet<SlidesDeck>();
const lockEverStood = new WeakSet<SlidesDeck>();

const savedHere = new WeakMap<SlidesDeck, Set<string>>();

const readTook = new WeakMap<SlidesDeck, Set<string>>();

const closeReadTried = new WeakSet<SlidesDeck>();

const thrownReload = new WeakSet<SlidesDeck>();

const thrownSince = new WeakMap<SlidesDeck, number>();

const SYMBOL_CODES = /&(?:#\d{1,7}|#[xX][0-9A-Fa-f]{1,6}|[A-Za-z][A-Za-z0-9]*);/g;

function symbolCodeMiss(sections: readonly string[], deckTexts: readonly string[]): { slide: number; code: string } | null {
	let first: { slide: number; code: string } | null = null;
	for (let i = 0; i < sections.length; i++) {
		const shown = renderedNoteText(sections[i] ?? "");
		if (normaliseSectionText(shown) === "") continue;
		if (normaliseSectionText(deckTexts[i] ?? "") !== "") return null;
		const codes = shown.match(SYMBOL_CODES);
		if (!codes || normaliseSectionText(shown.replace(SYMBOL_CODES, "")) !== "") return null;
		first ??= { slide: i + 1, code: codes[0] };
	}
	return first;
}

function noticeLift(deck: SlidesDeck, message: string): void {
	if (liftNoticed.has(deck)) return;
	liftNoticed.add(deck);
	deck.host.notify(message);
}

function holdsUnsaved(deck: SlidesDeck): boolean {
	const synced = syncedInk.get(deck);
	let held = 0;
	for (const list of deck.strokes.values()) {
		for (const s of list) {
			if (!synced?.has(s.id)) return true;
			held++;
		}
	}
	return synced !== undefined && held !== synced.size;
}

function holdsSavedHere(deck: SlidesDeck): boolean {
	const saved = savedHere.get(deck);
	if (!saved || saved.size === 0) return false;
	for (const list of deck.strokes.values()) for (const s of list) if (saved.has(s.id)) return true;
	return false;
}

function keepSaved(deck: SlidesDeck, held: ReadonlySet<string>, file: readonly InkStroke[]): void {
	const saved = savedHere.get(deck);
	if (!saved || saved.size === 0) return;
	const fileIds = new Set(file.map((s) => s.id));
	const others = file.filter((r) => !held.has(r.id) && !saved.has(r.id));
	let kept = 0;
	let cut = 0;
	for (const list of deck.strokes.values()) {
		for (const s of list) {
			if (!saved.has(s.id) || fileIds.has(s.id)) continue;
			if (others.some((r) => pieceOf(r, s) || movedPieceOf(r, s))) {
				deck.adoptedIds.add(s.id);
				cut++;
			} else if (deck.adoptedIds.delete(s.id)) kept++;
		}
	}
	if (kept > 0) deck.dirty = true;
	if (kept + cut > 0) log(`lift read: ${kept} stroke(s) saved here and missing from the file kept, ${cut} cut by the other side left out`);
}

function keepOwnRemovals(deck: SlidesDeck, held: ReadonlySet<string>, file: readonly InkStroke[], erased: Set<string>): void {
	const saved = savedHere.get(deck);
	if (!saved || saved.size === 0) return;
	const took = readTook.get(deck);
	const fileIds = new Set(file.map((s) => s.id));
	let left = 0;
	for (const id of saved) {
		if (held.has(id) || took?.has(id) || !fileIds.has(id) || erased.has(id)) continue;
		erased.add(id);
		deck.adoptedIds.add(id);
		left++;
	}
	if (left > 0) log(`lift read: ${left} stroke(s) saved here and taken off the deck here left out`);
}

function noteReadTook(deck: SlidesDeck, held: ReadonlySet<string>): void {
	const saved = savedHere.get(deck);
	if (!saved || saved.size === 0) return;
	const now = new Set<string>();
	for (const list of deck.strokes.values()) for (const s of list) now.add(s.id);
	const took = readTook.get(deck) ?? new Set<string>();
	for (const id of saved) {
		if (now.has(id)) took.delete(id);
		else if (held.has(id)) took.add(id);
	}
	readTook.set(deck, took);
}

type SlideFile = import("obsidian").TFile;
const sourceFiles = new WeakMap<SlidesDeck, SlideFile>();
interface DeckRepair {
	origin: string;
	recorder?: SlideRecorder;
	expired?: boolean;
	ranks?: WeakMap<InkStroke, number>;
	nextRank?: number;
	projection?: CopyOrder;
	parents?: WeakMap<InkStroke, InkStroke>;
	marks: WeakMap<InkStroke, CopyMark>;
	next: number;
	file: SlideFile;
	source: string;
	destination?: { id: string; cloned: boolean; valid: () => boolean };
	wait: Promise<void>;
	release: () => void;
	following: boolean;
}
const repairs = new WeakMap<SlidesDeck, DeckRepair>();
const pendingDelivery = new WeakMap<SlidesDeck, DeckRepair>();
const privateEdits = new WeakMap<SlidesDeck, DeckRepair>();

export function hasPrivateSlides(deck: SlidesDeck): boolean {
	return privateEdits.has(deck);
}

const readingSources = new WeakMap<SlidesDeck, Map<SlideFile, DeckRepair | undefined>>();

export const slideRecordings = new Set<Promise<boolean>>();

export function closingSlidesAttempts(atQuit: boolean): () => void {
	const closing = new Set<DeckRepair>();
	const current = liveDeck();
	const decks = new Set(pathDecks);
	if (current) decks.add(current);
	for (const deck of decks) {
		if (!(deck.disposed || atQuit) || !(deck.dirty || deck.saveAfterLoad)) continue;
		const attempts = [repairs.get(deck), pendingDelivery.get(deck), ...readingSources.get(deck)?.values() ?? []];
		for (const repair of attempts) if (repair) closing.add(repair);
	}
	return () => {
		for (const repair of closing) {
			repair.expired = true;
			repair.release();
		}
	};
}

function activeRecording(deck: SlidesDeck): DeckRepair | undefined {
	const current = repairs.get(deck) ?? privateEdits.get(deck) ?? pendingDelivery.get(deck);
	if (current) return current;
	return [...readingSources.get(deck)?.values() ?? []].find(candidate => candidate != null);
}

export function copySplitParents(deck: SlidesDeck): WeakMap<InkStroke, InkStroke> | undefined {
	if (!deck.host?.recovery) return;
	const repair = activeRecording(deck);
	if (repair) return repair.parents ??= new WeakMap<InkStroke, InkStroke>();
}

const incomplete = new WeakSet<SlideRecovery>();
const unavailable = new WeakSet<SlidesDeck["host"]>();
export function recordingFailed(host: SlidesDeck["host"] | null): boolean {
	return !!host && (unavailable.has(host) || (!!host.recovery && incomplete.has(host.recovery)));
}

function editState(deck: SlidesDeck, repair: DeckRepair, priorErase = false): SlideInkState {
	const groups = new Map(deck.strokes);
	const gesture = priorErase && deck.gestureBefore;
	if (gesture) groups.set(gesture.index, gesture.strokes);
	const ranks = repair.ranks ??= new WeakMap<InkStroke, number>();
	let next = repair.nextRank ?? 0;
	for (const stroke of deck.basePage?.strokes ?? []) {
		if (!ranks.has(stroke)) ranks.set(stroke, repair.projection?.get(stroke) ?? next++);
	}
	const strokes = [...groups.values()].flat();
	for (const stroke of strokes) {
		if (ranks.has(stroke)) continue;
		const parent = repair.parents?.get(stroke);
		ranks.set(stroke, repair.projection?.get(stroke) ?? (parent && ranks.get(parent)) ?? next++);
	}
	repair.nextRank = next;
	const order = strokes.sort((a, b) => ranks.get(a)! - ranks.get(b)!).map(s => s.id);
	return structuredClone({
		sections: deck.hashes, visualSlots: [...deck.visualSlots], retained: [...deck.retainedSlides.values()],
		size: deck.deckSize, loaded: !!deck.basePage && !!deck.deckSize,
		ink: [...groups].filter(([, list]) => list.length > 0),
		order,
	});
}

export function beforeCopyEdit(deck: SlidesDeck, operation: SlideEdit["operation"], visual: number): (() => void) | undefined {
	const repair = activeRecording(deck);
	if (!repair) return;
	const service = deck.host.recovery;
	const keep = () => { if (repairs.get(deck) === repair || pendingDelivery.get(deck) !== repair) privateEdits.set(deck, repair); };
	if (!service) return () => { keep(); unavailable.add(deck.host); };
	const selected = (repairs.get(deck) === repair || pendingDelivery.get(deck) === repair) &&
		deck.host.sourceFile?.(repair.file.path) === repair.file;
	try {
		const recorder = repair.recorder ??= service.begin();
		const before = editState(deck, repair, operation === "erase");
		return () => {
			keep();
			try {
				const after = editState(deck, repair);
				const writing = recorder.record({ origin: selected ? repair.origin : "", sourceId: selected ? repair.source : "",
					selected, operation, visual, before, after })
					.catch(() => false);
				slideRecordings.add(writing);
				void writing.then(ok => {
					if (!ok) incomplete.add(service);
					slideRecordings.delete(writing);
				});
			} catch { incomplete.add(service); }
		};
	} catch { return () => { keep(); incomplete.add(service); }; }
}

function bindCopy(deck: SlidesDeck, repair: DeckRepair): void {
	repairs.get(deck)?.release();
	repairs.set(deck, repair);
	rememberCopyInk(deck, repair);
	if (repair.destination) deck.noteIdChanged(repair.file.path, false, repair.destination.id);
}

function pendingCopy(deck: SlidesDeck): Promise<void> | undefined {
	if (deck.disposed || !(deck.dirty || deck.saveAfterLoad)) return;
	return repairs.get(deck)?.wait;
}

export function slidesCopyOutstanding(deck: SlidesDeck): boolean {
	return hasPrivateSlides(deck) || repairs.has(deck) || pendingDelivery.has(deck);
}

function newRepair(file: SlideFile, source: string): DeckRepair {
	let release: () => void = () => undefined;
	const wait = new Promise<void>(done => { release = done; });
	return { origin: file.path, file, source, wait, release, following: false, marks: new WeakMap<InkStroke, CopyMark>(), next: 0 };
}

const runningCopies = new Map<SlideFile, { source: string; decks: Map<SlidesDeck, DeckRepair> }>();

export function beginSlidesCopy(file: SlideFile, source: string): Map<SlidesDeck, DeckRepair> {
	const decks = new Set(pathDecks);
	const current = liveDeck();
	if (current) decks.add(current);
	const bound = new Map<SlidesDeck, DeckRepair>();
	for (const deck of decks) {
		if (deck.stale() || deck.host.sourceFile?.(file.path) !== file || (deck.pageId && deck.pageId !== source)) continue;
		const candidates = readingSources.get(deck);
		const selected = sourceFiles.get(deck) === file && deck.path === file.path;
		if (!selected && !candidates?.has(file)) continue;
		const repair = newRepair(file, source);
		if (selected) bindCopy(deck, repair);
		else candidates?.set(file, repair);
		bound.set(deck, repair);
	}
	runningCopies.set(file, { source, decks: bound });
	return bound;
}

function joinRunningCopy(deck: SlidesDeck, file: SlideFile): DeckRepair | undefined {
	const running = runningCopies.get(file);
	if (!running || deck.stale() || (deck.pageId && deck.pageId !== running.source)) return;
	const held = running.decks.get(deck);
	if (held && repairs.get(deck) === held) return;
	const repair = held ?? newRepair(file, running.source);
	running.decks.set(deck, repair);
	return repair;
}

function copyStopsRunning(decks: NonNullable<BoundDecks>): void {
	for (const [file, running] of runningCopies) if (running.decks === decks) runningCopies.delete(file);
}

type BoundDecks = ReturnType<typeof beginSlidesCopy>;

export function endSlidesCopy(bound: BoundDecks): void {
	copyStopsRunning(bound);
	for (const repair of bound.values()) {
		if (!repair.destination) repair.release();
	}
}

export function slidesCopyDrain(deck: SlidesDeck): Promise<void> | undefined {
	return repairs.get(deck)?.wait;
}

const copySpares = new WeakMap<SlidesDeck, { id: string; held: string }>();

function heldOnFile(deck: SlidesDeck): boolean {
	return deck.futureLocked || deck.reloadDamaged;
}

function ownInk(deck: SlidesDeck): InkStroke[] {
	const filed = heldOnFile(deck) ? [...(syncedInk.get(deck)?.values() ?? [])] : [];
	const own: InkStroke[] = [];
	for (const list of deck.strokes.values()) {
		for (const s of list) if (!deck.adoptedIds.has(s.id) && !deck.queuedIds.has(s.id) && !filed.some((f) => pieceOf(s, f))) own.push(s);
	}
	return own;
}

export function copyInkHeld(deck: SlidesDeck): boolean {
	if (!slidesCopyOutstanding(deck)) return false;
	if (heldOnFile(deck) && ownInk(deck).length > 0) return true;
	return (deck.dirty || deck.saveAfterLoad) && (hasPrivateSlides(deck) || deck.snapshot() == null);
}

export async function keepCopyInk(deck: SlidesDeck, keep?: Parameters<typeof keepHeldInk>[1]): Promise<boolean> {
	const own = ownInk(deck);
	if (own.length === 0) return true;
	const held = heldKey(own);
	const last = copySpares.get(deck);
	if (last?.held === held) return true;
	const id = last?.id ?? slidesSidecarId(deck.host.newPageId());
	const page: PageData = {
		...emptyPage(id),
		surface: "slides",
		coordSpace: "slide-logical",
		...(deck.deckSize ? { deck: deck.deckSize } : {}),
		...(deck.hashes.length > 0 ? { slides: projectedSlides(deck).slides } : {}),
		strokes: orderedCopy(deck, own),
	};
	copySpares.set(deck, { id, held });
	const newest = (): boolean => copySpares.get(deck)?.held === held;
	if (keep) {
		log(`hide-spare: ${id}, ${own.length} stroke(s)`);
		keep(id, page, () => { if (newest()) deck.host.scheduleSidecar(id, page); });
		return true;
	}
	try {
		await deck.host.saveSidecarNow(id, page);
		log(`teardown-spare: ${id}, ${own.length} stroke(s)`);
		return true;
	} catch (err) {
		if (newest()) copySpares.set(deck, { id, held: "" });
		log(`save failed: ${id}: ${String(err)}`);
		deck.noticeSaveFailure();
		return false;
	}
}

function projectedSlides(deck: SlidesDeck): { slides: StoredSlide[]; valid: boolean } {
	const bySlot = new Map<number, StoredSlide>();
	let valid = true;
	deck.hashes.forEach((hash, index) => {
		const slot = deck.visualSlots.get(index) ?? index;
		if (bySlot.has(slot)) valid = false;
		bySlot.set(slot, { index: slot, hash });
	});
	for (const [slot, slide] of deck.retainedSlides) {
		const visible = bySlot.get(slot);
		if (slot !== slide.index || (visible && visible.hash !== slide.hash)) valid = false;
		bySlot.set(slot, slide);
	}
	return { slides: [...bySlot.values()].sort((a, b) => a.index - b.index), valid };
}

function sameStoredSlides(deck: SlidesDeck, base: PageData, sidecarId: string): boolean {
	if (!deck.hashes.length || !base.slides || base.pageId !== sidecarId || base.surface !== "slides" ||
		base.coordSpace !== "slide-logical" || !base.deck || deck.deckSize?.width !== base.deck.width ||
		deck.deckSize.height !== base.deck.height || deck.dirty || deck.saveAfterLoad || deck.futureLocked ||
		deck.reloadDamaged || deck.queuedIds.size || slidesCopyOutstanding(deck) || deck.host.hasQueuedSidecar?.(sidecarId)) return false;
	const { slides, valid } = projectedSlides(deck);
	if (!valid || slides.length !== base.slides.length || !base.slides.every((s, i) =>
		s.index === slides[i]!.index && s.hash === slides[i]!.hash)) return false;
	const visual = new Map([...deck.visualSlots].map(([index, slot]) => [slot, index]));
	const counts = new Map<number, number>();
	const order: CopyOrder = new WeakMap();
	for (const [rank, stroke] of base.strokes.entries()) {
		const slot = slideOfPage(stroke.page);
		const index = visual.get(slot) ?? slot;
		const i = counts.get(index) ?? 0;
		if (deck.strokes.get(index)?.[i] !== stroke || order.has(stroke)) return false;
		order.set(stroke, rank);
		counts.set(index, i + 1);
	}
	for (const [index, list] of deck.strokes) if (list.length !== (counts.get(index) ?? 0)) return false;
	copyOrder.set(deck, order);
	return true;
}

interface CopyMark {
	index: number;
	slot: number;
	hash: string;
	width: number;
	height: number;
	order: number;
}

function rememberCopyInk(deck: SlidesDeck, repair: DeckRepair): void {
	const size = deck.deckSize;
	if (!size || !deck.basePage || !deck.hashes.length) return;
	for (const [index, list] of deck.strokes) {
		const hash = deck.hashes[index];
		if (!hash) continue;
		for (const stroke of list) {
			if (deck.adoptedIds.has(stroke.id) || repair.marks.has(stroke)) continue;
			const slot = deck.visualSlots.get(index) ?? index;
			if (stroke.page !== pageOfSlide(slot)) continue;
			let source = repair.parents?.get(stroke), place = source && repair.marks.get(source);
			while (source && !place) {
				source = repair.parents?.get(source);
				place = source && repair.marks.get(source);
			}
			repair.marks.set(stroke, { index, slot, hash, ...size, order: place ? place.order : repair.next++ });
		}
	}
}

function matchSlots(stored: readonly StoredSlide[], hashes: string[]) {
	const moved = hashes.length > 0 ? remapSlides(stored, hashes) : new Map<number, number>();
	const retainedSlides = new Map(stored
		.filter(slide => hashes[slide.index] !== slide.hash && !moved.has(slide.index))
		.map(slide => [slide.index, slide]));
	const visualSlots = new Map<number, number>();
	const used = new Set(hashes.map((_, index) => index)
		.filter(index => !retainedSlides.has(index)));
	let next = Math.max(hashes.length - 1, ...stored.map(slide => slide.index)) + 1;
	for (let index = 0; index < hashes.length; index++) {
		if (!retainedSlides.has(index)) continue;
		const hash = hashes[index]!;
		const matches = stored.filter(slide => slide.hash === hash);
		const slot = matches.length === 1 && !used.has(matches[0]!.index)
			? matches[0]!.index : next++;
		visualSlots.set(index, slot);
		used.add(slot);
	}
	return { moved, retainedSlides, visualSlots };
}

type CopyOrder = WeakMap<InkStroke, number>;
const copyOrder = new WeakMap<SlidesDeck, CopyOrder>();

function orderedCopy(deck: SlidesDeck, strokes: InkStroke[]): InkStroke[] {
	const order = copyOrder.get(deck);
	if (!order) return strokes;
	const rank = (s: InkStroke) => order.get(s) ?? Number.MAX_SAFE_INTEGER;
	for (const list of deck.strokes.values()) {
		if (list.some((s, i) => i > 0 && rank(s) < rank(list[i - 1]!))) return strokes;
	}
	return strokes.sort((a, b) => rank(a) - rank(b));
}

function localHistory(deck: SlidesDeck, resolve: (s: InkStroke, index: number) => InkStroke | null | undefined, order: CopyOrder) {
	const shown = new Map([...deck.strokes].map(([index, list]) => [index, new Set(list.map(s => s.id))]));
	const history = deck.history;
	const scratch = new Map(deck.strokes);
	let done = 0;
	while (history.undo(scratch) !== null) done++;
	const entries: { label: string; changes: { index: number; before: InkStroke[]; after: InkStroke[] }[] }[] = [];
	let proved = true;
	const project = (list: readonly InkStroke[], index: number) => {
		const result: InkStroke[] = [];
		for (const s of list) {
			const ink = resolve(s, index);
			if (ink) result.push(ink);
			else if (ink === null) proved = false;
		}
		return result;
	};
	while (history.redoLabel !== null) {
		const previous = new Map(scratch);
		const label = history.redo(scratch)!;
		const changes = [];
		for (const index of new Set([...previous.keys(), ...scratch.keys()])) {
			if (previous.get(index) === scratch.get(index)) continue;
			changes.push({ index, before: project(previous.get(index) ?? [], index), after: project(scratch.get(index) ?? [], index) });
		}
		entries.push({ label, changes });
	}
	for (let i = done; i < entries.length; i++) history.undo(scratch);
	if (!proved) return null;
	return (incoming: Map<number, InkStroke[]>) => {
		history.clear();
		let redo = 0;
		entries.forEach(({ label, changes }, i) => {
			const kept = history.record(label, changes.map(({ index, before, after }) => {
				const peer = incoming.get(index)?.filter(s => !shown.get(index)?.has(s.id)) ?? [];
				const merge = (list: InkStroke[]) => [...list, ...peer].sort((a, b) => order.get(a)! - order.get(b)!);
				return { index, before: merge(before), after: merge(after) };
			}));
			if (kept && i >= done) redo++;
		});
		while (redo-- > 0) history.undo(scratch);
	};
}

function planCopy(deck: SlidesDeck, repair: DeckRepair, page: PageData, slots: ReturnType<typeof matchSlots>) {
	const size = page.deck, stored = page.slides;
	if (!size || !stored || page.coordSpace !== "slide-logical" || !deck.basePage ||
		deck.deckSize?.width !== size.width || deck.deckSize.height !== size.height ||
		new Set(stored.map(s => s.index)).size !== stored.length ||
		new Set(page.strokes.map(s => s.id)).size !== page.strokes.length) return null;
	const targets = new Map(page.strokes.map(s => [s.id, s]));
	const old = new Map(deck.basePage.slides?.map(s => [s.index, s.hash]));
	const parents = new Map<number, InkStroke[]>();
	for (const saved of page.strokes) {
		if (!deck.adoptedIds.has(saved.id)) continue;
		const list = parents.get(saved.createdAt) ?? [];
		list.push(saved);
		parents.set(saved.createdAt, list);
	}
	const visual = new Map([...slots.visualSlots].map(([index, slot]) => [slot, index]));
	const section = new Map(stored.map(s => [s.index, s.hash]));
	const order: CopyOrder = new WeakMap();
	page.strokes.forEach((s, i) => order.set(s, i));
	const resolved = new Map<InkStroke, InkStroke>();
	const resolve = (stroke: InkStroke, index: number) => {
		if (deck.adoptedIds.has(stroke.id)) {
			const other = targets.get(stroke.id);
			if (!other || !stroke.page || !other.page || !old.has(stroke.page - 1) ||
				old.get(stroke.page - 1) !== section.get(other.page - 1) ||
				JSON.stringify({ ...stroke, page: other.page }) !== JSON.stringify(other)) return null;
			const slot = slots.moved.get(other.page - 1) ?? other.page - 1;
			return (visual.get(slot) ?? slot) === index ? other : undefined;
		}
		const mark = repair.marks.get(stroke);
		if (!mark || mark.index !== index || stroke.page !== pageOfSlide(mark.slot) ||
			(deck.visualSlots.get(index) ?? index) !== mark.slot || deck.hashes[index] !== mark.hash ||
			mark.width !== size.width || mark.height !== size.height || targets.has(stroke.id)) return null;
		const found = resolved.get(stroke);
		if (found) return found;
		const matches = stored.filter(s => s.hash === mark.hash);
		const slot = slots.visualSlots.get(index) ?? index;
		if (matches.length !== 1 || deck.hashes.filter(h => h === mark.hash).length !== 1 ||
			(slots.moved.get(matches[0]!.index) ?? matches[0]!.index) !== slot ||
			(slots.retainedSlides.has(slot) && slots.retainedSlides.get(slot)!.hash !== mark.hash)) return null;
		const ink = slot === mark.slot ? stroke : { ...stroke, page: pageOfSlide(slot) };
		const pieces = parents.get(ink.createdAt)?.filter(parent => {
			const from = slideOfPage(parent.page);
			return (slots.moved.get(from) ?? from) === slot && pieceOf(ink, parent);
		});
		if (pieces && pieces.length > 1) return null;
		resolved.set(stroke, ink);
		order.set(ink, pieces?.length ? order.get(pieces[0]!)! : page.strokes.length + mark.order);
		return ink;
	};
	for (const [index, list] of deck.strokes) for (const s of list) {
		if (resolve(s, index) === null) return null;
	}
	const history = localHistory(deck, resolve, order);
	return history && { resolved, order, history };
}

function mayFollow(deck: SlidesDeck, repair: DeckRepair): boolean {
	return !repair.expired && !deck.stale() && (repairs.get(deck) ?? pendingDelivery.get(deck)) === repair &&
		deck.path === repair.file.path &&
		deck.host.sourceFile?.(deck.path) === repair.file && repair.destination?.valid() === true;
}

let liveDeck: () => SlidesDeck | null = () => null;

export function setSlidesLiveDeck(source: () => SlidesDeck | null): void {
	liveDeck = source;
}

export function slidesNoteIdChanged(path: string, wasLocked = false, pageId?: string, keepHeld = true, slidesTaken = false,
	copy?: { decks: NonNullable<BoundDecks>; cloned: boolean; valid: () => boolean }): void {
	if (copy && pageId) {
		copyStopsRunning(copy.decks);
		if (copy.decks.size > 0) {
			for (const [bound, repair] of copy.decks) {
				const selected = repairs.get(bound) === repair;
				if (!selected && readingSources.get(bound)?.get(repair.file) !== repair) continue;
				repair.destination = { id: pageId, cloned: copy.cloned, valid: copy.valid };
				if (selected) bound.noteIdChanged(path, false, pageId);
			}
			const open = new Set<SlidesDeck>(pathDecks);
			const live = liveDeck();
			if (live) open.add(live);
			for (const deck of open) {
				if (!copy.decks.has(deck) && !deck.stale()) deck.noteIdChanged(path, wasLocked, pageId, keepHeld);
			}
			return;
		}
	}
	const deck = liveDeck();
	if (slidesTaken) deck?.noteIdChanged(path, wasLocked, pageId, keepHeld, true);
	else deck?.noteIdChanged(path, wasLocked, pageId, keepHeld);
}

export function slidesLockLifted(path: string): void {
	const decks = new Set<SlidesDeck>(pathDecks);
	const live = liveDeck();
	if (live) decks.add(live);
	for (const deck of decks) if (!deck.stale() && deck.path === path) {
		lockStood.add(deck);
		lockEverStood.add(deck);
	}
}

export function slidesDeckHolds(sidecarId: string): boolean {
	const decks = new Set<SlidesDeck>(pathDecks);
	const live = liveDeck();
	if (live) decks.add(live);
	for (const deck of decks) {
		if (deck.stale()) continue;
		if (deck.sidecarId === sidecarId) return true;
		if ((!deck.loadInFlight && !deck.claimInFlight) || !deck.path) continue;
		const pageId = deck.host.readPageId(deck.path);
		if (pageId && slidesSidecarId(pageId) === sidecarId) return true;
	}
	return false;
}

const pathDecks = new Set<SlidesDeck>();

const pathMoves = new WeakMap<SlidesDeck, Array<{ seq: number; from: string; to: string }>>();
const PATH_MOVES_KEPT = 32;
let moveSeq = 0;

const leftLocked = new WeakMap<SlidesDeck, string>();

function trackPath(deck: SlidesDeck): void {
	for (const d of pathDecks) if (d.stale()) pathDecks.delete(d);
	pathDecks.add(deck);
}

function followPath(deck: SlidesDeck, path: string, since: number): string {
	for (const m of pathMoves.get(deck) ?? []) if (m.seq > since && m.from === path) path = m.to;
	return path;
}

function lockedWith(deck: SlidesDeck, path: string | null): string | null {
	const left = leftLocked.get(deck);
	if (left !== undefined) return left;
	return path ? (deck.host.duplicateLockedWith?.(path) ?? null) : null;
}

const gatesAside = new WeakSet<SlidesDeck>();

function heldPage(deck: SlidesDeck): PageData | null {
	if (hasPrivateSlides(deck)) return null;
	gatesAside.add(deck);
	try {
		return deck.snapshot();
	} finally {
		gatesAside.delete(deck);
	}
}

function takePrepared(deck: SlidesDeck, sidecarId: string, prepared: PreparedExternalAdoption,
	accept: (prepared: PreparedExternalAdoption) => void): LoadResult {
	accept(prepared);
	const fork = forkFromAdoption(sidecarId, deck.path ?? sidecarId,
		{ outcome: "adopted", outgoingPath: prepared.outgoingPath, incomingPath: prepared.incomingPath }, Date.now());
	if (fork) recordFork(fork);
	if (prepared.outgoingPath) log(`reload: this deck's ink kept at ${prepared.outgoingPath} before the file was taken`);
	return {
		data: prepared.data,
		recovered: false,
		...(prepared.futureVersion !== undefined ? { futureVersion: prepared.futureVersion } : {}),
	};
}

function heldCopy(deck: SlidesDeck): { page: PageData; json: string } | null {
	const page = heldPage(deck);
	if (!page) return null;
	const json = JSON.stringify(page);
	return { page: JSON.parse(json) as PageData, json };
}

interface PairHalves {
	prepare: (sidecarId: string, outgoing: PageData, again?: boolean) => Promise<ExternalAdoptionPrep>;
	accept: (prepared: PreparedExternalAdoption) => void;
}

function pairHalves(deck: SlidesDeck): PairHalves | null {
	const prepare = deck.host.prepareExternalAdoption?.bind(deck.host);
	const accept = deck.host.acceptExternalAdoption?.bind(deck.host);
	if (!prepare || !accept || deck.coldReadPending) return null;
	if (lockStood.has(deck) || lockedWith(deck, deck.path) != null) return null;
	return { prepare, accept };
}

async function preparePair(deck: SlidesDeck, sidecarId: string, halves: PairHalves, again = false): Promise<{ prep: ExternalAdoptionPrep; json: string } | "hold"> {
	const held = heldCopy(deck);
	if (!held) return "hold";
	try {
		const prep = await halves.prepare(sidecarId, held.page, again);
		return prep.kind === "stale" ? "hold" : { prep, json: held.json };
	} catch (err) {
		log(`reload held: the copy of this deck's ink could not be written: ${String(err)}`);
		return "hold";
	}
}

function pairRoad(deck: SlidesDeck, sidecarId: string, found: { prep: ExternalAdoptionPrep; json: string }, halves: PairHalves): ReloadRoad | "hold" {
	if (deck.reloadCandidateSidecarId() !== sidecarId || deck.host.hasQueuedSidecar?.(sidecarId) === true) return "hold";
	if (JSON.stringify(heldPage(deck)) !== found.json) return "hold";
	const { prep } = found;
	if (prep.kind === "prepared") return { read: takePrepared(deck, sidecarId, prep.prepared, halves.accept) };
	return { pairAgain: () => pairAgain(deck, sidecarId, halves) };
}

async function pairAgain(deck: SlidesDeck, sidecarId: string, halves: PairHalves): Promise<LoadResult | null> {
	const found = await preparePair(deck, sidecarId, halves, true);
	if (found === "hold" || deck.stale() || found.prep.kind !== "prepared") return null;
	return takePrepared(deck, sidecarId, found.prep.prepared, halves.accept);
}

export function slidesNoteRenamed(oldPath: string, newPath: string): void {
	const seq = ++moveSeq;
	for (const deck of [...pathDecks]) {
		if (deck.stale()) {
			pathDecks.delete(deck);
			continue;
		}
		const moves = pathMoves.get(deck) ?? [];
		moves.push({ seq, from: oldPath, to: newPath });
		if (moves.length > PATH_MOVES_KEPT) moves.shift();
		pathMoves.set(deck, moves);
		if (deck.path !== oldPath) continue;
		deck.path = newPath;
		log(`note renamed: ${oldPath} is now ${newPath}; the presentation asks for it there`);
	}
}

export function slidesNoteLeft(path: string): void {
	for (const deck of [...pathDecks]) {
		if (deck.stale()) {
			pathDecks.delete(deck);
			continue;
		}
		if (deck.path !== path || leftLocked.has(deck)) continue;
		const other = deck.host.duplicateLockedWith?.(path) ?? null;
		if (other === null) continue;
		leftLocked.set(deck, other);
		log(`note left ${path} while it shared its page id with ${other}: the presentation's ink stays held`);
	}
}

const TRANSIENT_SILENCE_MS = 60_000;
const TRANSIENT_NOTICE =
	tl("Handwriting: this presentation's ink file could not be read yet. New ink on it is not saved until it loads.");
const TRANSIENT_HEALED =
	tl("Handwriting: this presentation's ink file is readable again. The saved ink is restored and saving is back on.");
const TRANSIENT_GONE =
	tl("Handwriting: this presentation's ink file is gone. The presentation starts fresh, and saving is back on.");
const duplicateNotice = (otherPath: string): string =>
	tl("Handwriting: this note and \"{otherPath}\" carry the same handwriting-page-id, so they point at the same ink file. Ink on both is read-only until that is resolved. Delete the handwriting-page-id line from the copy (its next stroke gets a fresh id), or delete one of the notes.", { otherPath });

const GONE_LOOK_MS = 10_000;

type GoneLook = { timer: number | null; busy: boolean; gone: boolean; readKeptHold: boolean };

const goneLooks = new WeakMap<SlidesDeck, GoneLook>();

const roadReads = new WeakMap<SlidesDeck, number>();

function heldWithInkOwed(deck: SlidesDeck): boolean {
	return deck.reloadDamaged && !deck.coldReadPending && deck.saveAfterLoad && !deck.futureLocked && deck.sidecarId !== null;
}

function noticeThrownHold(deck: SlidesDeck): void {
	const since = thrownSince.get(deck);
	if (since === undefined || !thrownReload.has(deck) || !deck.reloadDamaged || deck.disposed) return;
	if (Date.now() - since >= TRANSIENT_SILENCE_MS && holdsUnsaved(deck)) deck.noticeTransient();
}

function armGoneLook(deck: SlidesDeck): void {
	if (deck.disposed || !heldWithInkOwed(deck)) {
		dropGoneLook(deck);
		return;
	}
	const look = goneLooks.get(deck) ?? { timer: null, busy: false, gone: false, readKeptHold: false };
	if (look.timer !== null || look.busy) return;
	goneLooks.set(deck, look);
	look.timer = timerHost().setTimeout(() => {
		look.timer = null;
		look.busy = true;
		void lookForGone(deck, look).finally(() => {
			look.busy = false;
			if (goneLooks.get(deck) === look) armGoneLook(deck);
		});
	}, GONE_LOOK_MS);
}

export function goneLookArmedForTest(deck: SlidesDeck): boolean {
	return goneLooks.has(deck);
}

export function dropGoneLook(deck: SlidesDeck): void {
	const look = goneLooks.get(deck);
	if (!look) return;
	if (look.timer !== null) timerHost().clearTimeout(look.timer);
	goneLooks.delete(deck);
}

async function askThere(deck: SlidesDeck, id: string): Promise<boolean | undefined> {
	try {
		return await deck.host.sidecarThere?.(id);
	} catch {
		return undefined;
	}
}

async function lookForGone(deck: SlidesDeck, look: GoneLook): Promise<void> {
	const id = deck.sidecarId;
	if (id === null || deck.disposed || !heldWithInkOwed(deck)) return;
	const gone = (await askThere(deck, id)) === false;
	const wasGone = look.gone;
	look.gone = gone;
	if (!gone) look.readKeptHold = false;
	if (!gone || !wasGone || look.readKeptHold || deck.disposed || !heldWithInkOwed(deck) || deck.sidecarId !== id) return;
	const reads = roadReads.get(deck) ?? 0;
	try {
		await deck.reloadExternal(id);
	} catch (err) {
		log(`look for a gone ink file failed: ${String(err)}`);
	}
	if ((roadReads.get(deck) ?? 0) !== reads && deck.reloadDamaged) look.readKeptHold = true;
}

export function closeGoneLook(deck: SlidesDeck): Promise<void> | null {
	const id = deck.sidecarId;
	if (id === null || !heldWithInkOwed(deck)) return keepOnHeldFile(deck);
	const thrown = thrownReload.has(deck);
	return (async () => {
		if ((thrown || (await askThere(deck, id)) === false) && deck.sidecarId === id && heldWithInkOwed(deck)) {
			try {
				await readOnRoad.call(deck, id, undefined);
			} catch (err) {
				log(`could not read ${id} at the close: ${String(err)}`);
			}
		}
		await keepOnHeldFile(deck);
	})();
}

function keepOnHeldFile(deck: SlidesDeck): Promise<void> | null {
	return heldOnFile(deck) && copyInkHeld(deck) ? keepCopyInk(deck).then(() => undefined) : keepHeldInk(deck);
}

const heldApart = new WeakMap<SlidesDeck, { id: string; held: string }>();

function heldKey(own: readonly InkStroke[]): string {
	return own.map((s) => `${s.page}:${s.id}`).sort().join(",");
}

function heldOwn(deck: SlidesDeck): InkStroke[] | null {
	if (!heldOnFile(deck) || deck.noteMismatch) return null;
	if (lockedWith(deck, deck.path) != null || slidesCopyOutstanding(deck)) return null;
	const own = ownInk(deck);
	if (own.length === 0 || heldApart.get(deck)?.held === heldKey(own)) return null;
	return own;
}

export function heldInkUnkept(deck: SlidesDeck): boolean {
	return heldOwn(deck) !== null;
}

function keepHeldInk(deck: SlidesDeck, keep?: (pageId: string, page: PageData, queue: () => void) => void): Promise<void> | null {
	const own = heldOwn(deck);
	if (!own) return null;
	const held = heldKey(own);
	const id = heldApart.get(deck)?.id ?? slidesSidecarId(deck.host.newPageId());
	if (id === deck.sidecarId) return null;
	const page: PageData = {
		...emptyPage(id),
		surface: "slides",
		coordSpace: "slide-logical",
		...(deck.deckSize ? { deck: deck.deckSize } : {}),
		...(deck.hashes.length > 0 ? { slides: projectedSlides(deck).slides } : {}),
		strokes: orderedCopy(deck, own),
	};
	heldApart.set(deck, { id, held });
	log(`held-spare: ${id}, ${own.length} stroke(s)`);
	const queue = (): void => {
		if (heldApart.get(deck)?.held === held) deck.host.scheduleSidecar(id, page);
	};
	if (keep) {
		keep(id, page, queue);
		return null;
	}
	return deck.host.saveSidecarNow(id, page).catch((err) => {
		log(`save failed: ${id}: ${String(err)}`);
		deck.noticeSaveFailure();
	});
}

export function keepHeldSlidesInk(keep?: Parameters<typeof keepHeldInk>[1]): Promise<void> | null {
	const kept: Promise<unknown>[] = [];
	const live = liveDeck();
	if (live && !live.disposed) {
		const own = copyInkHeld(live) ? keepCopyInk(live, keep) : keepHeldInk(live, keep);
		if (own) kept.push(own);
	}
	for (const deck of pathDecks) if (deck.draining && copyInkHeld(deck)) kept.push(keepCopyInk(deck, keep));
	return kept.length > 0 ? Promise.all(kept).then(() => undefined) : null;
}

export function slidesHeldInkOwed(deck: SlidesDeck): boolean {
	return !deck.disposed && (!!pendingCopy(deck) || heldWithInkOwed(deck));
}

export function thrownHoldOwed(deck: SlidesDeck): boolean {
	return thrownReload.has(deck) && heldWithInkOwed(deck) && holdsUnsaved(deck);
}

export async function quitGoneLook(deck: SlidesDeck): Promise<void> {
	if (repairs.has(deck)) return;
	const id = deck.sidecarId;
	if (id === null || !slidesHeldInkOwed(deck)) return;
	await Promise.allSettled(deck.inFlightWork());
	if (!slidesHeldInkOwed(deck) || deck.reloadCandidateSidecarId() !== id) return;
	if ((await askThere(deck, id)) !== false || !slidesHeldInkOwed(deck) || deck.sidecarId !== id) return;
	try {
		await deck.reloadExternal(id);
	} catch (err) {
		log(`look for a gone ink file failed: ${String(err)}`);
	}
}

	function startInitialLoad(this: SlidesDeck): Promise<void> {
		if (this.loadInFlight) return this.loadInFlight;
		this.initialLoadFailed = false;
		const loading = this.loadSidecar()
			.catch((err) => {
				log(`sidecar load failed: ${String(err)}`);
				if (!this.loaded) {
					this.initialLoadFailed = true;
					if (this.saveAfterLoad || this.dirty) this.noticeSaveFailure();
				}
			})
			.finally(() => {
				readingSources.delete(this);
				if (this.loadInFlight === loading) this.loadInFlight = null;
				if (!(this.disposed && repairs.has(this))) this.actionsChanged();
			});
		this.loadInFlight = loading;
		return loading;
	}

	async function loadSidecar(this: SlidesDeck): Promise<void> {
		trackPath(this);
		const since = moveSeq;
		let path = this.path;
		let sections: string[] | null = null;
		if (this.host.candidatePaths) {
			const deckTexts = this.sections().map(s => deckSectionText(s));
			const candidates = new Map<SlideFile, DeckRepair | undefined>();
			readingSources.set(this, candidates);
			const countOnly: Array<{ candidate: string; parsed: string[]; file?: SlideFile | null }> = [];
			const sameCount: string[][] = [];
			let unread = false;
			const paths = new Set(this.host.candidatePaths());
			for (const candidate of paths) {
				const file = candidate && this.host.sourceFile?.(candidate);
				if (file) candidates.set(file, joinRunningCopy(this, file));
			}
			for (const candidate of paths) {
				if (!candidate) continue;
				try {
					const file = this.host.sourceFile?.(candidate);
					if (file && !candidates.has(file)) candidates.set(file, undefined);
					const source = await this.host.readSource(candidate);
					if (this.stale()) return;
					if (source === null) continue;
					const parsed = splitSlideSections(source);
					const kind = noteMatchKind(parsed, deckTexts);
					if (kind === null) {
						if (parsed.length === deckTexts.length) sameCount.push(parsed);
						continue;
					}
					if (kind === "count") {
						countOnly.push({ candidate, parsed, file });
						continue;
					}
					path = followPath(this, candidate, since);
					if (file && this.host.sourceFile?.(path) === file) sourceFiles.set(this, file);
					sections = parsed;
					break;
				} catch (err) {
					unread = true;
					log(`could not read ${candidate} for slide identity: ${String(err)}`);
				}
			}
			if (!sections && (countOnly.length > 1 || (unread && countOnly.length > 0))) {
				this.noteMismatch = true;
				if (countOnly.length > 1)
					this.noteMemoryOnly(
						"more than one candidate note matches the deck on the slide count alone",
						undefined,
						tl("Handwriting: ink on this presentation is not shown or saved. Another open note has the same number of picture-only slides. Close that note, then close and reopen the presentation.")
					);
				else this.noteMemoryOnly("a candidate note could not be read, so the slide count alone cannot decide", tl("the note it belongs to could not be identified"));
				this.finishLoad();
				return;
			}
			const onlyCount = countOnly[0];
			if (!sections && onlyCount) {
				path = followPath(this, onlyCount.candidate, since);
				if (onlyCount.file && this.host.sourceFile?.(path) === onlyCount.file) sourceFiles.set(this, onlyCount.file);
				sections = onlyCount.parsed;
			}
			if (!path) {
				this.noteMismatch = true;
				const miss = sameCount.length === 1 && !unread ? symbolCodeMiss(sameCount[0]!, deckTexts) : null;
				this.noteMemoryOnly(
					"no candidate note matches the deck on screen",
					undefined,
					miss
						? tl("Handwriting: ink on this presentation is not shown or saved. Slide {slide} in the note has the symbol code {code}. Close the presentation, replace the code with the symbol itself, then reopen the presentation.", miss)
						: undefined
				);
				this.finishLoad();
				return;
			}
			this.path = path;
			readingSources.delete(this);
			const file = sourceFiles.get(this);
			if ([...candidates.values()].some(r => r?.file.path === path) &&
				(!file || this.host.sourceFile?.(path) !== file)) {
				this.noteMismatch = true;
				this.finishLoad();
				return;
			}
			const repair = file && candidates.get(file);
			if (repair) bindCopy(this, repair);
			else if (file && this.host.sourceFile?.(path) === file && candidates.has(file) &&
				[...candidates.values()].includes(privateEdits.get(this)) && privateEdits.get(this)?.file.path !== path) {
				privateEdits.delete(this);
			}
			if (diagnosticsEnabled()) log(`file resolved: ${path}`);
		}
		if (!path) {
			this.noteMemoryOnly(
				"no active file when the presentation opened",
				tl("the note it belongs to could not be identified")
			);
			this.finishLoad();
			return;
		}
		if (!this.host.candidatePaths) {
			const file = this.host.sourceFile?.(path);
			if (file) sourceFiles.set(this, file);
			try {
				const source = await this.host.readSource(path);
				if (source !== null) sections = splitSlideSections(source);
				else this.sourceUncertain = true;
			} catch (err) {
				this.sourceUncertain = true;
				log(`could not read ${path} for section hashes: ${String(err)}`);
			}
			path = followPath(this, path, since);
		}
		if (this.stale()) return;
		if (sections) {
			const deckTexts = this.sections().map((s) => deckSectionText(s));
			if (!noteMatchesDeck(sections, deckTexts)) {
				const noteHead = normaliseSectionText(renderedNoteText(sections[0] ?? "")).slice(0, 40);
				const deckHead = normaliseSectionText(deckTexts[0] ?? "").slice(0, 40);
				log(
					`note check failed: ${path}, deck ${deckTexts.length} sections vs ` +
						`note ${sections.length}; ink kept in memory; ` +
						`note "${noteHead}" vs deck "${deckHead}"`
				);
				this.noteMismatch = true;
				this.noteMemoryOnly("the resolved note does not match the deck on screen");
				this.finishLoad();
				return;
			}
			this.hashes = sections.map(sectionHash);
		}
		const pageId = this.host.readPageId(path);
		const repair = repairs.get(this);
		if (repair && (!pageId || (pageId !== repair.source && pageId !== repair.destination?.id))) {
			this.noteMismatch = true;
			this.finishLoad();
			return;
		}
		if (!pageId) {
			if (diagnosticsEnabled()) log(`sidecar loaded: none (${path} carries no page id yet)`);
			this.finishLoad();
			return;
		}
		const sidecarId = slidesSidecarId(pageId);
		const remapResult = await this.adoptSidecar(sidecarId);
		if (this.stale()) return;
		this.pageId = pageId;
		this.sidecarId = sidecarId;
		const waiting = repairs.get(this);
		if (waiting && (waiting.source === pageId || waiting.destination?.id === pageId)) rememberCopyInk(this, waiting);
		this.finishLoad();
		if (remapResult && !this.dirty && (remapResult.remapped > 0 || remapResult.hashesChanged > 0)) {
			this.persist();
			log(
				`remap persisted: ${remapResult.remapped} stroke(s) moved, ` +
					`${remapResult.hashesChanged} hash(es) changed`
			);
		}
	}

	function finishLoad(this: SlidesDeck): void {
		if (this.loaded) return;
		this.loaded = true;
		const handed = this.takeHandedInk();
		if (repairs.has(this)) {
			if (handed || this.saveAfterLoad) this.dirty = true;
			return;
		}
		if (!this.saveAfterLoad) {
			if (handed) this.persist();
			return;
		}
		this.saveAfterLoad = false;
		log("flushing the stroke(s) drawn while the sidecar was still loading");
		this.persist();
	}

	async function adoptSidecar(
		this: SlidesDeck,
		sidecarId: string,
		replaceAdopted = false,
		keepErased = false, noFile?: () => void,
		road?: ReloadRoad
	): Promise<{ remapped: number; hashesChanged: number } | null> {
		const wasThrown = thrownReload.delete(this);
		const trackErased = replaceAdopted || keepErased;
		const liftMarked = replaceAdopted && lockStood.has(this);
		const armed = liftMarked || (replaceAdopted && lockedWith(this, this.path) != null);
		const persistedIds = replaceAdopted && !repairs.has(this) && this.host.hasQueuedSidecar?.(sidecarId) === false
			? new Set(this.queuedIds) : new Set<string>();
		const beforeIds = new Set<string>();
		if (trackErased) {
			for (const id of this.adoptedIds) beforeIds.add(id);
			for (const list of this.strokes.values()) for (const s of list) beforeIds.add(s.id);
		}
		let result: LoadResult | null = null;
		const erased = new Set<string>();
		try {
			result = road && "read" in road ? road.read : road ? await this.host.loadSidecar(sidecarId, { reloadRead: true }) : await this.host.loadSidecar(sidecarId);
		} catch (err) {
			this.actionsReadBlocked = true;
			log(`sidecar load failed for ${sidecarId}: ${String(err)}`);
			if (replaceAdopted) {
				if (liftOwed.has(this) && !this.stale()) {
					this.reloadDamaged = true;
					if (holdsUnsaved(this)) this.noticeTransient();
				}
				return null;
			}
			result = { data: emptyPage(sidecarId), recovered: true, damaged: true, problem: String(err) };
		} finally {
			if (trackErased && !this.stale()) {
				const remaining = new Set<string>();
				for (const list of this.strokes.values()) for (const s of list) remaining.add(s.id);
				for (const id of beforeIds) if (!remaining.has(id)) {
					erased.add(id);
					this.adoptedIds.add(id);
				}
			}
		}
		if (this.stale()) return null;
		const recountErased = (): void => {
			const remaining = new Set<string>();
			for (const list of this.strokes.values()) for (const s of list) remaining.add(s.id);
			for (const id of beforeIds) if (!remaining.has(id)) {
				erased.add(id);
				this.adoptedIds.add(id);
			}
		};
		if (road && "pairAgain" in road && result && !result.damaged) {
			result = await road.pairAgain();
			if (!result && wasThrown) thrownReload.add(this);
			if (this.stale() || !result) return null;
			recountErased();
		}
		if (!(result?.damaged && result.transient)) thrownSince.delete(this);
		if (!result) {
			noFile?.();
			if (liftMarked) lockStood.delete(this);
			if (replaceAdopted) this.actionsReadBlocked = true;
			if (this.coldReadPending) {
				this.reloadDamaged = false;
				this.actionsReadBlocked = false;
				this.coldReadPending = false;
				this.transientSince = null;
				if (this.transientNoticed) this.host.notify(TRANSIENT_GONE);
				this.transientNoticed = false;
				log(`sidecar loaded: none (${sidecarId} is gone); the held deck starts fresh`);
				return null;
			}
			if (diagnosticsEnabled()) log(`sidecar loaded: none (${sidecarId} has no file yet)`);
			return null;
		}
		if (result.damaged && result.transient) {
			this.reloadDamaged = true;
			this.actionsReadBlocked = true;
			if (!replaceAdopted) {
				this.coldReadPending = true;
				const now = Date.now();
				if (this.transientSince === null) this.transientSince = now;
				if (now - this.transientSince >= TRANSIENT_SILENCE_MS) this.noticeTransient();
			} else if (liftOwed.has(this) && holdsUnsaved(this)) {
				this.noticeTransient();
			}
			if (replaceAdopted && !liftOwed.has(this)) {
				thrownReload.add(this);
				if (!thrownSince.has(this)) thrownSince.set(this, Date.now());
			}
			log(`sidecar load deferred: ${sidecarId} could not be read yet`);
			return null;
		}
		if (result.damaged) {
			if (replaceAdopted) {
				this.reloadDamaged = true;
				this.actionsReadBlocked = true;
				log(`sidecar reload deferred: damaged read for ${sidecarId}`);
				const damagedWords = tl("Handwriting: this presentation's ink file could not be read, so new ink is not being saved.");
				if (liftOwed.has(this) && !this.stale() && holdsUnsaved(this)) {
					noticeLift(this, damagedWords);
					this.transientNoticed = true;
				} else this.noticeReadOnly(damagedWords);
				return null;
			}
			this.futureLocked = true;
			log(`sidecar loaded: REFUSED (damaged); ink this session is not saved`);
			this.noticeReadOnly(
				tl("Handwriting: this presentation's ink file could not be read, so new ink is not being saved.")
			);
			return null;
		}
		this.reloadDamaged = false;
		if (liftMarked) lockStood.delete(this);
		if (this.coldReadPending) this.actionsReadBlocked = false;
		if (this.transientNoticed && result.futureVersion === undefined) this.host.notify(TRANSIENT_HEALED);
		this.coldReadPending = false;
		this.transientSince = null;
		this.transientNoticed = false;
		if (result.futureVersion !== undefined) {
			this.futureLocked = true;
			log(
				`sidecar loaded: READ-ONLY (schema v${result.futureVersion}); ` +
					`stored ink is shown, ink this session is not saved`
			);
			const newerWords =
				tl("Handwriting: this presentation's ink was written by a newer Handwriting. It is shown here but new ink is not being saved.");
			if (liftOwed.has(this) && replaceAdopted && holdsUnsaved(this)) noticeLift(this, newerWords);
			else this.noticeReadOnly(newerWords);
		}
		if (replaceAdopted && !this.futureLocked && this.session.phase === "drawing") {
			await new Promise<void>(resolve => { this.reloadAfterStroke = resolve; });
			if (this.stale()) return null;
			recountErased();
		}
		if (replaceAdopted && !this.futureLocked && !(this.disposed && repairs.has(this))) this.endStrokeForSlideChange();
		const projection = matchSlots(result.data.slides ?? [], this.hashes);
		const unchanged = !replaceAdopted && !projection.moved.size && projection.retainedSlides.size
			? JSON.stringify(result.data) : undefined;
		const repair = road && "read" in road ? road.repairAttempt : undefined;
		if (repair && (!mayFollow(this, repair) || !repair.following || !repair.destination ||
			slidesSidecarId(repair.destination.id) !== sidecarId || this.host.hasQueuedSidecar?.(sidecarId))) return null;
		if (repair && !this.basePage && (hasPrivateSlides(this) || ((this.dirty || this.saveAfterLoad) &&
			(result.data.slides?.length || result.data.strokes.length)))) return null;
		const rebind = repair && this.basePage && (repair.next || this.dirty || this.saveAfterLoad)
			? planCopy(this, repair, result.data, projection) : undefined;
		if (rebind === null) return null;
		for (const id of persistedIds) this.adoptedIds.add(id);
		const synced = syncedInk.get(this);
		const held = new Set<string>();
		for (const list of this.strokes.values()) for (const s of list) held.add(s.id);
		const changedHere = synced ? [...synced.values()].filter((s) => !held.has(s.id)) : [];
		if (armed && !this.futureLocked) {
			keepSaved(this, held, result.data.strokes);
			keepOwnRemovals(this, held, result.data.strokes, erased);
		}
		if (replaceAdopted) {
			for (const [index, list] of this.strokes) {
				const local = list.filter((s) => !this.adoptedIds.has(s.id));
				if (local.length > 0) this.strokes.set(index, local);
				else this.strokes.delete(index);
			}
			this.adoptedIds = new Set(erased);
		}
		const page = result.data;
		const fileIds = new Set(page.strokes.map((s) => s.id));
		const gone = changedHere.filter((s) => !fileIds.has(s.id));
		const remains = new Set<string>();
		const anchors = new Map<string, number>();
		if (gone.length > 0) {
			page.strokes.forEach((r, i) => {
				if (synced?.has(r.id) || held.has(r.id)) return;
				const source = gone.find((f) => pieceOf(r, f));
				if (!source) return;
				remains.add(r.id);
				if (!anchors.has(source.id)) anchors.set(source.id, i);
			});
			if (remains.size > 0) log(`sidecar read: ${remains.size} piece(s) of ink changed here and not yet saved left out`);
		}
		lastDrop.set(this, { gone, anchors });
		const nextSynced = new Map<string, InkStroke>();
		for (const s of page.strokes) if (!remains.has(s.id)) nextSynced.set(s.id, s);
		for (const s of gone) nextSynced.set(s.id, s);
		syncedInk.set(this, nextSynced);
		this.basePage = page;
		if (page.deck) this.deckSize = page.deck;
		const stored = page.slides ?? [];
		const { moved } = projection;
		this.retainedSlides = projection.retainedSlides;
		this.visualSlots = projection.visualSlots;
		const resolvedLocal = new Map<InkStroke, InkStroke>();
		const resolveLocal = (stroke: InkStroke, index: number): InkStroke => {
			const page = pageOfSlide(this.visualSlots.get(index) ?? index);
			if (stroke.page === page) return stroke;
			let resolved = resolvedLocal.get(stroke);
			if (!resolved) {
				resolved = { ...stroke, page };
				resolvedLocal.set(stroke, resolved);
			}
			return resolved;
		};
		if (rebind) {
			for (const [index, list] of this.strokes) this.strokes.set(index, list.map(s => rebind.resolved.get(s) ?? s));
		} else if (!replaceAdopted) {
			for (const [index, list] of this.strokes) {
				this.strokes.set(index, list.map(stroke => resolveLocal(stroke, index)));
			}
		}
		const strokes = page.strokes.slice();
		const remapped = remapStrokes(strokes, moved);
		const present = new Set<string>();
		for (const list of this.strokes.values()) for (const s of list) present.add(s.id);
		const additions = new Map<number, InkStroke[]>();
		const visualBySlot = new Map([...this.visualSlots].map(([visual, slot]) => [slot, visual]));
		for (const s of strokes) {
			if (erased.has(s.id) || remains.has(s.id)) continue;
			if (present.has(s.id)) {
				this.adoptedIds.add(s.id);
				continue;
			}
			const slot = slideOfPage(s.page);
			const index = visualBySlot.get(slot) ?? slot;
			const list = this.strokes.get(index) ?? [];
			list.push(s);
			this.strokes.set(index, list);
			this.adoptedIds.add(s.id);
			const added = additions.get(index) ?? [];
			added.push(s);
			additions.set(index, added);
		}
		noteReadTook(this, held);
		const { kept, visible } = this.hashes.length > 0
			? keptSlides(stored, this.hashes, moved)
			: { kept: 0, visible: 0 };
		log(
			`sidecar loaded: ${sidecarId}, ${strokes.length} stroke(s), ` +
				`${stored.length} slide(s), remapped ${remapped}` +
				(kept > 0
					? `, kept ${kept} slide(s) at their old index (ambiguous or no match), ` +
						`${visible} of them on a slide this deck still shows`
					: "")
		);
		if (replaceAdopted && !this.futureLocked) {
			this.actionsReadBlocked = false;
			if (rebind) {
				rebind.history(additions);
				if (repair) {
					repair.projection = rebind.order;
					repair.ranks = new WeakMap();
					repair.nextRank = page.strokes.length + repair.next;
				}
				copyOrder.set(this, rebind.order);
				orderAfterLift(this);
			} else {
				copyOrder.delete(this);
				this.history.clear();
			}
		} else if (!replaceAdopted) {
			this.history.rebaseInitial(additions, resolveLocal);
			const gesture = this.gestureBefore;
			if (gesture) {
				gesture.strokes = gesture.strokes.map(stroke => resolveLocal(stroke, gesture.index));
				const ids = new Set(gesture.strokes.map(s => s.id));
				gesture.strokes.push(...(additions.get(gesture.index) ?? []).filter(s => !ids.has(s.id)));
			}
		}
		if (!(this.disposed && repairs.has(this))) {
			this.actionsChanged();
			this.repaint();
		}
		let hashesChanged = 0;
		const hashCount = Math.max(stored.length, this.hashes.length);
		for (let i = 0; i < hashCount; i++) {
			if (stored[i]?.hash !== this.hashes[i]) hashesChanged++;
		}
		if (!replaceAdopted && hashesChanged && moved.size === 0 && !remapped &&
			unchanged !== undefined && unchanged === JSON.stringify(page) && sameStoredSlides(this, page, sidecarId)) hashesChanged = 0;
		return { remapped, hashesChanged };
	}

	function noteMemoryOnly(this: SlidesDeck, why: string, plain = tl("the note does not match the deck"), notice?: string): void {
		if (this.memoryOnlyLogged) return;
		this.memoryOnlyLogged = true;
		log(`memory only: ${why}; ink drawn here is not saved`);
		this.host.notify(
			notice ?? tl("Handwriting: ink on this presentation is not being saved ({plain}). Close and reopen the presentation.", { plain })
		);
	}

	function persist(this: SlidesDeck): void {
		if (this.futureLocked) return;
		if (hasPrivateSlides(this) && !repairs.has(this)) {
			this.dirty = true;
			if (!this.loaded) this.saveAfterLoad = true;
			return;
		}
		const repair = repairs.get(this);
		if (repair) {
			rememberCopyInk(this, repair);
			this.dirty = true;
			if (!this.loaded) this.saveAfterLoad = true;
			return;
		}
		if (this.noteMismatch) {
			this.noteMemoryOnly("the resolved note does not match the deck on screen");
			return;
		}
		if (this.coldReadPending) this.noticeTransient();
		else noticeThrownHold(this);
		if (!this.loaded || this.reloadDamaged) {
			this.saveAfterLoad = true;
			if (this.initialLoadFailed && !this.loadInFlight && !this.disposed) void this.startInitialLoad();
			armGoneLook(this);
			return;
		}
		const path = this.path;
		if (!path) {
			this.noteMemoryOnly(
				"no active file when the presentation opened",
				tl("the note it belongs to could not be identified")
			);
			return;
		}
		const other = lockedWith(this, path);
		if (other !== null) {
			this.dirty = true;
			log(`save held: ${path} shares its page id with ${other}; ink stays in memory`);
			this.noticeReadOnly(duplicateNotice(other));
			return;
		}
		if (this.sidecarId) {
			this.save(false);
			return;
		}
		if (this.claimInFlight) return;
		const proposed = this.host.newPageId();
		this.claimInFlight = this.host
			.claimId(path, proposed)
			.then(async (result) => {
				if (this.stale()) return;
				if (result.futureVersion !== undefined) {
					this.futureLocked = true;
					this.noticeReadOnly(
						tl("Handwriting: this note declares a newer Handwriting format. Ink drawn on it is not saved.")
					);
					return;
				}
				this.pageId = result.pageId;
				const sidecarId = slidesSidecarId(result.pageId);
				if (result.pageId !== proposed) await this.adoptSidecar(sidecarId);
				if (this.stale()) return;
				this.sidecarId = sidecarId;
				this.takeHandedInk();
				if (this.disposed) return;
				this.save(true);
			})
			.catch((err) => {
				log(`save failed: could not claim a page id for ${path}: ${String(err)}`);
				this.noticeSaveFailure();
			})
			.finally(() => {
				this.claimInFlight = null;
				this.actionsChanged();
			});
	}

	function snapshot(this: SlidesDeck): PageData | null {
		if (repairs.has(this)) return null;
		const sidecarId = this.sidecarId;
		const delivery = pendingDelivery.get(this);
		if (delivery && (!mayFollow(this, delivery) || !this.pageId ||
			delivery.destination?.id !== this.pageId || sidecarId !== slidesSidecarId(this.pageId))) return null;
		if (!sidecarId) return null;
		if (!gatesAside.has(this) && (this.futureLocked || this.reloadDamaged)) return null;
		if (!gatesAside.has(this) && lockedWith(this, this.path) != null) return null;
		const base = this.basePage ?? emptyPage(sidecarId);
		const strokes: InkStroke[] = [];
		for (const list of this.strokes.values()) strokes.push(...list);
		return {
			...base,
			pageId: sidecarId,
			surface: "slides",
			coordSpace: "slide-logical",
			...(this.deckSize ? { deck: this.deckSize } : {}),
			...(this.hashes.length > 0
				? { slides: projectedSlides(this).slides }
				: {}),
			strokes: orderedCopy(this, strokes),
		};
	}

	function save(this: SlidesDeck, immediate: boolean): void {
		if (hasPrivateSlides(this)) return;
		this.dirty = true;
		if (this.disposed) return;
		const page = this.snapshot();
		const sidecarId = this.sidecarId;
		if (!page || !sidecarId) return;
		const mine = savedHere.get(this) ?? new Set<string>();
		for (const s of page.strokes) if (!this.adoptedIds.has(s.id)) mine.add(s.id);
		savedHere.set(this, mine);
		const took = readTook.get(this);
		if (took) for (const s of page.strokes) took.delete(s.id);
		this.queuedIds = new Set(page.strokes.map(stroke => stroke.id));
		syncedInk.set(this, new Map(page.strokes.map((s) => [s.id, s])));
		if (!immediate) {
			pendingDelivery.delete(this);
			this.host.scheduleSidecar(sidecarId, page);
			if (diagnosticsEnabled()) log(`save scheduled: ${sidecarId}, ${page.strokes.length} stroke(s)`);
			return;
		}
		if (diagnosticsEnabled()) {
			log(`save scheduled: ${sidecarId}, ${page.strokes.length} stroke(s) (first write after claim)`);
		}
		void this.host.saveSidecarNow(sidecarId, page).catch((err) => {
			log(`save failed: ${sidecarId}: ${String(err)}`);
			this.noticeSaveFailure();
		});
	}

	function noticeSaveFailure(this: SlidesDeck): void {
		if (this.saveFailureNoticed) return;
		this.saveFailureNoticed = true;
		this.host.notify(tl("Handwriting: this presentation's ink could not be saved."));
	}

	function noticeReadOnly(this: SlidesDeck, message: string): void {
		if (this.readOnlyNoticed) return;
		this.readOnlyNoticed = true;
		this.host.notify(message);
	}

	function noticeTransient(this: SlidesDeck): void {
		if (this.transientNoticed) return;
		this.transientNoticed = true;
		this.host.notify(TRANSIENT_NOTICE);
	}

	function stale(this: SlidesDeck): boolean {
		return this.disposed && !this.draining;
	}

	function inFlightWork(this: SlidesDeck): Promise<unknown>[] {
		const out: Promise<unknown>[] = [];
		if (this.claimInFlight) out.push(this.claimInFlight);
		if (this.loadInFlight) out.push(this.loadInFlight);
		if (this.teardownDrain) out.push(this.teardownDrain);
		const copy = pendingCopy(this);
		if (copy) out.push(copy);
		return out;
	}

	function reloadCandidateSidecarId(this: SlidesDeck): string | null {
		if (hasPrivateSlides(this)) return null;
		if (this.disposed || this.draining) return null;
		if (!this.loaded || this.loadInFlight || this.claimInFlight) return null;
		if (this.noteMismatch || this.futureLocked) return null;
		if (lockedWith(this, this.path) != null && !this.coldReadPending && !this.reloadDamaged) return null;
		if (this.session.phase === "drawing" || this.erasing || this.eraseDirty) return null;
		return this.sidecarId;
	}

	async function reloadExternal(this: SlidesDeck, sidecarId: string): Promise<boolean> {
		if (this.reloadCandidateSidecarId() !== sidecarId) return false;
		const halves = pairHalves(this);
		if (!halves) return readOnRoad.call(this, sidecarId, undefined);
		let pairing: Promise<void> | null = null;
		const run = (async (): Promise<boolean> => {
			const found = await preparePair(this, sidecarId, halves);
			if (this.loadInFlight === pairing) this.loadInFlight = null;
			const road = found === "hold" ? "hold" : pairRoad(this, sidecarId, found, halves);
			if (road !== "hold") return readOnRoad.call(this, sidecarId, road);
			this.actionsChanged();
			return false;
		})();
		pairing = run.then(() => undefined, () => undefined);
		this.loadInFlight = pairing;
		this.actionsChanged();
		return run;
	}

	async function readOnRoad(this: SlidesDeck, sidecarId: string, road: ReloadRoad | undefined): Promise<boolean> {
		roadReads.set(this, (roadReads.get(this) ?? 0) + 1);
		const before = this.strokeFingerprint();
		this.loaded = false;
		let changed = false;
		let lifted = false;
		let none = false;
		const loading = this.adoptSidecar(sidecarId, !this.coldReadPending, false, () => { none = true; }, road)
			.then((result) => {
				if (this.stale()) return;
				if (none && this.reloadDamaged) {
					this.reloadDamaged = false;
					this.actionsReadBlocked = false;
					this.transientSince = null;
					if (this.transientNoticed) this.host.notify(TRANSIENT_GONE);
					this.transientNoticed = false;
					if (liftOwed.delete(this)) lifted = true;
					log(`sidecar loaded: none (${sidecarId} is gone); the held deck starts fresh`);
				}
				if (!result) return;
				if (liftOwed.has(this)) {
					liftOwed.delete(this);
					lifted = true;
					orderAfterLift(this);
				}
				changed = this.strokeFingerprint() !== before;
			})
			.finally(() => {
				this.loadInFlight = null;
				if (!this.reloadDamaged) dropGoneLook(this);
				const deferredSave = this.saveAfterLoad;
				if (!this.stale()) this.finishLoad();
				if ((changed || lifted) && this.dirty && !deferredSave && !this.disposed && !this.reloadDamaged) this.save(false);
				this.actionsChanged();
			});
		this.loadInFlight = loading;
		this.actionsChanged();
		await loading;
		return changed;
	}

	function strokeFingerprint(this: SlidesDeck): string {
		const parts: string[] = [];
		for (const [index, list] of this.strokes) {
			for (const s of list) parts.push(`${index}:${s.id}`);
		}
		return parts.sort().join(",");
	}

	function noteIdChanged(this: SlidesDeck, path: string, wasLocked: boolean, known?: string, keepHeld = true, slidesTaken = false): void {
		const repair = repairs.get(this);
		if (repair) {
			if (!repair.destination || repair.destination.id !== known || repair.following) return;
			if (!mayFollow(this, repair)) { repair.release(); return; }
			const loading = this.loadInFlight ?? this.claimInFlight;
			if (loading) {
				const again = () => {
					if (repairs.get(this) === repair) this.noteIdChanged(repair.file.path, false, known);
				};
				void loading.then(again, again);
			} else if (this.loaded && !this.noteMismatch && !this.futureLocked && !this.reloadDamaged && known) {
				this.followPageId(known);
			} else repair.release();
			return;
		}
		if (this.disposed || path !== this.path) return;
		if (leftLocked.delete(this)) {
			lockStood.add(this);
			lockEverStood.add(this);
		}
		const busy = this.loadInFlight ?? this.claimInFlight;
		if (busy) {
			const since = moveSeq;
			const again = (): void => this.noteIdChanged(followPath(this, path, since), wasLocked, known, keepHeld, slidesTaken);
			void busy.then(again, again);
			return;
		}
		if (this.reloadDamaged && this.loaded && !this.noteMismatch && !this.futureLocked && (known === undefined || known === this.pageId)) liftOwed.add(this);
		if (!this.loaded || this.noteMismatch || this.futureLocked || this.reloadDamaged) return;
		const pageId = known !== undefined ? known : this.host.readPageId(path);
		if (pageId === this.pageId) {
			const sidecarId = this.sidecarId;
			if (pageId === null || !sidecarId || this.host.duplicateLockedWith?.(path) != null) return;
			const blocked = this.actionsReadBlocked;
			const idRead = (road: ReloadRoad | undefined): void => {
				let read = false;
				let none = false;
				let putOff = false;
				const taken: ReloadRoad | undefined = road && "pairAgain" in road
					? { pairAgain: () => road.pairAgain().then((second) => {
						putOff = second === null;
						return second;
					}) }
					: road;
				const owed = liftOwed.has(this);
				liftOwed.add(this);
				const loading: Promise<void> = this.adoptSidecar(sidecarId, true, false, () => { none = true; }, taken)
					.then(
						(result) => {
							read = result !== null;
							if (this.stale()) return;
							if (putOff && !owed) liftOwed.delete(this);
							if (none) {
								this.actionsReadBlocked = blocked;
								liftOwed.delete(this);
							}
							if (!read) return;
							liftOwed.delete(this);
							orderAfterLift(this);
						},
						(err) => {
							log(`could not read ${sidecarId} again after the duplicate lock lifted: ${String(err)}`);
						}
					)
					.finally(() => {
						if (this.loadInFlight === loading) this.loadInFlight = null;
						if (!this.stale()) {
							const deferred = this.saveAfterLoad;
							this.finishLoad();
							const shownOnly = slidesTaken && none && !this.dirty && this.totalStrokes() > 0;
							if ((read || none) && !deferred && (this.dirty || shownOnly) && !this.disposed && !this.reloadDamaged) {
								const synced = syncedInk.get(this);
								this.persist();
								if (shownOnly && syncedInk.get(this) !== synced) this.dirty = false;
							}
						}
						this.actionsChanged();
					});
				this.loaded = false;
				this.loadInFlight = loading;
				this.actionsChanged();
			};
			const halves = lockEverStood.has(this) ? null : pairHalves(this);
			if (!halves) {
				idRead(undefined);
				return;
			}
			if (this.reloadCandidateSidecarId() !== sidecarId || this.host.hasQueuedSidecar?.(sidecarId) === true) {
				if (slidesTaken) idRead(undefined);
				return;
			}
			let pairing: Promise<void> | null = null;
			const run = (async (): Promise<void> => {
				const found = await preparePair(this, sidecarId, halves);
				if (this.loadInFlight === pairing) this.loadInFlight = null;
				if (this.stale()) return;
				const road = found === "hold" ? "hold" : pairRoad(this, sidecarId, found, halves);
				if (road !== "hold") idRead(road);
				else this.actionsChanged();
			})();
			pairing = run.then(() => undefined, () => undefined);
			this.loadInFlight = pairing;
			this.actionsChanged();
			return;
		}
		if (this.pageId === null) return;
		if (wasLocked) this.carryOwnStrokes(pageId ?? undefined);
		else if (pageId !== null && keepHeld) this.followPageId(pageId);
		else if (pageId !== null) this.carryOwnStrokes(pageId, true);
	}

	function followPageId(this: SlidesDeck, pageId: string): void {
		const repair = repairs.get(this);
		if (repair) {
			const target = repair.destination;
			if (!target || target.id !== pageId || repair.following || !mayFollow(this, repair)) return;
			repair.following = true;
			const sid = slidesSidecarId(pageId);
			const reconcile = async () => {
				const read = await this.host.loadSidecar(sid);
				if (!mayFollow(this, repair) || this.host.hasQueuedSidecar?.(sid) ||
					(!read && target.cloned) || read?.damaged || read?.recovered || read?.futureVersion !== undefined ||
					(read && (read.data.pageId !== sid || read.data.surface !== "slides"))) return;
				const page = read?.data ?? { ...emptyPage(sid), surface: "slides" as const, coordSpace: "slide-logical" as const };
				const held = new Map([...this.strokes.values()].flat().filter(s => !this.adoptedIds.has(s.id)).map(s => [s.id, s]));
				if (page.strokes.some(s => held.has(s.id) && JSON.stringify(held.get(s.id)) !== JSON.stringify(s))) return;

				const merged = await this.adoptSidecar(sid, true, true, undefined, { read: read ?? { data: page, recovered: false }, repairAttempt: repair });
				if (!merged || !mayFollow(this, repair) || this.futureLocked || this.reloadDamaged || this.host.hasQueuedSidecar?.(sid)) return;
				if (!copyOrder.has(this)) orderAfterLift(this);
				this.pageId = pageId;
				this.sidecarId = sid;
				if (hasPrivateSlides(this) || this.saveAfterLoad || this.dirty) pendingDelivery.set(this, repair);
				repairs.delete(this);
				privateEdits.delete(this);
			};
			const loading = reconcile().catch((err) => {
				log(`resolveDuplicate(${sid}): ${String(err)}`);
			}).finally(() => {
				if (this.loadInFlight === loading) this.loadInFlight = null;
				this.loaded = true;
				repair.release();
				if (this.disposed || repairs.has(this) || this.sidecarId !== sid) return;
				if (this.saveAfterLoad || this.dirty) {
					this.saveAfterLoad = false;
					this.persist();
				}
				this.actionsChanged();
			});
			this.loaded = false;
			this.loadInFlight = loading;
			return;
		}
		const sidecarId = slidesSidecarId(pageId);
		const loading: Promise<void> = this.adoptSidecar(sidecarId, false, true)
			.then(() => {
				if (this.stale()) return;
				this.pageId = pageId;
				this.sidecarId = sidecarId;
				log(`page id followed: ${this.path ?? "?"} now writes ${sidecarId}`);
			})
			.catch((err) => {
				this.futureLocked = true;
				log(`could not read ${sidecarId} after the note's id changed: ${String(err)}`);
				this.noticeReadOnly(
					tl("Handwriting: this presentation's ink file could not be read, so new ink is not being saved.")
				);
			})
			.finally(() => {
				if (this.loadInFlight === loading) this.loadInFlight = null;
				if (!this.stale()) {
					const deferred = this.saveAfterLoad;
					this.finishLoad();
					if (!deferred && this.dirty && !this.disposed && this.sidecarId === sidecarId) this.persist();
				}
				this.actionsChanged();
			});
		this.loaded = false;
		this.loadInFlight = loading;
		this.actionsChanged();
	}

	function carryOwnStrokes(this: SlidesDeck, pageId?: string, dropAll = false): void {
		let carried = 0;
		for (const [index, list] of [...this.strokes]) {
			const page = pageOfSlide(index);
			const own = dropAll
				? []
				: list.filter((s) => !this.adoptedIds.has(s.id)).map((s) => (s.page === page ? s : { ...s, page }));
			if (own.length > 0) this.strokes.set(index, own);
			else this.strokes.delete(index);
			carried += own.length;
		}
		this.pageId = null;
		this.sidecarId = null;
		this.basePage = null;
		this.adoptedIds = new Set();
		this.queuedIds = new Set();
		syncedInk.delete(this);
		lastDrop.delete(this);
		liftOwed.delete(this);
		lockStood.delete(this);
		lockEverStood.delete(this);
		savedHere.delete(this);
		readTook.delete(this);
		closeReadTried.delete(this);
		this.retainedSlides.clear();
		this.visualSlots.clear();
		this.history.clear();
		if (dropAll) log(`page id edited on ${this.path ?? "?"}: held ink of the old id dropped from the deck, ${pageId ?? "?"} read next`);
		else log(`shared id left by ${this.path ?? "?"}: ${carried} stroke(s) drawn here kept for ${pageId ?? "a fresh id"}, shared ink dropped`);
		this.actionsChanged();
		this.repaint();
		if (pageId !== undefined) {
			this.dirty = carried > 0;
			this.followPageId(pageId);
			return;
		}
		if (carried > 0) this.persist();
	}

	function handOverInk(this: SlidesDeck, sidecarId: string, landed: boolean): void {
		if (hasPrivateSlides(this)) return;
		const live = liveDeck();
		if (!live || live === this || live.disposed) return;
		const present = new Set<string>();
		const strokes: InkStroke[] = [];
		for (const list of this.strokes.values()) {
			for (const s of list) {
				present.add(s.id);
				if (!this.adoptedIds.has(s.id) && !this.queuedIds.has(s.id)) strokes.push(s);
			}
		}
		const dropped = [...this.adoptedIds].filter((id) => !present.has(id));
		log(`teardown: ${strokes.length} stroke(s) and ${dropped.length} erase(s) handed to the live deck on ${sidecarId}`);
		live.receiveInk({ sidecarId, strokes, dropped, landed });
	}

	function receiveInk(this: SlidesDeck, ink: HandedInk): void {
		if (this.loaded && this.sidecarId !== null && this.sidecarId !== ink.sidecarId) return;
		const queue = handedInk.get(this) ?? [];
		queue.push(ink);
		handedInk.set(this, queue);
		if (!this.loaded || this.sidecarId !== ink.sidecarId) return;
		const changed = this.takeHandedInk();
		if (changed || this.dirty) this.persist();
	}

	function takeHandedInk(this: SlidesDeck): boolean {
		const queue = handedInk.get(this);
		const id = this.sidecarId;
		if (!queue || !this.loaded || !id) return false;
		if (this.futureLocked || this.reloadDamaged || this.noteMismatch) return false;
		handedInk.delete(this);
		const present = new Set<string>();
		for (const list of this.strokes.values()) for (const s of list) present.add(s.id);
		const visualBySlot = new Map([...this.visualSlots].map(([visual, slot]) => [slot, visual]));
		const additions = new Map<number, InkStroke[]>();
		const drop = new Set<string>();
		for (const ink of queue) {
			if (ink.sidecarId !== id) continue;
			for (const s of ink.strokes) {
				if (present.has(s.id)) continue;
				present.add(s.id);
				const slot = slideOfPage(s.page);
				const index = visualBySlot.get(slot) ?? slot;
				const list = this.strokes.get(index) ?? [];
				list.push(s);
				this.strokes.set(index, list);
				readTook.get(this)?.delete(s.id);
				if (ink.landed) this.adoptedIds.add(s.id);
				const added = additions.get(index) ?? [];
				added.push(s);
				additions.set(index, added);
			}
			for (const dropped of ink.dropped) if (this.adoptedIds.has(dropped)) drop.add(dropped);
		}
		let removed = false;
		if (drop.size > 0) {
			for (const [index, list] of [...this.strokes]) {
				const kept = list.filter((s) => !drop.has(s.id));
				if (kept.length === list.length) continue;
				removed = true;
				if (kept.length > 0) this.strokes.set(index, kept);
				else this.strokes.delete(index);
			}
		}
		if (additions.size === 0 && !removed) return false;
		const gesture = this.gestureBefore;
		if (additions.size > 0) {
			this.history.rebaseInitial(additions);
			if (gesture) {
				const ids = new Set(gesture.strokes.map((s) => s.id));
				gesture.strokes.push(...(additions.get(gesture.index) ?? []).filter((s) => !ids.has(s.id)));
			}
		}
		if (removed) {
			this.history.clear();
			if (gesture) gesture.strokes = gesture.strokes.filter((s) => !drop.has(s.id));
		}
		log(`hand-over taken on ${id}: ${[...additions.values()].reduce((n, l) => n + l.length, 0)} stroke(s) added, ` +
			`${removed ? "erased file ink removed, undo history cleared" : "nothing removed"}`);
		this.actionsChanged();
		this.repaint();
		return true;
	}

	function liftHeld(this: SlidesDeck): boolean {
		if (!liftOwed.has(this) || !this.reloadDamaged || this.sidecarId === null) return false;
		return holdsUnsaved(this) || (lockStood.has(this) && !closeReadTried.has(this) && holdsSavedHere(this));
	}

	function readOwedLift(this: SlidesDeck): Promise<void> {
		const sidecarId = this.sidecarId!;
		closeReadTried.add(this);
		let none = false;
		const loading: Promise<void> = this.adoptSidecar(sidecarId, true, false, () => { none = true; })
			.then(
				(result) => {
					if (this.stale()) return;
					if (none) {
						this.reloadDamaged = false;
						liftOwed.delete(this);
					}
					if (!result) return;
					liftOwed.delete(this);
					orderAfterLift(this);
				},
				(err) => {
					log(`could not read ${sidecarId} again at the close: ${String(err)}`);
				}
			)
			.finally(() => {
				if (this.loadInFlight === loading) this.loadInFlight = null;
				if (!this.stale()) this.finishLoad();
			})
			.then(() => keepOnHeldFile(this) ?? undefined);
		this.loaded = false;
		this.loadInFlight = loading;
		return loading;
	}

function orderAfterLift(deck: SlidesDeck): void {
	const file = deck.basePage?.strokes ?? [];
	const order = new Map(file.map((s, i) => [s.id, i]));
	const drop = lastDrop.get(deck);
	const sources = file.map((s, key) => ({ s, key }));
	for (const s of drop?.gone ?? []) {
		const key = drop!.anchors.get(s.id);
		if (key !== undefined) sources.push({ s, key });
	}
	const keyOf = cutSources(sources, deck.strokes);
	for (const [index, list] of deck.strokes) {
		const keyed = list.map((s, i) => ({ s, i, key: order.get(s.id) ?? keyOf(s) ?? order.size + i }));
		deck.strokes.set(index, keyed.sort((a, b) => a.key - b.key || a.i - b.i).map((k) => k.s));
	}
	if (!(deck.disposed && repairs.has(deck))) deck.repaint();
}

function cutSources(sources: ReadonlyArray<{ s: InkStroke; key: number }>, held: ReadonlyMap<number, readonly InkStroke[]>): (s: InkStroke) => number | null {
	const onDeck = new Set<string>();
	for (const list of held.values()) for (const s of list) onDeck.add(s.id);
	const byTime = new Map<number, Array<{ s: InkStroke; key: number }>>();
	for (const c of sources) {
		if (onDeck.has(c.s.id)) continue;
		const same = byTime.get(c.s.createdAt);
		if (same) same.push(c);
		else byTime.set(c.s.createdAt, [c]);
	}
	return (s) => {
		for (const c of byTime.get(s.createdAt) ?? []) if (pieceOf(s, c.s)) return c.key;
		return null;
	};
}

const NEAR = 0.02;

function pieceOf(piece: InkStroke, f: InkStroke): boolean {
	if (piece.createdAt !== f.createdAt || piece.tool !== f.tool || piece.color !== f.color || piece.width !== f.width) return false;
	const p = piece.points, q = f.points;
	if (p.length < 2 || q.length < 2) return false;
	if (p.length === q.length && p.every((pt, i) => same(pt, q[i]!))) return false;
	const inner = p.slice(1, -1);
	if (inner.length === 0) {
		for (let i = 0; i < q.length - 1; i++) if (onSegment(p[0]!, q[i]!, q[i + 1]!) && onSegment(p[1]!, q[i]!, q[i + 1]!)) return true;
		return false;
	}
	for (let k = 1; k + inner.length < q.length; k++) {
		if (!inner.every((pt, j) => same(pt, q[k + j]!))) continue;
		if (onSegment(p[0]!, q[k - 1]!, q[k]!) && onSegment(p[p.length - 1]!, q[k + inner.length - 1]!, q[k + inner.length]!)) return true;
	}
	return false;
}

function movedPieceOf(piece: InkStroke, f: InkStroke): boolean {
	if (piece.createdAt !== f.createdAt) return false;
	const p = piece.points, q = f.points;
	if (p.length < 3 || q.length < 3) return false;
	const first = p[1]!;
	for (let k = 1; k < q.length - 1; k++) {
		const dx = first.x - q[k]!.x, dy = first.y - q[k]!.y;
		if (Math.abs(dx) <= NEAR && Math.abs(dy) <= NEAR) continue;
		if (pieceOf(piece, { ...f, points: q.map((pt) => ({ ...pt, x: pt.x + dx, y: pt.y + dy })) })) return true;
	}
	return false;
}

function same(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
	return Math.abs(a.x - b.x) <= NEAR && Math.abs(a.y - b.y) <= NEAR;
}

function onSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): boolean {
	const dx = b.x - a.x, dy = b.y - a.y;
	const len = dx * dx + dy * dy;
	const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len));
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) <= NEAR;
}

export function installSlidesPersistence(proto: SlidesDeck): void {
	installMethods(proto, {
		startInitialLoad,
		loadSidecar,
		finishLoad,
		adoptSidecar,
		noteMemoryOnly,
		persist,
		snapshot,
		save,
		noticeSaveFailure,
		noticeReadOnly,
		noticeTransient,
		stale,
		inFlightWork,
		reloadCandidateSidecarId,
		reloadExternal,
		strokeFingerprint,
		noteIdChanged,
		followPageId,
		carryOwnStrokes,
		handOverInk,
		receiveInk,
		takeHandedInk,
		liftHeld,
		readOwedLift,
	});
}
