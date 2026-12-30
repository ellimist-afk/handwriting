import { imagesOf, storeOf } from "../images/NoteImageStore";
import { actedOnGroups, installInlineInkStorePersist } from "./InlineInkStorePersist";
import { InkStroke } from "../ink/Stroke";
import { PageData, type NotePaperKind } from "../model/PageData";
import type { AttachmentData } from "./InkAttachments";
import type { NoteChoiceKind, NoteChoices } from "./NoteChoiceHint";
import type { ExternalAdoptionPrep, LoadResult, PreparedExternalAdoption } from "../persistence/PageStore";
import { installInlineInkStoreLoad } from "./InlineInkStoreLoad";
import { columnRefOf } from "../ink/ColumnRef";
import { installInlineInkStoreCommit } from "./InlineInkStoreCommit";
import { tl } from "../i18n/tl";
import { rawBlockPlaces } from "../blocks/BlockPlaceSave";

export interface ReplacementPaste {
	take(path: string): { former: string; file: import("obsidian").TFile; current: () => boolean } | undefined;
}

export interface InlineInkHost {
	readPageId(path: string): string | null;
	copySaveHold?(path: () => string | null, pageId: string, waiting: boolean): { clone?: string; used: boolean; owner?: string; link?: () => void } | null;
	claimId(path: string, proposedId: string, paste?: ReplacementPaste): Promise<{
		pageId: string;
		futureVersion?: number;
		written?: boolean;
	}>;
	loadSidecar(pageId: string): Promise<LoadResult | null>;
	scheduleSidecar(pageId: string, page: PageData): void;
	inkTaken?(pageId: string): void;
	scheduleSidecarNow?(pageId: string, page: PageData): Promise<void>;
	prepareExternalAdoption?(pageId: string, outgoing: PageData): Promise<ExternalAdoptionPrep>;
	acceptExternalAdoption?(prepared: PreparedExternalAdoption): void;
	sidecarChanged?(pageId: string): Promise<boolean>;
	hasQueuedWrite?(pageId: string): boolean;
	sidecarLanded?(page: PageData): boolean;
	watchInlineSave?(page: PageData, lifetime: AbortSignal): () => string | undefined;
	sidecarSeen?(pageId: string): boolean;
	sidecarStamp?(pageId: string): string | undefined;
	noteText?(path: string): Promise<string | null>;
	panesQuiet?(path: string): boolean;
	notify(message: string): void;
}

export type ExternalAdoptionHeldReason =
	| "missing-capability"
	| "admission-changed"
	| "unsettled"
	| "existing-lock"
	| "no-snapshot"
	| "preservation-unavailable"
	| "stale"
	| "io-failure";

export type ExternalAdoptionResult =
	| {
			readonly outcome: "adopted";
			readonly changed: boolean;
			readonly reason?: never;
			readonly outgoingPath?: string;
			readonly incomingPath?: string;
	  }
	| {
			readonly outcome: "held";
			readonly changed: false;
			readonly reason: ExternalAdoptionHeldReason;
			readonly outgoingPath?: never;
			readonly incomingPath?: never;
	  }
	| {
			readonly outcome: "unavailable";
			readonly changed: false;
			readonly reason?: never;
			readonly outgoingPath?: never;
			readonly incomingPath?: never;
	  };

export const ADOPTION_QUIET_MS = 8_000;
export const ADOPTION_RUN_GAP_MS = 15_000;

export const ADOPTION_STILL_FAILING =
	tl("ink not appearing on this device?\n\nyour ink is safe. still trying to load from your other device...");

export const INK_FILE_MISSING =
	tl("this note's ink file is missing.\n\nyour ink is still on screen. your next stroke saves it again.");

export type InlineDeleteReadiness =
	| { readonly kind: "ready" }
	| { readonly kind: "damaged" }
	| { readonly kind: "blocked"; readonly lock: "future" | "duplicate" | "legacy" | "transient" }
	| { readonly kind: "unsettled" }
	| { readonly kind: "unknown" };

export interface InlineDeleteTarget {
	readonly stroke: InkStroke;
	readonly unknown: Record<string, unknown> | null;
}

export interface InlineDeleteCapture {
	readonly path: string;
	readonly pageId: string;
	readonly identity: symbol;
	readonly generation: number;
	readonly targets: readonly InlineDeleteTarget[];
}

export const PARSER_INVENTED_STROKE_FIELDS: Readonly<
	Record<string, (raw: unknown) => boolean>
> = {};

const EMPTY: readonly InkStroke[] = [];
const NO_ATTACHMENTS: readonly AttachmentData[] = [];

export function inkFingerprint(strokes: readonly InkStroke[]): string {
	return strokes.map((s) => `${s.id}:${s.bbox.x},${s.bbox.y}:${s.color}`).join("|");
}

type LoadState = "no" | "loading" | "yes";

export type InkPresence = "ink" | "none" | "unknown";

export interface NoteRecord {
	images?: PageData["images"];
	historyIdentity: symbol;
	strokes: InkStroke[];
	localStrokeIds: Set<string>;
	pageId: string | null;
	load: LoadState;
	reloading: boolean;
	basePage: PageData | null;
	legacyLocked: boolean;
	damagedLocked: boolean;
	damageSilent: boolean;
	transientSince: number | null;
	transientNoticed: boolean;
	futureLocked: boolean;
	duplicateLocked: boolean;
	claimInFlight: Promise<void> | null;
	claimRefused: boolean;
	claimRefusedOn: string | null;
	claimRefusedOnCache: boolean;
	loadInFlight: Promise<boolean> | null;
	claimFollowUpArmed: boolean;
	noticed: boolean;
	mutationGeneration: number;
	attachOnlyEdits?: number;
	adoptionNoticed: boolean;
	adoptionFailingSince: number | null;
	adoptionLastFailureAt: number | null;
	lastAdoptFound: boolean;
	fontRefPx?: number;
	columnRefPx?: number;
	attachments?: readonly AttachmentData[];
	choices?: { canvas?: boolean | null; paper?: NotePaperKind | null };
	blockPlaces?: readonly unknown[];
}

function choicesOf(rec: NoteRecord): NoteChoices {
	const base = rec.basePage;
	const canvas = rec.choices?.canvas === undefined ? base?.noteCanvas : rec.choices.canvas ?? undefined;
	const paper = rec.choices?.paper === undefined ? base?.notePaper : rec.choices.paper ?? undefined;
	return {
		known: rec.load === "yes" || rec.basePage !== null || rec.choices !== undefined,
		...(canvas !== undefined ? { canvas } : {}),
		...(paper !== undefined ? { paper } : {}),
	};
}

export function choicesKeyOf(rec: NoteRecord): string {
	const c = choicesOf(rec);
	return `${String(c.known)}|${String(c.canvas)}|${String(c.paper)}`;
}

function freshRecord(): NoteRecord {
	return {
		historyIdentity: Symbol("inline ink history"),
		strokes: [],
		localStrokeIds: new Set(),
		pageId: null,
		load: "no",
		reloading: false,
		basePage: null,
		legacyLocked: false,
		damagedLocked: false,
		damageSilent: false,
		transientSince: null,
		transientNoticed: false,
		futureLocked: false,
		duplicateLocked: false,
		claimInFlight: null,
		claimRefused: false,
		claimRefusedOn: null,
		claimRefusedOnCache: false,
		loadInFlight: null,
		claimFollowUpArmed: false,
		noticed: false,
		mutationGeneration: 0,
		adoptionNoticed: false,
		adoptionFailingSince: null,
		adoptionLastFailureAt: null,
		lastAdoptFound: false,
	};
}

export class InlineInkStore {
	byPath = new Map<string, NoteRecord>();
	host: InlineInkHost | null = null;
	firstWrites = new Set<Promise<void>>();
	pendingPersists = new Set<Promise<void>>();

	attachHost(host: InlineInkHost): void {
		this.host = host;
	}

	hasHost(): boolean {
		return this.host !== null;
	}

	parkedInk(): boolean {
		return this.pendingPersists.size > 0 || this.firstWrites.size > 0 || this.claimOwed();
	}

	generation(path: string): number {
		const rec = this.byPath.get(path);
		return rec ? rec.mutationGeneration - (rec.attachOnlyEdits ?? 0) : -1;
	}

	attachments(path: string): readonly AttachmentData[] {
		const rec = this.byPath.get(path);
		return rec?.attachments ?? rec?.basePage?.attachments ?? NO_ATTACHMENTS;
	}

	setAttachments(path: string, list: readonly AttachmentData[], edit: boolean, acted = edit): void {
		const rec = this.record(path);
		if (rec.attachments === list || (acted && rec.duplicateLocked)) return;
		if (acted) actedOnGroups(rec, this.attachments(path), list);
		rec.attachments = list;
		if (!edit) return;
		rec.mutationGeneration++;
		rec.attachOnlyEdits = (rec.attachOnlyEdits ?? 0) + 1;
		this.persist(path, rec);
	}

	strokes(path: string): readonly InkStroke[] {
		const rec = this.byPath.get(path);
		if (!rec) return EMPTY;
		return rec.reloading
			? rec.strokes.filter((stroke) => rec.localStrokeIds.has(stroke.id))
			: rec.strokes;
	}

	isHeldReadOnly(path: string): boolean {
		const rec = this.byPath.get(path);
		return rec !== undefined && (rec.futureLocked || rec.legacyLocked || rec.duplicateLocked);
	}

	fontRefPx(path: string): number | null {
		const rec = this.byPath.get(path);
		return rec?.basePage?.fontRefPx ?? rec?.fontRefPx ?? null;
	}

	columnRefPx(path: string, ink: readonly InkStroke[] = []): number | null {
		const rec = this.byPath.get(path);
		if (!rec) return null;
		const stored = rec.basePage?.columnRefPx ?? rec.columnRefPx;
		if (stored !== undefined) return stored;
		const derived = columnRefOf(rec.strokes, this.fontRefPx(path)) ?? columnRefOf(ink, this.fontRefPx(path));
		if (derived === undefined) return null;
		rec.columnRefPx = derived;
		return derived;
	}

	setFontRefPx(path: string, px: number): boolean {
		if (!Number.isFinite(px) || px <= 0) return false;
		const rec = this.byPath.get(path);
		if (!rec || this.fontRefPx(path) !== null) return false;
		rec.fontRefPx = px;
		return true;
	}

	noteChoices(path: string): NoteChoices {
		const rec = this.byPath.get(path);
		return rec ? choicesOf(rec) : { known: false };
	}

	async setNoteChoice(path: string, kind: NoteChoiceKind, value: boolean | NotePaperKind | "default"): Promise<boolean> {
		if (!this.host) return false;
		await this.ensureLoaded(path);
		const rec = this.record(path);
		if (rec.legacyLocked || rec.futureLocked || rec.damagedLocked || rec.duplicateLocked) return false;
		if (value === "default" && !rec.pageId) return true;
		const before = this.choicesKey(path);
		const choices = { ...(rec.choices ?? {}) };
		if (kind === "canvas") choices.canvas = value === "default" ? null : (value as boolean);
		else choices.paper = value === "default" ? null : (value as NotePaperKind);
		rec.choices = choices;
		rec.mutationGeneration++;
		this.persist(path, rec);
		if (rec.claimInFlight) await rec.claimInFlight.catch(() => undefined);
		if (this.choicesKey(path) !== before) this.emitChoices(path);
		return true;
	}

	blockPlaces(path: string): readonly unknown[] | undefined {
		const rec = this.byPath.get(path);
		if (!rec || !(rec.load === "yes" || rec.basePage !== null || rec.blockPlaces !== undefined)) return undefined;
		return rec.blockPlaces ?? rawBlockPlaces(rec.basePage);
	}

	async setBlockPlaces(path: string, change: (list: readonly unknown[]) => readonly unknown[] | null): Promise<boolean> {
		if (!this.host) return false;
		await this.ensureLoaded(path);
		const rec = this.record(path);
		if (rec.legacyLocked || rec.futureLocked || rec.damagedLocked || rec.duplicateLocked) return false;
		const next = change(rec.blockPlaces ?? rawBlockPlaces(rec.basePage));
		if (next === null) return true;
		rec.blockPlaces = next;
		rec.mutationGeneration++;
		this.persist(path, rec);
		if (rec.claimInFlight) await rec.claimInFlight.catch(() => undefined);
		this.emitBlockPlaces(path);
		return true;
	}

	private readonly blockPlaceListeners = new Set<(path: string) => void>();

	onBlockPlacesChanged(listener: (path: string) => void): () => void {
		this.blockPlaceListeners.add(listener);
		return () => this.blockPlaceListeners.delete(listener);
	}

	emitBlockPlacesOf(rec: NoteRecord): void {
		for (const [path, r] of this.byPath) if (r === rec) this.emitBlockPlaces(path);
	}

	emitBlockPlaces(path: string): void {
		for (const listener of [...this.blockPlaceListeners]) listener(path);
	}

	private readonly choiceListeners = new Set<(path: string) => void>();

	onNoteChoicesChanged(listener: (path: string) => void): () => void {
		this.choiceListeners.add(listener);
		return () => this.choiceListeners.delete(listener);
	}

	choicesKey(path: string): string {
		const rec = this.byPath.get(path);
		return rec ? choicesKeyOf(rec) : "";
	}

	emitChoicesOf(rec: NoteRecord): void {
		for (const [path, r] of this.byPath) if (r === rec) this.emitChoices(path);
	}

	emitChoices(path: string): void {
		for (const listener of [...this.choiceListeners]) listener(path);
	}

	images(path: string): readonly PageData["images"][number][] {
		return imagesOf(this.byPath.get(path));
	}

	hasInk(path: string): boolean {
		return (this.byPath.get(path)?.strokes.length ?? 0) > 0 || this.images(path).length > 0;
	}

	inkPresence(path: string): InkPresence {
		this.gainedPageId(path);
		const rec = this.byPath.get(path);
		if ((rec?.strokes.length ?? 0) > 0) return "ink";
		if (!this.host) return "none";
		if (rec !== undefined && rec.load === "yes" && !rec.damagedLocked) return "none";
		if (rec === undefined || rec.load === "no") {
			return this.host.readPageId(path) === null ? "none" : "unknown";
		}
		return "unknown";
	}

	gainedPageId(path: string): boolean {
		const rec = this.byPath.get(path);
		if (!rec || !this.host || rec.load !== "yes" || rec.pageId !== null) return false;
		if (rec.strokes.length > 0 || imagesOf(rec).length > 0 || rec.claimInFlight || rec.basePage !== null) return false;
		if (this.host.readPageId(path) === null) return false;
		rec.load = "no";
		return true;
	}

	record(path: string): NoteRecord {
		let rec = this.byPath.get(path);
		if (!rec) {
			rec = freshRecord();
			this.byPath.set(path, rec);
			storeOf.set(rec, this);
		}
		return rec;
	}

	renames = new Map<string, string>();
	static readonly RENAMES_CAP = 256;

	get pendingRenameCount(): number {
		return this.renames.size;
	}
}

installInlineInkStorePersist(InlineInkStore.prototype);
installInlineInkStoreCommit(InlineInkStore.prototype);
installInlineInkStoreLoad(InlineInkStore.prototype);
