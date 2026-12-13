/**
 * Page identity and ownership: the startup census of page ids, edit and removal tracking, the duplicate-id resolution, the
 * persisted owner memory, the recent-id lookup, the split-ink report and the note page-id claim. The methods are methods of
 * HandwritingPlugin, installed on its prototype when main.ts loads (installPageIdentity at its bottom). Bodies moved
 * unchanged from the class. This file imports only types from main.
 */
import { Notice, TFile } from "obsidian";
import { SLIDES_SIDECAR_SUFFIX, slidesSidecarId } from "../slides/SlidesInkSurface";
import { slidesLockLifted, slidesNoteIdChanged } from "../slides/SlidesPersistence";
import { inkExternallyReloaded, inlineInk } from "../inline/InkOverlay";
import type { NoteRecord } from "../inline/InlineInkStore";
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
import { FM_PAGE_ID } from "../model/MarkdownPage";
import { RegisterVerdict } from "../model/PageIdIndex";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { runDetached } from "../util/Detached";
import { timerHost } from "../util/RuntimeScheduler";
import { findSplitInk, type SplitInkReport, splitInkReportText } from "./SplitInk";
import { installMethods } from "../inline/InstallMethods";
import type { HandwritingPlugin } from "../main";
import { contentStamp, type PageStore } from "./PageStore";
import type { KeptAside } from "./PageStoreSchedule";
import { ownWriteStampOf } from "./PageStoreWrite";
import type { PartDoneFollow } from "../settings/SettingsModel";
import { tl } from "../i18n/tl";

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
		persistOwners(): void;
		recentPageIdFor(file: TFile): string | undefined;
		reportSplitInk(): Promise<void>;
		noteNamesForPages(pageIds: string[]): Map<string, string>;
		warnUnusablePageId(path: string): void;
		installId(): string;
		notePageId(path: string): string | null;
		claimNotePageId(path: string, proposedId: string, guard?: { file: TFile; markdown: string; current: () => boolean }): Promise<{ pageId: string; futureVersion?: number; content?: string; written?: boolean }>;
	}
}

/**
 * How long a note's page id may be unreadable before we believe it is gone.
 *
 * Long enough to cover a frontmatter block being edited - Obsidian re-parses
 * on every keystroke and an unfinished property reports no frontmatter at all
 * - and short enough that a genuine removal frees the id while the user is
 * still doing whatever prompted it.
 *
 * Longer than Obsidian's own save-and-index delay: the editor saves on a 2 s
 * debounce and indexes a moment later, so a fix typed just after the block
 * went invalid is only readable ~2.35 s on. A 2 s grace declaimed first and
 * dropped the note's ink. A real removal waits 3 s longer, which
 * costs nothing.
 */
const DECLAIM_GRACE_MS = 5_000;

	// ---- duplicate page ids (v0.13.6) ---------------------------------------

	/**
	 * Startup census from the fully-resolved metadata cache. Unique ids
	 * register their owner. Collisions resolve against the persisted owner
	 * memory when it names one of the carriers (the copy was made while the
	 * app was closed); with no memory there is NO safe way to pick an
	 * original, so every carrier fails closed with a notice instead of
	 * either note or sidecar being rewritten on a guess.
	 */
	function buildPageIdIndex(this: HandwritingPlugin): void {
		const entries: { path: string; id: string }[] = [];
		for (const f of this.app.vault.getMarkdownFiles()) {
			const id = this.recentPageIdFor(f);
			if (id) entries.push({ path: f.path, id });
		}
		const { collisions } = this.pageIds.rebuild(entries);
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

	/**
	 * A PDF's ink id is never a note's own, whatever a note's id line names (a
	 * copied property, a template, a hand edit): the rule RecycleOnDelete keeps
	 * for a delete. No note's id move takes the PDF's file from under such an
	 * id, or sets a note's file under or beside one. Asked case-blind, because
	 * an id line can name the PDF's id in capitals, and a disk that does not
	 * tell case apart finds the PDF's file by that name.
	 *
	 * A PDF never has a Slides file, so the file under a PDF id's Slides name
	 * is a note's own deck page. Off a PDF's id (offPdfId) that file moves with
	 * the note, alone (idMovePairs); onto one nothing of the note's moves.
	 */
	function pdfSide(from: string, to: string): boolean {
		return isPdfInkId(from.toLowerCase()) || isPdfInkId(to.toLowerCase());
	}

	/** Off a PDF's id only: the old id a PDF's, the new id not (pdfSide's case-blind rule, one side each). */
	function offPdfId(held: string, id: string): boolean {
		return isPdfInkId(held.toLowerCase()) && !isPdfInkId(id.toLowerCase());
	}

	/**
	 * The files one id move takes, in order: the note's inline file, then its Slides file. Off a PDF's id the Slides
	 * file alone: the inline file under that id is the PDF's, and stays.
	 */
	function idMovePairs(held: string, id: string, slidesOnly: boolean): (readonly [string, string])[] {
		const slides = [slidesSidecarId(held), slidesSidecarId(id)] as const;
		return slidesOnly ? [slides] : [[held, id] as const, slides];
	}

	/**
	 * The two ids the settings keep a part-done move under (keepFollowForLaunch). Off a PDF's id, the two Slides ids,
	 * never the PDF's id: an older build reads any two ids there as a whole move with no PDF test, and would take the
	 * PDF's file at its launch; it finds no note for a Slides id and drops the entry, touching no file.
	 */
	function keptIds(held: string, id: string): [string, string] {
		return offPdfId(held, id) ? [slidesSidecarId(held), slidesSidecarId(id)] : [held, id];
	}

	/**
	 * The move a kept entry names (resumeFollowsAtLaunch): this build's own pair of Slides ids off a PDF's id, and an
	 * older build's raw pair off one, each finished as the Slides move alone; any other pair as it is.
	 */
	function keptMove(held: string, id: string): { held: string; id: string; slidesOnly: boolean } {
		const base = (kept: string): string | null => (kept.endsWith(SLIDES_SIDECAR_SUFFIX) ? kept.slice(0, -SLIDES_SIDECAR_SUFFIX.length) : null);
		const fromSlides = base(held);
		const toSlides = base(id);
		if (fromSlides !== null && toSlides !== null && offPdfId(fromSlides, toSlides)) return { held: fromSlides, id: toSlides, slidesOnly: true };
		return { held, id, slidesOnly: offPdfId(held, id) };
	}

	/**
	 * A page id move the app quit in the middle of (kept in the settings by
	 * followEditedId) is finished here, at the census, before anything else
	 * asks for the note's ink by its new id: the late ink and the deck are
	 * otherwise left under the old id where nothing reads them.
	 *
	 * The note is the one that carries the new id now. With no such note, the
	 * old id another note's, either id ambiguous, the new id a PDF's, or the
	 * note locked, the entry is dropped and no file is touched. Otherwise the
	 * moves run as the timer rounds run them (moveIdFiles): off a PDF's id the
	 * Slides move alone (idMovePairs). Done, the note's ink is read again if it is
	 * already loaded, and an open deck is pointed at the new file, as follow()
	 * does. A move that throws sets what is left beside the new page as a listed
	 * copy (keepAsideUnder with no stamp); if that throws too, or the move asks
	 * to try again, the entry waits for the next launch.
	 *
	 * Off a PDF's id an entry names the two Slides ids (keptIds); one an older
	 * build kept names the raw pair. Both are read as the Slides move (keptMove),
	 * and a raw pair is kept from here on under the Slides ids.
	 * An entry with kind "move" finishes as a move; any other finishes as a copy.
	 */
	function resumeFollowsAtLaunch(plugin: HandwritingPlugin): void {
		// Settings not read through settingsFrom may lack the key: nothing kept.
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
			// The old files a round before the quit copied: their stamps only, so a changed one cannot name its gained strokes.
			const copied = entry.copied !== undefined ? Object.fromEntries(Object.entries(entry.copied).map(([from, stamp]) => [from, { stamp }])) : undefined;
			const state: MoveState = { wrote: entry.wrote, keptLive: entry.keptLive, keepHeld: true, done: 0, took: false, tookSlides: false, ...(copied ? { copied } : {}) };
			// A note names the old id again (its id set back, or a copy that carries it): its saves are its own, not late ones.
			const named = (): boolean => plugin.pageIds.owner(held) !== undefined || plugin.ambiguousIds.has(held);
			// An entry an earlier build kept as "move" finishes as a move; any other, one with no kind too, as a copy.
			const copy = entry.kind !== "move";
			const finish = (): Promise<void> =>
				moveIdFiles(plugin.store, path, held, id, state, interrupted, named, slidesOnly, copy).then(
					(outcome) => {
						if (outcome === "retry") return undefined;
						forget();
						if (outcome !== "moved") return undefined;
						// A record that kept its page at the copy is not read again.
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
								// A file held by a save under its old id waits for the next launch, as the normal road's retry does.
								if (kept.kind === "held") return;
								// A copy entry's file set beside the new id's live file: the notice names it, as the launch's copy does.
								if (copy && kept.kind === "moved" && kept.stamp === undefined && kept.to !== (await plugin.store.resolvePath(to))) plugin.store.onConflict?.(to, kept.to);
							}
						} catch (again) {
							console.error("[handwriting] could not set the old id's ink beside the new page; will try again at the next launch", path, held, id, again);
							return;
						}
						forget();
					}
				);
			// A copy first looks for an unindexed note carrying the old id on disk; one found drops the entry.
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

	/** A note's cached frontmatter changed: keep the ownership ledger true. */
	function checkPageIdentity(this: HandwritingPlugin, path: string): void {
		const file = this.app.vault.getFileByPath(path);
		if (!file) return;
		// Obsidian can read the frontmatter again, or the block is gone: a
		// claim refused on it goes ahead now and the strokes held since save.
		// A "yaml" first section with no frontmatter is a block Obsidian cannot
		// parse or an empty one: a refused claim goes ahead only on an empty one.
		const cache = this.app.metadataCache.getCache(path);
		if (cache) {
			const fm: unknown = cache.frontmatter;
			const noFrontmatter = fm === undefined && cache.sections?.[0]?.type === "yaml";
			inlineInk.retryRefusedClaim(path, () => this.app.vault.cachedRead(file), typeof fm === "object" && fm !== null && Object.hasOwn(fm, FM_PAGE_ID), noFrontmatter);
		}
		const id = this.recentPageIdFor(file);
		if (!id) {
			// NOT immediately. See declaimLater: an id that has merely gone
			// unreadable for a keystroke must not take the note's ink off
			// the screen.
			this.declaimLater(path);
			return;
		}
		// It is back, or it never went: cancel anything waiting to declaim.
		const pending = this.declaimTimers.get(path);
		if (pending !== undefined) {
			window.clearTimeout(pending);
			this.declaimTimers.delete(path);
		}
		// The note now carries another id than its record: the copy of an
		// ambiguous duplicate was fixed by editing its id value (the original's
		// lock lifts below), or the other device gave the note its own id. The
		// record still names the old one. Follow the new value once the edit
		// has settled, the same grace a deleted line gets: each half-typed id
		// is a value.
		const held = inlineInk.pageIdOf(path);
		if (held !== null && held !== id) {
			this.declaimLater(path);
		} else if (this.pageIds.idsOf(path).some((owned) => owned !== id)) {
			// The note's record is not on another id (its ink not loaded, or
			// already under this one), yet the note still owns an id it no
			// longer carries: the same grace, then it lets that id go and the
			// notes left on it are counted (followEditedId).
			this.declaimLater(path);
		}
		// It came back after the grace ran out: frontmatter that stayed
		// unparseable longer than Obsidian's save-and-index delay. The record
		// was dropped, so read the sidecar again and repaint, rather than
		// leaving the note blank until it is reopened.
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
		// The note now carries a different id than an ambiguous one it shared:
		// the copy was fixed by editing its value. Re-check that collision, or
		// the original stays read-only all session.
		for (const [aid, paths] of [...this.ambiguousIds]) {
			if (aid !== id && paths.includes(path)) this.recheckCollision(aid);
		}
		const v = this.pageIds.register(path, id);
		if (v.kind === "registered") {
			this.persistOwners();
			return;
		}
		if (v.kind === "same") return;
		this.resolveIdentityCollision(path, id, v);
	}

	/**
	 * Give up a note's identity, but only once it stays given up.
	 *
	 * `handwriting-page-id` lives in YAML frontmatter, and Obsidian re-parses
	 * that on every keystroke. Adding a property, or fixing a typo, makes the
	 * block momentarily invalid - and an unparseable block reports NO
	 * frontmatter, which is indistinguishable here from "the id line was
	 * deleted". Acting on it dropped the session record, so the note's ink
	 * vanished mid-edit and did not come back until it was reopened.
	 *
	 * A real declaim is not urgent: nothing is lost by confirming it a moment
	 * later, and the confirmation is just asking again.
	 *
	 * The same timer settles a duplicate-locked copy's edited id value.
	 */
	function declaimLater(this: HandwritingPlugin, path: string): void {
		if (this.declaimTimers.has(path)) return;
		this.declaimTimers.set(
			path,
			window.setTimeout(() => {
				this.declaimTimers.delete(path);
				const file = this.app.vault.getFileByPath(path);
				if (!file) return;
				const id = this.recentPageIdFor(file);
				if (id) this.followEditedId(path, id); // it came back, or was edited
				else if (!keepOwnClaim(this, path)) this.declaimNow(path);
			}, DECLAIM_GRACE_MS)
		);
	}

	/** A note with no id line that holds ink under an id this session wrote into it keeps the ink and gets the id written back; not when another note carries that id. */
	function keepOwnClaim(plugin: HandwritingPlugin, path: string): boolean {
		const id = inlineInk.heldOwnClaim(path);
		if (id === null || plugin.findOtherCarrier(id, path) !== null) return false;
		inlineInk.rewriteOwnClaim(path, () => plugin.checkOwnClaimLater(path));
		return true;
	}

	/** Looks at the note again a grace after a page id write that changed it, or a write-back that left the id out; never gives the note up. */
	function checkOwnClaimLater(this: HandwritingPlugin, path: string): void {
		timerHost().setTimeout(() => {
			if (this.unloaded || inlineInk.heldOwnClaim(path) === null) return;
			const file = this.app.vault.getFileByPath(path);
			const shown: unknown = file ? this.app.metadataCache.getFileCache(file)?.frontmatter?.["handwriting-page-id"] : undefined;
			if (!isSafePageId(shown)) keepOwnClaim(this, path);
		}, DECLAIM_GRACE_MS);
	}

	/**
	 * A follow left part done, per plugin and note: the move it retries, how
	 * many timer rounds it has had, whether an earlier round already made the
	 * old Slides file the new id's live file, the stamp of the bytes an
	 * earlier round made the new id's live inline file, whether an earlier
	 * round took the old id's inline file away, and whether an earlier round
	 * took the old id's Slides file away. Dropped once the move is done or the
	 * note moved on. The launch's copy (keepFollowForLaunch) leaves `took` and
	 * `tookSlides` out: the launch counts no notes left on the old id.
	 * `kind`: "copy" for every follow; "move" only in an entry an earlier build kept.
	 */
	const partDoneFollows = new WeakMap<HandwritingPlugin, Map<string, { held: string; id: string; rounds: number; keptLive: boolean; wrote?: string; took?: boolean; tookSlides?: boolean; kind: "move" | "copy"; copied?: Record<string, CopiedPair> }>>();
	/** Timer retries of a part-done move; after them it waits for the next identity check (a text edit) or the next launch. */
	const PART_DONE_RETRIES = 3;

	/**
	 * The settings copy of a part-done move, for the next launch (resumeFollowsAtLaunch); null removes it. Rides
	 * persistOwners' write. Off a PDF's id it names the two Slides ids (keptIds).
	 */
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

	/**
	 * What one move carries across its steps: the stamp of what it last made the
	 * new id's live inline file, whether the old Slides file became the new
	 * id's live file (in this round or an earlier one), whether the deck's
	 * strokes are then the new id's own, how many of the two files it has
	 * moved so far, whether it took the old id's inline file away from its
	 * place, and whether it took the old id's Slides file away from its place
	 * (each in this round or an earlier one).
	 * `joined`: a copy put the old page's strokes into the note open under the new id.
	 * `kept`: the note open under the new id keeps the page it loaded, and the old page went beside it.
	 */
	type MoveState = { wrote?: string; keptLive: boolean; keepHeld: boolean; done: number; took: boolean; tookSlides: boolean; joined?: boolean; kept?: boolean; copied?: Record<string, CopiedPair> };

	/** An old file a round of a copy copied: its text's stamp then, its stroke ids (this session only), and whether its strokes went into the new id's page. */
	type CopiedPair = { stamp: string; strokes?: string[]; live?: boolean };

	/** What a later round of the copy knows of the old file it copied now. */
	function copiedPair(text: string, from: string, live: boolean): CopiedPair {
		return { stamp: contentStamp(text), strokes: parsePage(text, from).data.strokes.map((s) => s.id), live };
	}

	/**
	 * Both moves of a page id change, in order: the note's inline file, then
	 * its Slides file, each made the new id's live file or set beside it
	 * (PageStore.keepAsideUnder). `interrupted` is asked after each file: the
	 * note moved on, or the old id is no longer only this note's. Used by the
	 * timer rounds (followEditedId) and by the launch (resumeFollowsAtLaunch).
	 * `named` (the launch only): the store remembers each move, and follows a
	 * save that lands under the old id later only while this says no note
	 * names that id. `slidesOnly` (off a PDF's id): the Slides move alone, and
	 * only its old id is asked about; the PDF's own saves under its id are the
	 * PDF's, not late ones of the note's.
	 * `copy`: each old file is copied and stays under its name.
	 */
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
		// The saves asked for under each old id so far. One asked for during the moves and already written lands a
		// new old-id file that nothing names, and leaves no queued write behind to say so.
		const asked = pairs.map(([from]) => store.scheduled.get(from) ?? 0);
		for (const [from, to] of pairs) {
			const since = copy ? state.copied?.[from] : undefined;
			// A pair an earlier round of this copy copied, its old file as it was then: done, with nothing added or written.
			const old = since !== undefined ? await store.readOldPage(from) : undefined;
			const kept: KeptAside | { kind: "done" } =
				old !== undefined && old.kind !== "read"
					? old
					: old !== undefined && contentStamp(old.text) === since!.stamp
						? { kind: "done" }
						: copy && from === held && inlineInk.pageIdOf(path) === to
							? await addToOpenPage(store, path, from, to, state, named, since)
							: await store.keepAsideUnder(from, to, from === held ? state.wrote : undefined, named, copy);
			// The launch's copy set beside the new id's live file: the notice names it.
			if (copy && named !== undefined && kept.kind === "moved" && kept.stamp === undefined && kept.to !== (await store.resolvePath(to))) store.onConflict?.(to, kept.to);
			if (from === held && kept.kind === "moved") {
				state.wrote = kept.stamp;
				// Made the new id's live file or set beside it: moved, no file is left under the old id; copied, it stays.
				if (!copy) state.took = true;
			}
			if (copy && kept.kind === "moved" && kept.copied !== undefined) (state.copied ??= {})[from] = copiedPair(kept.copied, from, kept.stamp !== undefined || kept.joined === true);
			// The same for the Slides file, made live or set beside, set before the round can stop on a queued save.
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
			// A stroke drawn while the file moved is queued under the old
			// id; the retry a grace later moves what it writes.
			if (kept.kind === "held" || store.hasQueuedWrite(from)) {
				console.error("[handwriting] could not move the old id's ink beside the new page; will try again", path, from, to);
				return "retry";
			}
		}
		// A note stroke lifted while the Slides file moved is saved under the old inline id, which the Slides step's
		// check does not ask about: ask about every step's old id once more before the follow, whether its save is
		// still queued or has already landed. The retry sets the new old-id file beside the new page.
		for (const [i, [from]] of pairs.entries()) {
			if (store.hasQueuedWrite(from) || (store.scheduled.get(from) ?? 0) !== asked[i]) {
				console.error("[handwriting] could not move the old id's ink beside the new page; will try again", path, from);
				return "retry";
			}
		}
		return "moved";
	}

	/** Does the open page hold an object the old page lacks: a stroke not copied by an earlier round, a text box, a picture or an attach record? */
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

	/** The old page is in another frame than the open page: another surface or coordinate space, or a font or column size both hold and differ in. */
	function frameDiffers(path: string, rec: NoteRecord, page: PageData): boolean {
		if (page.surface !== "inline" || page.coordSpace !== rec.basePage?.coordSpace) return true;
		const differ = (mine: number | undefined, theirs: number | undefined): boolean => mine !== undefined && theirs !== undefined && mine !== theirs;
		return differ(inlineInk.fontRefPx(path) ?? undefined, page.fontRefPx) || differ(rec.basePage?.columnRefPx ?? rec.columnRefPx, page.columnRefPx);
	}

	/** A canvas or paper choice the open page has not made comes from the old page; true when one came. */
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

	/** A canvas or paper choice the note made this session stays over the page it read again, and is saved. */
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

	/** The copy is the new id's live file: an unedited note reads it again now, keeping a choice it made; an edited one keeps its page, and its save sets the copy beside. */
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

	/** The old page reaches the note open under `to`: copied whole and read again when the note holds nothing of its own (a later round: when it is as that round left it), joined (a later round: what it gained since) when its frame agrees, else beside; a page with more than strokes also goes beside after a join. */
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
		// At the launch, a page copied before the quit replaces the new id's file only while that file is the round's and the note is unedited; else it goes beside.
		if (was === null && named !== undefined) {
			const edits = rec.mutationGeneration;
			const kept = await store.keepAsideUnder(from, to, store.hasQueuedWrite(to) ? undefined : state.wrote, named, true);
			if (kept.kind === "moved" && kept.stamp === undefined) state.kept = true;
			else if (kept.kind === "moved" && (inlineInk.record(path) !== rec || rec.mutationGeneration !== edits)) {
				// Edited during the copy: the note keeps its page and saves it over the old one, which that save sets beside.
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
			// A queued save of the note lands first; the new id's file, if any, is then the note's own save, and the copy takes its place.
			if (!(await store.flushPage(to))) return { kind: "held" };
			return readCopyAgain(path, rec, edits, await store.keepAsideUnder(from, to, ownWriteStampOf(store, to), named, true), state);
		}
		// A later round copies whole only while the note is as that round's read left it: its file still that round's copy.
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

	/**
	 * The note carries an id its record does not: the record moves to it and
	 * the note repaints from it.
	 *
	 * A duplicate-locked copy keeps the ink drawn on it while locked, and the
	 * shared id's file stays the original's. Any other record wrote this
	 * device's ink under the old id: it is copied to the new page first
	 * (PageStore.keepAsideUnder), or beside it listed by fix ink de-sync, and
	 * stays under its name, unless another note still names the old id, in
	 * which case it is that note's. The note's Slides file is copied the same
	 * way, and an open presentation of it follows the new id.
	 *
	 * A PDF'S FILE NEVER MOVES (pdfSide). A note open on a PDF's id never drew
	 * on that file (it is not an inline page), so the file stays the PDF's; the
	 * note's own deck page under the PDF id's Slides name moves alone, the same
	 * way (offPdfId, idMovePairs). A note whose line now names a PDF's id keeps
	 * its own files under the old id, and lets the old id go with no move, as
	 * for an id that is not its own.
	 *
	 * THE MOVE COMES FIRST. The record lets go of the old id only once both
	 * files have moved: a queue that will not write, or a stroke queued under
	 * the old id while a file moved, leaves the note writing under the old id,
	 * and the declaim timer tries again a grace later, with no text edit
	 * needed, up to PART_DONE_RETRIES times; after that, and after a move that
	 * throws, the next identity check tries again. The old id passing to
	 * another note during the move stops the round before its next file, and
	 * the retry takes the route that leaves that note's files where they are.
	 *
	 * THE COUNT COMES AFTER THE MOVE. Once the note lets go of the old id,
	 * the notes still carrying it are counted in the vault (countLeftOn): one
	 * left owns it and its lock lifts; two or more stay locked and the id is
	 * listed. A locked copy heard on the id meanwhile waits for this count
	 * (resolveIdentityCollision), so none of its strokes is saved into a file
	 * that goes with this note.
	 *
	 * Between the rounds the note keeps saving its whole page under the old id.
	 * When an earlier round made the old inline file the new id's live file and
	 * that file still holds what the round wrote, the retry puts the newer old
	 * file in its place, with no copy set aside: ink drawn or erased between the
	 * rounds stays as it is on screen. Changed since, the live file is kept and
	 * the old file set beside it, as for any file the new id already had.
	 *
	 * The open presentation keeps the strokes it holds when the old id's Slides
	 * file became the new id's live file, in this round or an earlier one. A
	 * later round then finds the deck's own save under the old id and sets it
	 * beside the live file as a listed copy; the deck keeps its strokes and its
	 * next save puts them in the live file too. Set aside beside a file the new
	 * id already had, or another note's, they leave the deck, or its next save
	 * writes them under the new id.
	 */
	function followEditedId(this: HandwritingPlugin, path: string, id: string): void {
		const held = inlineInk.pageIdOf(path);
		if (held === null || held === id) {
			// No record on the old id: the note's ink is not loaded, or already
			// follows the new id. An id it still owns and no longer carries is
			// let go, and the notes left on it counted; its own files under that
			// id are set beside the new page first (leaveOwnedIds).
			leaveOwnedIds(this, path, id);
			return;
		}
		// The old id is this note's own: not locked, not another note's, not ambiguous.
		const ownsHeld = (): boolean => {
			const owner = this.pageIds.owner(held);
			return !inlineInk.isDuplicateLocked(path) && (owner === undefined || owner === path) && !this.ambiguousIds.has(held);
		};
		// Neither id a PDF's: a note's move never takes a PDF's file, or sets the note's own beside one.
		const keepAside = ownsHeld() && !pdfSide(held, id);
		// Off a PDF's id only: the note's own Slides file under it moves, alone; the PDF's file stays.
		const slidesOnly = ownsHeld() && offPdfId(held, id);
		const moves = keepAside || slidesOnly;
		const follow = (keepHeld: boolean, took = false, tookSlides = false): Promise<void> => {
			// The note lets go of the old id when it is its own, or when it still
			// owns it while locked (an id not listed: a listed one is counted by
			// the ambiguous recheck when the edit is heard).
			const leaves = moves || (this.pageIds.owner(held) === path && !this.ambiguousIds.has(held));
			if (leaves) {
				this.pageIds.release(path, held);
				this.persistOwners();
			}
			// Read before the declaim drops the record that holds the lock.
			const wasLocked = inlineInk.isDuplicateLocked(path);
			inlineInk.handleDeclaimed(path);
			// An open presentation of this note writes under the new id from now on; a locked copy's takes only the
			// ink drawn here, as its inline ink does. `keepHeld` false: the deck's strokes are not the new id's.
			slidesNoteIdChanged(path, wasLocked, id, keepHeld);
			// The notes left on the old id are counted only now, after this
			// note's files moved: no stroke of theirs lands in a file that
			// goes with it. `took`: the move left no file under the old id, so
			// the one left keeps what it shows by saving it there. `tookSlides`:
			// the same for the old id's Slides file and the one left's open deck.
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
			// The old id's Slides file is another note's, or shared, or the new id is a PDF's: not this note's under the new id.
			runDetached(follow(false), `reload ink for ${path} under its edited page id`);
			return;
		}
		// The note's Slides ink sits in its own file under the old id and moves
		// the same way, or its presentation opens without the ink drawn here.
		// keepHeld: whether the old id's Slides file became the new id's live file (or there was none): the deck's strokes
		// are then the new id's own. keptLive: a round that made it the live file counts for every later round of the same
		// move. wrote: the stamp of what this move last made the new id's live inline file, in this round or an earlier one.
		// took: a round that took the old id's inline file counts for every later round, which then finds it gone.
		// tookSlides: the same for the old id's Slides file.
		const state: MoveState = { wrote: earlier?.wrote, keptLive: earlier?.keptLive ?? false, keepHeld: true, done: 0, took: earlier?.took ?? false, tookSlides: earlier?.tookSlides ?? false, ...(earlier?.copied ? { copied: { ...earlier.copied } } : {}) };
		// The note moved on meanwhile (another edit, a close): this round is not
		// its follow any more. The old id passed to another note: stop before
		// the next file, and let the retry take the route that leaves it there.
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
					// Part done: the record stays on the old id. Try again a grace later, not at the next text edit,
					// a bounded number of times. The settings keep it too, so a quit before then leaves it to the next launch.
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
			// The id line really is gone (duplicate resolution by hand, or an
			// external edit). Free anything this path owned, drop its stale
			// session record, and re-check collisions it participated in.
			// Ink a duplicate lock held back is carried to a fresh id.
			const freed = this.pageIds.handleDelete(path);
			const wasLocked = inlineInk.isDuplicateLocked(path);
			inlineInk.handleDeclaimed(path);
			// An open Slides deck on this note follows at the same moment.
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
		// Duplicate sighting. Verify the recorded owner still exists and
		// still carries the id. If not, ownership transfers instead.
		const ownerFile = this.app.vault.getFileByPath(v.ownerPath);
		const ownerId = ownerFile ? this.recentPageIdFor(ownerFile) : null;
		if (ownerId !== id) {
			// The owner left the id by an edited value that has not settled, or
			// its id line cannot be read (emptied on the way to a new value),
			// and a locked copy is heard on it (its body edited inside the
			// owner's grace, or heard first). The owner lets the id go once its
			// files have moved, and the notes left are counted then
			// (followEditedId, or declaimNow if the line stays empty): the copy
			// is not given the id from under the move. The owner's grace starts
			// here if its change is not heard.
			if (ownerFile && inlineInk.isDuplicateLocked(path)) {
				traceDuplicateSeen("wait for owner", path, id, this);
				this.declaimLater(v.ownerPath);
				return;
			}
			traceDuplicateSeen("transfer", path, id, this);
			this.pageIds.transfer(id, path);
			this.persistOwners();
			return;
		}
		traceDuplicateSeen("repair", path, id, this);
		runDetached(
			this.resolveDuplicate(path, id, v.ownerPath),
			`repair duplicate page identity for ${path}`
		);
	}

	/** Ambiguous set changed: if exactly one note in the vault carries the id, it owns the id; if none, the entry goes. */
	function recheckCollision(this: HandwritingPlugin, id: string): void {
		if (!this.ambiguousIds.has(id)) return;
		// The notes carrying the id now are counted in the vault, not on the
		// census's list: a note copied since carries it too, and one note left
		// on that list is then not the only one. Two or more: every lock stands.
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

	/**
	 * A note let go of `id` by an edited value: the notes still carrying it
	 * are counted in the vault, as a delete counts them. One: it owns the id,
	 * the id is not listed, its lock lifts (told once; the strokes drawn while
	 * locked are saved once it has read the file again). Two or more: every
	 * lock stands, no note is given the id, and once the census has run it is
	 * listed as shared. None: nothing. `filesMoved`: this session's move of the
	 * leaving note's files took the id's inline file away, so the one left
	 * saves what it shows when its read finds no file (clearDuplicateLock).
	 * `slidesMoved`: the same move took the id's Slides file away, so the one
	 * left's open deck saves what it shows when its read finds no file.
	 */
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
			// Before the census the ledger holds only this session's claims.
			if (plugin.pageIdWatchReady) plugin.persistOwners();
		} else if (carriers.length > 1 && plugin.pageIdWatchReady && plugin.pageIds.owner(id) === undefined) {
			plugin.ambiguousIds.set(id, carriers);
		}
	}

	/**
	 * Every id `path` owns other than `id` (not listed) is let go, then the notes left on each are counted.
	 *
	 * The note has no record on the old id, so no follow moves its files. An id another note in the vault still
	 * carries is that note's: it is let go at once and its files stay where they are. So is every id when `id` is a
	 * PDF's (pdfSide): a note's move never sets the note's own file under or beside a PDF's, so the note's own ink stays
	 * under its old id, named by nothing, as before these moves. An id no other note carries holds this note's own ink,
	 * which nothing names once the id goes (a note merged into this one wrote its own id over this note's): its files
	 * are set beside `id` first, and the id is let go only once they have moved (moveLeftIdFiles). Off a PDF's id that
	 * is the note's Slides file alone; the PDF's file stays (offPdfId). One such id per round; any other waits for the
	 * round after it.
	 *
	 * Not while the note is duplicate-locked, or does not own `id`: its files would go beside another note's page.
	 * It keeps the old id, with no timer, until an identity check finds it owning `id`.
	 */
	function leaveOwnedIds(plugin: HandwritingPlugin, path: string, id: string): void {
		const left = plugin.pageIds.idsOf(path).filter((owned) => owned !== id && !plugin.ambiguousIds.has(owned));
		if (left.length === 0) return;
		// Let go with no move: another note's, or every id when the new id is a PDF's.
		const stay = left.filter((owned) => (pdfSide(owned, id) && !offPdfId(owned, id)) || plugin.findOtherCarrier(owned, path) !== null);
		if (stay.length > 0) {
			for (const owned of stay) plugin.pageIds.release(path, owned);
			plugin.persistOwners();
			for (const owned of stay) countLeftOn(plugin, owned);
		}
		const own = left.find((owned) => !stay.includes(owned));
		const moving = own !== undefined && !inlineInk.isDuplicateLocked(path) && plugin.pageIds.owner(id) === path;
		// A move left part done that this round does not go on with (its old id let go, or the note moved on) is dropped,
		// here and in the settings, as the loaded follow drops it.
		const tracked = partDoneFollows.get(plugin);
		const prior = tracked?.get(path);
		if (prior !== undefined && !(moving && prior.held === own && prior.id === id)) {
			tracked!.delete(path);
			keepFollowForLaunch(plugin, path, null);
		}
		if (moving) moveLeftIdFiles(plugin, path, own, id);
	}

	/**
	 * The note's inline and Slides files under `held`, an id it owns and no longer carries, are set beside `id`, the
	 * one it carries, by the moves the loaded follow runs (moveIdFiles): each becomes `id`'s live file when `id` has
	 * none, or a copy beside it listed by fix ink de-sync. Off a PDF's id, the Slides file alone (offPdfId). Then
	 * `held` is let go and the notes left on it counted.
	 *
	 * A round that asks to try again or throws keeps `held` and the files where they are, and is tried again a grace
	 * later, PART_DONE_RETRIES times; the settings keep it for the next launch (resumeFollowsAtLaunch). The note moving
	 * on (another id, `id` not its own, locked, or a record on another id) ends the round: its next identity check
	 * decides again.
	 *
	 * A record on `id` (the note opened meanwhile) read that id's file before the move: it reads it again, as the
	 * launch's move does, or it shows the page as it was and its next save sets the moved file aside.
	 * Each file is copied, never taken: the old id's files stay under their names.
	 */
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
			// An unindexed note carries `held`: let it go and leave its files where they are.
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
					// Another old id left: the next round takes it.
					if (plugin.pageIds.idsOf(path).some((owned) => owned !== id && !plugin.ambiguousIds.has(owned))) plugin.declaimLater(path);
					if (inlineInk.pageIdOf(path) !== id) return undefined;
					// The record keeps the page it loaded: nothing of it changed.
					if (state.kept) return undefined;
					// The record took the old page's strokes itself: it shows them already, and its own save holds them.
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

	/** Another note the index has no entry for whose text on disk names `id` as its page id; null for none. */
	async function carrierOnDisk(plugin: HandwritingPlugin, id: string, exceptPath: string): Promise<string | null> {
		for (const f of plugin.app.vault.getMarkdownFiles()) {
			if (f.path === exceptPath || plugin.app.metadataCache.getFileCache(f) !== null) continue;
			const text = await plugin.app.vault.read(f).catch(() => null);
			if (text !== null && frontmatterIdOf(text) === id) return f.path;
		}
		return null;
	}

	/** The page id on the one top-level id line of a note's opening frontmatter block; undefined otherwise. */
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

	/** A backslash escape YAML reads inside double quotes; any other is doubt. */
	const YAML_ESCAPE = String.raw`\\(?:[0abtnvfre "/\\N_LP\t]|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})`;
	const DOUBLE_QUOTED = new RegExp(String.raw`^"(?:[^"\\]|${YAML_ESCAPE})*"$`);
	const ESCAPE_AT = new RegExp(YAML_ESCAPE, "y");

	/** One frontmatter line closes every quote, bracket and brace it opens, a comment aside; with `escapes`, double quotes hold only YAML's escapes. */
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

	/** A header block in shapes a YAML parse reads one way only: top-level keys once each, one level of list items or keys under a key with no value, folded or literal text; anything else is doubt. */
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

	/** One value a YAML parse reads as written: quoted (double quotes with YAML's escapes only), a list or map closed at its end, or plain words with no `: `. */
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

	/** A value with its trailing comment taken off, quotes aside. */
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

	/** Cached-metadata scan for another note carrying `id` (event paths only). */
	function findOtherCarrier(this: HandwritingPlugin, id: string, exceptPath: string): string | null {
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (f.path === exceptPath) continue;
			if (this.recentPageIdFor(f) === id) return f.path;
		}
		return null;
	}

	/**
	 * The copy at `copyPath` shares `id` with the original at `ownerPath`.
	 * Resolution order is chosen so no step can lose ink: the shared sidecar
	 * is CLONED under a fresh id first (source read-only; an interrupted run
	 * leaves at worst an orphan clone), then the copy's frontmatter is
	 * re-identified atomically, then live session state follows. The
	 * original note and its sidecar are never written.
	 *
	 * Every step after an await names the copy by `file.path`, not
	 * `copyPath`: the copy can be renamed while the clone or the rewrite is in
	 * flight, the TFile follows the rename, and the live record has already
	 * moved to the new path (the vault "rename" handler).
	 */
	async function resolveDuplicate(this: HandwritingPlugin,
		copyPath: string,
		id: string,
		ownerPath: string
	): Promise<void> {
		const file = this.app.vault.getFileByPath(copyPath);
		if (!file) return;
		if (this.resolvingDuplicates.has(file)) return;
		this.resolvingDuplicates.add(file);
		let ended: DuplicateRepairEnd = "threw";
		try {
			traceDuplicateRepairStart(file.path, this.app, inlineInk);
			const newId = newPageId();
			let cloned: "cloned" | "none" | "unreadable" | "exists";
			let slidesCloned = false;
			try {
				// A save queued under the shared id that no live record names
				// the id for - the copy has no record on this id (a sync deleted
				// and recreated the note, which dropped the record that drew it)
				// and the owner has no live record either - holds strokes no file
				// has yet, and the old id's queue is dropped further down. Write
				// it under its own id first, the save it was going to make
				// anyway, so the clone below reads them and nothing is lost. The
				// write guard still keeps a newer external file aside. A queue
				// the copy's own record made follows that record to the new id
				// (reassignPage). A live owner's record saves its own waiting
				// stroke under the shared id, and the copy is the shared page as
				// it stood on disk: both are left alone exactly as before. The
				// owner is the one the ledger names now (it follows a rename),
				// and live is reassignPage's own test: a record with a page id.
				const ownerNow = this.pageIds.owner(id) ?? ownerPath;
				const ownerLive = ownerNow !== file.path && !!inlineInk.pageIdOf(ownerNow);
				if (!ownerLive && inlineInk.pageIdOf(file.path) !== id && this.store.hasQueuedWrite(id)) {
					if (!(await this.store.flushPage(id))) {
						inlineInk.markDuplicateLocked(file.path, ownerPath);
						ended = "locked: save not flushed";
						return; // the save is re-queued for its retry: never clone without it
					}
				}
				cloned = await this.store.clone(id, newId);
				// A note can hold Slides ink and no inline ink: its Slides
				// file is copied too, or the copy's Slides view opens blank.
				if (cloned === "cloned" || cloned === "none") {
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
				inlineInk.markDuplicateLocked(file.path, ownerPath);
				ended = "locked: flush or clone threw";
				return; // fail closed: locked beats half-resolved
			}
			if (cloned === "exists") {
				inlineInk.markDuplicateLocked(file.path, ownerPath);
				ended = "locked: clone exists";
				return;
			}
			let outcome: { changed: boolean; futureVersion?: number } = { changed: false };
			traceDuplicateRewrite();
			await this.app.vault.process(file, (data) => {
				const r = reassignMarkdown(data, newId);
				outcome = { changed: r.changed, futureVersion: r.futureVersion };
				return r.content;
			});
			tracePageIdWrite("reassign", outcome.changed);
			if (!outcome.changed) {
				// The id line vanished meanwhile (nothing to do) or the note
				// declares a newer format (never write): clean the unused clone.
				if (cloned === "cloned") await this.store.remove(newId).catch(() => undefined);
				if (slidesCloned) await this.store.remove(slidesSidecarId(newId)).catch(() => undefined);
				// A copy Obsidian still reads on the shared id is locked, never left on the original's ink.
				const stillShared = outcome.futureVersion === undefined && this.recentPageIdFor(file) === id;
				if (outcome.futureVersion !== undefined || stillShared) {
					inlineInk.markDuplicateLocked(file.path, ownerPath);
				}
				ended = outcome.futureVersion !== undefined ? "locked: newer format" : stillShared ? DUPLICATE_ID_NOT_REWRITTEN : "id line gone";
				return;
			}
			// The original can be renamed while the clone or the rewrite is in
			// flight, too: the id ledger follows the rename, so ask it where the
			// owner is now. The copy itself never counts as the owner: then
			// there is none, and no note has the empty path.
			const current = this.pageIds.owner(id) ?? ownerPath;
			const owner = current === file.path ? "" : current;
			this.pageIds.register(file.path, newId);
			const verdict = inlineInk.reassignPage(file.path, newId, owner);
			slidesNoteIdChanged(file.path, false, newId);
			// Anything the copy queued under the OLD id before resolution is
			// orphaned. Discard it only when this session provably has no other
			// writer for that id (no live owner record). A PDF's id always has
			// another: the PDF, whose last strokes are that queued save. Never
			// dropped, asked case-blind as pdfSide asks. A save the copy queued
			// under such an id lands, as that note's saves do.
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
		} finally {
			this.resolvingDuplicates.delete(file);
			traceDuplicateRepairEnd(ended);
		}
	}

	/** Ownership memory rides the ordinary debounced settings flush. */
	function persistOwners(this: HandwritingPlugin): void {
		this.settings.pageOwners = this.pageIds.snapshot();
		// The file could not be read at launch: writing it would put this
		// session's defaults over the settings it still holds.
		if (this.settingsReadFailed) return;
		this.settingsDirty = true;
		if (this.settingsTimer !== null) window.clearTimeout(this.settingsTimer);
		this.settingsTimer = window.setTimeout(
			() => runDetached(this.flushSettings(), "flush ownership settings"),
			2000
		);
	}

	/**
	 * Best-effort page id for a file that has just been deleted. Deliberately
	 * conservative: if we cannot prove which sidecar belongs to it, we keep the
	 * sidecar. An orphaned file is recoverable; deleted ink is not.
	 */
	function recentPageIdFor(this: HandwritingPlugin, file: TFile): string | undefined {
		const cache = this.app.metadataCache.getCache(file.path);
		const fm = cache?.frontmatter;
		const id: unknown = fm?.["handwriting-page-id"];
		// The other frontmatter ingress, and the one the ownership ledger,
		// the duplicate check and sidecar deletion all read through. An id
		// that cannot be a path name is not an identity here either; see
		// isSafePageId.
		return isSafePageId(id) ? id : undefined;
	}

	/**
	 * Look for notes whose ink ended up in two folders, and show what was
	 * found. LOOKS ONLY - see SplitInk.ts. The adapter handed to the
	 * detector carries exists, list and read and nothing else, so no code
	 * path from this command can write, rename, create or delete anything.
	 *
	 * The three outcomes are deliberately three DIFFERENT reports. "Could
	 * not look" must never render as "nothing found": a vault whose adapter
	 * will not enumerate is exactly the vault most likely to be carrying the
	 * fork, and telling its owner they are clean is the worst answer
	 * available.
	 */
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
			// Even a thrown scan is an "I could not look", never a clean bill.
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

	/**
	 * Vault paths for the notes carrying these page ids.
	 *
	 * The sweep is over every markdown file's cached frontmatter, so it runs
	 * ONLY for pages already known to be split - never once per sidecar. On
	 * a clean vault (the overwhelmingly common case) the id list is empty
	 * and this returns without touching the file list at all.
	 */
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

	/**
	 * Say once, per note, that its `handwriting-page-id` cannot be used.
	 *
	 * Once, because readPageId runs on every attach and every frontmatter
	 * change: a notice per call would be a wall. The note is otherwise
	 * untouched - nothing is rewritten until the user actually draws.
	 */
	function warnUnusablePageId(this: HandwritingPlugin, path: string): void {
		if (this.badPageIds.has(path)) return;
		this.badPageIds.add(path);
		new Notice(
			tl("Handwriting: the handwriting-page-id in {path} is not a usable id, so this note counts as having no ink yet. Drawing on it will assign a new one.", { path })
		);
	}

	/**
	 * This install's id: made once, kept in Obsidian's per-device local
	 * storage (never data.json, which syncs). Names the device that wrote a
	 * recovery pair, so a device reading a synced pair knows its own side.
	 */
	function installId(this: HandwritingPlugin): string {
		const key = "handwriting-install-id";
		const known = this.app.loadLocalStorage(key) as unknown;
		if (typeof known === "string" && known.length > 0) return known;
		const id = newPageId();
		this.app.saveLocalStorage(key, id);
		return id;
	}

	/**
	 * Read a note's claimed page id out of frontmatter, or null.
	 *
	 * Lifted out of the inline host's own closure when the slides surface
	 * arrived, so the two surfaces read the id through ONE function: a note
	 * presented as slides and a note written on directly must agree about
	 * what its id is, and two copies of this predicate would be the shape of
	 * the divergence InkSurfaces.ts is about.
	 */
	function notePageId(this: HandwritingPlugin, path: string): string | null {
		const file = this.app.vault.getFileByPath(path);
		if (!file) return null;
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const id = fm?.["handwriting-page-id"] as unknown;
		// Frontmatter is text a person or a sync peer typed, and this
		// id goes straight into a sidecar path. Anything outside
		// isSafePageId is not "a page with an odd name": the note
		// counts as unclaimed, so the next stroke mints a fresh id
		// and the ink lands in the ink folder like everyone else's.
		if (typeof id === "string" && id.length > 0 && !isSafePageId(id)) {
			this.warnUnusablePageId(path);
			return null;
		}
		return isSafePageId(id) ? id : null;
	}

	/**
	 * Atomically stamp (or discover) a note's page id. The ONE Markdown write
	 * the ink model makes, and the only one - shared by the inline surface and
	 * the slides surface so a note claimed by drawing on a slide is claimed
	 * exactly the way a note claimed by writing on it is.
	 */
	async function claimNotePageId(this: HandwritingPlugin,
		path: string,
		proposedId: string,
		guard?: { file: TFile; markdown: string; current: () => boolean }
	): Promise<{ pageId: string; futureVersion?: number; content?: string }> {
		const file = this.app.vault.getFileByPath(path);
		if (!file) throw new Error(`Handwriting: no file at ${path}`);
		let out: { pageId: string; futureVersion?: number; content?: string; written?: boolean } = { pageId: proposedId };
		let claimChanged = false;
		let ran = false;
		await this.app.vault.process(file, (data) => {
			ran = true;
			if (guard && (file !== guard.file || !guard.current() || data !== guard.markdown))
				throw new Error("This canvas changed before its page identity could be saved.");
			// A block Obsidian cannot parse: refuse rather than write an id no
			// read will ever see. An empty block reports no frontmatter too,
			// but it is valid and an id written into it is read.
			if (
				this.app.metadataCache.getFileCache(file)?.frontmatter === undefined &&
				hasFrontmatterBlock(data) &&
				!hasEmptyFrontmatterBlock(data)
			) {
				throw new UnreadableFrontmatterError();
			}
			const fm: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter;
			const r = claimMarkdown(data, proposedId, typeof fm === "object" && fm !== null && Object.hasOwn(fm, FM_PAGE_ID));
			claimChanged = r.changed;
			out = { pageId: r.pageId, futureVersion: r.futureVersion, content: r.content, written: r.changed };
			return r.content;
		});
		// A write that never read the note wrote nothing: not a claim.
		if (!ran) throw new Error("page-id-write-not-run");
		tracePageIdWrite("claim", claimChanged);
		// Absent on a stand-in plugin a test runs this body on.
		if (claimChanged) this.checkOwnClaimLater?.(path);
		// A claim is a first sighting for the ownership ledger. The note
		// that mints an id owns it (duplicate detection, v0.13.6). Before the
		// startup census the ledger holds only such claims, and saving it
		// would replace the owner memory the census still has to read; the
		// census saves the whole ledger, this claim included, when it runs.
		if (out.futureVersion === undefined) {
			if (this.pageIds.register(path, out.pageId).kind === "registered" && this.pageIdWatchReady) {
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
		persistOwners,
		recentPageIdFor,
		reportSplitInk,
		noteNamesForPages,
		warnUnusablePageId,
		installId,
		notePageId,
		claimNotePageId,
	});
}
