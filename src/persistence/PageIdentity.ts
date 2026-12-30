import { Notice, TFile, type TextFileView } from "obsidian";
import { SLIDES_SIDECAR_SUFFIX, slidesSidecarId } from "../slides/SlidesInkSurface";
import { beginSlidesCopy, endSlidesCopy, slidesLockLifted, slidesNoteIdChanged } from "../slides/SlidesPersistence";
import { inkExternallyReloaded, inlineInk } from "../inline/InkOverlay";
import { confirmCopyLink, retryVerifiedCopy, holdCopyClaim, keepCopyClone, keepHeldInk, lockCopyApart, afterCopySave, retryCopyWhenOpened, preserveCopy, resumeConfirmedCopy, resumeOwnSave } from "../inline/InlineInkStorePersist";
import type { NoteRecord, ReplacementPaste } from "../inline/InlineInkStore";
import { claimMarkdown, hasEmptyFrontmatterBlock, hasFrontmatterBlock, reassignMarkdown, UnreadableFrontmatterError } from "../inline/InlineClaim";
import { notifyInkChanged } from "../inline/InkEvents";
import { DiagnosticTextModal } from "../diag/DiagnosticTextModal";
import {
	DUPLICATE_ID_NOT_REWRITTEN,
	type DuplicateRepairEnd,
	traceDuplicateRepairEnd,
	traceDuplicateRepairStart,
	traceDuplicateRewrite,
	traceDuplicateSeen,
	tracePageIdWrite,
} from "../diag/NoteTraceRows";
import { isSafePageId, newPageId, type PageData, parsePage } from "../model/PageData";
import { FM_PAGE_ID, pageIdYamlReads, parseMarkdownPage } from "../model/MarkdownPage";
import { RegisterVerdict } from "../model/PageIdIndex";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { isBoardInkId } from "../board/BoardId";
import { rawBlockPlaces } from "../blocks/BlockPlaceSave";
import { type CopiedBlocks, copiedNoteSeen, copyNoteBlocks, copyWork, editorText, listsBlocks, showCopiedBlocks } from "../blocks/CopiedBlocks";
import { RECYCLE_GRACE_MS } from "../ink/RecycleOnDelete";
import { runDetached } from "../util/Detached";
import { timerHost } from "../util/RuntimeScheduler";
import { findSplitInk, type SplitInkReport, splitInkReportText } from "./SplitInk";
import { installMethods } from "../inline/InstallMethods";
import type { HandwritingPlugin } from "../main";
import { contentStamp, type PageStore } from "./PageStore";
import { PageRefused } from "./PageStoreRemove";
import type { KeptAside } from "./PageStoreSchedule";
import { ownWriteStampOf } from "./PageStoreWrite";
import type { PartDoneFollow } from "../settings/SettingsModel";
import { tl } from "../i18n/tl";

const repairing = new WeakMap<object, string>();

export function repairPageId(file: object): string | undefined {
	return repairing.get(file);
}

declare module "../main" {
	interface HandwritingPlugin {
		buildPageIdIndex(): void;
		checkPageIdentity(path: string): void;
		declaimLater(path: string): void;
		checkOwnClaimLater(path: string): void;
		followEditedId(path: string, id: string): void;
		declaimNow(path: string): void;
		resolveIdentityCollision(path: string, id: string, v: Extract<RegisterVerdict, { kind: "duplicate" }>): void;
		recheckCollision(id: string): void;
		findOtherCarrier(id: string, exceptPath: string): string | null;
		resolveDuplicate(copyPath: string, id: string, ownerPath: string): Promise<void>;
		endCopyWaits(id: string): void;
		persistOwners(): void;
		recentPageIdFor(file: TFile): string | undefined;
		reportSplitInk(): Promise<void>;
		noteNamesForPages(pageIds: string[]): Map<string, string>;
		warnUnusablePageId(path: string): void;
		installId(): string;
		notePageId(path: string): string | null;
		claimNotePageId(path: string, proposedId: string, guard?: { file: TFile; markdown: string; current: () => boolean }, paste?: ReplacementPaste): Promise<{ pageId: string; futureVersion?: number; content?: string; written?: boolean }>;
	}
}

const DECLAIM_GRACE_MS = 5_000;

interface CopyRepair { shared: string; owner: string; clone?: string; used: boolean; link?: () => void }
const triedOnOpen = new WeakSet<NoteRecord>();
const acceptedFile = new WeakMap<NoteRecord, TFile>();
const repairedIds = new WeakMap<NoteRecord, string>();
const checkedClaims = new WeakMap<NoteRecord, { file: TFile; id: string }>();
const copyRepairs = new WeakMap<TFile, CopyRepair>();
const justRepaired = new WeakMap<TFile, { was: string; id: string }>();
const ownHeaders = new WeakMap<TFile, { id: string; header: string }>();
const headerOf = (text: string): string | null => /^---\r?\n(?:[\s\S]*?\r?\n)?---(?=\r?\n|$)/.exec(text)?.[0] ?? null;
const unreadableOwners = new WeakMap<HandwritingPlugin, Map<string, string>>();
const heldBeforeOwnership = new WeakMap<NoteRecord, string>();

export function unreadOwnerRenamed(plugin: HandwritingPlugin, from: string, to: string): void {
	unreadableOwners.get(plugin)?.forEach((path, id, rows) => void (path === from && rows.set(id, to)));
}

function otherOwner(plugin: HandwritingPlugin, path: string | null, pageId: string): string | undefined {
	const counted = plugin.pageIds.owner(pageId), owner = counted ?? plugin.settings.pageOwners[pageId];
	if (path === null || owner === path) return undefined;
	const file = owner === undefined ? null : plugin.app.vault.getFileByPath(owner);
	const cache = file && plugin.app.metadataCache.getCache(file.path);
	const unread = file !== null && (!cache || (cache.frontmatter === undefined && cache.sections?.[0]?.type === "yaml"));
	return counted !== undefined || unread ? owner : plugin.findOtherCarrier(pageId, path) ?? undefined;
}

export function copySaveHold(plugin: HandwritingPlugin, path: () => string | null, pageId: string, waiting = false): { clone?: string; used: boolean; owner?: string } | null {
	const location = path();
	const record = location ? inlineInk.byPath.get(location) : undefined;
	const file = location ? plugin.app.vault.getFileByPath(location) : null;
	if (record && file && !acceptedFile.has(record)) acceptedFile.set(record, file);
	if (plugin.resolvingDuplicates?.size) {
		const note = path();
		for (const file of plugin.resolvingDuplicates) {
			const repair = copyRepairs.get(file);
			if (file.path === note && repair?.shared === pageId) return repair;
		}
	}
	if (!plugin.pageIdWatchReady) {
		if (waiting) return { used: false, owner: otherOwner(plugin, location, pageId) };
		const owner = plugin.settings.pageOwners[pageId];
		if (!location || !file) return { used: false };
		if (owner === location && plugin.notePageId(location) === pageId) return null;
		if (plugin.pageIds.mintedBy(pageId, location)) return null;
		if (!owner || plugin.app.vault.getFileByPath(owner) || plugin.notePageId(location) !== pageId ||
			plugin.findOtherCarrier(pageId, location)) return { used: false };
	} else {
		const owner = plugin.pageIds.owner(pageId);
		const remembered = unreadableOwners.get(plugin)?.get(pageId);
		if (!location || !file || (record && acceptedFile.get(record) !== file && plugin.app.vault.getFileByPath(location) === file)) return { used: false };
		const note = path();
		if (note && (remembered !== undefined || waiting)) {
			const record = inlineInk.byPath.get(note);
			if (record?.pageId === pageId) {
				if (remembered !== undefined && remembered !== note) heldBeforeOwnership.set(record, pageId);
				if (waiting && heldBeforeOwnership.get(record) === pageId) return { used: false, owner: otherOwner(plugin, note, pageId) };
			}
		}
		if (!note || owner !== note) return { used: false, owner: owner ?? otherOwner(plugin, note, pageId) };
		const current = plugin.notePageId(note);
		if (current !== pageId) {
			const claim = record && checkedClaims.get(record);
			if (claim?.id === pageId && claim.file.path === note && plugin.recentPageIdFor(file) === pageId &&
				(claim.file === file || plugin.app.vault.getFileByPath(note) !== file)) return null;
			if (record && repairedIds.get(record) === pageId && file &&
				(current === null || current === record.basePage?.pageId)) return null;
			if (waiting || current !== null || !plugin.pageIds.mintedBy(pageId, note)
				|| (inlineInk.heldOwnClaim(note) !== pageId && ownHeaders.get(file)?.id !== pageId)
				|| !plugin.app.vault.getFileByPath(note)) return { used: false };
		}
	}
	return null;
}

function repairOf(plugin: HandwritingPlugin, path: string, pageId: string): CopyRepair | undefined {
	for (const file of plugin.resolvingDuplicates ?? []) {
		const repair = copyRepairs.get(file);
		if (file.path === path && repair?.shared === pageId) return repair;
	}
	return undefined;
}

export const copyUnderRepair = (plugin: HandwritingPlugin, path: string, pageId: string): boolean => !!repairOf(plugin, path, pageId);

export function blocksUnderCopy(plugin: HandwritingPlugin, path: string, pageId: string): boolean {
	const repair = repairOf(plugin, path, pageId);
	return !!repair && !repair.clone && listsBlocks(pageId, repair.owner, path);
}

	function buildPageIdIndex(this: HandwritingPlugin): void {
		const entries: { path: string; id: string }[] = [];
		const missing = new Set<string>();
		for (const f of this.app.vault.getMarkdownFiles()) {
			const id = this.recentPageIdFor(f);
			if (id) entries.push({ path: f.path, id });
			else if (!this.app.metadataCache.getCache(f.path)) missing.add(f.path);
		}
		const unresolved = new Map(Object.entries(this.settings.pageOwners).filter(([, path]) => missing.has(path)));
		unreadableOwners.set(this, unresolved);
		const { collisions } = this.pageIds.rebuild(entries.filter(({ id }) => !unresolved.has(id)));
		for (const [id, paths] of collisions) {
			const remembered = this.settings.pageOwners[id];
			if (remembered && paths.includes(remembered)) {
				this.pageIds.claimOwnership(id, remembered);
				for (const p of paths) {
					if (p !== remembered) {
						runDetached(
							this.resolveDuplicate(p, id, remembered),
							`repair duplicate page identity for ${p}`
						);
					}
				}
			} else {
				this.ambiguousIds.set(id, [...paths]);
				for (const p of paths) {
					const other = paths.find((q) => q !== p) ?? tl("another note");
					inlineInk.markDuplicateLocked(p, other);
				}
			}
		}
		resumeFollowsAtLaunch(this);
		this.persistOwners();
	}

	function pdfSide(from: string, to: string): boolean {
		return isPdfInkId(from.toLowerCase()) || isPdfInkId(to.toLowerCase());
	}

	function offPdfId(held: string, id: string): boolean {
		return isPdfInkId(held.toLowerCase()) && !isPdfInkId(id.toLowerCase());
	}

	function idMovePairs(held: string, id: string, slidesOnly: boolean): (readonly [string, string])[] {
		const slides = [slidesSidecarId(held), slidesSidecarId(id)] as const;
		return slidesOnly ? [slides] : [[held, id] as const, slides];
	}

	function keptIds(held: string, id: string): [string, string] {
		return offPdfId(held, id) ? [slidesSidecarId(held), slidesSidecarId(id)] : [held, id];
	}

	function keptMove(held: string, id: string): { held: string; id: string; slidesOnly: boolean } {
		const base = (kept: string): string | null => (kept.endsWith(SLIDES_SIDECAR_SUFFIX) ? kept.slice(0, -SLIDES_SIDECAR_SUFFIX.length) : null);
		const fromSlides = base(held);
		const toSlides = base(id);
		if (fromSlides !== null && toSlides !== null && offPdfId(fromSlides, toSlides)) return { held: fromSlides, id: toSlides, slidesOnly: true };
		return { held, id, slidesOnly: offPdfId(held, id) };
	}

	function resumeFollowsAtLaunch(plugin: HandwritingPlugin): void {
		const kept = plugin.settings.partDoneFollows;
		if (plugin.settingsReadFailed || !kept) return;
		for (const [keptPath, found] of Object.entries(kept)) {
			const { held, id, slidesOnly } = keptMove(found.held, found.id);
			const [keptHeld, keptId] = keptIds(held, id);
			const entry = keptHeld === found.held && keptId === found.id ? found : { ...found, held: keptHeld, id: keptId };
			if (entry !== found) kept[keptPath] = entry;
			const path = plugin.pageIds.owner(id);
			const blocked = (): boolean => {
				const heldOwner = plugin.pageIds.owner(held);
				return (heldOwner !== undefined && heldOwner !== path) || plugin.ambiguousIds.has(held) || plugin.ambiguousIds.has(id) || (path !== undefined && inlineInk.isDuplicateLocked(path));
			};
			if (path === undefined || (pdfSide(held, id) && !slidesOnly) || blocked()) {
				delete kept[keptPath];
				continue;
			}
			const forget = (): void => {
				if (kept[keptPath] !== entry) return;
				delete kept[keptPath];
				plugin.persistOwners();
			};
			const interrupted = (): "moved-on" | "retry" | null => {
				if (plugin.pageIds.owner(id) !== path) return "moved-on";
				if (blocked()) return "retry";
				return null;
			};
			const copied = entry.copied !== undefined ? Object.fromEntries(Object.entries(entry.copied).map(([from, stamp]) => [from, { stamp }])) : undefined;
			const state: MoveState = { wrote: entry.wrote, keptLive: entry.keptLive, keepHeld: true, done: 0, took: false, tookSlides: false, ...(copied ? { copied } : {}) };
			const named = (): boolean => plugin.pageIds.owner(held) !== undefined || plugin.ambiguousIds.has(held);
			const copy = entry.kind !== "move";
			const finish = (): Promise<void> =>
				moveIdFiles(plugin.store, path, held, id, state, interrupted, named, slidesOnly, copy).then(
					(outcome) => {
						if (outcome === "retry") return undefined;
						forget();
						if (outcome !== "moved") return undefined;
						const loaded = inlineInk.pageIdOf(path) !== null && !state.kept;
						if (loaded) inlineInk.handleDeclaimed(path);
						slidesNoteIdChanged(path, false, id, state.keepHeld);
						if (!loaded) return undefined;
						return inlineInk.ensureLoaded(path).then(() => {
							inkExternallyReloaded(path);
							notifyInkChanged(path);
						});
					},
					async (err) => {
						console.error("[handwriting] could not finish the page id move left part done at the last quit; setting the rest beside the new page", path, held, id, err);
						const pairs = idMovePairs(held, id, slidesOnly).slice(state.done);
						try {
							for (const [from, to] of pairs) {
								const kept = await plugin.store.keepAsideUnder(from, to, undefined, undefined, copy);
								if (kept.kind === "held") return;
								if (copy && kept.kind === "moved" && kept.stamp === undefined && kept.to !== (await plugin.store.resolvePath(to))) plugin.store.onConflict?.(to, kept.to);
							}
						} catch (again) {
							console.error("[handwriting] could not set the old id's ink beside the new page; will try again at the next launch", path, held, id, again);
							return;
						}
						forget();
					}
				);
			const run = copy
				? carrierOnDisk(plugin, held, path).then((other) => {
						const stopped = other === null ? interrupted() : "moved-on";
						if (stopped === "moved-on") forget();
						return stopped === null ? finish() : undefined;
					})
				: finish();
			runDetached(run, `finish the page id move of ${path} left part done at the last quit`);
		}
	}

	function checkPageIdentity(this: HandwritingPlugin, path: string): void {
		const file = this.app.vault.getFileByPath(path);
		if (!file) return;
		justRepaired.delete(file);
		const cache = this.app.metadataCache.getCache(path);
		if (cache) {
			const fm: unknown = cache.frontmatter;
			const noFrontmatter = fm === undefined && cache.sections?.[0]?.type === "yaml";
			inlineInk.retryRefusedClaim(path, () => this.app.vault.cachedRead(file), typeof fm === "object" && fm !== null && Object.hasOwn(fm, FM_PAGE_ID), noFrontmatter);
		}
		const id = this.recentPageIdFor(file);
		if (!id) {
			this.declaimLater(path);
			return;
		}
		ownHeaders.delete(file);
		copiedNoteSeen(this, file);
		const pending = this.declaimTimers.get(path);
		if (pending !== undefined) {
			window.clearTimeout(pending);
			this.declaimTimers.delete(path);
		}
		const held = inlineInk.pageIdOf(path);
		if (held !== null && held !== id) {
			this.declaimLater(path);
		} else if (this.pageIds.idsOf(path).some((owned) => owned !== id)) {
			this.declaimLater(path);
		}
		if (this.declaimedPaths.delete(path)) {
			runDetached(
				inlineInk.ensureLoaded(path).then((changed) => {
					if (!changed) return;
					inkExternallyReloaded(path);
					notifyInkChanged(path);
				}),
				`reload ink for ${path} after its page id returned`
			);
		}
		for (const [aid, paths] of [...this.ambiguousIds]) {
			if (aid !== id && paths.includes(path)) this.recheckCollision(aid);
		}
		const alone = () => !this.ambiguousIds.has(id) && !this.app.vault.getMarkdownFiles().some(f =>
			f.path !== file.path && this.recentPageIdFor(f) === id && justRepaired.get(f)?.was !== id);
		const unresolved = unreadableOwners.get(this);
		for (const [shared, original] of unresolved ?? []) {
			if (original !== path) continue;
			const carriers = this.app.vault.getMarkdownFiles().filter(f => f.path !== path &&
				this.recentPageIdFor(f) === shared && this.notePageId(f.path) === shared);
			if (this.notePageId(path) !== id) continue;
			if (id === shared) {
				this.pageIds.claimOwnership(shared, path);
				unresolved?.delete(shared);
				for (const other of carriers) {
					if (!this.resolvingDuplicates.has(other)) runDetached(
						this.resolveDuplicate(other.path, shared, path).then(() => resumeOwnSave(inlineInk, file.path, shared, alone)), "resolveDuplicate");
				}
			} else if (carriers.length === 1) {
				const sole = carriers[0]!;
				unresolved?.delete(shared);
				this.pageIds.claimOwnership(shared, sole.path);
				resumeConfirmedCopy(inlineInk, this.store, sole.path, shared);
			}
		}
		const remembered = unresolved?.get(id);
		if (remembered && remembered !== path) {
			const current = this.notePageId(remembered);
			if (!current || current === id) return;
		}
		unresolved?.delete(id);
		const v = this.pageIds.register(path, id);
		if (v.kind === "registered") {
			this.persistOwners();
			resumeOwnSave(inlineInk, path, id, alone);
			return;
		}
		if (v.kind === "same") {
			resumeOwnSave(inlineInk, path, id, alone);
			return;
		}
		this.resolveIdentityCollision(path, id, v);
		this.pageIds.refreshHolders();
	}

	function declaimLater(this: HandwritingPlugin, path: string): void {
		if (this.declaimTimers.has(path)) return;
		this.declaimTimers.set(
			path,
			window.setTimeout(() => {
				this.declaimTimers.delete(path);
				const file = this.app.vault.getFileByPath(path);
				if (!file) return;
				const id = this.recentPageIdFor(file);
				if (id) this.followEditedId(path, id);
				else if (!keepOwnClaim(this, path)) {
					this.declaimNow(path);
					ownerWithoutId(this, path);
				}
			}, DECLAIM_GRACE_MS)
		);
	}

	function ownerWithoutId(plugin: HandwritingPlugin, path: string): void {
		const unresolved = unreadableOwners.get(plugin);
		const cache = plugin.app.metadataCache.getCache(path);
		if (!unresolved || !cache) return;
		const fm: unknown = cache.frontmatter;
		if (fm === undefined ? cache.sections?.[0]?.type === "yaml" : typeof fm === "object" && fm !== null && Object.hasOwn(fm, FM_PAGE_ID)) return;
		for (const [shared, original] of [...unresolved]) {
			if (original !== path) continue;
			const carriers = plugin.app.vault.getMarkdownFiles().filter((f) => f.path !== path && plugin.recentPageIdFor(f) === shared);
			if (carriers.length > 1) continue;
			unresolved.delete(shared);
			const sole = carriers[0];
			if (sole) {
				plugin.pageIds.claimOwnership(shared, sole.path);
				if (inlineInk.byPath.get(sole.path)?.claimRefused) plugin.checkPageIdentity(sole.path);
				else resumeConfirmedCopy(inlineInk, plugin.store, sole.path, shared);
			}
			plugin.persistOwners();
		}
	}

	function keepOwnClaim(plugin: HandwritingPlugin, path: string): boolean {
		const id = inlineInk.heldOwnClaim(path);
		if (id === null || plugin.findOtherCarrier(id, path) !== null) return false;
		inlineInk.rewriteOwnClaim(path, () => plugin.checkOwnClaimLater(path));
		return true;
	}

	function checkOwnClaimLater(this: HandwritingPlugin, path: string): void {
		timerHost().setTimeout(() => {
			if (this.unloaded || inlineInk.heldOwnClaim(path) === null) return;
			const file = this.app.vault.getFileByPath(path);
			const shown: unknown = file ? this.app.metadataCache.getFileCache(file)?.frontmatter?.["handwriting-page-id"] : undefined;
			if (!isSafePageId(shown)) keepOwnClaim(this, path);
		}, DECLAIM_GRACE_MS);
	}

	const partDoneFollows = new WeakMap<HandwritingPlugin, Map<string, { held: string; id: string; rounds: number; keptLive: boolean; wrote?: string; took?: boolean; tookSlides?: boolean; kind: "move" | "copy"; copied?: Record<string, CopiedPair> }>>();
	const PART_DONE_RETRIES = 3;

	function keepFollowForLaunch(plugin: HandwritingPlugin, path: string, entry: (Omit<PartDoneFollow, "copied"> & { copied?: Record<string, CopiedPair> }) | null): void {
		if (plugin.settingsReadFailed) return;
		const kept = plugin.settings.partDoneFollows as Record<string, PartDoneFollow> | undefined;
		if (entry === null) {
			if (!kept || !(path in kept)) return;
			delete kept[path];
		} else {
			const [held, id] = keptIds(entry.held, entry.id);
			(plugin.settings.partDoneFollows = kept ?? {})[path] = {
				held,
				id,
				rounds: entry.rounds,
				keptLive: entry.keptLive,
				...(entry.wrote !== undefined ? { wrote: entry.wrote } : {}),
				...(entry.kind !== undefined ? { kind: entry.kind } : {}),
				...(entry.copied !== undefined ? { copied: Object.fromEntries(Object.entries(entry.copied).map(([from, pair]) => [from, pair.stamp])) } : {}),
			};
		}
		plugin.persistOwners();
	}

	type MoveState = { wrote?: string; keptLive: boolean; keepHeld: boolean; done: number; took: boolean; tookSlides: boolean; joined?: boolean; kept?: boolean; copied?: Record<string, CopiedPair> };

	type CopiedPair = { stamp: string; strokes?: string[]; live?: boolean };

	function copiedPair(text: string, from: string, live: boolean): CopiedPair {
		return { stamp: contentStamp(text), strokes: parsePage(text, from).data.strokes.map((s) => s.id), live };
	}

	async function moveIdFiles(
		store: PageStore,
		path: string,
		held: string,
		id: string,
		state: MoveState,
		interrupted: () => "moved-on" | "retry" | null,
		named?: () => boolean,
		slidesOnly = false,
		copy = false
	): Promise<"moved" | "retry" | "moved-on"> {
		const slidesHeld = slidesSidecarId(held);
		const pairs = idMovePairs(held, id, slidesOnly);
		const asked = pairs.map(([from]) => store.scheduled.get(from) ?? 0);
		for (const [from, to] of pairs) {
			const since = copy ? state.copied?.[from] : undefined;
			const old = since !== undefined ? await store.readOldPage(from) : undefined;
			const kept: KeptAside | { kind: "done" } =
				old !== undefined && old.kind !== "read"
					? old
					: old !== undefined && contentStamp(old.text) === since!.stamp
						? { kind: "done" }
						: copy && from === held && inlineInk.pageIdOf(path) === to
							? await addToOpenPage(store, path, from, to, state, named, since)
							: await store.keepAsideUnder(from, to, from === held ? state.wrote : undefined, named, copy);
			if (copy && named !== undefined && kept.kind === "moved" && kept.stamp === undefined && kept.to !== (await store.resolvePath(to))) store.onConflict?.(to, kept.to);
			if (from === held && kept.kind === "moved") {
				state.wrote = kept.stamp;
				if (!copy) state.took = true;
			}
			if (copy && kept.kind === "moved" && kept.copied !== undefined) (state.copied ??= {})[from] = copiedPair(kept.copied, from, kept.stamp !== undefined || kept.joined === true);
			if (from === slidesHeld && kept.kind === "moved" && !copy) state.tookSlides = true;
			if (kept.kind !== "held") state.done++;
			const stopped = interrupted();
			if (stopped) return stopped;
			if (from === slidesHeld) {
				const live = kept.kind === "moved" && (await store.resolvePath(to)) === kept.to;
				state.keptLive = state.keptLive || live;
				state.keepHeld = kept.kind === "absent" || state.keptLive;
				const late = interrupted();
				if (late) return late;
			}
			if (kept.kind === "held" || store.hasQueuedWrite(from)) {
				console.error("[handwriting] could not move the old id's ink beside the new page; will try again", path, from, to);
				return "retry";
			}
		}
		for (const [i, [from]] of pairs.entries()) {
			if (store.hasQueuedWrite(from) || (store.scheduled.get(from) ?? 0) !== asked[i]) {
				console.error("[handwriting] could not move the old id's ink beside the new page; will try again", path, from);
				return "retry";
			}
		}
		return "moved";
	}

	function holdsOwn(path: string, rec: NoteRecord, page: PageData, was: Set<string> | undefined): boolean {
		const lacks = (mine: readonly { id: string }[], theirs: readonly { id: string }[]): boolean => {
			const ids = new Set(theirs.map((o) => o.id));
			return mine.some((o) => !ids.has(o.id));
		};
		const base = rec.basePage;
		return (
			lacks(inlineInk.strokes(path).filter((s) => was?.has(s.id) !== true), page.strokes) ||
			lacks(base?.textBoxes ?? [], page.textBoxes) ||
			lacks(base?.images ?? [], page.images) ||
			lacks(rec.attachments ?? base?.attachments ?? [], page.attachments ?? [])
		);
	}

	function frameDiffers(path: string, rec: NoteRecord, page: PageData): boolean {
		if (page.surface !== "inline" || page.coordSpace !== rec.basePage?.coordSpace) return true;
		const differ = (mine: number | undefined, theirs: number | undefined): boolean => mine !== undefined && theirs !== undefined && mine !== theirs;
		return differ(inlineInk.fontRefPx(path) ?? undefined, page.fontRefPx) || differ(rec.basePage?.columnRefPx ?? rec.columnRefPx, page.columnRefPx);
	}

	function takeChoices(path: string, rec: NoteRecord, page: PageData): boolean {
		const base = rec.basePage;
		const unmade = (made: unknown, key: "noteCanvas" | "notePaper"): boolean => made === undefined && base?.[key] === undefined && !(base !== null && key in base.unknownTop);
		const choices = { ...(rec.choices ?? {}) };
		if (page.noteCanvas !== undefined && unmade(choices.canvas, "noteCanvas")) choices.canvas = page.noteCanvas;
		if (page.notePaper !== undefined && unmade(choices.paper, "notePaper")) choices.paper = page.notePaper;
		if (choices.canvas === rec.choices?.canvas && choices.paper === rec.choices?.paper) return false;
		const before = inlineInk.choicesKey(path);
		rec.choices = choices;
		rec.mutationGeneration++;
		if (inlineInk.choicesKey(path) !== before) inlineInk.emitChoices(path);
		return true;
	}

	function keepChoices(path: string, made: NoteRecord["choices"]): void {
		if (made === undefined || inlineInk.pageIdOf(path) === null) return;
		const rec = inlineInk.record(path);
		if (rec.load !== "yes") return;
		const before = inlineInk.choicesKey(path);
		rec.choices = { ...(rec.choices ?? {}), ...(made.canvas !== undefined ? { canvas: made.canvas } : {}), ...(made.paper !== undefined ? { paper: made.paper } : {}) };
		if (inlineInk.choicesKey(path) === before) return;
		rec.mutationGeneration++;
		inlineInk.emitChoices(path);
		inlineInk.save(path);
	}

	async function readCopyAgain(path: string, rec: NoteRecord, edits: number, kept: KeptAside, state: MoveState): Promise<KeptAside> {
		if (kept.kind !== "moved") return kept;
		state.kept = true;
		if (kept.stamp === undefined) return kept;
		if (inlineInk.record(path) !== rec || rec.mutationGeneration !== edits) {
			inlineInk.save(path);
			return kept;
		}
		const made = rec.choices;
		inlineInk.handleDeclaimed(path);
		await inlineInk.ensureLoaded(path);
		keepChoices(path, made);
		inkExternallyReloaded(path);
		notifyInkChanged(path);
		return kept;
	}

	async function addToOpenPage(store: PageStore, path: string, from: string, to: string, state: MoveState, named?: () => boolean, since?: CopiedPair): Promise<KeptAside> {
		const old = await store.readOldPage(from);
		if (old.kind !== "read") return old;
		if (inlineInk.pageIdOf(path) !== to) return { kind: "held" };
		const loading = inlineInk.record(path).loadInFlight;
		if (loading) await loading.catch(() => false);
		if (inlineInk.pageIdOf(path) !== to) return { kind: "held" };
		const rec = inlineInk.record(path);
		if (rec.load !== "yes") return { kind: "held" };
		const was = since === undefined ? undefined : since.live === true && since.strokes !== undefined ? new Set(since.strokes) : null;
		if (was === null && named !== undefined) {
			const edits = rec.mutationGeneration;
			const kept = await store.keepAsideUnder(from, to, store.hasQueuedWrite(to) ? undefined : state.wrote, named, true);
			if (kept.kind === "moved" && kept.stamp === undefined) state.kept = true;
			else if (kept.kind === "moved" && (inlineInk.record(path) !== rec || rec.mutationGeneration !== edits)) {
				state.kept = true;
				inlineInk.save(path);
			}
			return kept;
		}
		if (was === null || (was === undefined && rec.lastAdoptFound && !(state.wrote !== undefined && store.knownHash.get(to) === state.wrote))) {
			state.kept = true;
			return store.keepAsideUnder(from, to, undefined, named, true);
		}
		const page = parsePage(old.text, from).data;
		const edits = rec.mutationGeneration;
		const own = holdsOwn(path, rec, page, was);
		if (was === undefined && !own) {
			if (!(await store.flushPage(to))) return { kind: "held" };
			return readCopyAgain(path, rec, edits, await store.keepAsideUnder(from, to, ownWriteStampOf(store, to), named, true), state);
		}
		if (was !== undefined && state.wrote !== undefined && (await store.flushPage(to)) && store.knownHash.get(to) === state.wrote) {
			return readCopyAgain(path, rec, edits, await store.keepAsideUnder(from, to, state.wrote, named, true), state);
		}
		if (own && frameDiffers(path, rec, page)) {
			if (!(await store.flushPage(to))) return { kind: "held" };
			state.kept = true;
			return store.keepAsideUnder(from, to, undefined, named, true);
		}
		const came = takeChoices(path, rec, page);
		const shown = new Set(inlineInk.strokes(path).map((s) => s.id));
		const missing = page.strokes.filter((s) => !shown.has(s.id) && was?.has(s.id) !== true);
		if (missing.length > 0) inlineInk.applyAdd(path, missing);
		else if (came) inlineInk.save(path);
		state.joined = true;
		if (!old.onlyStrokes) {
			const beside = await store.keepAsideUnder(from, to, undefined, named, true);
			return beside.kind === "moved" ? { ...beside, copied: old.text, joined: true } : beside;
		}
		return { kind: "moved", to: await store.resolvePath(to), copied: old.text, joined: true };
	}

	function followEditedId(this: HandwritingPlugin, path: string, id: string): void {
		const held = inlineInk.pageIdOf(path);
		if (held === null || held === id) {
			leaveOwnedIds(this, path, id);
			return;
		}
		const ownsHeld = (): boolean => {
			const owner = this.pageIds.owner(held);
			return !inlineInk.isDuplicateLocked(path) && (owner === undefined || owner === path) && !this.ambiguousIds.has(held);
		};
		const keepAside = ownsHeld() && !pdfSide(held, id);
		const slidesOnly = ownsHeld() && offPdfId(held, id);
		const moves = keepAside || slidesOnly;
		const follow = (keepHeld: boolean, took = false, tookSlides = false): Promise<void> => {
			const leaves = moves || (this.pageIds.owner(held) === path && !this.ambiguousIds.has(held));
			if (leaves) {
				this.pageIds.release(path, held);
				this.persistOwners();
			}
			const wasLocked = inlineInk.isDuplicateLocked(path);
			inlineInk.handleDeclaimed(path);
			slidesNoteIdChanged(path, wasLocked, id, keepHeld);
			if (leaves) countLeftOn(this, held, took, tookSlides);
			return inlineInk.ensureLoaded(path).then(() => {
				inkExternallyReloaded(path);
				notifyInkChanged(path);
			});
		};
		let partDone = partDoneFollows.get(this);
		if (!partDone) {
			partDone = new Map();
			partDoneFollows.set(this, partDone);
		}
		const tracked = partDone;
		const prior = tracked.get(path);
		const earlier = prior !== undefined && prior.held === held && prior.id === id ? prior : null;
		if (!moves) {
			tracked.delete(path);
			keepFollowForLaunch(this, path, null);
			runDetached(follow(false), `reload ink for ${path} under its edited page id`);
			return;
		}
		const state: MoveState = { wrote: earlier?.wrote, keptLive: earlier?.keptLive ?? false, keepHeld: true, done: 0, took: earlier?.took ?? false, tookSlides: earlier?.tookSlides ?? false, ...(earlier?.copied ? { copied: { ...earlier.copied } } : {}) };
		const interrupted = (): "moved-on" | "retry" | null => {
			if (inlineInk.pageIdOf(path) !== held) return "moved-on";
			if (!ownsHeld()) return "retry";
			return null;
		};
		runDetached(
			moveIdFiles(this.store, path, held, id, state, interrupted, undefined, slidesOnly, true).then(
				(outcome) => {
					if (outcome !== "retry") {
						tracked.delete(path);
						keepFollowForLaunch(this, path, null);
					}
					if (outcome === "moved") return follow(state.keepHeld, state.took, state.tookSlides);
					if (outcome === "moved-on") return undefined;
					const rounds = (earlier?.rounds ?? 0) + 1;
					const entry = { held, id, rounds, keptLive: state.keptLive, wrote: state.wrote, took: state.took, tookSlides: state.tookSlides, kind: "copy" as const, ...(state.copied ? { copied: state.copied } : {}) };
					tracked.set(path, entry);
					keepFollowForLaunch(this, path, entry);
					if (rounds <= PART_DONE_RETRIES) this.declaimLater(path);
					return undefined;
				},
				(err) => {
					console.error("[handwriting] could not move the old id's ink beside the new page; will try again", path, held, id, err);
				}
			),
			`follow the edited page id of ${path}`
		);
	}

	function declaimNow(this: HandwritingPlugin, path: string): void {
		{
			const freed = this.pageIds.handleDelete(path);
			const wasLocked = inlineInk.isDuplicateLocked(path);
			inlineInk.handleDeclaimed(path);
			slidesNoteIdChanged(path, wasLocked);
			if (inlineInk.hasInk(path)) {
				runDetached(
					inlineInk.ensureLoaded(path).then(() => {
						inkExternallyReloaded(path);
						notifyInkChanged(path);
					}),
					`repaint ink carried off ${path}'s shared page id`
				);
			}
			this.declaimedPaths.add(path);
			for (const fid of freed) {
				const other = this.findOtherCarrier(fid, path);
				if (other) {
					this.pageIds.claimOwnership(fid, other);
					const wasLocked = inlineInk.isDuplicateLocked(other);
					inlineInk.clearDuplicateLock(other);
					if (wasLocked) slidesLockLifted(other);
					slidesNoteIdChanged(other);
				}
			}
			for (const [aid, paths] of [...this.ambiguousIds]) {
				if (paths.includes(path)) this.recheckCollision(aid);
			}
			if (freed.length > 0) this.persistOwners();
			return;
		}
	}

	function resolveIdentityCollision(this: HandwritingPlugin,
		path: string,
		id: string,
		v: Extract<RegisterVerdict, { kind: "duplicate" }>
	): void {
		const ownerFile = this.app.vault.getFileByPath(v.ownerPath);
		const ownerId = ownerFile ? this.recentPageIdFor(ownerFile) : null;
		if (ownerId !== id) {
			if (ownerFile && inlineInk.isDuplicateLocked(path)) {
				traceDuplicateSeen("wait for owner", path, id, this);
				this.declaimLater(v.ownerPath);
				return;
			}
			if (ownerFile) for (const wait of copyWaits.get(this) ?? []) if (wait.file.path === path && wait.id === id) return;
			traceDuplicateSeen("transfer", path, id, this);
			this.pageIds.transfer(id, path);
			this.persistOwners();
			return;
		}
		if (!waitsForOldName(this, path, id)) repairCopy(this, path, id, v.ownerPath);
	}

	function repairCopy(plugin: HandwritingPlugin, path: string, id: string, ownerPath: string): void {
		traceDuplicateSeen("repair", path, id, plugin);
		runDetached(
			plugin.resolveDuplicate(path, id, ownerPath),
			`repair duplicate page identity for ${path}`
		);
	}

	interface CopyWait { file: TFile; id: string; end: () => void }
	const copyWaits = new WeakMap<HandwritingPlugin, Set<CopyWait>>();

	function waitsForOldName(plugin: HandwritingPlugin, path: string, id: string): boolean {
		const waits = copyWaits.get(plugin) ?? new Set<CopyWait>();
		copyWaits.set(plugin, waits);
		for (const wait of waits) if (wait.file.path === path && wait.id === id) return true;
		const file = plugin.app.vault.getFileByPath(path);
		if (!file || inlineInk.byPath.has(path) || plugin.pageIds.idsOf(path).length > 0) return false;
		const end = (): void => {
			if (!waits.delete(wait)) return;
			timerHost().clearTimeout(timer);
			const at = file.path, owner = plugin.pageIds.owner(id);
			if (plugin.unloaded || owner === at || plugin.recentPageIdFor(file) !== id) return;
			if (owner !== undefined && plugin.app.vault.getFileByPath(owner)) repairCopy(plugin, at, id, owner);
			else plugin.checkPageIdentity(at);
		};
		const wait: CopyWait = { file, id, end };
		const timer = timerHost().setTimeout(end, RECYCLE_GRACE_MS);
		waits.add(wait);
		return true;
	}

	function pageIdInUse(this: HandwritingPlugin, path: string): string | null {
		for (const wait of copyWaits.get(this) ?? []) if (wait.file.path === path) wait.end();
		const record = inlineInk.byPath.get(path), file = this.app.vault.getFileByPath(path);
		if (record && file && !acceptedFile.has(record)) acceptedFile.set(record, file);
		const id = notePageId.call(this, path), repaired = file && justRepaired.get(file);
		return repaired && (id === repaired.was || !this.app.metadataCache.getFileCache(file)) ? repaired.id : id;
	}

	function endCopyWaits(this: HandwritingPlugin, id: string): void {
		for (const wait of copyWaits.get(this) ?? []) if (wait.id === id) wait.end();
	}

	function recheckCollision(this: HandwritingPlugin, id: string): void {
		if (!this.ambiguousIds.has(id)) return;
		const carriers: string[] = [];
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (this.recentPageIdFor(f) === id) carriers.push(f.path);
		}
		if (carriers.length === 1) {
			this.ambiguousIds.delete(id);
			this.pageIds.claimOwnership(id, carriers[0]!);
			const wasLocked = inlineInk.isDuplicateLocked(carriers[0]!);
			inlineInk.clearDuplicateLock(carriers[0]!);
			if (wasLocked) slidesLockLifted(carriers[0]!);
			slidesNoteIdChanged(carriers[0]!);
			this.persistOwners();
		} else if (carriers.length === 0) {
			this.ambiguousIds.delete(id);
		}
	}

	function countLeftOn(plugin: HandwritingPlugin, id: string, filesMoved = false, slidesMoved = false): void {
		const carriers: string[] = [];
		for (const f of plugin.app.vault.getMarkdownFiles()) {
			if (plugin.recentPageIdFor(f) === id) carriers.push(f.path);
		}
		if (carriers.length === 1) {
			const only = carriers[0]!;
			plugin.pageIds.claimOwnership(id, only);
			plugin.ambiguousIds.delete(id);
			const wasLocked = inlineInk.isDuplicateLocked(only);
			inlineInk.clearDuplicateLock(only, filesMoved);
			if (wasLocked) slidesLockLifted(only);
			slidesNoteIdChanged(only, false, undefined, true, slidesMoved);
			if (plugin.pageIdWatchReady) plugin.persistOwners();
		} else if (carriers.length > 1 && plugin.pageIdWatchReady && plugin.pageIds.owner(id) === undefined) {
			plugin.ambiguousIds.set(id, carriers);
		}
	}

	function leaveOwnedIds(plugin: HandwritingPlugin, path: string, id: string): void {
		const left = plugin.pageIds.idsOf(path).filter((owned) => owned !== id && !plugin.ambiguousIds.has(owned));
		if (left.length === 0) return;
		const stay = left.filter((owned) => isBoardInkId(owned.toLowerCase()) || (pdfSide(owned, id) && !offPdfId(owned, id)) || plugin.findOtherCarrier(owned, path) !== null);
		if (stay.length > 0) {
			for (const owned of stay) plugin.pageIds.release(path, owned);
			plugin.persistOwners();
			for (const owned of stay) countLeftOn(plugin, owned);
		}
		const own = left.find((owned) => !stay.includes(owned));
		const moving = own !== undefined && !inlineInk.isDuplicateLocked(path) && plugin.pageIds.owner(id) === path;
		const tracked = partDoneFollows.get(plugin);
		const prior = tracked?.get(path);
		if (prior !== undefined && !(moving && prior.held === own && prior.id === id)) {
			tracked!.delete(path);
			keepFollowForLaunch(plugin, path, null);
		}
		if (moving) moveLeftIdFiles(plugin, path, own, id);
	}

	function moveLeftIdFiles(plugin: HandwritingPlugin, path: string, held: string, id: string): void {
		let partDone = partDoneFollows.get(plugin);
		if (!partDone) {
			partDone = new Map();
			partDoneFollows.set(plugin, partDone);
		}
		const tracked = partDone;
		const prior = tracked.get(path);
		const earlier = prior !== undefined && prior.held === held && prior.id === id ? prior : null;
		const state: MoveState = { wrote: earlier?.wrote, keptLive: earlier?.keptLive ?? false, keepHeld: true, done: 0, took: earlier?.took ?? false, tookSlides: earlier?.tookSlides ?? false, ...(earlier?.copied ? { copied: { ...earlier.copied } } : {}) };
		const interrupted = (): "moved-on" | "retry" | null => {
			const file = plugin.app.vault.getFileByPath(path);
			const record = inlineInk.pageIdOf(path);
			if (!file || plugin.recentPageIdFor(file) !== id || plugin.pageIds.owner(id) !== path || inlineInk.isDuplicateLocked(path) || (record !== null && record !== id)) {
				return "moved-on";
			}
			if (plugin.pageIds.owner(held) !== path || plugin.ambiguousIds.has(held) || plugin.findOtherCarrier(held, path) !== null) return "retry";
			return null;
		};
		const again = (): void => {
			const rounds = (earlier?.rounds ?? 0) + 1;
			const entry = { held, id, rounds, keptLive: state.keptLive, wrote: state.wrote, took: state.took, tookSlides: state.tookSlides, kind: "copy" as const, ...(state.copied ? { copied: state.copied } : {}) };
			tracked.set(path, entry);
			keepFollowForLaunch(plugin, path, entry);
			if (rounds <= PART_DONE_RETRIES) plugin.declaimLater(path);
		};
		const round = async (): Promise<"moved" | "retry" | "moved-on"> => {
			const other = await carrierOnDisk(plugin, held, path);
			const stopped = interrupted();
			if (stopped !== null) return stopped;
			if (other === null) return moveIdFiles(plugin.store, path, held, id, state, interrupted, undefined, offPdfId(held, id), true);
			plugin.pageIds.release(path, held);
			plugin.persistOwners();
			countLeftOn(plugin, held);
			if (plugin.pageIds.idsOf(path).some((owned) => owned !== id && !plugin.ambiguousIds.has(owned))) plugin.declaimLater(path);
			return "moved-on";
		};
		runDetached(
			round().then(
				(outcome) => {
					if (outcome === "retry") {
						again();
						return undefined;
					}
					tracked.delete(path);
					keepFollowForLaunch(plugin, path, null);
					if (outcome === "moved-on") return undefined;
					plugin.pageIds.release(path, held);
					plugin.persistOwners();
					countLeftOn(plugin, held, state.took, state.tookSlides);
					slidesNoteIdChanged(path, false, id, state.keepHeld);
					if (plugin.pageIds.idsOf(path).some((owned) => owned !== id && !plugin.ambiguousIds.has(owned))) plugin.declaimLater(path);
					if (inlineInk.pageIdOf(path) !== id) return undefined;
					if (state.kept) return undefined;
					if (state.joined) {
						inkExternallyReloaded(path);
						notifyInkChanged(path);
						return undefined;
					}
					inlineInk.handleDeclaimed(path);
					return inlineInk.ensureLoaded(path).then(() => {
						inkExternallyReloaded(path);
						notifyInkChanged(path);
					});
				},
				(err) => {
					console.error("[handwriting] could not move the old id's ink beside the new page; will try again", path, held, id, err);
					again();
				}
			),
			`set the ink ${path} left under its old page id beside its page`
		);
	}

	async function carrierOnDisk(plugin: HandwritingPlugin, id: string, exceptPath: string): Promise<string | null> {
		for (const f of plugin.app.vault.getMarkdownFiles()) {
			if (f.path === exceptPath || plugin.app.metadataCache.getFileCache(f) !== null) continue;
			const text = await plugin.app.vault.read(f).catch(() => null);
			if (text !== null && frontmatterIdOf(text) === id) return f.path;
		}
		return null;
	}

	function frontmatterIdOf(text: string): string | undefined {
		const lines = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r?\n/);
		if (lines[0]?.trimEnd() !== "---") return undefined;
		const close = lines.findIndex((line, i) => i > 0 && line.trimEnd() === "---");
		if (close < 0) return undefined;
		const found: string[] = [];
		if (!readsAsWritten(lines.slice(1, close))) return undefined;
		for (const line of lines.slice(1, close)) {
			if (!closesWhatItOpens(line)) return undefined;
			const m = /^handwriting-page-id:(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
			if (m) found.push((m[1] ?? "").replace(/[ \t]+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2"));
		}
		const only = found.length === 1 ? found[0] : undefined;
		return isSafePageId(only) ? only : undefined;
	}

	const YAML_ESCAPE = String.raw`\\(?:[0abtnvfre "/\\N_LP\t]|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})`;
	const DOUBLE_QUOTED = new RegExp(String.raw`^"(?:[^"\\]|${YAML_ESCAPE})*"$`);
	const ESCAPE_AT = new RegExp(YAML_ESCAPE, "y");

	function closesWhatItOpens(line: string, escapes = false): boolean {
		let depth = 0;
		let quote: string | null = null;
		for (let i = 0; i < line.length; i++) {
			const c = line[i]!;
			if (quote !== null) {
				if (c === "\\" && quote === '"') {
					if (escapes) {
						ESCAPE_AT.lastIndex = i;
						if (!ESCAPE_AT.test(line)) return false;
					}
					i++;
				}
				else if (c === quote && quote === "'" && line[i + 1] === "'") i++;
				else if (c === quote) quote = null;
				continue;
			}
			const before = i === 0 ? " " : line[i - 1]!;
			if (c === "#" && (before === " " || before === "\t")) break;
			if ((c === '"' || c === "'") && /[\s:[{,]/.test(before)) quote = c;
			else if (c === "[" || c === "{") depth++;
			else if ((c === "]" || c === "}") && --depth < 0) return false;
		}
		return quote === null && depth === 0;
	}

	function readsAsWritten(lines: string[]): boolean {
		const keys = new Set<string>();
		const childKeys = new Set<string>();
		let under: "value" | "open" | "list" | "map" | "text" = "value";
		let indent = 0;
		for (const line of lines) {
			if (/^[ ]*$/.test(line)) continue;
			const lead = /^[ ]*/.exec(line)![0].length;
			if (line[lead] === "\t") return false;
			if (under === "text") {
				if (lead > 0 && (indent === 0 || lead >= indent)) {
					if (indent === 0) indent = lead;
					continue;
				}
				if (lead > 0) return false;
				under = "value";
			}
			if (line[lead] === "#") continue;
			const body = line.slice(lead);
			const item = /^-(?:[ ]+(.*))?$/.exec(body);
			if (item) {
				if (under === "open") {
					under = "list";
					indent = lead;
				} else if (under !== "list" || lead !== indent) return false;
				if (!valueReads(item[1] ?? "")) return false;
				continue;
			}
			const key = /^([^\s\-?:,[\]{}#&*!|>'"%@`][^:#]*?|-[^\s:#][^:#]*?):(?:[ ]+(.*))?$/.exec(body);
			if (!key) return false;
			const name = key[1]!.trimEnd();
			const value = withoutComment(key[2] ?? "");
			if (lead === 0) {
				if (keys.has(name)) return false;
				keys.add(name);
				if (value === "") under = "open";
				else if (/^[|>](?:[1-9][+-]?|[+-][1-9]?)?$/.test(value)) {
					under = "text";
					indent = 0;
				} else if (valueReads(value)) under = "value";
				else return false;
				continue;
			}
			if (under === "open") {
				under = "map";
				indent = lead;
				childKeys.clear();
			} else if (under !== "map" || lead !== indent) return false;
			if (childKeys.has(name) || !valueReads(value)) return false;
			childKeys.add(name);
		}
		return true;
	}

	function valueReads(raw: string): boolean {
		const v = withoutComment(raw);
		if (v === "") return false;
		if (v[0] === '"') return DOUBLE_QUOTED.test(v);
		if (v[0] === "'") return /^'(?:[^']|'')*'$/.test(v);
		if (v[0] === "[") return v.endsWith("]") && closesWhatItOpens(v.slice(1, -1), true);
		if (v[0] === "{") return v.endsWith("}") && closesWhatItOpens(v.slice(1, -1), true);
		if (/^[?:-](?:[ ]|$)/.test(v) || /^[,\]}#&*!|>%@`]/.test(v)) return false;
		return !/:(?:[ \t]|$)/.test(v);
	}

	function withoutComment(raw: string): string {
		let quote: string | null = null;
		for (let i = 0; i < raw.length; i++) {
			const c = raw[i]!;
			if (quote !== null) {
				if (c === "\\" && quote === '"') i++;
				else if (c === quote && quote === "'" && raw[i + 1] === "'") i++;
				else if (c === quote) quote = null;
				continue;
			}
			if (c === "#" && (i === 0 || raw[i - 1] === " " || raw[i - 1] === "\t")) return raw.slice(0, i).trim();
			if ((c === '"' || c === "'") && (i === 0 || /[\s:[{,]/.test(raw[i - 1]!))) quote = c;
		}
		return raw.trim();
	}

	function findOtherCarrier(this: HandwritingPlugin, id: string, exceptPath: string): string | null {
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (f.path === exceptPath) continue;
			if (this.recentPageIdFor(f) === id) return f.path;
		}
		return null;
	}

	async function resolveDuplicate(this: HandwritingPlugin,
		copyPath: string,
		id: string,
		ownerPath: string,
		attempt?: {
			file: TFile;
			kind: "initial" | "verified" | "empty";
			fresh: boolean;
			newId: string;
			before?: string;
			valid: () => boolean;
			linked: () => boolean;
			used: () => boolean;
			result?: { changed: boolean; futureVersion?: number; actual?: string };
		}
	): Promise<void> {
		if (attempt) {
			const { file, kind, newId, before, valid } = attempt;
			let expected: string | undefined;
			let futureVersion: number | undefined;
			const result = await this.app.vault.process(file, data => {
				if (!valid()) return data;
				const current = parseMarkdownPage(data).pageId;
				if (current === newId && (attempt.used() || attempt.linked())) {
					expected = data;
					return data;
				}
				if (attempt.linked()) return data;
				if (kind === "empty" && (before !== data || !hasEmptyFrontmatterBlock(data))) return data;
				const shared = current === id || pageIdYamlReads(data) === id;
				if (!shared && (kind === "initial" || current || !hasEmptyFrontmatterBlock(data) ||
					this.recentPageIdFor(file) !== undefined)) return data;
				const change = shared ? reassignMarkdown(data, newId) : claimMarkdown(data, newId, false);
				futureVersion = change.futureVersion;
				if (change.changed) expected = change.content;
				return change.content;
			});
			if (!valid()) return;
			const saved = attempt.fresh ? await this.app.vault.read(file)
				: this.app.vault.cachedRead ? await this.app.vault.cachedRead(file) : result;
			if (!valid() || typeof saved !== "string") return;
			const actual = parseMarkdownPage(saved).pageId;
			if (expected !== undefined && (actual !== newId || (attempt.fresh && saved !== expected))) return;
			attempt.result = { changed: expected !== undefined, futureVersion, actual };
			return;
		}
		if (isBoardInkId(id.toLowerCase())) return;
		const file = this.app.vault.getFileByPath(copyPath);
		if (!file) return;
		if (this.resolvingDuplicates.has(file)) return;
		this.resolvingDuplicates.add(file);
		repairing.set(file, id);
		const decks = beginSlidesCopy(file, id);
		const presenting = () => decks.size > 0;
		const record = inlineInk.byPath.get(file.path);
		const history = record?.historyIdentity;
		const stable = this.app.vault.getFileByPath(file.path) === file;
		const currentCopy = () => {
			const current = this.app.vault.getFileByPath(file.path);
			if (!current || ((presenting() || stable) && (current !== file || (record && acceptedFile.has(record) && acceptedFile.get(record) !== file)))) return false;
			return !record || inlineInk.byPath.get(file.path)?.historyIdentity === history;
		};
		const repair: CopyRepair = { shared: id, owner: ownerPath, used: false };
		copyRepairs.set(file, repair);
		let ended: DuplicateRepairEnd = "threw";
		try {
			traceDuplicateRepairStart(file.path, this.app, inlineInk);
			const newId = newPageId();
			let cloned: "cloned" | "none" | "unreadable" | "exists";
			let slidesCloned = false;
			const copied: { blocks?: CopiedBlocks } = {};
			try {
				const ownerNow = this.pageIds.owner(id) ?? ownerPath;
				const ownerLive = ownerNow !== file.path && !!inlineInk.pageIdOf(ownerNow);
				if (!ownerLive && inlineInk.pageIdOf(file.path) !== id && this.store.hasQueuedWrite(id)) {
					if (!(await this.store.flushPage(id))) {
						inlineInk.markDuplicateLocked(file.path, ownerPath);
						ended = "locked: save not flushed";
						return;
					}
				}
				const work = copyWork(this, file, id, ownerNow, () => lockCopyApart(inlineInk, file.path, ownerPath));
				const ask = { id, owner: this.app.vault.getFileByPath(ownerNow), newId, file, work };
				const step = (page: PageData) => copyNoteBlocks(this, page, ask, (blocks) => { copied.blocks = blocks; });
				cloned = await work.run(this.store.clone(id, newId, Object.assign(step, { over: work.over })));
				if (copied.blocks) slidesCloned = copied.blocks.slides;
				else if (cloned === "cloned" || cloned === "none") {
					const slides = await this.store.clone(slidesSidecarId(id), slidesSidecarId(newId));
					if (slides === "exists" || slides === "unreadable") {
						inlineInk.markDuplicateLocked(file.path, ownerPath);
						ended = slides === "exists" ? "locked: slides clone exists" : "locked: slides clone unreadable";
						return;
					}
					slidesCloned = slides === "cloned";
				}
			} catch (err) {
				console.error("[handwriting] duplicate sidecar clone failed", err);
				if (err instanceof PageRefused && err.id === id) lockCopyApart(inlineInk, file.path, ownerPath);
				else inlineInk.markDuplicateLocked(file.path, ownerPath);
				ended = "locked: flush or clone threw";
				return;
			}
			if (cloned === "exists") {
				inlineInk.markDuplicateLocked(file.path, ownerPath);
				ended = "locked: clone exists";
				return;
			}
			const blocks = copied.blocks;
			let outcome: { changed: boolean; futureVersion?: number } = { changed: false };
			let linked = false;
			const takeBlocks = () => {
				if (!blocks) return;
				const rec = inlineInk.byPath.get(file.path);
				if (rec && (rec.basePage || rec.loadInFlight || rec.blockPlaces || rec.strokes.length > 0)) {
					rec.blockPlaces = blocks.list(editorText(this, file), rec.blockPlaces ?? rawBlockPlaces(rec.basePage));
				}
				showCopiedBlocks(this, file, blocks);
			};
			const finishRepair = () => {
				if (linked) return;
				linked = true;
				const current = this.pageIds.owner(id) ?? ownerPath;
				const owner = current === file.path ? "" : current;
				this.pageIds.register(file.path, newId);
				justRepaired.set(file, { was: id, id: newId });
				const pages = this.store;
				const original = owner ? this.app.vault.getFileByPath(owner) : null;
				const open = inlineInk.byPath.get(file.path) ?? record;
				if (open) repairedIds.set(open, newId);
				takeBlocks();
				const verdict = inlineInk.reassignPage(file.path, newId, owner, id, () => {
					if (!original || original === file || repair.used || isPdfInkId(id.toLowerCase())) return false;
					if (this.store !== pages || this.pageIds.owner(id) !== owner || this.pageIds.owner(newId) !== file.path ||
						this.app.vault.getFileByPath(owner) !== original || this.app.vault.getFileByPath(file.path) !== file ||
						this.recentPageIdFor(original) !== id || this.notePageId(owner) !== id ||
						this.recentPageIdFor(file) !== newId || this.ambiguousIds.has(id) || unreadableOwners.get(this)?.has(id) ||
						this.declaimTimers.has(owner) || this.declaimedPaths.has(owner) || this.resolvingDuplicates.has(original) ||
						this.findOtherCarrier(id, owner) !== null) return false;

					const queued = pages.hasQueuedWrite(id);
					const unlanded = pages.latestUnlanded(id);
					return !queued && unlanded === null && !pages.scheduled.has(id) && !pages.unreadable.has(id) &&
						!pages.heldForPen.has(id) && !pages.moving.has(id) && !pages.movingFolder;
				});
				slidesNoteIdChanged(file.path, false, newId, true, false, {
					decks, cloned: slidesCloned,
					valid: () => this.store === pages && this.app.vault.getFileByPath(file.path) === file &&
						this.pageIds.owner(newId) === file.path && this.pageIds.owner(id) === ownerPath,
				});
				if (verdict === "old-queue-orphaned" && !isPdfInkId(id.toLowerCase())) {
					this.store.discardPending(id);
				}
				const cam = this.settings.cameras[id];
				if (cam) this.settings.cameras[newId] = { ...cam };
				this.persistOwners();
				new Notice(
					tl("Handwriting: \"{basename}\" was a copy of another Handwriting note. It now has its own ink identity{value}", { basename: file.basename, value: cloned === "cloned" || slidesCloned
							? tl(" and an independent copy of the ink.")
							: cloned === "unreadable"
								? tl(". Its ink could not be copied because the source file is unreadable. The original was left untouched.")
								: "." })
				);
				ended = "repaired";
			};
			const rewrite = async (kind: "initial" | "verified" | "empty", before?: string) => {
				let rec = inlineInk.byPath.get(file.path);
				let identity = rec?.historyIdentity;
				let generation = rec?.mutationGeneration;
				const valid = () => {
					if (!presenting() && kind !== "verified") {
						const since = rec ? undefined : inlineInk.byPath.get(file.path);
						if (since?.pageId === id && (acceptedFile.get(since) ?? file) === file) {
							rec = since;
							identity = since.historyIdentity;
						}
						generation = rec?.mutationGeneration;
					}
					const other = copyRepairs.get(file);
					const holder = this.pageIds.owner(id);
					const destination = this.pageIds.owner(newId);
					return currentCopy() && (!other || other === repair) && (!presenting() || holder === ownerPath) &&
						inlineInk.byPath.get(file.path) === rec && rec?.historyIdentity === identity &&
						rec?.mutationGeneration === generation && (!destination || destination === file.path) &&
						(kind === "initial" ? holder !== file.path : holder === ownerPath && repair.clone === newId);
				};
				const request: NonNullable<Parameters<typeof resolveDuplicate>[3]> = {
					file, kind, newId, before, valid, get fresh() { return presenting(); }, linked: () => linked, used: () => repair.used,
				};
				await resolveDuplicate.call(this, file.path, id, ownerPath, request);
				return valid() ? request.result : undefined;
			};
			if (cloned === "cloned") {
				repair.clone = newId;
				let linking = false;
				repair.link = () => {
					const rec = inlineInk.byPath.get(file.path);
					if (linking || linked || !rec || !currentCopy() || this.pageIds.owner(id) !== ownerPath) return;
					linking = true;
					const link = async () => {
						const result = await rewrite("verified");
						if (!result?.changed || linked || !currentCopy() || inlineInk.byPath.get(file.path) !== rec ||
							this.pageIds.owner(id) !== ownerPath) return;
						if (presenting() || !rec.duplicateLocked) {
							finishRepair();
							return;
						}
						const owner = this.pageIds.owner(newId);
						if (owner && owner !== file.path) return;
						this.pageIds.register(file.path, newId);
						repairedIds.set(rec, newId);
						this.persistOwners();
						linked = true;
						confirmCopyLink(rec, newId);
						takeBlocks();
					};
					runDetached(link().finally(() => { linking = false; }), "confirmCopyLink");
				};
			}
			traceDuplicateRewrite();
			let actual: string | undefined;
			try {
				const result = await rewrite("initial");
				if (linked) return;
				if (presenting() && !result?.changed) {
					if (currentCopy()) inlineInk.markDuplicateLocked(file.path, ownerPath);
					return;
				}
				if (!result) {
					if (!currentCopy() || !record || inlineInk.byPath.get(file.path) === record ||
						this.recentPageIdFor(file) !== undefined) return;
					const saved = await this.app.vault.cachedRead(file);
					if (!currentCopy() || parseMarkdownPage(saved).pageId !== undefined) return;
				} else {
					outcome = result;
					actual = result.actual;
				}
			} catch (err) {
				if (linked) throw err;
				const present = this.app.vault.getFileByPath(file.path);
				if (currentCopy() && (present || inlineInk.pageIdOf(file.path) === id)) {
					inlineInk.markDuplicateLocked(file.path, ownerPath);
					if (repair.clone) await keepCopyClone(inlineInk, file.path, id, repair.clone, this.store, repair.link);
					if (present) this.pageIds.refreshHolders?.();
				}
				throw err;
			}
			if (!currentCopy()) return;
			if (!outcome.changed && outcome.futureVersion === undefined && repair.clone &&
				this.notePageId(file.path) === id && !this.recentPageIdFor(file) && record?.localStrokeIds.size) {
				const before = await this.app.vault.cachedRead(file);
				if (!currentCopy()) return;
				if (hasEmptyFrontmatterBlock(before)) {
					const result = await rewrite("empty", before);
					if (!result) return;
					outcome = result;
					actual = result.actual;
					if (!currentCopy()) return;
				}
			}
			tracePageIdWrite("reassign", outcome.changed);
			if (!outcome.changed) {
				const stillShared = outcome.futureVersion === undefined &&
					(actual === id || this.recentPageIdFor(file) === id);
				if (!currentCopy()) return;
				const gone = outcome.futureVersion === undefined && !stillShared;
				if (!gone) {
					inlineInk.markDuplicateLocked(file.path, ownerPath);
					if (repair.clone && await keepCopyClone(inlineInk, file.path, id, repair.clone, this.store, repair.link)) {
						ended = outcome.futureVersion !== undefined ? "locked: newer format" : DUPLICATE_ID_NOT_REWRITTEN;
						return;
					}
				}
				if (gone && this.notePageId(file.path) === id && this.recentPageIdFor(file) !== id) this.declaimLater(file.path);
				repair.clone = undefined;
				const waiting = await afterCopySave(inlineInk, gone ? file.path : null, id, async savedId => {
					if (savedId) {
						if (!await this.store.flushPage(savedId)) return;
						const live = await this.store.resolveFor(savedId);
						if (!live.found) return;
						const read = parsePage(await this.store.readText(live.path), savedId);
						if (read.damaged || read.recovered || read.futureVersion !== undefined || !currentCopy()) return;
						const fresh = inlineInk.byPath.get(file.path);
						if (!fresh || fresh.strokes.some(s => fresh.localStrokeIds.has(s.id) &&
							!read.data.strokes.some(stroke => stroke.id === s.id))) return;
					}
					if (cloned === "cloned" && !repair.used) for (const made of [newId, ...(blocks?.pages ?? [])]) await this.store.remove(made).catch(() => undefined);
					if (slidesCloned) await this.store.remove(slidesSidecarId(newId)).catch(() => undefined);
				});
				if (waiting) {
					this.declaimLater(file.path);
					if (gone && this.notePageId(file.path) === id && this.recentPageIdFor(file) !== id) {
						inlineInk.handleDeclaimed(file.path);
					}
				}
				ended = outcome.futureVersion !== undefined ? "locked: newer format" : stillShared ? DUPLICATE_ID_NOT_REWRITTEN : "id line gone";
				return;
			}
			finishRepair();
		} finally {
			endSlidesCopy(decks);
			const same = currentCopy();
			copyRepairs.delete(file);
			repairing.delete(file);
			this.resolvingDuplicates.delete(file);
			if (!same && record) {
				await preserveCopy(inlineInk, this.store, record, id);
			} else if (same && inlineInk.isDuplicateLocked(file.path)) {
				this.pageIds.refreshHolders?.();
				const locked = inlineInk.byPath.get(file.path);
				if (locked && !triedOnOpen.has(locked)) retryCopyWhenOpened(locked, () => {
					const owner = this.pageIds.owner(id);
					if (this.app.vault.getFileByPath(file.path) && currentCopy() && this.notePageId(file.path) === id &&
						owner && owner !== file.path && inlineInk.byPath.get(file.path) === locked) {
						triedOnOpen.add(locked);
						if (retryVerifiedCopy(locked)) return;
						runDetached(this.resolveDuplicate(file.path, id, owner), "retryCopyWhenOpened");
					}
				});
			}
			const waiting = same ? inlineInk.byPath.get(file.path) : undefined;
			if (waiting) await keepHeldInk(this.store, waiting, id);
			traceDuplicateRepairEnd(ended);
		}
	}

	function persistOwners(this: HandwritingPlugin): void {
		this.settings.pageOwners = this.pageIds.snapshot();
		for (const [id, path] of unreadableOwners.get(this) ?? []) {
			if (!this.pageIds.owner(id)) this.settings.pageOwners[id] = path;
		}
		if (this.settingsReadFailed) return;
		this.settingsDirty = true;
		if (this.settingsTimer !== null) window.clearTimeout(this.settingsTimer);
		this.settingsTimer = window.setTimeout(
			() => runDetached(this.flushSettings(), "flush ownership settings"),
			2000
		);
	}

	function recentPageIdFor(this: HandwritingPlugin, file: TFile): string | undefined {
		const cache = this.app.metadataCache.getCache(file.path);
		const fm = cache?.frontmatter;
		const id: unknown = fm?.["handwriting-page-id"];
		return isSafePageId(id) && !isBoardInkId(id.toLowerCase()) ? id : undefined;
	}

	async function reportSplitInk(this: HandwritingPlugin): Promise<void> {
		const adapter = this.app.vault.adapter;
		let report: SplitInkReport;
		try {
			report = await findSplitInk(
				{
					exists: (p) => adapter.exists(p),
					list:
						typeof adapter.list === "function" ? (p) => adapter.list(p) : undefined,
					read: (p) => adapter.read(p),
				},
				this.settings.inkFolder
			);
		} catch (err) {
			console.error("[handwriting] split-ink check failed", err);
			report = {
				folders: [],
				scanned: 0,
				split: [],
				identicalOnly: 0,
				unreadable: [],
				enumerable: false,
			};
		}
		const names = this.noteNamesForPages(report.split.map((p) => p.pageId));
		new DiagnosticTextModal(
			this.app,
			tl("Ink split across folders"),
			splitInkReportText(report, names)
		).open();
		new Notice(
			!report.enumerable
				? tl("Handwriting: could not list this vault, so nothing was checked")
				: report.split.length === 0
					? tl("Handwriting: no ink is split across folders")
					: tl("Handwriting: ink is split across folders - nothing was changed")
		);
	}

	function noteNamesForPages(this: HandwritingPlugin, pageIds: string[]): Map<string, string> {
		const out = new Map<string, string>();
		const wanted = new Set(pageIds);
		if (wanted.size === 0) return out;
		for (const file of this.app.vault.getMarkdownFiles()) {
			const id = this.recentPageIdFor(file);
			if (id !== undefined && wanted.has(id) && !out.has(id)) out.set(id, file.path);
		}
		return out;
	}

	function warnUnusablePageId(this: HandwritingPlugin, path: string): void {
		if (this.badPageIds.has(path)) return;
		this.badPageIds.add(path);
		new Notice(
			tl("Handwriting: the handwriting-page-id in {path} is not a usable id, so this note counts as having no ink yet. Drawing on it will assign a new one.", { path })
		);
	}

	function installId(this: HandwritingPlugin): string {
		const key = "handwriting-install-id";
		const known = this.app.loadLocalStorage(key) as unknown;
		if (typeof known === "string" && known.length > 0) return known;
		const id = newPageId();
		this.app.saveLocalStorage(key, id);
		return id;
	}

	function notePageId(this: HandwritingPlugin, path: string): string | null {
		const file = this.app.vault.getFileByPath(path);
		if (!file) return null;
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const id = fm?.["handwriting-page-id"] as unknown;
		if (typeof id === "string" && id.length > 0 && (!isSafePageId(id) || isBoardInkId(id.toLowerCase()))) {
			this.warnUnusablePageId(path);
			return null;
		}
		return isSafePageId(id) ? id : null;
	}

	function readableInlineId(plugin: HandwritingPlugin, file: TFile, path: string, record: NoteRecord | undefined, text: string): string | null {
		if (!record || record.pageId || record.basePage || !record.localStrokeIds.size || record.duplicateLocked ||
			record.legacyLocked || record.damagedLocked || record.futureLocked || !plugin.pageIdWatchReady ||
			inlineInk.byPath.get(path) !== record || file.path !== path || file.extension !== "md" ||
			plugin.app.vault.getFileByPath(path) !== file || plugin.app.vault.getAbstractFileByPath(path) !== file ||
			plugin.resolvingDuplicates.has(file) || plugin.declaimTimers.has(path) || plugin.declaimedPaths.has(path)) return null;
		const id = frontmatterIdOf(text);
		if (!id || plugin.recentPageIdFor(file) !== id || isBoardInkId(id.toLowerCase()) || isPdfInkId(id.toLowerCase())) return null;
		const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
		const end = lines.indexOf("---", 1);
		if (lines[0] !== "---" || end < 2 || !/^[A-Za-z0-9_-]+$/.test(id) || !/[a-z]/i.test(id) ||
			/^(?:true|false|yes|no|on|off|null|y|n|[-+]?\d[\d_]*e[-+]?\d+|0[xob][a-f0-9_]+)$/i.test(id)) return null;
		const fields = lines.slice(1, end).filter(line => line.trim() !== "");
		if (fields.filter(line => line === FM_PAGE_ID + ": " + id).length !== 1 ||
			fields.some(line => line !== FM_PAGE_ID + ": " + id && line !== "handwriting-version: 1")) return null;
		const owner = plugin.pageIds.owner(id), remembered = plugin.settings.pageOwners[id];
		if ((owner && owner !== path) || (remembered && remembered !== path) ||
			unreadableOwners.get(plugin)?.has(id) || plugin.ambiguousIds.has(id) ||
			plugin.findOtherCarrier(id, path) !== null) return null;
		return id;
	}

	const TYPED_SAVE_MS = 1000;
	const DISK_BUSY_MS = 90_000;
	function typedOverEmpty(plugin: HandwritingPlugin, file: TFile): TextFileView | undefined {
		if (file.stat?.size !== 0) return undefined;
		const views = plugin.app.workspace.getLeavesOfType("markdown").map((leaf) => leaf.view as TextFileView & { dirty?: boolean; saving?: boolean })
			.filter((view) => view.file === file && view.getViewData() !== "");
		return views.find((view) => view.dirty || view.saving) ?? views[0];
	}

	async function claimNotePageId(this: HandwritingPlugin,
		path: string,
		proposedId: string,
		guard?: { file: TFile; markdown: string; current: () => boolean },
		paste?: ReplacementPaste
	): Promise<{ pageId: string; futureVersion?: number; content?: string }> {
		const file = this.app.vault.getFileByPath(path);
		if (!file) throw new Error(`Handwriting: no file at ${path}`);
		let out: { pageId: string; futureVersion?: number; content?: string; written?: boolean } = { pageId: proposedId };
		let claimChanged = false;
		let ran = false;
		const proof = !guard && paste?.take(path);
		const claimant = proof ? inlineInk.byPath.get(path) : undefined;
		let adopted = false;
		let ownHeader = false;
		const typed = typedOverEmpty(this, file), after = (ms: number) => new Promise<void>((done) => { timerHost().setTimeout(done, ms); });
		if (typed) await Promise.race([typed.save().catch(() => undefined), this.app.vault.adapter.stat(path).catch(() => undefined).then(() => after(TYPED_SAVE_MS)),
			after(DISK_BUSY_MS).then(() => { throw new Error("page-id-write-not-run"); })]);
		for (let at = 0; typed && at < TYPED_SAVE_MS && hasFrontmatterBlock(typed.getViewData()) && !this.app.metadataCache.getFileCache(file)?.frontmatter; at += 50) await after(50);
		await this.app.vault.process(file, (data) => {
			ran = true;
			if (guard && (file !== guard.file || !guard.current() || data !== guard.markdown))
				throw new Error("This canvas changed before its page identity could be saved.");
			const entry = this.app.metadataCache.getFileCache(file);
			const replacement = proof && !entry;
			const header = replacement ? data.replace(/^\uFEFF/, "") : data;
			if (entry?.frontmatter === undefined &&
				(hasFrontmatterBlock(data) || (replacement && /^---[ \t]*(?:\r?\n|$)/.test(header))) &&
				!hasEmptyFrontmatterBlock(header)) {
				const wrote = guard ? undefined : ownHeaders.get(file);
				if (wrote && headerOf(data) === wrote.header) {
					ownHeader = true;
					out = { pageId: wrote.id, content: data, written: false };
					return data;
				}
				const id = replacement && proof.file === file && proof.current() && readableInlineId(this, file, path, claimant, data);
				if (!id || id === proof.former) throw new UnreadableFrontmatterError();
				adopted = true;
				out = { pageId: id, content: data, written: false };
				return data;
			}
			const fm: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter;
			const r = claimMarkdown(data, proposedId, typeof fm === "object" && fm !== null && Object.hasOwn(fm, FM_PAGE_ID));
			claimChanged = r.changed;
			const left = r.changed ? headerOf(r.content) : null;
			if (left !== null) ownHeaders.set(file, { id: r.pageId, header: left });
			out = { pageId: r.pageId, futureVersion: r.futureVersion, content: r.content, written: r.changed };
			return r.content;
		});
		if (adopted && (!proof || !proof.current() || readableInlineId(this, file, path, claimant, out.content!) !== out.pageId)) throw new UnreadableFrontmatterError();
		if (ownHeader && !this.pageIds.mintedBy(out.pageId, file.path ?? path)) throw new UnreadableFrontmatterError();
		if (!ran) throw new Error("page-id-write-not-run");
		tracePageIdWrite("claim", claimChanged);
		path = file.path ?? path;
		if (claimChanged) this.checkOwnClaimLater?.(path);
		if (out.futureVersion === undefined) {
			const unresolved = unreadableOwners.get(this);
			const remembered = unresolved?.get(out.pageId);
			if (remembered && remembered !== path) {
				const current = this.notePageId(remembered);
				if (!current || current === out.pageId) return out;
			}
			unresolved?.delete(out.pageId);
			const verdict = this.pageIds.register(path, out.pageId, claimChanged && out.pageId === proposedId);
			const record = inlineInk.byPath.get(path);
			if (record && !claimChanged && out.content && frontmatterIdOf(out.content) === out.pageId &&
				verdict.kind !== "duplicate" && this.recentPageIdFor(file) === out.pageId) {
				checkedClaims.set(record, { file, id: out.pageId });
			}
			if (verdict.kind === "duplicate") holdCopyClaim(inlineInk, path, out.pageId);
			if (verdict.kind === "registered" && this.pageIdWatchReady) {
				this.persistOwners();
			}
		}
		return out;
	}

export function installPageIdentity(proto: HandwritingPlugin): void {
	installMethods(proto, {
		buildPageIdIndex,
		checkPageIdentity,
		declaimLater,
		checkOwnClaimLater,
		followEditedId,
		declaimNow,
		resolveIdentityCollision,
		recheckCollision,
		findOtherCarrier,
		resolveDuplicate,
		endCopyWaits,
		persistOwners,
		recentPageIdFor,
		reportSplitInk,
		noteNamesForPages,
		warnUnusablePageId,
		installId,
		notePageId: pageIdInUse,
		claimNotePageId,
	});
}
