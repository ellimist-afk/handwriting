import { InkStroke } from "../ink/Stroke";
import { PageData, ParseResult, emptyPage, parsePage, serializePage, type PdfLinkData } from "../model/PageData";
import { holdsWrittenNumbers, withPlainNumbers, withWrittenFields, writtenJson } from "../model/PageMigrate";
import { ADOPTION_QUIET_MS, ADOPTION_RUN_GAP_MS, ADOPTION_STILL_FAILING } from "../inline/InlineInkStore";
import type {
	ExternalAdoptionHeldReason,
	ExternalAdoptionResult,
} from "../inline/InlineInkStore";
import type { ExternalAdoptionPrep, PreparedExternalAdoption } from "../persistence/PageStore";
import { contentStamp, pdfLinksLost } from "../persistence/PageStore";
import { InkFolderListingFailed } from "../persistence/InkFolder";
import { runDetached } from "../util/Detached";
import { applyOp, cutFrom, rememberDepth, splitParents, type LinkStep } from "./PdfInkHistory";
import { canCarryPdfLinks, carriedBase, mergePdfLinks } from "./PdfCarryBase";
import type { InkOp } from "../inline/InkHistory";
import { timerHost } from "../util/RuntimeScheduler";
import {
	familyOf,
	isDeletedClaim,
	isLeavingClaim,
	isNewFor,
	isPdfInkId,
	offeredPaths,
	pairWaiting,
	pairsByName,
	waitingClaims,
	waitingKey,
	type WaitingDeletion,
} from "./PdfIdentity";
import { tl } from "../i18n/tl";

const EMPTY: readonly InkStroke[] = [];
const DEFERRED_RETRY_FIRST_MS = 10_000;
const DEFERRED_RETRY_MOST_MS = 5 * 60_000;
const PDF_CREATE_MARK_MS = 90_000;
const CLAIM_WAIT_MS = PDF_CREATE_MARK_MS;
const MISSING_INK_FILE = tl("this PDF's ink file is missing.\n\nyour ink is still on screen. your next stroke saves it again.");

function inkFingerprint(strokes: readonly InkStroke[]): string {
	return strokes.map((s) => `${s.page}/${s.id}:${s.bbox.x},${s.bbox.y}:${s.color}`).join("|");
}

function freezePage(page: PageData): PageData | null {
	return typeof structuredClone === "function" ? structuredClone(page) : null;
}

function adoptionHeld(reason: ExternalAdoptionHeldReason): ExternalAdoptionResult {
	return { outcome: "held", changed: false, reason };
}

const ADOPTION_UNAVAILABLE: ExternalAdoptionResult = { outcome: "unavailable", changed: false };

export const PDF_COORD_SPACE = "page-css@1";

export interface PdfInkHost {
	load(id: string, options?: { restore?: boolean }): Promise<ParseResult | null>;
	schedule(id: string, data: PageData): void;
	notice(message: string): void;
	prepareExternalAdoption?(id: string, outgoing: PageData): Promise<ExternalAdoptionPrep>;
	acceptExternalAdoption?(prepared: PreparedExternalAdoption): void;
	penDown?(): boolean;
	inkFileThere?(id: string): Promise<boolean>;
}

interface PdfClaimStore {
	listIds(prefix: string): Promise<string[]>;
	readPdfPaths(id: string): Promise<string[] | null>;
	readPdfClaim(id: string): Promise<{ paths: string[] | null; mtime: number } | null>;
	remove(id: string): Promise<boolean>;
	resolvePath(id: string): Promise<string>;
	readText(path: string): Promise<string>;
	readonly knownHash: ReadonlyMap<string, string>;
	hasQueuedWrite(id: string): boolean;
}

export interface PdfDeleteContext {
	store: PdfClaimStore;
	listPdfPaths: () => string[];
	familyForPath: (path: string) => Promise<string | null>;
	graceMs: number;
	release: (id: string) => void;
	inkPairedOnto?: (path: string, id: string) => void;
	leaveTies?: (id: string, path: string) => LeaveTie[];
	leaveMovedBack?: (id: string, path: string, next: string) => void;
	leavesOff?: (path: string) => { found: string; kept: string }[];
	leaveFollowed?: (found: string, kept: string, path: string, next: string) => void;
	renamedFrom?: (path: string) => { path: string; family: string }[];
	keptFor?: (path: string) => string[];
	renamedOffStanding?: (oldPath: string, deletedPath: string) => string[];
}

export interface LeaveTie {
	found: string;
	kept: string;
	was: readonly string[];
}

export interface PdfPendingDeleteStore {
	load(): unknown;
	save(saved: string | null): void;
	context(): PdfDeleteContext;
}

interface SavedPendingDelete {
	path: string;
	existingPaths: string[];
	held?: string[];
	paired?: true;
	arrived?: string[];
	moved?: string[];
	deferred?: string[];
	onto?: true;
}

interface PendingPdfDeletion {
	existingPaths: Set<string>;
	listPdfPaths: () => string[];
	familyForPath: (path: string) => Promise<string | null>;
	store: PdfClaimStore;
	release: (id: string) => void;
	inkPairedOnto?: (path: string, id: string) => void;
	leaveTies?: (id: string, path: string) => LeaveTie[];
	leaveMovedBack?: (id: string, path: string, next: string) => void;
	leavesOff?: (path: string) => { found: string; kept: string }[];
	leaveFollowed?: (found: string, kept: string, path: string, next: string) => void;
	renamedOffStanding?: (oldPath: string, deletedPath: string) => string[];
	timer: number;
	paired: boolean;
	held: Set<string>;
	arrived: Set<string>;
	moved: Set<string>;
	ontoFamily?: string | null;
	ontoReads: number;
	leftTo: Set<string>;
	newAtDefer?: Set<string>;
	retryMs: number;
	ownStamps: Map<string, string>;
	oldNames: readonly { path: string; family: string }[];
	keptFamilies: ReadonlySet<string>;
}

interface ClaimWait {
	from: string;
	stamp: string;
	gone: Set<string>;
	claims: string[];
	restored: boolean;
	store: PdfClaimStore;
	release: (id: string) => void;
	timer: number;
	retryMs: number;
}

interface SavedClaimWait {
	claimWait: { id: string; from: string; claims: string[]; gone: string[]; stamp: string };
}

interface PdfRecord {
	strokes: InkStroke[];
	links: PdfLinkData[];
	mutationGeneration: number;
	load: "no" | "loading" | "yes";
	basePage: PageData | null;
	claimedPaths: string[] | null;
	loadInFlight: Promise<void> | null;
	unreadableLocked: boolean;
	futureLocked: boolean;
	noticed: boolean;
	futureNoticed: boolean;
	adoptionNoticed: boolean;
	adoptionFailingSince: number | null;
	adoptionLastFailureAt: number | null;
	live: { page: number; slots: number[]; list: InkStroke[] } | null;
	byPage: { from: InkStroke[]; length: number; pages: Map<number, InkStroke[]> } | null;
	eraseRevision?: number;
	arrivals?: { id: string; page: number; createdAt: number; here?: boolean }[];
	linkHistory?: {
		removed: Map<string, number>;
		parents: Map<string, string>;
		steps: Map<LinkStep, Pick<LinkStep, "before" | "after">>;
	};
}

function grownLinks(pieces: ReadonlyMap<string, string>, links: readonly PdfLinkData[], undo: boolean): readonly PdfLinkData[] {
	if (!pieces.size || !links.length) return links;
	const owner = new Map<string, number>();
	links.forEach((link, i) => link.strokeIds.forEach((s) => owner.set(s, i)));
	const added: string[][] = links.map(() => []);
	if (undo) {
		const parents = new Map<string, number>();
		for (const [piece, from] of pieces) {
			if (owner.has(from)) continue;
			const i = owner.get(piece) ?? -1;
			parents.set(from, parents.has(from) && parents.get(from) !== i ? -1 : i);
		}
		for (const [from, i] of parents) if (i >= 0) added[i]!.push(from);
	} else {
		for (const [piece, from] of pieces) {
			const i = owner.get(from);
			if (i === undefined || owner.has(piece)) continue;
			owner.set(piece, i);
			added[i]!.push(piece);
		}
	}
	if (!added.some((ids) => ids.length)) return links;
	return links.map((link, i) => (added[i]!.length ? { ...link, strokeIds: [...link.strokeIds, ...added[i]!] } : link));
}

function linkHistory(rec: PdfRecord): NonNullable<PdfRecord["linkHistory"]> {
	return rec.linkHistory ??= { removed: new Map(), parents: new Map(), steps: new Map() };
}

function resetRemovals(rec: PdfRecord, incoming?: readonly PdfLinkData[], prior = rec.links) {
	const history = rec.linkHistory;
	if (!history) return { links: incoming };
	const placed = new Set(rec.strokes.map(st => st.id));
	const named = new Set(incoming?.flatMap(link => link.strokeIds));
	const previous = new Map(prior.map(link => [link.id, link]));
	const links = incoming?.map(link => {
		const old = previous.get(link.id);
		if (!old || old.page !== link.page || !link.strokeIds.some(id => old.strokeIds.includes(id))) return link;
		const missing = old.strokeIds.filter(id => !named.has(id) && !placed.has(id) && history.removed.get(id) === link.page);
		for (const id of missing) named.add(id);
		return missing.length ? { ...link, strokeIds: [...link.strokeIds, ...missing] } : link;
	});
	const represented = new Set<string>();
	for (const piece of named) {
		let parent = history.parents.get(piece);
		while (parent && !represented.has(parent)) {
			represented.add(parent);
			parent = history.parents.get(parent);
		}
	}
	const absent = new Map<string, number>();
	for (const [id, page] of history.removed) {
		if (placed.has(id) || (!named.has(id) && !represented.has(id))) history.removed.delete(id);
		else if (!represented.has(id)) absent.set(id, page);
	}
	for (const [piece, parent] of history.parents) if (placed.has(piece)) absent.delete(parent);
	return { links, absent };
}

function pruneRemovals(rec: PdfRecord, pending?: readonly PdfLinkData[]): void {
	const history = rec.linkHistory;
	if (!history?.removed.size) return;
	const needed = new Set<string>();
	const keep = (links: readonly PdfLinkData[]) => {
		for (const link of links) for (const id of link.strokeIds) needed.add(id);
	};
	keep(rec.links);
	if (pending) keep(pending);
	for (const step of history.steps.values()) {
		keep(step.before);
		keep(step.after);
	}
	for (const id of history.removed.keys()) {
		if (needed.has(id)) continue;
		history.removed.delete(id);
		history.parents.delete(id);
	}
}

const returnPage = new WeakMap<readonly InkStroke[], { pages: Set<number>; arrivals: NonNullable<PdfRecord["arrivals"]>; from: number; whole: Set<string>; sources: Set<string>; beside: Set<string> }>();

const line = (rec: PdfRecord, ids: Iterable<string>) => { const up = new Set(ids); for (const key of up) up.add(cutFrom(rec, key) ?? key); return up; };

function noteRead(rec: PdfRecord, incoming: readonly InkStroke[], shown: readonly InkStroke[] = []): void {
	const had = new Set([...rec.strokes, ...(rec.live?.list ?? []), ...shown].map(st => st.id)), arrivals = rec.arrivals ??= [];
	for (const { id, page, createdAt } of incoming) if (page !== undefined && !had.has(id)) arrivals.push({ id, page, createdAt });
}

const stepMembers = new WeakMap<readonly InkStroke[], Set<string>>();
const stepFields = new WeakMap<readonly InkStroke[], Map<string, string>>();
type MovePositions = Map<string, { before: InkStroke; after: InkStroke }>;
const movedInk = new WeakMap<InkOp, MovePositions>();
const movingInk = new WeakMap<object, { path: string; record: PdfRecord; positions: MovePositions } | null>();
const heldMembers = new WeakMap<PdfRecord, Set<Set<string>>>();
const pendingRelease = new WeakMap<PdfRecord, Set<string>>();

function trackStepMembers(rec: PdfRecord, removed: readonly InkStroke[], held: Set<string>): void {
	held.clear();
	const absent = rec.linkHistory?.removed;
	if (!absent?.size) return;
	for (const st of removed) if (absent.has(st.id)) held.add(st.id);
}

function trackLinkMembers(rec: PdfRecord, op: InkOp, sources?: ReadonlyMap<string, string>): void {
	rememberDepth(rec, rec.strokes, op, sources);
	if (!rec.links.length && !rec.linkHistory?.steps.size) return;
	if (op.type !== "replace" && op.type !== "remove" && op.type !== "add") return;
	const history = linkHistory(rec);
	const removed = op.type === "replace" ? op.removed : op.type === "remove" ? op.strokes : [];
	const inserted = op.type === "replace" ? op.inserted : op.type === "add" ? op.strokes : [];
	for (const stroke of removed) {
		if (stroke.page !== undefined) history.removed.set(stroke.id, stroke.page);
	}
	for (const stroke of inserted) history.removed.delete(stroke.id);
	const inverse = op.type === "replace" && !sources ? splitParents.get(op.removed) : undefined;
	for (const [piece, parent] of sources ?? inverse ?? []) history.parents.set(piece, parent);
	if (removed.length) pruneRemovals(rec);
	const held = stepMembers.get(removed) ?? stepMembers.get(inserted);
	if (held) trackStepMembers(rec, removed, held);
	const pieces = sources ?? inverse;
	if (!pieces?.size) return;
	const grow = (links: readonly PdfLinkData[]) => grownLinks(pieces, links, !!inverse);
	const grown = grow(rec.links);
	if (grown !== rec.links) {
		rec.links = grown.map((link, index) => {
			const placed = rec.links[index]!;
			if (!inverse || link === placed) return link;
			const recovered = new Set(link.strokeIds.slice(placed.strokeIds.length));
			for (const step of history.steps.values()) {
				for (const prior of [step.before[index], step.after[index]]) {
					if (prior?.id !== link.id || prior.strokeIds.length !== link.strokeIds.length) continue;
					const rest = prior.strokeIds.filter(id => !recovered.has(id));
					if (rest.length === placed.strokeIds.length && rest.every((id, i) => id === placed.strokeIds[i])) {
						return { ...link, strokeIds: prior.strokeIds };
					}
				}
			}
			return link;
		});
	}
	for (const step of history.steps.values()) {
		step.before = grow(step.before);
		step.after = grow(step.after);
	}
}

function withLiveLinks(rec: PdfRecord, base: PageData): PageData {
	if (Object.hasOwn(base.unknownTop, "pdfLinks")) return base;
	return rec.links.length || base.pdfLinks !== undefined ? { ...base, pdfLinks: rec.links } : base;
}

function freshRecord(): PdfRecord {
	return {
		strokes: [],
		links: [],
		mutationGeneration: 0,
		load: "no",
		basePage: null,
		claimedPaths: null,
		loadInFlight: null,
		unreadableLocked: false,
		futureLocked: false,
		noticed: false,
		futureNoticed: false,
		adoptionNoticed: false,
		adoptionFailingSince: null,
		adoptionLastFailureAt: null,
		live: null,
		byPage: null,
	};
}

const unsavedWhileUnreadable = new WeakSet<PdfRecord>();

const writtenNumbers = new WeakMap<PdfRecord, { base: PageData; written: unknown }>();

const renamedOffUnderLock = new WeakMap<PdfRecord, Set<string>>();

const GONE_LOOK_MS = 10_000;

const GONE_LOOK_PEN_MS = 1000;

const readAtExit = new WeakSet<PdfRecord>();

function materialize(rec: PdfRecord): void {
	const live = rec.live;
	if (!live) return;
	rec.live = null;
	const { slots, list } = live;
	if (slots.length === 0) {
		rec.strokes = [...rec.strokes, ...list];
		return;
	}
	const kept = standInPlace(rec, slots, list) ?? keepSlots(rec.strokes, slots, list);
	if (kept) {
		rec.strokes = kept;
		return;
	}
	const out: InkStroke[] = [];
	let next = 0;
	let slot = 0;
	for (let i = 0; i < rec.strokes.length; i++) {
		if (slot < slots.length && slots[slot] === i) {
			if (slot === slots.length - 1) while (next < list.length) out.push(list[next++]!);
			else if (next < list.length) out.push(list[next++]!);
			slot++;
		} else out.push(rec.strokes[i]!);
	}
	rec.strokes = out;
}

function standInPlace(rec: PdfRecord, slots: readonly number[], list: readonly InkStroke[]): InkStroke[] | null {
	const strokes = rec.strokes;
	const slotOf = new Map<string, number>();
	slots.forEach((i, k) => slotOf.set(strokes[i]!.id, k));
	const held: InkStroke[][] = slots.map(() => []);
	let last = 0;
	for (const s of list) {
		let k = slotOf.get(s.id);
		const walked = new Set<string>();
		for (let from = cutFrom(rec, s.id); k === undefined && from !== undefined && !walked.has(from); from = cutFrom(rec, from)) {
			walked.add(from);
			k = slotOf.get(from);
		}
		if (k === undefined || k < last) return null;
		last = k;
		held[k]!.push(s);
	}
	const out: InkStroke[] = [];
	let k = 0;
	for (let i = 0; i < strokes.length; i++) {
		if (k < slots.length && slots[k] === i) out.push(...held[k++]!);
		else out.push(strokes[i]!);
	}
	return out;
}

function keepSlots(strokes: readonly InkStroke[], slots: readonly number[], list: readonly InkStroke[]): InkStroke[] | null {
	const slotOf = new Map<string, number>();
	slots.forEach((i, k) => slotOf.set(strokes[i]!.id, k));
	const survivor = new Set<number>();
	const pieces: InkStroke[][] = [[]];
	let last = -1;
	for (const s of list) {
		const k = slotOf.get(s.id);
		if (k !== undefined && !survivor.has(k)) {
			if (k < last) return null;
			last = k;
			survivor.add(k);
			pieces.push([]);
		} else pieces[pieces.length - 1]!.push(s);
	}
	const removed: number[][] = pieces.map(() => []);
	let gap = 0;
	for (let k = 0; k < slots.length; k++) {
		if (survivor.has(k)) gap++;
		else removed[gap]!.push(k);
	}
	const out: InkStroke[] = [];
	const used = pieces.map(() => 0);
	const flush = (g: number) => {
		out.push(...pieces[g]!.slice(used[g]));
		used[g] = pieces[g]!.length;
	};
	let k = 0;
	gap = 0;
	for (let i = 0; i < strokes.length; i++) {
		if (k < slots.length && slots[k] === i) {
			if (survivor.has(k)) {
				if (removed[gap]!.length === 0) flush(gap);
				out.push(strokes[i]!);
				gap++;
				if (gap === pieces.length - 1 && removed[gap]!.length === 0) flush(gap);
			} else {
				const g = removed[gap]!;
				if (used[gap]! < pieces[gap]!.length) out.push(pieces[gap]![used[gap]!++]!);
				if (g[g.length - 1] === k) flush(gap);
			}
			k++;
		} else out.push(strokes[i]!);
	}
	return out;
}

function strokeCount(rec: PdfRecord): number {
	return rec.live ? rec.strokes.length - rec.live.slots.length + rec.live.list.length : rec.strokes.length;
}

export class PdfInkStore {
	private byId = new Map<string, PdfRecord>();
	private host: PdfInkHost | null = null;
	private readonly goneLooks = new Map<PdfRecord, { timer: number; due: boolean; gone: boolean }>();
	private looksStopped = false;
	private pendingDeleted = new Map<string, PendingPdfDeletion>();
	private claimWaits = new Map<string, ClaimWait>();
	private landing = new Map<string, { gone: Set<string>; to: string[]; store: PdfClaimStore }>();
	private waitsEnded = new Map<string, { ids: string[]; release: (id: string) => void }>();
	private readonly createdAt = new Map<string, number>();
	private retiring: Promise<void> = Promise.resolve();
	private pendingStore: PdfPendingDeleteStore | null = null;
	private parkedPersists = new Set<Promise<void>>();
	private parkedById = new Map<string, number>();
	private readonly afterLayout: ((start: () => void) => void) | undefined;
	private layoutWaiting: (() => void)[] | undefined;
	private layoutCame = false;
	private listPending = false;
	private readonly openedBeforeList = new Set<string>();

	constructor(opts: { afterLayout?: (start: () => void) => void } = {}) {
		this.afterLayout = opts.afterLayout;
	}

	async settle(maxWaitMs = 2000): Promise<boolean> {
		let expire: (v: boolean) => void = () => {};
		const deadline = new Promise<boolean>((r) => {
			expire = r;
		});
		const scheduler = timerHost();
		const timer = scheduler.setTimeout(() => expire(true), maxWaitMs);
		try {
			for (let pass = 0; pass < 4; pass++) {
				const inFlight: Promise<unknown>[] = [];
				for (const rec of this.byId.values()) if (rec.loadInFlight) inFlight.push(rec.loadInFlight);
				if (inFlight.length === 0) return true;
				const timedOut = await Promise.race([Promise.all(inFlight).then(() => false), deadline]);
				if (timedOut) return false;
			}
			return false;
		} finally {
			scheduler.clearTimeout(timer);
		}
	}

	parkedInk(): boolean {
		return this.parkedPersists.size > 0;
	}

	attachHost(host: PdfInkHost): void {
		this.host = host;
	}

	attachPendingDeletes(store: PdfPendingDeleteStore): void {
		this.pendingStore = store;
		const context = store.context();
		let raw = store.load();
		try {
			if (typeof raw === "string") raw = JSON.parse(raw);
		} catch {
			raw = null;
		}
		if (!Array.isArray(raw)) return;
		const restored: [string, PendingPdfDeletion][] = [];
		for (const entry of raw as unknown[]) {
			const waited = (entry as Partial<SavedClaimWait> | null)?.claimWait;
			if (waited !== null && typeof waited === "object") {
				this.restoreWait(waited, context);
				continue;
			}
			const saved = entry as Partial<SavedPendingDelete> | null;
			if (typeof saved?.path !== "string" || !Array.isArray(saved.existingPaths)) continue;
			let existing = saved.existingPaths.filter((p): p is string => typeof p === "string");
			const old =
				saved.onto !== true &&
				saved.held === undefined &&
				saved.paired === undefined &&
				saved.arrived === undefined &&
				saved.moved === undefined &&
				saved.deferred === undefined;
			if (old) existing = existing.filter((p) => p !== saved.path);
			const held = Array.isArray(saved.held) ? saved.held.filter((p): p is string => typeof p === "string") : [];
			const arrived = Array.isArray(saved.arrived) ? saved.arrived.filter((p): p is string => typeof p === "string") : [];
			const deferred = Array.isArray(saved.deferred) ? saved.deferred.filter((p): p is string => typeof p === "string") : undefined;
			const moved = Array.isArray(saved.moved)
				? saved.moved.filter((p): p is string => typeof p === "string" && arrived.includes(p))
				: saved.onto === true
					? arrived
					: [];
			const pending = this.recordDeletion(saved.path, context, existing, held, saved.paired === true, arrived, deferred);
			for (const id of moved) pending.moved.add(id);
			this.readOnto(saved.path, pending);
			restored.push([saved.path, pending]);
			this.savePendingDeletes();
		}
		if (restored.length === 0 && this.claimWaits.size === 0) return;
		const start = (): void => {
			this.listPending = false;
			for (const [path, pending] of restored) {
				if (this.pendingDeleted.get(path) === pending) this.armRetirement(path, pending, context.graceMs);
			}
		};
		if (this.afterLayout) {
			this.listPending = true;
			this.whenLayoutReady(start);
		} else start();
	}

	whenLayoutReady(fn: () => void): void {
		if (!this.afterLayout || this.layoutCame) return fn();
		if (this.layoutWaiting) {
			this.layoutWaiting.push(fn);
			return;
		}
		const waiting = [fn];
		this.layoutWaiting = waiting;
		this.afterLayout(() => {
			this.layoutCame = true;
			this.layoutWaiting = undefined;
			for (const f of waiting) f();
		});
	}

	waitsForLayout(): boolean {
		return this.afterLayout !== undefined && !this.layoutCame;
	}

	private savePendingDeletes(): void {
		if (!this.pendingStore) return;
		const saved: (SavedPendingDelete | SavedClaimWait)[] = [...this.pendingDeleted].map(([path, p]) => this.savedForm(path, p));
		for (const [id, wait] of this.claimWaits) saved.push({ claimWait: this.savedWait(id, wait) });
		this.pendingStore.save(saved.length > 0 ? JSON.stringify(saved) : null);
	}

	private savedWait(id: string, wait: ClaimWait): SavedClaimWait["claimWait"] {
		const live = this.byId.get(id)?.claimedPaths;
		if (live) wait.claims = [...new Set(live)].filter((p) => !wait.gone.has(p));
		return { id, from: wait.from, claims: [...wait.claims], gone: [...wait.gone], stamp: wait.stamp };
	}

	private restoreWait(saved: Partial<SavedClaimWait["claimWait"]>, context: PdfDeleteContext): void {
		const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : []);
		const { id, from, stamp } = saved;
		if (typeof id !== "string" || typeof from !== "string" || typeof stamp !== "string" || this.claimWaits.has(id)) return;
		const gone = new Set(strings(saved.gone));
		const claims = strings(saved.claims).filter((p) => !gone.has(p));
		const rec = this.record(id);
		rec.claimedPaths = [...new Set([...claims, ...(rec.claimedPaths ?? [])])].filter((p) => !gone.has(p));
		const wait: ClaimWait = { from, stamp, gone, claims, restored: true, store: context.store, release: context.release, timer: 0, retryMs: 0 };
		this.claimWaits.set(id, wait);
		this.armLateLook(id, wait, CLAIM_WAIT_MS);
		this.readRestored(id);
	}

	private readRestored(id: string): void {
		const rec = this.byId.get(id);
		if (!this.host || !rec || rec.load !== "no") return;
		runDetached(this.loadRecord(id), `read the PDF ink of ${id} after a restart`);
	}

	private fromPairing(id: string, wait: ClaimWait): boolean {
		return this.byId.get(id)?.basePage != null && wait.store.knownHash.get(id) === wait.stamp;
	}

	private unreadRestored(id: string, wait: ClaimWait): void {
		const rec = this.byId.get(id);
		if (wait.restored && rec && rec.load === "yes" && !rec.loadInFlight && !this.fromPairing(id, wait)) rec.load = "no";
	}

	private savedForm(path: string, p: PendingPdfDeletion): SavedPendingDelete {
		return {
			path,
			existingPaths: [...p.existingPaths],
			...(p.held.size > 0 ? { held: [...p.held] } : {}),
			...(p.paired ? { paired: true as const } : {}),
			...(p.arrived.size > 0 ? { arrived: [...p.arrived] } : {}),
			...(p.moved.size > 0 || (p.existingPaths.has(path) && p.arrived.size > 0) ? { moved: [...p.moved] } : {}),
			...(p.newAtDefer ? { deferred: [...p.newAtDefer] } : {}),
			...(p.existingPaths.has(path) ? { onto: true as const } : {}),
		};
	}

	strokes(id: string): readonly InkStroke[] {
		return this.held(id)?.strokes ?? EMPTY;
	}

	strokesOnPage(id: string, page: number): InkStroke[] {
		const rec = this.byId.get(id);
		if (!rec) return [];
		if (rec.live?.page === page) return [...rec.live.list];
		let index = rec.byPage;
		if (!index || index.from !== rec.strokes || index.length !== rec.strokes.length) {
			const pages = new Map<number, InkStroke[]>();
			for (const s of rec.strokes) {
				const list = pages.get(s.page as number);
				if (list) list.push(s);
				else pages.set(s.page as number, [s]);
			}
			index = rec.byPage = { from: rec.strokes, length: rec.strokes.length, pages };
		}
		return [...(index.pages.get(page) ?? [])];
	}

	hasInk(id: string): boolean {
		const rec = this.byId.get(id);
		return !!rec && strokeCount(rec) > 0;
	}

	inkReady(id: string): boolean {
		const rec = this.byId.get(id);
		return !!rec && rec.load === "yes" && !rec.loadInFlight && !rec.unreadableLocked && !rec.futureLocked;
	}

	eraseRevision(id: string): number {
		return this.byId.get(id)?.eraseRevision ?? 0;
	}

	applyLivePage(id: string, op: InkOp, sources?: ReadonlyMap<string, string>): void {
		if (op.type !== "replace") throw new Error("Handwriting: applyLivePage takes a single-page replace");
		const page = (op.removed[0] ?? op.inserted[0])?.page;
		if (typeof page !== "number") return;
		const rec = this.record(id, false);
		if (rec.live && rec.live.page !== page) materialize(rec);
		if (!rec.live) {
			const slots: number[] = [];
			for (let i = 0; i < rec.strokes.length; i++) if (rec.strokes[i]!.page === page) slots.push(i);
			rec.live = { page, slots, list: slots.map((i) => rec.strokes[i]!) };
		}
		rec.live.list = applyOp(rec.live.list, op);
		trackLinkMembers(rec, op, sources);
		rec.mutationGeneration++;
	}

	private held(id: string): PdfRecord | undefined {
		const rec = this.byId.get(id);
		if (rec) materialize(rec);
		return rec;
	}

	canPersist(id: string): boolean {
		const rec = this.byId.get(id);
		if (!rec) return false;
		return (
			this.host !== null &&
			rec.load === "yes" &&
			!rec.loadInFlight &&
			!rec.unreadableLocked &&
			!rec.futureLocked
		);
	}

	stats(): { documents: number; strokes: number } {
		let strokes = 0;
		for (const rec of this.byId.values()) strokes += strokeCount(rec);
		return { documents: this.byId.size, strokes };
	}

	private record(id: string, fold = true): PdfRecord {
		let rec = this.byId.get(id);
		if (!rec) {
			rec = freshRecord();
			this.byId.set(id, rec);
		}
		if (fold) materialize(rec);
		return rec;
	}

	async ensureLoaded(id: string): Promise<boolean> {
		const wait = this.claimWaits.get(id);
		if (wait) await this.waitLook(id, wait);
		return this.loadRecord(id);
	}

	private async waitLook(id: string, wait: ClaimWait): Promise<void> {
		const look = await this.fileLook(wait.store, id);
		if (this.claimWaits.get(id) !== wait || typeof look === "string") return;
		if (look.stamp === wait.stamp) return this.unreadRestored(id, wait);
		if (look.stamp === wait.store.knownHash.get(id)) return this.endWait(id, wait, false);
		const claims = this.byId.get(id)?.claimedPaths;
		const owed = this.readOut(id) || wait.store.hasQueuedWrite(id) || wait.store.knownHash.get(id) !== wait.stamp || this.byId.get(id)?.unreadableLocked === true;
		if (!owed) {
			this.byId.delete(id);
			if (claims) this.record(id).claimedPaths = [...claims];
		}
		this.armLateLook(id, wait, 0);
	}

	readOut(id: string): boolean {
		return !!this.byId.get(id)?.loadInFlight;
	}

	async readLanded(id: string): Promise<void> {
		for (let rec = this.byId.get(id); rec?.loadInFlight; rec = this.byId.get(id)) await rec.loadInFlight;
	}

	private async loadRecord(id: string, recoverUnadopted?: () => void, priorLinks?: PdfLinkData[],
		prior?: { strokes: readonly InkStroke[]; page: PageData | null }): Promise<boolean> {
		const rec = this.record(id);
		if (!this.host || rec.load === "loading" || (rec.load === "yes" && !rec.unreadableLocked)) return false;
		const retryingDamagedRead = rec.unreadableLocked;
		rec.load = "loading";
		let settle = (): void => {};
		rec.loadInFlight = new Promise<void>((resolve) => {
			settle = resolve;
		});
		try {
			const result = await this.host.load(id, { restore: false });
			if (!result) {
				if (rec.unreadableLocked) {
					const look = this.goneLooks.get(rec);
					if (readAtExit.has(rec) || (look?.gone === true && look.due)) this.liftGone(id, rec);
					else this.armLook(id, rec, true);
				}
				return false;
			}
			this.dropGoneLook(rec);
			if (result.damaged) {
				rec.unreadableLocked = true;
				this.noteOnce(
					rec,
					"noticed",
					tl("Handwriting: this PDF's ink file could not be read yet. New ink on it is not saved until it loads.")
				);
				if (unsavedWhileUnreadable.has(rec)) this.armLook(id, rec, false);
				return false;
			}
			rec.unreadableLocked = false;
			if (result.futureVersion !== undefined) {
				rec.futureLocked = true;
				this.noteOnce(
					rec,
					"futureNoticed",
					tl("Handwriting: this PDF's ink was written by a newer version of Handwriting. ink drawn on it is not saved.")
				);
				if (result.data.strokes.length === 0) return false;
			}
			rec.basePage = result.data;
			const off = renamedOffUnderLock.get(rec);
			renamedOffUnderLock.delete(rec);
			const gone = this.claimWaits.get(id)?.gone;
			const disk = (result.data.pdfPaths ?? []).filter((p) => !off?.has(p) && gone?.has(p) !== true);
			rec.claimedPaths = [...new Set([...disk, ...(rec.claimedPaths ?? [])])];
			const persisted = result.data.strokes.filter((s) => typeof s.page === "number");
			materialize(rec);
			const seen = new Set(rec.strokes.map((s) => s.id));
			noteRead(rec, persisted, prior?.strokes);
			rec.strokes = [...persisted.filter((s) => !seen.has(s.id)), ...rec.strokes];
			const incoming = retryingDamagedRead || recoverUnadopted
				? resetRemovals(rec, result.data.pdfLinks, priorLinks) : { links: result.data.pdfLinks };
			rec.links = mergePdfLinks(retryingDamagedRead ? [] : rec.links, incoming.links, rec.strokes, incoming.absent);
			rec.mutationGeneration++;
			if (unsavedWhileUnreadable.has(rec)) this.persist(id, rec);
			if (prior && !rec.futureLocked && result.data.pageId === id) {
				this.rememberReload(id, prior.strokes, prior.page, result.data, persisted, seen);
			}
			return persisted.length > 0;
		} finally {
			readAtExit.delete(rec);
			if (rec.basePage === null) recoverUnadopted?.();
			rec.load = "yes";
			rec.loadInFlight = null;
			settle();
			this.finishRelease(id, rec);
		}
	}

	private liftGone(id: string, rec: PdfRecord): void {
		this.dropGoneLook(rec);
		rec.unreadableLocked = false;
		if (unsavedWhileUnreadable.has(rec)) this.persist(id, rec);
	}

	private armLook(id: string, rec: PdfRecord, gone: boolean): void {
		const waiting = this.goneLooks.get(rec);
		if (this.looksStopped || (waiting !== undefined && (waiting.gone || !gone))) return;
		this.dropGoneLook(rec);
		this.host?.penDown?.();
		const look = { timer: 0, due: false, gone };
		const fire = (): void => {
			if (this.byId.get(id) !== rec || !rec.unreadableLocked) {
				this.goneLooks.delete(rec);
				return;
			}
			if (this.host?.penDown?.() === true) {
				look.timer = timerHost().setTimeout(fire, GONE_LOOK_PEN_MS);
				return;
			}
			look.due = true;
			const read = (gone ? this.ensureLoaded(id) : this.checkThenLoad(id, rec, look)).finally(() => {
				if (this.goneLooks.get(rec) !== look) return;
				this.goneLooks.delete(rec);
				if (rec.unreadableLocked && unsavedWhileUnreadable.has(rec)) this.armLook(id, rec, false);
			});
			runDetached(read, `look again for the ink file of ${id}`);
		};
		look.timer = timerHost().setTimeout(fire, GONE_LOOK_MS);
		this.goneLooks.set(rec, look);
	}

	private async checkThenLoad(id: string, rec: PdfRecord, look: object): Promise<void> {
		const ask = this.host?.inkFileThere?.(id);
		if (ask === undefined || (await ask)) return;
		if (this.goneLooks.get(rec) !== look || this.byId.get(id) !== rec || !rec.unreadableLocked) return;
		await this.ensureLoaded(id);
	}

	private dropGoneLook(rec: PdfRecord): void {
		const look = this.goneLooks.get(rec);
		if (!look) return;
		timerHost().clearTimeout(look.timer);
		this.goneLooks.delete(rec);
	}

	commit(id: string, stroke: InkStroke): void {
		const rec = this.record(id);
		rec.strokes.push(stroke);
		rec.mutationGeneration++;
		this.persist(id, rec);
	}

	replaceAll(id: string, strokes: readonly InkStroke[]): void {
		const rec = this.record(id);
		const colour = this.pendingColour;
		this.pendingColour = undefined;
		if (colour && colour.rec === rec && colour.generation === rec.mutationGeneration && colour.before === rec.strokes) {
			this.carryColourVersion(colour.op, colour.before, strokes);
		}
		rec.live = null;
		rec.strokes = [...strokes];
		rec.mutationGeneration++;
		this.persist(id, rec);
	}

	dropLinksCleared(id: string, cleared: readonly InkStroke[], copied: readonly PdfLinkData[]): void {
		const rec = this.byId.get(id);
		if (!rec || !rec.links.length || !cleared.length) return;
		if (rec.basePage && Object.hasOwn(rec.basePage.unknownTop, "pdfLinks")) return;
		materialize(rec);
		const gone = new Map(cleared.map((s) => [s.id, s.page]));
		const here = new Set(rec.strokes.map((s) => s.id));
		const onPage = (link: PdfLinkData) => JSON.stringify({ ...link, strokeIds: link.strokeIds.filter((s) => gone.has(s) || here.has(s)) });
		const inCopy = new Set(copied.map(onPage));
		const links = rec.links.filter((link) =>
			!link.strokeIds.some((s) => gone.has(s)) || link.strokeIds.some((s) => here.has(s)) || !inCopy.has(onPage(link)));
		const named = new Set(links.flatMap((link) => link.strokeIds));
		for (const [stroke, page] of gone) {
			if (page !== undefined && named.has(stroke) && !here.has(stroke)) linkHistory(rec).removed.set(stroke, page);
		}
		if (links.length === rec.links.length) return;
		rec.links = links;
		pruneRemovals(rec);
		rec.mutationGeneration++;
		this.persist(id, rec);
	}

	keepWrittenNumbers(id: string, text: string): void {
		const rec = this.byId.get(id);
		if (!rec?.basePage) return;
		const written = writtenJson(text);
		if (written !== null) writtenNumbers.set(rec, { base: rec.basePage, written });
	}

	carrySource(id: string): PageData | null {
		const rec = this.byId.get(id);
		if (!rec || (!rec.basePage && !rec.links.length)) return null;
		return withLiveLinks(rec, rec.basePage ?? emptyPage(id));
	}

	links(id: string): readonly PdfLinkData[] {
		return this.byId.get(id)?.links ?? [];
	}

	setLinks(id: string, links: readonly PdfLinkData[]): boolean {
		if (!this.inkReady(id)) return false;
		const rec = this.record(id);
		if (rec.basePage && Object.hasOwn(rec.basePage.unknownTop, "pdfLinks")) return false;
		const next = mergePdfLinks([], links, rec.strokes);
		if (JSON.stringify(next) === JSON.stringify(rec.links)) return true;
		rec.links = next;
		pruneRemovals(rec);
		rec.mutationGeneration++;
		this.persist(id, rec);
		return true;
	}

	markRemoval(op: InkOp): void {
		const rec = this.byId.get(op.path);
		if (!rec) return;
		const removed = op.type === "remove" ? op.strokes : op.type === "replace" ? op.removed : [];
		const added = op.type === "add" ? op.strokes : op.type === "replace" ? op.inserted : [];
		for (const { id, page, createdAt } of added) if (page !== undefined) (rec.arrivals ??= []).push({ id, page, createdAt, here: true });
		if (!removed.length) return;
		const parents = added.length ? splitParents.get(added) : undefined;
		if (added.length && !parents) return;
		const split = new Set(parents?.values());
		const pages = new Set<number>();
		for (const st of removed) if (st.page !== undefined && !split.has(st.id)) pages.add(st.page);
		const arrivals = rec.arrivals ??= [];
		const whole = new Set(removed.filter(st => !split.has(st.id)).map(st => st.id));
		const beside = new Set(rec.strokes.filter(st => pages.has(st.page!) && !whole.has(st.id)).map(st => st.id));
		returnPage.set(removed, { pages, arrivals, from: arrivals.length, whole, sources: line(rec, whole), beside });
	}

	allowReturn(id: string, returning: readonly InkStroke[]): ReadonlySet<string> {
		const may = new Set(returning.map(st => st.id)), left = returnPage.get(returning);
		if (!left) return may;
		const rec = this.held(id), now = rec?.arrivals ?? [];
		const came = now.slice(now === left.arrivals ? left.from : 0)
			.filter(st => left.pages.has(st.page) && !may.has(st.id) && !left.beside.has(st.id) && (!st.here || now !== left.arrivals || left.sources.has(st.id)));
		for (const page of left.pages) {
			const lying = rec ? line(rec, rec.strokes.filter(st => st.page === page).map(st => st.id)) : new Set<string>();
			const times = new Set(came.filter(st => st.page === page).map(st => (st.createdAt > 0 ? st.createdAt : 0)));
			for (const st of returning) {
				if (st.page !== page) continue;
				if (left.whole.has(st.id) && lying.has(st.id)) may.delete(st.id);
				else if (times.size && (!(st.createdAt > 0) || times.has(0) || times.has(st.createdAt))) may.delete(st.id);
			}
		}
		return may;
	}

	followStep(strokes: readonly InkStroke[], kept: readonly InkStroke[]): void {
		const held = stepMembers.get(strokes), fields = stepFields.get(strokes);
		if (held) stepMembers.set(kept, held);
		if (fields) stepFields.set(kept, fields);
	}

	private readonly versions = new WeakMap<InkStroke, { origin: object; read: boolean }>();

	private pendingColour?: {
		rec: PdfRecord; generation: number; before: InkStroke[]; op: Extract<InkOp, { type: "recolour" }>;
	};

	private carryColourVersion(op: Extract<InkOp, { type: "recolour" }>, before: InkStroke[], after: readonly InkStroke[]): void {
		if (before.length !== after.length || op.strokeIds.length !== op.before.length || op.before.length !== op.after.length) return;
		const edits = new Map(op.strokeIds.map((id, i) => [id, i]));
		if (edits.size !== op.strokeIds.length || new Set(before.map(st => st.id)).size !== before.length) return;
		const changed: number[] = [];
		for (const [index, old] of before.entries()) {
			const next = after[index]!, i = edits.get(old.id);
			if (i === undefined) {
				if (next !== old) return;
				continue;
			}
			if (old.color !== op.before[i] || next.color !== op.after[i] || old.color === next.color) return;
			const keys = Object.keys(old) as (keyof InkStroke)[];
			if (keys.length !== Object.keys(next).length ||
				keys.some(k => !Object.hasOwn(next, k) || (k !== "color" && old[k] !== next[k]))) return;
			changed.push(index);
		}
		if (changed.length !== edits.size) return;
		for (const i of changed) {
			const version = this.versions.get(before[i]!);
			if (version) this.versions.set(after[i]!, version);
		}
	}

	private copyVersion(from: InkStroke, to: InkStroke): void {
		const version = this.versions.get(from) ?? { origin: {}, read: false };
		this.versions.set(from, version);
		this.versions.set(to, version);
	}

	private rememberReload(id: string, before: readonly InkStroke[], prior: PageData | null, page: PageData,
		persisted: readonly InkStroke[], local: ReadonlySet<string>): void {
		const previous = new Map(before.map(st => [st.id, st]));
		if (previous.size !== before.length || new Set(persisted.map(st => st.id)).size !== persisted.length) return;
		const base = emptyPage(id);
		for (const now of persisted) {
			const old = previous.get(now.id);
			if (!old || local.has(now.id)) continue;
			const version = this.versions.get(old);
			if (!version || now.points.length !== old.points.length || !old.points.every((p, i) =>
				Math.round(p.x * 100) / 100 === now.points[i]!.x && Math.round(p.y * 100) / 100 === now.points[i]!.y)) continue;
			if (JSON.stringify(prior?.unknownByObject[now.id]) !== JSON.stringify(page.unknownByObject[now.id])) continue;
			if (serializePage({ ...base, strokes: [old] }) !== serializePage({ ...base, strokes: [now] })) continue;
			this.versions.set(now, { origin: version.origin, read: true });
		}
	}

	private positionStands(recorded: InkStroke, now: InkStroke): boolean {
		const version = this.versions.get(now);
		const read = version?.read && version.origin === this.versions.get(recorded)?.origin;
		const same = (a: number, b: number) => a === b || (read && Math.round(a * 100) / 100 === b);
		return recorded.page === now.page && recorded.points.length === now.points.length &&
			recorded.points.every((p, i) => same(p.x, now.points[i]!.x) && same(p.y, now.points[i]!.y));
	}

	outgoingStands(id: string, leaving: readonly InkStroke[], live: readonly InkStroke[]): boolean {
		const extra = this.byId.get(id)?.basePage?.unknownByObject;
		const fields = stepFields.get(leaving);
		const wanted = new Map(leaving.map(st => [st.id, st]));
		if (wanted.size !== leaving.length) return false;
		let seen = 0;
		for (const now of live) {
			const recorded = wanted.get(now.id);
			if (!recorded) continue;
			seen++;
			if (fields?.get(now.id) !== JSON.stringify(extra?.[now.id])) return false;
			if (recorded === now) continue;
			if (!this.positionStands(recorded, now)) return false;
			const base = emptyPage(id);
			if (serializePage({ ...base, strokes: [recorded] }) !== serializePage({ ...base, strokes: [now] })) return false;
		}
		return seen === leaving.length;
	}

	rememberMove(step: InkOp, owner: object, phase: "frame" | "record"): (() => void) | undefined {
		if (step.type !== "move") return;
		const previous = movingInk.get(owner);
		if (phase === "record") movingInk.delete(owner);
		else movingInk.set(owner, null);
		const record = this.held(step.path);
		if (!record || previous === null || (previous && (previous.record !== record || previous.path !== step.path))) return;
		const ids = new Set(step.strokeIds);
		if (!ids.size || ids.size !== step.strokeIds.length) return;
		const members = () => record.strokes.filter(st => ids.has(st.id));
		const matches = (positions: MovePositions) => {
			const live = members();
			return positions.size === ids.size && live.length === ids.size && new Set(live.map(st => st.id)).size === ids.size &&
				live.every(st => {
					const last = positions.get(st.id)?.after;
					return last && st.page === last.page && st.points.length === last.points.length &&
						st.bbox.x === last.bbox.x && st.bbox.y === last.bbox.y &&
						st.bbox.width === last.bbox.width && st.bbox.height === last.bbox.height &&
						st.points.every((p, i) => p.x === last.points[i]!.x && p.y === last.points[i]!.y);
				});
		};
		if (previous && !matches(previous.positions)) return;
		if (phase === "record") {
			if (previous) movedInk.set(step, previous.positions);
			return;
		}
		const start = previous ? [...previous.positions.values()].map(p => p.after) : members();
		const before = previous ? start : applyOp(start, { ...step, dx: 0, dy: 0 });
		if (!previous) before.forEach((st, i) => this.copyVersion(start[i]!, st));
		const after = applyOp(before, step);
		const positions: MovePositions = new Map(after.map((st, i) => [st.id, {
			before: previous?.positions.get(st.id)?.before ?? before[i]!, after: st,
		}]));
		return () => {
			if (this.held(step.path) !== record || !matches(positions)) return;
			for (const st of members()) this.copyVersion(st, positions.get(st.id)!.after);
			movingInk.set(owner, { path: step.path, record, positions });
		};
	}

	moveStands(step: InkOp, live: readonly InkStroke[], redo: boolean): InkOp | undefined {
		if (step.type !== "move") return;
		const expected = movedInk.get(step);
		if (!expected || expected.size !== step.strokeIds.length) return;
		const removed: InkStroke[] = [], slots: number[] = [];
		for (const [index, now] of live.entries()) {
			const positions = expected.get(now.id);
			if (!positions) continue;
			const from = redo ? positions.before : positions.after;
			if (!this.positionStands(from, now)) return;
			removed.push(now);
			slots.push(index);
		}
		if (removed.length !== expected.size || new Set(removed.map(st => st.id)).size !== expected.size) return;
		const inserted = applyOp(removed, { ...step, dx: 0, dy: 0 });
		for (const st of inserted) {
			const positions = expected.get(st.id)!;
			const to = redo ? positions.after : positions.before;
			st.points.forEach((p, i) => {
				p.x = to.points[i]!.x;
				p.y = to.points[i]!.y;
			});
			st.bbox = { ...to.bbox };
			this.copyVersion(to, st);
		}
		return { type: "replace", path: step.path, removed, removedAt: slots, inserted, insertedAt: slots };
	}

	rememberInkStep(op: InkOp): ((reason?: "refused") => void) | undefined {
		if (!op.path || (op.type !== "replace" && op.type !== "add" && op.type !== "remove")) return;
		const id = op.path;
		const rec = this.byId.get(id);
		if (!rec) return;
		this.markRemoval(op);
		const held = new Set<string>();
		const sides = op.type === "replace" ? [op.removed, op.inserted] : [op.strokes];
		for (const side of sides) {
			stepMembers.set(side, held);
			const fields = new Map<string, string>();
			for (const st of side) {
				if (!this.versions.has(st)) this.versions.set(st, { origin: {}, read: false });
				const extra = rec.basePage?.unknownByObject[st.id];
				if (extra) fields.set(st.id, JSON.stringify(extra));
			}
			if (fields.size) stepFields.set(side, fields);
		}
		const active = heldMembers.get(rec) ?? new Set<Set<string>>();
		heldMembers.set(rec, active);
		active.add(held);
		if (op.type !== "add") trackStepMembers(rec, sides[0]!, held);
		return reason => {
			active.delete(held);
			for (const side of sides) stepMembers.delete(side);
			if (reason === "refused") return;
			if (!held.size || this.byId.get(id) !== rec) return;
			const pending = pendingRelease.get(rec) ?? new Set<string>();
			for (const key of held) pending.add(key);
			pendingRelease.set(rec, pending);
			this.finishRelease(id, rec);
		};
	}

	private finishRelease(id: string, rec: PdfRecord): void {
		const held = pendingRelease.get(rec);
		if (!held || this.byId.get(id) !== rec || !this.inkReady(id)) return;
		pendingRelease.delete(rec);
		const reachable = new Set(this.strokes(id).map(st => st.id));
		for (const other of heldMembers.get(rec) ?? []) for (const key of other) reachable.add(key);
		const links = rec.links.filter(link => !link.strokeIds.some(key => held.has(key)) ||
			link.strokeIds.some(key => reachable.has(key)));
		if (links.length !== rec.links.length && !this.putLinks(id, links)) return;
		for (const key of held) {
			if (reachable.has(key) || links.some(link => link.strokeIds.includes(key))) continue;
			rec.linkHistory?.removed.delete(key);
			rec.linkHistory?.parents.delete(key);
		}
	}

	trackLinkOp(op: InkOp): void {
		const rec = this.byId.get(op.path);
		this.pendingColour = rec && op.type === "recolour"
			? { rec, generation: rec.mutationGeneration, before: rec.strokes, op } : undefined;
		if (rec) trackLinkMembers(rec, op, op.type === "replace" ? splitParents.get(op.inserted) : undefined);
	}

	retireErasePieces(id: string, pieces: ReadonlySet<string>): void {
		const rec = this.byId.get(id);
		if (!rec?.linkHistory) return;
		const withoutPieces = (links: readonly PdfLinkData[]) => links.flatMap(link => {
			const strokeIds = link.strokeIds.filter(member => !pieces.has(member));
			if (strokeIds.length === link.strokeIds.length) return [link];
			return strokeIds.length ? [{ ...link, strokeIds }] : [];
		});
		rec.links = withoutPieces(rec.links);
		for (const step of rec.linkHistory.steps.values()) {
			step.before = withoutPieces(step.before);
			step.after = withoutPieces(step.after);
		}
		pruneRemovals(rec);
	}

	rememberLinkStep(entry: LinkStep): () => void {
		const rec = this.record(entry.path);
		const history = linkHistory(rec);
		history.steps.set(entry, { before: entry.before, after: entry.after });
		return () => {
			history.steps.delete(entry);
			if (history === rec.linkHistory) pruneRemovals(rec);
		};
	}

	linkSides(entry: LinkStep): Pick<LinkStep, "before" | "after"> {
		return this.byId.get(entry.path)?.linkHistory?.steps.get(entry) ?? entry;
	}

	withoutPicked(id: string, link: PdfLinkData, picked: ReadonlySet<string>): string[] {
		const history = this.byId.get(id)?.linkHistory;
		const parents = history?.parents;
		if (!history || !parents?.size) return link.strokeIds.filter(member => !picked.has(member));
		const members = new Set(link.strokeIds);
		const root = (key: string) => {
			const seen = new Set<string>();
			while (parents.has(key) && !seen.has(key)) {
				seen.add(key);
				key = parents.get(key)!;
			}
			return key;
		};
		const moved = new Set<string>(), staying = new Set<string>();
		for (const key of members) {
			if (picked.has(key)) moved.add(root(key));
			else if (!history.removed.has(key)) staying.add(root(key));
		}
		return link.strokeIds.filter(member => {
			if (picked.has(member)) return false;
			if (!history.removed.has(member)) return true;
			const family = root(member);
			if (moved.has(family) && !staying.has(family)) return false;
			const seen = new Set<string>();
			let key = parents.get(member);
			while (key && members.has(key) && !seen.has(key)) {
				if (picked.has(key)) return false;
				seen.add(key);
				key = parents.get(key);
			}
			return true;
		});
	}

	linksFit(id: string, links: readonly PdfLinkData[]): boolean {
		const pages = new Map(this.strokes(id).map((s) => [s.id, s.page]));
		const removed = this.byId.get(id)?.linkHistory?.removed;
		const seen = new Set<string>(), linkIds = new Set<string>();
		return links.every((link) => {
			if (!link.strokeIds.length || linkIds.has(link.id)) return false;
			linkIds.add(link.id);
			return link.strokeIds.every((s) => {
				const page = pages.has(s) ? pages.get(s) : removed?.get(s);
				if (seen.has(s) || page !== link.page) return false;
				seen.add(s);
				return true;
			});
		});
	}

	putLinks(id: string, links: readonly PdfLinkData[], pending?: readonly PdfLinkData[]): boolean {
		if (!this.inkReady(id)) return false;
		const rec = this.record(id);
		if (rec.basePage && Object.hasOwn(rec.basePage.unknownTop, "pdfLinks")) return false;
		if (!this.linksFit(id, links)) return false;
		if (JSON.stringify(links) === JSON.stringify(rec.links)) return true;
		rec.links = [...links];
		pruneRemovals(rec, pending);
		rec.mutationGeneration++;
		this.persist(id, rec);
		return true;
	}

	carryLinksInto(id: string, from: PageData | null): boolean {
		if (!this.inkReady(id)) return false;
		if (!from) return true;
		const rec = this.record(id);
		if (!canCarryPdfLinks(this.carrySource(id), from)) return false;
		const links = mergePdfLinks(rec.links, from.pdfLinks, rec.strokes);
		const opaque = Object.hasOwn(from.unknownTop, "pdfLinks") &&
			(!rec.basePage || !Object.hasOwn(rec.basePage.unknownTop, "pdfLinks"));
		if (!opaque && links === rec.links) return true;
		if (opaque) {
			const base = rec.basePage ?? emptyPage(id);
			rec.basePage = { ...base, unknownTop: { ...base.unknownTop, pdfLinks: from.unknownTop.pdfLinks } };
		}
		rec.links = links;
		rec.mutationGeneration++;
		this.persist(id, rec);
		return true;
	}

	carryInto(id: string, added: readonly InkStroke[], from: PageData | null): boolean {
		if (from && !canCarryPdfLinks(this.carrySource(id), from)) return false;
		const beside = from !== null && (!!from.pdfLinks?.length || carriedBase(null, id, from, added) !== null);
		if (beside && !this.inkReady(id)) return false;
		const held = this.byId.get(id);
		if (held === undefined || held.load === "no") return false;
		const rec = this.record(id);
		const base = from && beside ? carriedBase(rec.basePage, id, from, added) : null;
		if (base) rec.basePage = base;
		rec.live = null;
		rec.strokes = [...rec.strokes, ...added];
		rec.links = mergePdfLinks(rec.links, from?.pdfLinks, rec.strokes);
		rec.mutationGeneration++;
		this.persist(id, rec);
		return true;
	}

	replaceAllLive(id: string, strokes: readonly InkStroke[]): void {
		const rec = this.record(id);
		rec.live = null;
		rec.strokes = [...strokes];
		rec.mutationGeneration++;
	}

	restoreRevision(id: string, restored: PageData, mode?: "guarded"): boolean {
		const rec = this.byId.get(id);
		if (!rec) return false;
		const written = holdsWrittenNumbers(restored.unknownTop) || holdsWrittenNumbers(restored.pdfLinks);
		const page: PageData = written ? { ...restored, unknownTop: withPlainNumbers(restored.unknownTop) } : restored;
		if (written && restored.pdfLinks !== undefined) page.pdfLinks = withPlainNumbers(restored.pdfLinks);
		noteRead(rec, page.strokes);
		rec.live = null;
		resetRemovals(rec);
		rec.eraseRevision = (rec.eraseRevision ?? 0) + 1;
		rec.strokes = mode === "guarded" ? page.strokes.filter(st => typeof st.page === "number") : page.strokes.slice();
		const opaque = Object.hasOwn(page.unknownTop, "pdfLinks");
		rec.links = opaque ? [] : mergePdfLinks([], page.pdfLinks, rec.strokes);
		const prior = rec.basePage;
		if (mode === "guarded") {
			rec.basePage = page;
		} else if (opaque || page.pdfLinks !== undefined || prior?.pdfLinks !== undefined ||
			(prior && Object.hasOwn(prior.unknownTop, "pdfLinks"))) {
			const base = prior ?? emptyPage(id);
			const next = { ...base, unknownTop: { ...base.unknownTop } };
			delete next.pdfLinks;
			if (opaque) {
				const pdfLinks = page.unknownTop.pdfLinks;
				if (Object.hasOwn(base.unknownTop, "pdfLinks")) next.unknownTop.pdfLinks = pdfLinks;
				else next.unknownTop = { pdfLinks, ...base.unknownTop };
			} else {
				delete next.unknownTop.pdfLinks;
				if (page.pdfLinks !== undefined) next.pdfLinks = rec.links;
			}
			rec.basePage = next;
		}
		if (written && rec.basePage) {
			const fields = { ...restored.unknownTop, ...(restored.pdfLinks ? { pdfLinks: restored.pdfLinks } : {}) };
			writtenNumbers.set(rec, { base: rec.basePage, written: fields });
		} else writtenNumbers.delete(rec);
		rec.mutationGeneration++;
		return true;
	}

	save(id: string): void {
		this.persist(id, this.record(id));
	}

	async reloadExternal(id: string, atExit = false): Promise<boolean> {
		const rec = this.held(id);
		if (atExit && rec?.unreadableLocked) readAtExit.add(rec);
		if (!rec || rec.load !== "yes") return false;
		if (rec.loadInFlight || rec.futureLocked) return false;
		const beforeLinks = JSON.stringify(rec.links);
		if (rec.unreadableLocked) {
			const before = inkFingerprint(rec.strokes);
			await this.ensureLoaded(id);
			return !rec.unreadableLocked &&
				(inkFingerprint(this.strokes(id)) !== before || JSON.stringify(rec.links) !== beforeLinks);
		}
		const before = inkFingerprint(rec.strokes);
		const kept = rec.strokes;
		const keptPage = rec.basePage;
		const keptLinks = rec.links;
		let restored = false;
		rec.mutationGeneration++;
		rec.load = "no";
		rec.strokes = [];
		rec.basePage = null;
		rec.links = [];
		await this.loadRecord(id, () => {
			materialize(rec);
			const seen = new Set(rec.strokes.map((s) => s.id));
			rec.strokes = [...kept.filter((s) => !seen.has(s.id)), ...rec.strokes];
			rec.basePage = keptPage;
			rec.links = keptLinks;
			rec.mutationGeneration++;
			restored = true;
		}, keptLinks, { strokes: kept, page: keptPage });
		if (restored) return false;
		return inkFingerprint(this.strokes(id)) !== before || JSON.stringify(rec.links) !== beforeLinks;
	}

	forget(id: string): void {
		this.byId.delete(id);
	}

	generation(id: string): number | null {
		return this.byId.get(id)?.mutationGeneration ?? null;
	}

	forgetIfUnchanged(id: string, generation: number): boolean {
		const rec = this.byId.get(id);
		if (!rec || rec.loadInFlight || rec.unreadableLocked || rec.futureLocked || this.claimWaits.has(id)) return false;
		if (rec.mutationGeneration !== generation) return false;
		this.byId.delete(id);
		return true;
	}

	lockedWithUnsavedInk(): string[] {
		const out: string[] = [];
		for (const [id, rec] of this.byId) if (rec.unreadableLocked && unsavedWhileUnreadable.has(rec)) out.push(id);
		return out;
	}

	owedAtExit(): boolean {
		for (const rec of this.byId.values()) if (unsavedWhileUnreadable.has(rec)) return true;
		return this.parkedInk();
	}

	damagedLockLosesNothing(id: string, page: { readonly strokes: readonly InkStroke[] } & Partial<Pick<PageData, "pdfLinks" | "unknownTop">>): boolean {
		const rec = this.byId.get(id);
		if (!rec || !rec.unreadableLocked || rec.futureLocked) return false;
		if (rec.load !== "yes" || rec.loadInFlight) return false;
		if (unsavedWhileUnreadable.has(rec)) return false;
		const source = this.carrySource(id);
		if (source && pdfLinksLost(source, page)) return false;
		const blank = emptyPage(id);
		const filed = (s: InkStroke): string => serializePage({ ...blank, strokes: [s] });
		const written = new Set(page.strokes.map(filed));
		const held = rec.live ? [...rec.strokes, ...rec.live.list] : rec.strokes;
		return held.every((s) => written.has(filed(s)));
	}

	claimedInstances(match: (id: string) => boolean): { id: string; paths: string[] }[] {
		const out: { id: string; paths: string[] }[] = [];
		for (const [id, rec] of this.byId) {
			if (!match(id) || rec.claimedPaths === null) continue;
			out.push({ id, paths: [...rec.claimedPaths], ...(this.earlyBlank(id) ? { beforeList: true } : {}) });
		}
		return out;
	}

	private earlyBlank(id: string): boolean {
		if (!this.openedBeforeList.has(id)) return false;
		const rec = this.byId.get(id);
		if (rec && rec.basePage === null && strokeCount(rec) === 0 && !rec.unreadableLocked && !rec.futureLocked) return true;
		this.openedBeforeList.delete(id);
		return false;
	}

	private heldByOtherInk(id: string, path: string, except?: ReadonlySet<string>): boolean {
		for (const [other, rec] of this.byId) {
			if (other !== id && except?.has(other) !== true && rec.claimedPaths?.includes(path) === true && !this.earlyBlank(other)) return true;
		}
		return false;
	}

	isEarlyBlank(id: string): boolean {
		return this.earlyBlank(id);
	}

	hasEarlyBlanks(): boolean {
		return this.openedBeforeList.size > 0;
	}

	dropClaim(id: string, path: string): string[] | null {
		const rec = this.byId.get(id);
		if (!rec || rec.claimedPaths === null || !this.inkReady(id)) return null;
		const left = rec.claimedPaths.filter((p) => p !== path);
		rec.claimedPaths = left;
		rec.mutationGeneration++;
		if (left.length > 0) this.persist(id, rec);
		return left;
	}

	restoreClaim(id: string, path: string): void {
		const rec = this.byId.get(id);
		if (!rec || rec.claimedPaths === null || rec.claimedPaths.includes(path)) return;
		rec.claimedPaths = [...rec.claimedPaths, path];
		rec.mutationGeneration++;
	}

	pendingClaims(): ReadonlyMap<string, ReadonlySet<string>> {
		return new Map([...this.pendingDeleted].map(([path, p]) => [path, p.existingPaths]));
	}

	heldPaths(): ReadonlyMap<string, ReadonlySet<string>> {
		return new Map([...this.pendingDeleted].filter(([, p]) => p.held.size > 0).map(([path, p]) => [path, new Set(p.held)]));
	}

	waitingDeletions(): ReadonlyMap<string, WaitingDeletion> {
		return new Map([...this.pendingDeleted].map(([path, p]) => [path, this.waitingOf(path, p)]));
	}

	waitingOldNames(): ReadonlyMap<string, readonly { path: string; family: string }[]> {
		return new Map([...this.pendingDeleted].filter(([, p]) => p.oldNames.length > 0).map(([path, p]) => [path, p.oldNames]));
	}

	private waitingOf(path: string, p: PendingPdfDeletion): WaitingDeletion {
		const onto = p.existingPaths.has(path);
		const leaving = new Map<string, string[]>();
		for (const l of p.leavesOff?.(path) ?? []) leaving.set(l.found, [...(leaving.get(l.found) ?? []), l.kept]);
		return {
			...(leaving.size > 0 ? { leaving } : {}),
			existing: p.existingPaths,
			held: p.held,
			paired: p.paired,
			arrived: p.arrived,
			...(onto && p.moved.size > 0 ? { cameWithInk: true as const } : {}),
			...(onto && p.moved.size === 0 && typeof p.ontoFamily === "string" ? { ontoFamily: p.ontoFamily } : {}),
			newAtDefer: p.newAtDefer,
			...(this.listPending ? { beforeList: true } : {}),
		};
	}

	private readOnto(path: string, pending: PendingPdfDeletion): void {
		const read = ++pending.ontoReads;
		pending.ontoFamily = undefined;
		if (!pending.existingPaths.has(path)) return;
		const kept = (): boolean => pending.ontoReads === read && this.pendingDeleted.get(path) === pending && pending.existingPaths.has(path);
		pending.familyForPath(path).then(
			(family) => {
				if (kept()) pending.ontoFamily = family;
			},
			() => {}
		);
	}

	async inkClaims(store: PdfClaimStore, unread?: Set<string>): Promise<Map<string, string[]>> {
		const listed = new Set((await store.listIds("pdf-")).filter(isPdfInkId));
		const ids = new Set(listed);
		for (const id of this.byId.keys()) if (isPdfInkId(id)) ids.add(id);
		const claims = new Map<string, string[]>();
		for (const id of ids) {
			const disk = this.offWaiting(id, await store.readPdfPaths(id));
			const held = this.earlyBlank(id) ? [] : (this.byId.get(id)?.claimedPaths ?? []);
			if (disk !== null || held.length) claims.set(id, [...new Set([...(disk ?? []), ...held])]);
			else if (listed.has(id)) unread?.add(id);
		}
		return claims;
	}

	private offWaiting(id: string, paths: string[] | null): string[] | null {
		const wait = this.claimWaits.get(id);
		return wait && paths ? paths.filter((p) => !wait.gone.has(p)) : paths;
	}

	async claimsLessMovedOff(id: string, paths: string[], unlistedNow: Set<string>, familyAt: (path: string) => Promise<string | null>): Promise<string[]> {
		const off = this.claimMovedOff(id);
		if (!off || !paths.some((p) => off.gone.has(p))) return paths;
		const moved = [...new Set([...paths.filter((p) => !off.gone.has(p)), ...off.to])];
		if (moved.length === 0) return paths;
		if (this.listPending) {
			for (const p of off.to) unlistedNow.add(p);
			return moved;
		}
		for (const to of off.to) {
			let there: string | null | undefined;
			try { there = await familyAt(to); }
			catch { there = undefined; }
			if (there === familyOf(id)) return moved;
		}
		return paths;
	}

	claimMovedOff(id: string): { gone: ReadonlySet<string>; to: readonly string[] } | null {
		const wait = this.claimWaits.get(id);
		let gone: ReadonlySet<string>;
		let to: readonly string[];
		if (wait) {
			gone = wait.gone;
			to = wait.claims.filter((p) => !wait.gone.has(p));
		} else {
			const landing = this.landing.get(id);
			if (!landing) return null;
			if (!landing.store.hasQueuedWrite(id)) {
				this.landing.delete(id);
				return null;
			}
			({ gone, to } = landing);
		}
		const off = new Set(gone);
		return off.size > 0 ? { gone: off, to } : null;
	}

	holdTiedPath(path: string, deletedPaths: readonly string[]): void {
		let changed = false;
		for (const d of deletedPaths) {
			const pending = this.pendingDeleted.get(d);
			if (!pending || pending.held.has(path)) continue;
			pending.held.add(path);
			changed = true;
		}
		if (changed) this.savePendingDeletes();
	}

	markPaired(deletedPaths: readonly string[]): void {
		let changed = false;
		for (const d of deletedPaths) {
			const pending = this.pendingDeleted.get(d);
			if (!pending || pending.paired) continue;
			pending.paired = true;
			changed = true;
		}
		if (changed) this.savePendingDeletes();
	}

	notePdfRenamed(oldPath: string, newPath: string): void {
		let changed = false;
		for (const [path, pending] of this.pendingDeleted) {
			if (pending.leftTo.has(oldPath)) pending.leftTo.add(newPath);
			if (pending.newAtDefer?.delete(oldPath)) {
				pending.newAtDefer.add(newPath);
				changed = true;
			}
			if (pending.held.delete(oldPath)) {
				pending.held.add(newPath);
				changed = true;
			}
			if (!pending.existingPaths.has(oldPath)) continue;
			if (!pending.existingPaths.has(newPath)) {
				pending.existingPaths.add(newPath);
				changed = true;
			}
			if (oldPath === path) {
				pending.existingPaths.delete(path);
				pending.leftTo.add(newPath);
				pending.moved.clear();
				changed = true;
			}
			if (oldPath === path || newPath === path) this.readOnto(path, pending);
		}
		for (const w of this.ended.values()) {
			if (!w) continue;
			if (w.existing.has(oldPath)) w.existing.add(newPath);
			if (w.held.delete(oldPath)) w.held.add(newPath);
		}
		if (changed) this.savePendingDeletes();
	}

	private deletionRenamedOnto(path: string): PendingPdfDeletion | undefined {
		const pending = this.pendingDeleted.get(path);
		return pending?.existingPaths.has(path) ? pending : undefined;
	}

	claimTakenByRename(id: string, path: string): boolean {
		const pending = this.deletionRenamedOnto(path);
		return pending !== undefined && isDeletedClaim(this.waitingOf(path, pending), id);
	}

	noteArrived(path: string, id: string): void {
		const pending = this.deletionRenamedOnto(path);
		if (!pending || pending.arrived.has(id)) return;
		pending.arrived.add(id);
		this.savePendingDeletes();
	}

	arrivedAt(path: string): ReadonlySet<string> | undefined {
		return this.pendingDeleted.get(path)?.arrived;
	}

	claimHeldByDeletion(id: string, path: string, newPath: string): boolean {
		const pending = this.pendingDeleted.get(path);
		if (!pending || !isDeletedClaim(this.waitingOf(path, pending), id)) return false;
		return pending.existingPaths.has(path) || pending.leftTo.has(newPath);
	}

	deletionAt(path: string): object | undefined {
		return this.pendingDeleted.get(path);
	}

	notePdfCreated(path: string, at = Date.now()): void {
		this.createdAt.set(path, at);
		this.lookNowAt(path);
	}

	private lookNowAt(path: string): void {
		for (const [id, wait] of this.claimWaits) if (wait.from === path) this.armLateLook(id, wait, 0);
	}

	markDeletedPath(
		path: string,
		context: PdfDeleteContext,
		existingAtDeletion?: readonly string[],
		heldAtDeletion?: readonly string[],
		pairedAtDeletion?: boolean,
		arrivedAtDeletion?: readonly string[],
		newAtDeferAtDeletion?: readonly string[]
	): void {
		const pending = this.recordDeletion(path, context, existingAtDeletion, heldAtDeletion, pairedAtDeletion, arrivedAtDeletion, newAtDeferAtDeletion);
		if (this.layoutReadyNow()) this.heardLive.add(pending);
		this.armRetirement(path, pending, context.graceMs);
		this.savePendingDeletes();
		this.lookNowAt(path);
	}

	private recordDeletion(
		path: string,
		context: PdfDeleteContext,
		existingAtDeletion?: readonly string[],
		heldAtDeletion?: readonly string[],
		pairedAtDeletion?: boolean,
		arrivedAtDeletion?: readonly string[],
		newAtDeferAtDeletion?: readonly string[]
	): PendingPdfDeletion {
		const replaced = this.pendingDeleted.get(path);
		this.cancelPending(path);
		const pending: PendingPdfDeletion = {
			existingPaths: new Set(existingAtDeletion ?? this.pathsAtDeletion(path, context, replaced)),
			listPdfPaths: context.listPdfPaths,
			familyForPath: context.familyForPath,
			store: context.store,
			release: context.release,
			inkPairedOnto: context.inkPairedOnto,
			leaveTies: context.leaveTies,
			leaveMovedBack: context.leaveMovedBack,
			leavesOff: context.leavesOff,
			leaveFollowed: context.leaveFollowed,
			renamedOffStanding: context.renamedOffStanding,
			timer: 0,
			paired: pairedAtDeletion ?? replaced?.paired ?? false,
			held: new Set(heldAtDeletion ?? replaced?.held ?? []),
			arrived: new Set(arrivedAtDeletion ?? []),
			moved: new Set(),
			ontoReads: 0,
			leftTo: new Set(),
			newAtDefer: newAtDeferAtDeletion ? new Set(newAtDeferAtDeletion) : undefined,
			retryMs: 0,
			ownStamps: new Map(),
			oldNames: existingAtDeletion === undefined ? (context.renamedFrom?.(path) ?? []) : [],
			keptFamilies: new Set(existingAtDeletion === undefined ? (context.keptFor?.(path) ?? []) : []),
		};
		this.pendingDeleted.set(path, pending);
		return pending;
	}

	private armRetirement(path: string, pending: PendingPdfDeletion, ms: number): void {
		pending.timer = timerHost().setTimeout(() => {
			const run = this.retiring.then(() => this.retireDeletedPath(path, pending));
			this.retiring = run.catch(() => {});
			runDetached(run, `retire PDF ink claim for ${path}`);
		}, ms);
	}

	private pathsAtDeletion(path: string, context: PdfDeleteContext, replaced: PendingPdfDeletion | undefined): string[] {
		const now = Date.now();
		for (const [p, at] of this.createdAt) if (now - at >= PDF_CREATE_MARK_MS) this.createdAt.delete(p);
		const newForReplaced = (p: string) =>
			replaced !== undefined && isNewFor({ existing: replaced.existingPaths, newAtDefer: replaced.newAtDefer }, p);
		return context
			.listPdfPaths()
			.filter((p) => p !== path && !this.createdAt.has(p) && !newForReplaced(p));
	}

	cancelPendingDeletes(): void {
		this.looksStopped = true;
		for (const look of this.goneLooks.values()) timerHost().clearTimeout(look.timer);
		this.goneLooks.clear();
		for (const pending of this.pendingDeleted.values()) timerHost().clearTimeout(pending.timer);
		this.pendingDeleted.clear();
		for (const wait of this.claimWaits.values()) timerHost().clearTimeout(wait.timer);
		this.claimWaits.clear();
		this.waitsEnded.clear();
	}

	private cancelPending(path: string): void {
		const pending = this.pendingDeleted.get(path);
		if (!pending) return;
		timerHost().clearTimeout(pending.timer);
		this.pendingDeleted.delete(path);
		this.savePendingDeletes();
	}

	private async retireDeletedPath(path: string, pending: PendingPdfDeletion): Promise<void> {
		const loaded = new Set<string>();
		try {
			await this.retireDeletedPathLoading(path, pending, loaded);
		} finally {
			for (const id of loaded) pending.release(id);
		}
	}

	private async retireDeletedPathLoading(path: string, pending: PendingPdfDeletion, loaded: Set<string>): Promise<void> {
		if (this.pendingDeleted.get(path) !== pending) return;
		const now = pending.listPdfPaths();
		if (now.includes(path) && !pending.existingPaths.has(path)) { this.cancelPending(path); return; }
		let ontoUnread = false;
		if (pending.existingPaths.has(path) && pending.moved.size === 0 && now.includes(path)) {
			const read = ++pending.ontoReads;
			try { pending.ontoFamily = await pending.familyForPath(path); }
			catch { pending.ontoFamily = undefined; ontoUnread = true; }
			if (this.pendingDeleted.get(path) !== pending) return;
			if (pending.ontoReads !== read || !pending.existingPaths.has(path)) ontoUnread = true;
		}
		let claims: Map<string, string[]>;
		const unread = new Set<string>();
		try {
			claims = await this.inkClaims(pending.store, unread);
		} catch (e) {
			if (!(e instanceof InkFolderListingFailed)) throw e;
			if (this.pendingDeleted.get(path) !== pending) return;
			pending.newAtDefer ??= new Set(pending.listPdfPaths().filter((p) => p !== path && isNewFor({ existing: pending.existingPaths }, p)));
			pending.retryMs = Math.min(pending.retryMs > 0 ? pending.retryMs * 2 : DEFERRED_RETRY_FIRST_MS, DEFERRED_RETRY_MOST_MS);
			this.armRetirement(path, pending, pending.retryMs);
			this.savePendingDeletes();
			return;
		}
		for (const id of unread) {
			const look = await this.unreadClaim(pending.store, id);
			if (this.pendingDeleted.get(path) !== pending) return;
			if (look !== "failed") continue;
			pending.newAtDefer ??= new Set(pending.listPdfPaths().filter((p) => p !== path && isNewFor({ existing: pending.existingPaths }, p)));
			pending.retryMs = Math.min(pending.retryMs > 0 ? pending.retryMs * 2 : DEFERRED_RETRY_FIRST_MS, DEFERRED_RETRY_MOST_MS);
			this.armRetirement(path, pending, pending.retryMs);
			this.savePendingDeletes();
			return;
		}
		const freshPaths = now.filter((p) => isNewFor({ existing: pending.existingPaths, newAtDefer: pending.newAtDefer }, p));
		const families = new Map<string, string | null>();
		const unreadableFamilies = new Set<string>();
		const readFamily = async (next: string): Promise<void> => {
			if (families.has(next) || unreadableFamilies.has(next)) return;
			try { families.set(next, await pending.familyForPath(next)); }
			catch { unreadableFamilies.add(next); }
		};
		const claimedByOther = (id: string, next: string, except: ReadonlySet<string>) =>
			[...claims].some(([other, ps]) => other !== id && !except.has(other) && ps.includes(next));
		let deferred = false;
		const atStart = this.waitingOf(path, pending);
		const leavingIds = new Set([...claims.keys()].filter((id) => isLeavingClaim(atStart, path, id, (k) => claims.get(k))));
		const walk = [...claims.keys()].filter((id) => !leavingIds.has(id)).concat([...leavingIds]);
		for (const id of walk) {
			const paths = claims.get(id)!;
			const gone = new Set([path]);
			let oldUnread = false;
			for (const old of pending.oldNames) {
				if (old.family !== familyOf(id) || !paths.includes(old.path)) continue;
				if (now.includes(old.path)) {
					await readFamily(old.path);
					if (unreadableFamilies.has(old.path)) { oldUnread = true; continue; }
					if (families.get(old.path) === old.family) continue;
				}
				if (pending.renamedOffStanding?.(old.path, path).includes(old.family)) continue;
				gone.add(old.path);
			}
			if (!oldUnread && !paths.some((p) => gone.has(p))) continue;
			if (this.pendingDeleted.get(path) !== pending) return;
			if (pending.keptFamilies.has(familyOf(id))) continue;
			if (!isDeletedClaim(this.waitingOf(path, pending), id)) continue;
			if (ontoUnread || oldUnread) { deferred = true; continue; }
			let moved = false;
			let unknown = false;
			const waiting = this.waitingDeletions();
			const deleted = waitingClaims(familyOf(id), claims, waiting, leavingIds.has(id) ? id : undefined);
			const followers = this.leavingWith(pending, id, path, leavingIds);
			if (pairsByName(deleted, waiting)) {
				this.markPaired(deleted.map((d) => d.deleted));
				const offered = offeredPaths(deleted, now, claims, waiting);
				for (const q of new Set(offered.flatMap((o) => o.fresh))) await readFamily(q);
				if (this.pendingDeleted.get(path) !== pending) return;
				if (offered.some((o) => o.fresh.some((q) => unreadableFamilies.has(q)))) { deferred = true; continue; }
				const next = pairWaiting(offered, (q) => families.get(q) === familyOf(id), waiting).get(waitingKey({ id, deleted: path }));
				if (next !== undefined) {
					loaded.add(id);
					await this.ensureLoaded(id);
					await this.loadFollowers(followers, loaded);
					if (this.pendingDeleted.get(path) !== pending) return;
					if (this.inkReady(id) && !this.heldByOtherInk(id, next)) {
						const held = this.writeWaits(id, pending.store);
						this.renameGone(id, path, gone, paths, next, false, held);
						if (held) this.holdWrite(id, path, next, pending, gone, loaded);
						claims.set(id, paths.filter((p) => !gone.has(p)).concat(next));
						moved = true;
						this.followLeaves(pending, id, path, next, followers, claims, { from: path, pending, loaded });
						pending.inkPairedOnto?.(next, id);
					}
				}
			} else {
				const ties = pending.leaveTies?.(id, path) ?? [];
				const partner = this.partnerName(pending, id, path, gone, claims);
				const tries = partner === undefined ? freshPaths : [partner.name, ...freshPaths.filter((p) => p !== partner.name)];
				for (const next of tries) {
					const back = ties.filter((t) => t.was.includes(next));
					const tied = new Set(back.map((t) => (t.found === id ? t.kept : t.found)));
					const follows = partner !== undefined && next === partner.name ? partner : undefined;
					if (follows) for (const other of follows.others) tied.add(other);
					if (claimedByOther(id, next, tied)) continue;
					await readFamily(next);
					if (unreadableFamilies.has(next)) { unknown = true; continue; }
					if (families.get(next) !== familyOf(id)) continue;
					loaded.add(id);
					await this.ensureLoaded(id);
					await this.loadFollowers(followers, loaded);
					if (this.pendingDeleted.get(path) !== pending) return;
					if (!this.inkReady(id)) break;
					if (this.heldByOtherInk(id, next, tied)) continue;
					const late = follows !== undefined && back.length === 0;
					const held = this.writeWaits(id, pending.store);
					this.renameGone(id, path, gone, paths, next, late, held);
					if (held) this.holdWrite(id, path, next, pending, gone, loaded);
					claims.set(id, paths.filter((p) => !gone.has(p)).concat(next));
					moved = true;
					if (!late) this.followLeaves(pending, id, path, next, followers, claims, { from: path, pending, loaded });
					if (back.length > 0) {
						pending.leaveMovedBack?.(id, path, next);
						for (const t of back) loaded.add(t.found);
					}
					if (follows) for (const f of follows.found) loaded.add(f);
					pending.inkPairedOnto?.(next, id);
					break;
				}
			}
			if (moved) continue;
			if (unknown) { deferred = true; continue; }
			loaded.add(id);
			await this.ensureLoaded(id);
			if (this.pendingDeleted.get(path) !== pending) return;
			if (!this.inkReady(id)) {
				if (this.byId.get(id)?.futureLocked) continue;
				const look = await this.unreadClaim(pending.store, id);
				if (this.pendingDeleted.get(path) !== pending) return;
				if (look === "failed") deferred = true;
				continue;
			}
			const found = await this.claimOnDisk(pending.store, id);
			if (this.pendingDeleted.get(path) !== pending) return;
			const disk = typeof found === "string" ? found : this.offWaiting(id, found)!;
			if (disk === "unreadable") continue;
			if (disk === "failed") {
				deferred = true;
				continue;
			}
			let rec = this.inkReady(id) ? this.held(id) : undefined;
			if (rec === undefined) {
				deferred = true;
				continue;
			}
			const own =
				Array.isArray(found) && found.length === 0 && (rec.claimedPaths ?? paths).some((p) => gone.has(p)) && (await this.isOwnRevision(pending, id));
			if (this.pendingDeleted.get(path) !== pending) return;
			rec = this.inkReady(id) ? this.held(id) : undefined;
			if (rec === undefined) {
				deferred = true;
				continue;
			}
			const held = rec.claimedPaths ?? paths;
			const left = [...new Set([...(disk === "none" ? [] : disk), ...held])].filter((p) => !gone.has(p));
			const legacy = Array.isArray(found) && found.length === 0 && !own;
			const writable = own || disk === "none" || (disk.some((p) => gone.has(p)) && disk.every((p) => held.includes(p)));
			if (left.length === 0 && !legacy) {
				const removed = await pending.store.remove(id);
				if (this.pendingDeleted.get(path) === pending && !removed) {
					deferred = true;
					continue;
				}
				if (this.pendingDeleted.get(path) !== pending) {
					const kept = this.byId.get(id);
					if (kept) this.persist(id, kept);
					return;
				}
				const kept = this.byId.get(id);
				const keptLeft = kept?.claimedPaths?.filter((p) => !gone.has(p)) ?? [];
				if (kept && keptLeft.length > 0) {
					kept.claimedPaths = keptLeft;
					kept.mutationGeneration++;
					this.persist(id, kept);
					continue;
				}
				this.byId.delete(id);
				loaded.delete(id);
				const wait = this.claimWaits.get(id);
				if (wait) this.endWait(id, wait);
			} else if (left.length > 0 && writable) {
				rec.claimedPaths = left;
				rec.mutationGeneration++;
				this.persist(id, rec);
			} else {
				rec.claimedPaths = left;
			}
		}
		if (this.pendingDeleted.get(path) !== pending) return;
		if (!deferred) {
			this.noteEnded(path, pending);
			this.cancelPending(path);
			return;
		}
		pending.newAtDefer ??= new Set(
			pending.listPdfPaths().filter((p) => p !== path && isNewFor({ existing: pending.existingPaths }, p))
		);
		pending.retryMs = Math.min(pending.retryMs > 0 ? pending.retryMs * 2 : DEFERRED_RETRY_FIRST_MS, DEFERRED_RETRY_MOST_MS);
		this.armRetirement(path, pending, pending.retryMs);
		this.savePendingDeletes();
	}

	private readonly heardLive = new WeakSet<PendingPdfDeletion>();
	private readonly ended = new Map<string, EndedDeletion | null>();

	private noteEnded(path: string, pending: PendingPdfDeletion): void {
		if (!this.heardLive.has(pending)) return;
		const w = this.waitingOf(path, pending);
		const kept: EndedDeletion = {
			existing: new Set(w.existing),
			held: new Set(w.held),
			paired: w.paired,
			arrived: new Set(w.arrived),
			...(w.ontoFamily !== undefined ? { ontoFamily: w.ontoFamily } : {}),
			...(w.cameWithInk ? { cameWithInk: true as const } : {}),
		};
		this.ended.set(path, this.ended.has(path) ? null : kept);
	}

	private layoutReadyNow(): boolean {
		this.whenLayoutReady(() => {});
		return !this.waitsForLayout();
	}

	endedDeletions(): ReadonlyMap<string, WaitingDeletion | null> {
		return this.ended;
	}

	private async claimOnDisk(store: PdfClaimStore, id: string): Promise<string[] | "none" | "unreadable" | "failed"> {
		const paths = await store.readPdfPaths(id);
		return paths !== null ? paths : this.unreadClaim(store, id);
	}

	private async unreadClaim(store: PdfClaimStore, id: string): Promise<"none" | "unreadable" | "failed"> {
		if ((await store.readPdfClaim(id)) === null) return "none";
		try {
			return parsePage(await store.readText(await store.resolvePath(id)), id).damaged ? "unreadable" : "failed";
		} catch {
			return "failed";
		}
	}

	private async isOwnRevision(pending: PendingPdfDeletion, id: string): Promise<boolean> {
		const store = pending.store;
		const known = store.knownHash.get(id) ?? pending.ownStamps.get(id);
		if (known === undefined) return false;
		let stamp: string;
		try {
			stamp = contentStamp(await store.readText(await store.resolvePath(id)));
		} catch {
			return false;
		}
		if (stamp !== known) return false;
		pending.ownStamps.set(id, stamp);
		return true;
	}

	async adoptExternal(
		id: string,
		stillEligible?: () => boolean
	): Promise<ExternalAdoptionResult> {
		const rec = this.held(id);
		if (!rec) return ADOPTION_UNAVAILABLE;
		const host = this.host;
		if (!host) return adoptionHeld("missing-capability");
		const prepare = host.prepareExternalAdoption?.bind(host);
		const accept = host.acceptExternalAdoption?.bind(host);
		if (!prepare || !accept || !stillEligible) return adoptionHeld("missing-capability");
		if (rec.load !== "yes" || rec.loadInFlight) return adoptionHeld("unsettled");
		if (rec.unreadableLocked || rec.futureLocked) return adoptionHeld("existing-lock");
		if (this.parkedById.has(id)) return adoptionHeld("unsettled");
		try {
			if (!stillEligible()) return adoptionHeld("unsettled");
		} catch {
			return adoptionHeld("unsettled");
		}
		const outgoing = this.snapshot(id, rec);
		if (!outgoing) return adoptionHeld("no-snapshot");
		const frozen = freezePage(outgoing);
		if (!frozen) return adoptionHeld("missing-capability");
		const capturedJson = JSON.stringify(frozen);
		const generation = rec.mutationGeneration;
		const before = JSON.stringify([rec.strokes, rec.links]);

		let prep: ExternalAdoptionPrep;
		try {
			prep = await prepare(id, frozen);
		} catch (err) {
			console.error("[handwriting] pdf external adoption could not be prepared", id, err);
			this.noteAdoptionFailure(rec);
			return adoptionHeld("io-failure");
		}
		if (prep.kind === "unavailable") {
			if (prep.reason === "no-live-sidecar") this.noteAdoptionFailure(rec, MISSING_INK_FILE);
			return adoptionHeld("preservation-unavailable");
		}
		rec.adoptionFailingSince = null;
		if (prep.kind === "stale") return adoptionHeld("stale");
		if (prep.prepared.pageId !== id) return adoptionHeld("stale");

		if (this.byId.get(id) !== rec) return adoptionHeld("unsettled");
		if (rec.load !== "yes" || rec.loadInFlight) return adoptionHeld("unsettled");
		if (rec.unreadableLocked || rec.futureLocked) return adoptionHeld("existing-lock");
		if (rec.mutationGeneration !== generation) return adoptionHeld("unsettled");
		const current = this.snapshot(id, rec);
		if (!current || JSON.stringify(current) !== capturedJson) return adoptionHeld("unsettled");
		try {
			if (!stillEligible()) return adoptionHeld("unsettled");
		} catch {
			return adoptionHeld("unsettled");
		}

		accept(prep.prepared);
		rec.adoptionNoticed = false;
		const adopted = prep.prepared.data.strokes.filter((s) => typeof s.page === "number");
		if (prep.prepared.data.pageId === id) this.rememberReload(id, rec.strokes, rec.basePage, prep.prepared.data, adopted, new Set());
		rec.basePage = prep.prepared.data;
		rec.live = null;
		noteRead(rec, prep.prepared.data.strokes);
		rec.strokes = adopted;
		const removedLinks = resetRemovals(rec, prep.prepared.data.pdfLinks);
		rec.links = mergePdfLinks([], removedLinks.links, rec.strokes, removedLinks.absent);
		const incomingPaths = prep.prepared.data.pdfPaths ?? [];
		rec.claimedPaths = [...new Set([...incomingPaths, ...(rec.claimedPaths ?? [])])];
		rec.mutationGeneration++;
		this.finishRelease(id, rec);
		return {
			outcome: "adopted",
			changed: JSON.stringify([rec.strokes, rec.links]) !== before,
			outgoingPath: prep.prepared.outgoingPath,
			incomingPath: prep.prepared.incomingPath,
		};
	}

	private persist(id: string, rec: PdfRecord): void {
		if (!this.host) return;
		if (rec.unreadableLocked) {
			unsavedWhileUnreadable.add(rec);
			this.armLook(id, rec, false);
			return;
		}
		if (rec.futureLocked) return;
		if (rec.loadInFlight) {
			unsavedWhileUnreadable.delete(rec);
			const parked: Promise<void> = rec.loadInFlight
				.then(() => this.persist(id, rec))
				.finally(() => {
					this.parkedPersists.delete(parked);
					const left = (this.parkedById.get(id) ?? 1) - 1;
					if (left > 0) this.parkedById.set(id, left);
					else this.parkedById.delete(id);
				});
			this.parkedPersists.add(parked);
			this.parkedById.set(id, (this.parkedById.get(id) ?? 0) + 1);
			runDetached(parked, `persist pdf ink after loading ${id}`);
			return;
		}
		const page = this.snapshot(id, rec);
		if (!page) return;
		unsavedWhileUnreadable.delete(rec);
		const kept = writtenNumbers.get(rec);
		this.host.schedule(id, kept && kept.base === rec.basePage ? withWrittenFields(page, kept.written) : page);
	}

	private snapshot(id: string, rec: PdfRecord): PageData | null {
		if (rec.unreadableLocked || rec.futureLocked) return null;
		materialize(rec);
		const base = withLiveLinks(rec, rec.basePage ?? emptyPage(id));
		const unplaceable = base.strokes.filter((s) => typeof s.page !== "number");
		return {
			...base,
			pageId: id,
			surface: "pdf",
			coordSpace: PDF_COORD_SPACE,
			...(rec.claimedPaths !== null ? { pdfPaths: rec.claimedPaths } : {}),
			strokes: [...unplaceable, ...rec.strokes],
		};
	}

	claimPath(id: string, path: string, freed?: ReadonlySet<string>, adopted = false): void {
		const rec = this.record(id);
		const claimed = rec.claimedPaths?.includes(path) === true;
		const kept = (): void => {
			if (!this.deletionRenamedOnto(path)) this.cancelPending(path);
		};
		if (claimed && !adopted) return kept();
		if (!claimed) this.noteArrived(path, id);
		if (this.listPending && rec.claimedPaths === null && rec.basePage === null && strokeCount(rec) === 0) {
			this.openedBeforeList.add(id);
		}
		const moved = rec.claimedPaths?.find((old) => {
			const pending = this.pendingDeleted.get(old);
			return old !== path && pending && !pending.existingPaths.has(path);
		});
		if (moved) {
			const deleted = this.pendingDeleted.get(moved);
			const listed = deleted && deleted.oldNames.length > 0 ? deleted.listPdfPaths() : [];
			const olds = (deleted?.oldNames ?? []).filter((o) => o.family === familyOf(id) && rec.claimedPaths?.includes(o.path) === true && (!listed.includes(o.path) || freed?.has(o.path) === true));
			const found = [...new Set((deleted?.leavesOff?.(moved) ?? []).filter((l) => l.kept === id && l.found !== id).map((l) => l.found))];
			this.renamePath(id, moved, path);
			for (const o of olds) this.renamePath(id, o.path, path, true);
			if (deleted) this.followLeaves(deleted, id, moved, path, found);
			return;
		}
		if (claimed) return kept();
		rec.claimedPaths = [...(rec.claimedPaths ?? []), path];
		rec.mutationGeneration++;
		if (rec.basePage !== null || strokeCount(rec) > 0) this.persist(id, rec);
	}

	private renameGone(id: string, path: string, gone: ReadonlySet<string>, paths: readonly string[], next: string, missed = false, held = false): void {
		if (paths.includes(path)) this.renamePath(id, path, next, missed, held);
		for (const old of gone) if (old !== path && paths.includes(old)) this.renamePath(id, old, next, true, held);
	}

	private writeWaits(id: string, store: PdfClaimStore): boolean {
		const rec = this.byId.get(id);
		return (
			rec !== undefined &&
			this.inkReady(id) &&
			!store.hasQueuedWrite(id) &&
			!this.parkedById.has(id) &&
			(rec.basePage !== null || strokeCount(rec) > 0) &&
			store.knownHash.has(id)
		);
	}

	private holdWrite(id: string, from: string, to: string, pending: PendingPdfDeletion, gone: ReadonlySet<string>, loaded: Set<string>): void {
		loaded.delete(id);
		let wait = this.claimWaits.get(id);
		if (wait) for (const g of gone) wait.gone.add(g);
		else {
			const stamp = pending.store.knownHash.get(id)!;
			wait = { from, stamp, gone: new Set(gone), claims: [], restored: false, store: pending.store, release: pending.release, timer: 0, retryMs: 0 };
			this.claimWaits.set(id, wait);
		}
		wait.gone.delete(to);
		wait.retryMs = 0;
		this.armLateLook(id, wait, CLAIM_WAIT_MS);
		this.savePendingDeletes();
	}

	private armLateLook(id: string, wait: ClaimWait, ms: number): void {
		timerHost().clearTimeout(wait.timer);
		wait.timer = timerHost().setTimeout(() => {
			const run = this.retiring.then(() => this.lateLook(id, wait));
			this.retiring = run.catch(() => {});
			runDetached(run, `write PDF ink claim for ${id}`);
		}, ms);
	}

	private async lateLook(id: string, wait: ClaimWait): Promise<void> {
		if (this.claimWaits.get(id) !== wait) return;
		const look = await this.fileLook(wait.store, id);
		if (this.claimWaits.get(id) !== wait) return;
		if (!this.byId.has(id)) return this.endWait(id, wait);
		if (typeof look !== "string" && look.stamp === wait.stamp) this.unreadRestored(id, wait);
		if (wait.restored) this.readRestored(id);
		if (look === "failed" || !this.inkReady(id)) {
			wait.retryMs = Math.min(wait.retryMs > 0 ? wait.retryMs * 2 : DEFERRED_RETRY_FIRST_MS, DEFERRED_RETRY_MOST_MS);
			this.armLateLook(id, wait, wait.retryMs);
			return;
		}
		if (wait.store.hasQueuedWrite(id) || this.parkedById.has(id) || look === "none" || look === "unreadable") return this.endWait(id, wait);
		if (look.stamp === wait.stamp && wait.restored && !this.fromPairing(id, wait)) {
			wait.retryMs = Math.min(wait.retryMs > 0 ? wait.retryMs * 2 : DEFERRED_RETRY_FIRST_MS, DEFERRED_RETRY_MOST_MS);
			this.armLateLook(id, wait, wait.retryMs);
			return;
		}
		const rec = this.held(id)!;
		if (look.stamp === wait.stamp) this.writeMove(id, rec, wait);
		else if (look.stamp === wait.store.knownHash.get(id) && this.savedBeforeMove(look.paths, wait, rec)) {
			rec.claimedPaths = [...new Set([...look.paths, ...(rec.claimedPaths ?? [])])];
			this.writeMove(id, rec, wait);
		} else rec.claimedPaths = [...new Set([...look.paths, ...(rec.claimedPaths ?? [])])].filter((p) => !wait.gone.has(p));
		this.endWait(id, wait);
	}

	private savedBeforeMove(paths: readonly string[], wait: ClaimWait, rec: PdfRecord): boolean {
		const moved = (rec.claimedPaths ?? []).filter((p) => !wait.gone.has(p));
		return paths.some((p) => wait.gone.has(p)) && !paths.some((p) => moved.includes(p));
	}

	private writeMove(id: string, rec: PdfRecord, wait: ClaimWait): void {
		const to = [...new Set(rec.claimedPaths ?? [])].filter((p) => !wait.gone.has(p));
		if (to.length === 0) return;
		rec.claimedPaths = to;
		rec.mutationGeneration++;
		this.persist(id, rec);
		this.landing.set(id, { gone: new Set(wait.gone), to: [...rec.claimedPaths], store: wait.store });
	}

	restoredClaimWaits(id: string): boolean {
		return this.claimWaits.get(id)?.restored === true;
	}

	claimWaiting(id: string): boolean {
		return this.claimWaits.has(id);
	}

	releaseAfterClaimWaits(id: string, ids: readonly string[], release: (id: string) => void): void {
		if (!ids.some((i) => this.claimWaits.has(i))) return release(id);
		this.waitsEnded.set(id, { ids: [...ids], release });
	}

	private endWait(id: string, wait: ClaimWait, release = true): void {
		if (this.claimWaits.get(id) !== wait) return;
		timerHost().clearTimeout(wait.timer);
		this.claimWaits.delete(id);
		this.savePendingDeletes();
		const letGo = new Map<string, (id: string) => void>();
		if (release) letGo.set(id, wait.release);
		for (const [i, w] of this.waitsEnded) {
			if (w.ids.some((x) => this.claimWaits.has(x))) continue;
			this.waitsEnded.delete(i);
			if (!letGo.has(i)) letGo.set(i, w.release);
		}
		for (const [i, r] of letGo) r(i);
	}

	private async fileLook(store: PdfClaimStore, id: string): Promise<{ stamp: string; paths: string[] } | "none" | "unreadable" | "failed"> {
		try {
			if ((await store.readPdfClaim(id)) === null) return "none";
			const text = await store.readText(await store.resolvePath(id));
			const page = parsePage(text, id);
			if (page.damaged) return "unreadable";
			return { stamp: contentStamp(text), paths: [...(page.data.pdfPaths ?? [])] };
		} catch {
			return "failed";
		}
	}

	private leavingWith(pending: PendingPdfDeletion, kept: string, path: string, leaving: ReadonlySet<string>): string[] {
		return [...new Set((pending.leavesOff?.(path) ?? []).filter((l) => l.kept === kept && l.found !== kept && leaving.has(l.found)).map((l) => l.found))];
	}

	private partnerName(
		pending: { leavesOff?: (path: string) => { found: string; kept: string }[] },
		id: string,
		path: string,
		gone: ReadonlySet<string>,
		claims: ReadonlyMap<string, readonly string[]>
	): { name: string; others: string[]; found: string[] } | undefined {
		const others = new Set<string>();
		const found = new Set<string>();
		const names = new Set<string>();
		for (const l of pending.leavesOff?.(path) ?? []) {
			if (l.found === l.kept || (l.found !== id && l.kept !== id)) continue;
			const other = l.found === id ? l.kept : l.found;
			const counted = claims.get(other);
			if (counted === undefined || counted.includes(path)) return undefined;
			const left = counted.filter((p) => !gone.has(p));
			if (left.length === 0) return undefined;
			for (const p of left) names.add(p);
			others.add(other);
			found.add(l.found);
		}
		const [name] = names;
		return names.size === 1 && name !== undefined ? { name, others: [...others], found: [...found] } : undefined;
	}

	private async loadFollowers(found: readonly string[], loaded: Set<string>): Promise<void> {
		for (const f of found) {
			loaded.add(f);
			await this.ensureLoaded(f);
		}
	}

	private followLeaves(
		pending: { leaveFollowed?: (found: string, kept: string, path: string, next: string) => void },
		kept: string,
		path: string,
		next: string,
		found: readonly string[],
		claims?: Map<string, string[]>,
		hold?: { from: string; pending: PendingPdfDeletion; loaded: Set<string> }
	): void {
		for (const f of found) {
			if (this.inkReady(f) && this.byId.get(f)?.claimedPaths?.includes(path) === true) {
				const held = hold !== undefined && this.writeWaits(f, hold.pending.store);
				this.renamePath(f, path, next, true, held);
				if (held) this.holdWrite(f, hold.from, next, hold.pending, new Set([path]), hold.loaded);
				const counted = claims?.get(f);
				if (counted !== undefined) claims!.set(f, counted.filter((p) => p !== path).concat(next));
			}
			pending.leaveFollowed?.(f, kept, path, next);
		}
	}

	renamePath(id: string, oldPath: string, newPath: string, missed = false, held = false): void {
		const left = missed ? undefined : this.pendingDeleted.get(oldPath);
		if (left?.arrived.delete(id)) {
			left.moved.delete(id);
			this.savePendingDeletes();
		} else if (!missed) this.cancelPending(oldPath);
		this.noteArrived(newPath, id);
		const onto = this.deletionRenamedOnto(newPath);
		if (onto && !onto.moved.has(id)) {
			onto.moved.add(id);
			this.savePendingDeletes();
		}
		const rec = this.record(id);
		const kept = (rec.claimedPaths ?? []).filter((p) => p !== oldPath && p !== newPath);
		rec.claimedPaths = [...kept, newPath];
		rec.mutationGeneration++;
		if (rec.unreadableLocked) {
			renamedOffUnderLock.set(rec, (renamedOffUnderLock.get(rec) ?? new Set<string>()).add(oldPath));
		}
		if (!held && (rec.basePage !== null || strokeCount(rec) > 0 || rec.unreadableLocked)) this.persist(id, rec);
		if (this.claimWaits.has(id)) this.savePendingDeletes();
	}

	private noteAdoptionFailure(rec: PdfRecord, message = ADOPTION_STILL_FAILING): void {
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
		this.host?.notice(message);
	}

	private noteOnce(rec: PdfRecord, flag: "noticed" | "futureNoticed", message: string): void {
		if (rec[flag] || !this.host) return;
		rec[flag] = true;
		this.host.notice(message);
	}
}

type EndedDeletion = WaitingDeletion & { existing: Set<string>; held: Set<string> };
