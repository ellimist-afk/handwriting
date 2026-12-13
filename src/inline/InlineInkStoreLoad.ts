/**
 * The inline ink store's loading methods: bringing a note's ink into the session, the sidecar adoption and retry paths, the
 * delete-all capture and its checks, and the lookups by page id and history identity. They are methods of InlineInkStore, installed on
 * its prototype when InlineInkStore.ts loads.
 */
import { InkStroke, settleLineAnchors } from "../ink/Stroke";
import { emptyPage, PageData, parsePage, serializePage } from "../model/PageData";
import { installMethods } from "./InstallMethods";
import { changeSaved, cutSource, handedBefore, handedIds, landedVersions, scaleKept, takeLandedChanges, unsavedChanges } from "./InlineInkStoreCommit";
import { firstReadMerge, groupChangedHere, healOwedMerge, pathNow, shownBeforeRead, tellWhatTheReadChanged } from "./InlineInkStorePersist";
import { traceHeldRead } from "../diag/NoteTraceRows";
import { isOpaqueAttachment } from "./InkAttachments";
import { takeColumnRef } from "../ink/ColumnRef";
import { choicesKeyOf, inkFingerprint, type InlineDeleteCapture, type InlineDeleteReadiness, type InlineDeleteTarget, type NoteRecord, PARSER_INVENTED_STROKE_FIELDS, type InlineInkStore } from "./InlineInkStore";
import { tl } from "../i18n/tl";

declare module "./InlineInkStore" {
	interface InlineInkStore {
		isLoaded(path: string): boolean;
		ensureLoaded(path: string, paneAsks?: boolean): Promise<boolean>;
		refreshOnReopen(path: string, rec: NoteRecord): Promise<boolean>;
		loadRecord(path: string, rec: NoteRecord, fallback?: Pick<NoteRecord, "basePage">): Promise<boolean>;
		trackLoad(rec: NoteRecord, work: () => Promise<boolean>): Promise<boolean>;
		retryDamaged(rec: NoteRecord): Promise<boolean>;
		holdUnreadQuietly(rec: NoteRecord): void;
		adoptSidecar(rec: NoteRecord, id: string): Promise<boolean>;
		captureHistoryIdentity(path: string): symbol;
		pathForHistoryIdentity(identity: symbol): string | null;
		renewHistoryIdentity(path: string): void;
		pageIdOf(path: string): string | null;
		pathForPageId(pageId: string): string | null;
		isDamagedLocked(path: string): boolean;
		deleteAllReadiness(path: string): InlineDeleteReadiness;
		captureDeleteAll(path: string): InlineDeleteCapture | null;
		currentMatchesCapture(capture: InlineDeleteCapture): boolean;
		backupMatchesCapture(capture: InlineDeleteCapture, page: PageData, raw?: unknown): boolean;
		backupDiffersInAnchorsOnly(capture: InlineDeleteCapture, page: PageData, raw?: unknown): boolean;
		throughCodec(capture: InlineDeleteCapture): unknown[] | null;
		isHandwritingPage(path: string): boolean;
	}
}

/** How long a note whose file keeps failing to read stays silent. */
const TRANSIENT_SILENCE_MS = 60_000;

/** Saved points are kept to 0.01 (PageData), so a piece and its source agree to within that. */
const NEAR = 0.02;

/**
 * Is `piece` a piece the eraser cut from `f` (splitStrokeByCircle), or a piece of such a piece? A piece keeps every
 * field of its source but the id, points and box, and its points are a run of the source's samples with at most one
 * point on the ring at each end, which lies on the source's segment there. So: the same time, tool, colour and width;
 * the inner points are consecutive samples of `f`; each end lies on the segment beside that run. A stroke that is all of
 * `f` (a paste of it) is not a piece of it. Ink drawn along `f` later has its own time; a sibling cut earlier from the
 * same stroke shares the time but holds none of `f`'s samples. A box test cannot tell either apart. The Slides store
 * tells its pieces the same way (SlidesPersistence.ts).
 */
function pieceOf(piece: InkStroke, f: InkStroke): boolean {
	if (piece.createdAt !== f.createdAt || piece.tool !== f.tool || piece.color !== f.color || piece.width !== f.width) return false;
	const p = piece.points, q = f.points;
	if (p.length < 2 || q.length < 2) return false;
	if (p.length === q.length && p.every((pt, i) => near(pt, q[i]!))) return false;
	const inner = p.slice(1, -1);
	if (inner.length === 0) {
		// Both ends on the ring, or a lone survivor: on one segment of f.
		for (let i = 0; i < q.length - 1; i++) if (onSegment(p[0]!, q[i]!, q[i + 1]!) && onSegment(p[1]!, q[i]!, q[i + 1]!)) return true;
		return false;
	}
	for (let k = 1; k + inner.length < q.length; k++) {
		if (!inner.every((pt, j) => near(pt, q[k + j]!))) continue;
		if (onSegment(p[0]!, q[k - 1]!, q[k]!) && onSegment(p[p.length - 1]!, q[k + inner.length - 1]!, q[k + inner.length]!)) return true;
	}
	return false;
}

/**
 * Is `piece` a piece the eraser cut from `f` that was then moved: every test pieceOf makes, with every point of it
 * shifted back by one offset, read from its first inner point. All of `f` moved (a paste of it) is not. A piece with no
 * inner point is not: no sample of `f` fixes its offset, and any offset that lays both its ends on a segment of `f` would
 * pass. An evenly drawn run is itself again under a shift along it, so a sibling's piece can pass too: the merge asks this
 * only of a stroke that is no piece, unmoved, of any stroke the note holds. A paste of a piece passes too: the merge asks
 * this only on the walk, where a yes drops the note's own version and leaves the file's stroke.
 */
function movedPieceOf(piece: InkStroke, f: InkStroke): boolean {
	if (piece.createdAt !== f.createdAt || piece.tool !== f.tool || piece.color !== f.color || piece.width !== f.width) return false;
	const p = piece.points, q = f.points;
	const inner = p.slice(1, -1);
	if (inner.length === 0 || q.length < 2) return false;
	const whole = { x: p[0]!.x - q[0]!.x, y: p[0]!.y - q[0]!.y };
	if (p.length === q.length && p.every((pt, i) => near(pt, shifted(q[i]!, whole)))) return false;
	for (let k = 1; k + inner.length < q.length; k++) {
		const by = { x: inner[0]!.x - q[k]!.x, y: inner[0]!.y - q[k]!.y };
		if (!inner.every((pt, j) => near(pt, shifted(q[k + j]!, by)))) continue;
		const n = inner.length;
		if (onSegment(p[0]!, shifted(q[k - 1]!, by), shifted(q[k]!, by)) && onSegment(p[p.length - 1]!, shifted(q[k + n - 1]!, by), shifted(q[k + n]!, by))) return true;
	}
	return false;
}

function shifted(a: { x: number; y: number }, by: { x: number; y: number }): { x: number; y: number } {
	return { x: a.x + by.x, y: a.y + by.y };
}

function near(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
	return Math.abs(a.x - b.x) <= NEAR && Math.abs(a.y - b.y) <= NEAR;
}

function onSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): boolean {
	const dx = b.x - a.x, dy = b.y - a.y;
	const len = dx * dx + dy * dy;
	const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len));
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) <= NEAR;
}

/** `freezePage`'s copy, for anything that is not a whole page. */
function deepCopy<T>(value: T): T {
	return typeof structuredClone === "function"
		? structuredClone(value)
		: (JSON.parse(JSON.stringify(value)) as T);
}

/**
 * Per stroke id, which fields the parser would have INVENTED for this artifact.
 *
 * `null` when there is no artifact JSON to ask - the caller then compares
 * everything, which is the safe direction.
 */
function inventedFieldsIn(raw: unknown): Map<string, Set<string>> | null {
	const strokes = (raw as { strokes?: unknown } | null | undefined)?.strokes;
	if (!Array.isArray(strokes)) return null;
	const out = new Map<string, Set<string>>();
	for (const s of strokes) {
		if (!s || typeof s !== "object") continue;
		const rec = s as Record<string, unknown>;
		const id = rec.id;
		if (typeof id !== "string") continue;
		const invented = new Set<string>();
		for (const [field, wouldInvent] of Object.entries(PARSER_INVENTED_STROKE_FIELDS)) {
			if (wouldInvent(rec[field])) invented.add(field);
		}
		out.set(id, invented);
	}
	return out;
}

/** A copy of the stroke without its line anchor. */
function withoutAnchor(stroke: InkStroke): InkStroke {
	const { lineAnchor: _anchor, ...rest } = stroke;
	return rest;
}

/** One compared stroke with `drop`'s fields removed from it. */
function withoutFields(entry: unknown, drop: Set<string> | undefined): unknown {
	if (!drop || drop.size === 0) return entry;
	const { stroke, unknown } = entry as { stroke: InkStroke; unknown: unknown };
	const kept = { ...(stroke as unknown as Record<string, unknown>) };
	for (const field of drop) delete kept[field];
	return { stroke: kept, unknown };
}


	// ---- loading --------------------------------------------------------------

	/**
	 * Is this note's ink already in the session?
	 *
	 * `ensureLoaded` is async even when it has nothing to do, and a promise
	 * that resolves on a microtask is still too late for a caller that is
	 * about to serialize the DOM - which is what an export does. This lets
	 * such a caller paint synchronously in the common case (the note is open,
	 * so its ink was loaded long ago) and fall back to awaiting only when
	 * there is a real file read to wait for.
	 *
	 * False while a load is in flight and false for a damaged sidecar awaiting
	 * retry: in both cases `strokes()` would answer with an incomplete set,
	 * and a partial picture is worse than a late one.
	 */
	function isLoaded(this: InlineInkStore, path: string): boolean {
		const rec = this.byPath.get(path);
		return rec !== undefined && rec.load === "yes" && !rec.damagedLocked;
	}

	/**
	 * Bring a note's persisted ink into the session, once. Resolves true when
	 * the visible strokes changed (the caller repaints).
	 *
	 * An untouched note costs exactly one metadata lookup: no id → no sidecar
	 * can exist (they are keyed by id) → zero file I/O, zero writes.
	 *
	 * `paneAsks`: the open pane's own load, which takes the stored font size and
	 * repaints from the result. Any other read tells the note's panes what it
	 * changed: strokes, groups, the stored font size.
	 */
	async function ensureLoaded(this: InlineInkStore, path: string, paneAsks = false): Promise<boolean> {
		this.gainedPageId(path);
		const rec = this.record(path);
		if (!this.host) return false;
		// Every viewer waiting on this read needs its completion result. Returning
		// false while loading leaves a joining editor blank until another repaint.
		if (rec.load === "loading") return rec.loadInFlight ?? false;
		if (rec.load === "yes" && rec.damagedLocked) {
			const before = shownBeforeRead(this, path, rec);
			let changed: boolean;
			try {
				changed = await this.retryDamaged(rec);
			} catch (err) {
				// A read again that threw still writes its row: the note stays held, its panes are told nothing.
				const now = pathNow(this, path, rec);
				traceHeldRead(rec.damagedLocked, false, before.ref, now === null ? null : this.fontRefPx(now), { ink: false, reread: false });
				throw err;
			}
			// A held note read again, by whoever asked: the panes on it take the
			// strokes, the groups and the stored font size it brought.
			const now = pathNow(this, path, rec);
			const told = now === null ? { strokesChanged: false, ink: false, reread: false } : tellWhatTheReadChanged(this, now, rec, before, changed);
			traceHeldRead(rec.damagedLocked, told.strokesChanged, before.ref, now === null ? null : this.fontRefPx(now), told);
			return changed;
		}
		if (rec.load === "yes") return this.refreshOnReopen(path, rec);
		if (rec.load !== "no") return false;
		if (paneAsks) return this.loadRecord(path, rec);
		const before = shownBeforeRead(this, path, rec);
		const changed = await this.loadRecord(path, rec);
		// A load no pane asked (a header, an embed, a note that gained its id):
		// a pane already open on the note latched its own font size meanwhile.
		const now = pathNow(this, path, rec);
		if (now !== null) tellWhatTheReadChanged(this, now, rec, before);
		return changed;
	}

	/**
	 * A note opened again later in the session is served from its record,
	 * which the session never drops. Live reload only watches notes with an
	 * open editor, so another device's ink that synced while the note was
	 * closed was never read: the reopened note showed the old ink, and a
	 * stroke made before the next poll check wrote that old ink back as the
	 * live page and pushed the newer file aside as a conflict copy.
	 *
	 * So a reopen asks whether the sidecar changed, and if it did, takes the
	 * newer revision through the same preserving adoption the poll uses. A
	 * stroke that lands while the answer is awaited refuses the adoption (the
	 * generation moves), and the poll then handles it as it always has.
	 */
	async function refreshOnReopen(this: InlineInkStore, path: string, rec: NoteRecord): Promise<boolean> {
		const id = rec.pageId;
		const host = this.host;
		if (!id || !host?.sidecarChanged) return false;
		const generation = rec.mutationGeneration;
		let changed = false;
		try {
			changed = await host.sidecarChanged(id);
		} catch {
			return false;
		}
		// The same admission the sync poll uses: the ink did not change while the
		// answer was awaited, the note still has its page id, no save is queued and
		// every pane on the note is quiet, now and at the adoption's last step.
		const admitted = (): boolean => rec.mutationGeneration === generation && this.pageIdOf(path) === id &&
			!host.hasQueuedWrite?.(id) && (host.panesQuiet?.(path) ?? true);
		if (!changed || this.byPath.get(path) !== rec || !admitted()) return false;
		// Taken once the file is known to have changed: a reopen that finds nothing new costs no more than before.
		const before = shownBeforeRead(this, path, rec);
		const adopted = await this.adoptExternal(path, admitted);
		if (adopted.outcome !== "adopted") return false;
		// Embeds and reading views of this note are not the editor that asked, and
		// a file that differs only in its font size changes no stroke: tell the
		// panes what the adopted file changed, by content.
		const now = pathNow(this, path, rec);
		if (now !== null) tellWhatTheReadChanged(this, now, rec, before, adopted.changed);
		return adopted.changed;
	}

	/** Complete adoption or fallback restoration before releasing waiting viewers. */
	function loadRecord(this: InlineInkStore,
		path: string,
		rec: NoteRecord,
		fallback?: Pick<NoteRecord, "basePage">
	): Promise<boolean> {
		const finish = (changed: boolean): boolean => {
			if (fallback && rec.basePage === null) {
				// A failed reread keeps the prior page and any ink added while
				// waiting. The same completion releases viewers and pending saves.
				rec.basePage = fallback.basePage;
				changed = rec.strokes.length > 0;
			}
			rec.load = "yes";
			rec.reloading = false;
			return changed;
		};
		rec.load = "loading";
		const id = this.host?.readPageId(path);
		if (!id) return Promise.resolve(finish(false));
		rec.pageId = id;
		return this.trackLoad(rec, async () => {
			try {
				return finish(await this.adoptSidecar(rec, id));
			} catch (err) {
				// A rejected load leaves no base page: a save now would write the
				// session's strokes alone over a file that may hold the rest. Held
				// like a read that threw; the poll and a reopen read it again.
				console.error("[handwriting] ink file load rejected", err);
				this.holdUnreadQuietly(rec);
				finish(false);
				// The caller still sees the failure, as before; the note no longer
				// waits on a read that is over.
				throw err;
			}
		});
	}

	/**
	 * Run a sidecar read with the record marked as loading. A mutation that
	 * races the read must not be snapshotted yet: the snapshot would hold
	 * only the session's strokes and, written, replace the persisted ones
	 * (persistence gate, 2026-08-22). persist() waits on this promise and
	 * runs again after the merge.
	 */
	function trackLoad(this: InlineInkStore, rec: NoteRecord, work: () => Promise<boolean>): Promise<boolean> {
		const run = work();
		rec.loadInFlight = run
			.then(
				(changed) => changed,
				() => false
			)
			.finally(() => {
				rec.loadInFlight = null;
			});
		return run;
	}

	/**
	 * The damaged notice promises "until the file is repaired, restored, or
	 * removed", so reopening the note RE-READS a damage-locked sidecar
	 * instead of trusting a verdict from earlier in the session. Heal path:
	 * the lock lifts, the saved ink merges back in ahead of anything drawn
	 * while locked, and that locked-era ink is scheduled so it finally
	 * becomes durable; with no page loaded before, the file's attached groups
	 * stand beside the ones made while locked. Still damaged: the lock re-arms, silently (the one
	 * notice already stands). Removed entirely: the lock lifts and session
	 * ink starts a fresh file, which is exactly what "or removed" offered.
	 */
	async function retryDamaged(this: InlineInkStore, rec: NoteRecord): Promise<boolean> {
		if (!this.host || !rec.pageId) return false;
		rec.load = "loading";
		rec.damagedLocked = false; // adoptSidecar re-arms it if still damaged
		const id = rec.pageId;
		// No page loaded before this read (the file could not be read when the note opened): the groups the panes show are the
		// session's list alone, or none.
		const unloaded = rec.basePage === null;
		const shownBefore = unloaded ? JSON.stringify(rec.attachments ?? []) : null;
		let changed = await this.trackLoad(rec, async () => {
			const before = inkFingerprint(rec.strokes);
			let c: boolean;
			try {
				c = await this.adoptSidecar(rec, id);
			} catch (err) {
				// A read that threw holds the note, as a rejected load does; the caller still sees the throw.
				this.holdUnreadQuietly(rec);
				rec.load = "yes";
				throw err;
			}
			rec.load = "yes";
			// A valid empty repair can remove cached ink. Joining viewers may
			// already have painted that cache, so deletion must request paint
			// through the same shared completion as restored non-empty ink.
			return c || inkFingerprint(rec.strokes) !== before;
		});
		if (!rec.damagedLocked && !rec.legacyLocked && !rec.futureLocked) {
			// A lock the user was never told about heals as quietly as it came.
			const told = !rec.damageSilent;
			rec.damageSilent = false;
			rec.transientSince = null;
			rec.transientNoticed = false;
			rec.noticed = false; // a future, different problem may speak again
			// "Restored" is only true when something was actually read back.
			// The file can also simply be GONE (removed, per the notice's own
			// "or removed" offer) - loadSidecar then finds nothing, no lock
			// re-arms, and the note starts fresh. That is not a repair.
			if (told) this.host.notify(
				rec.lastAdoptFound
					? tl("Handwriting: this note's ink file is readable again. The saved ink is restored and saving is back on.")
					: tl("Handwriting: this note's damaged ink file is gone. The note starts fresh, and saving is back on.")
			);
			// A duplicate lock's clear that could not read the file owes its merge and its write rule to this read. With no page
			// loaded before, the read merged the groups already: only the write rule is owed.
			const owed = healOwedMerge(rec, unloaded);
			// Else, with no page loaded before, the read set the file's groups beside the ones made here (firstReadMerge). The
			// panes find the groups again when what they show changed, by content: the merge makes a new list each time.
			if (owed === null && unloaded && rec.lastAdoptFound && rec.basePage !== null) {
				if (JSON.stringify(rec.attachments ?? rec.basePage.attachments ?? []) !== shownBefore) changed = true;
			}
			if (owed === null ? rec.strokes.length > 0 || rec.localStrokeIds.size > 0 : owed) this.schedule(rec);
		}
		return changed;
	}

	/**
	 * Lock a note whose ink file could not be read, without telling the user a
	 * good file is broken: the same hold for a read that threw (answered
	 * transient) and for a load that rejected.
	 */
	function holdUnreadQuietly(this: InlineInkStore, rec: NoteRecord): void {
		rec.damagedLocked = true;
		const now = Date.now();
		if (rec.transientSince === null) rec.transientSince = now;
		if (!rec.transientNoticed) {
			rec.damageSilent = true;
			if (now - rec.transientSince >= TRANSIENT_SILENCE_MS) this.noticeTransient(rec);
		}
	}

	/**
	 * The groups of the strokes a read just moved into the stored font size: each one's note-space numbers (where its
	 * words stood, its probe, a kept correction) move by the same factor, once, so the follow shows it on its word as
	 * before and the save writes it there. In place, as the strokes are: the step that made the group holds this record,
	 * so its undo still finds it. Layout is editor px, not note space, and stays. No moved stroke: nothing changes.
	 */
	function reframeGroups(rec: NoteRecord, moved: readonly InkStroke[], k: number): void {
		if (moved.length === 0 || rec.attachments === undefined) return;
		const ids = new Set(moved.map((s) => s.id));
		for (const g of rec.attachments) {
			if (isOpaqueAttachment(g) || !g.strokeIds.some((id) => ids.has(id))) continue;
			g.ref = { x: g.ref.x * k, y: g.ref.y * k };
			g.probe = { ...g.probe, x: g.probe.x * k, y: g.probe.y * k };
			if (g.shown) g.shown = { dx: g.shown.dx * k, dy: g.shown.dy * k };
		}
	}

	/** Load a sidecar into the record, merging ahead of any session strokes. */
	async function adoptSidecar(this: InlineInkStore, rec: NoteRecord, id: string): Promise<boolean> {
		if (!this.host) return false;
		const result = await this.host.loadSidecar(id);
		rec.lastAdoptFound = result !== null;
		if (!result) return false;
		if (result.damaged && result.transient) {
			// The read threw: not damage, "not loaded yet". Locked
			// all the same - with no base page, a save would write the session's
			// strokes over a file that may be perfectly healthy - but silent,
			// because telling the user a good file is broken is the reported
			// defect. The poll re-reads it. Silence is bounded: a stroke on the
			// note (persist) or 60 s of reads that keep throwing gives one plain
			// notice.
			this.holdUnreadQuietly(rec);
			return false;
		}
		if (result.damaged) {
			rec.damagedLocked = true;
			rec.damageSilent = false;
			rec.transientSince = null;
			// The plain "not read yet" notice does not cover real damage.
			if (rec.transientNoticed) {
				rec.transientNoticed = false;
				rec.noticed = false;
			}
			this.noteOnce(
				rec,
				tl("Handwriting cannot read the saved ink for this note ({damagedPath}). The file has not been overwritten. New ink on this note will not be saved until that file is repaired, restored from a backup or sync copy, or removed.", { damagedPath: result.damagedPath ?? ".handwriting/" + id + ".json" })
			);
			return false;
		}
		if (result.data.surface !== "inline") {
			// A legacy canvas page. Its geometry means nothing over the editor
			// and our writes would destroy it. Hands off in both directions.
			// Checked BEFORE the version, because this one really is
			// unrenderable here whatever schema wrote it.
			rec.legacyLocked = true;
			return false;
		}
		if (result.futureVersion !== undefined) {
			// Read-only, not invisible. This used to return here, so a note
			// whose sidecar came from a newer build showed NO ink at all -
			// which reads as the data loss the lock exists to prevent. The
			// canvas view has always rendered what it recognises while
			// refusing to write ("it opens read-only so nothing is lost"),
			// and parsePage has already migrated exactly that much. persist()
			// refuses outright for a future-locked record, so putting the ink
			// on screen cannot lead to writing it back.
			rec.futureLocked = true;
			// One exception, and it is the whole reason this is not simply a
			// deleted `return`: decoding ZERO strokes out of a schema we do
			// not fully understand is ambiguous. The newer build may have
			// erased everything, or may have written the strokes in a form
			// this build cannot read, and nothing here can tell those apart.
			// Adopting would blank the note on the second reading, so
			// whatever is already on screen stays.
			if (result.data.strokes.length === 0) return false;
		}
		const choicesBefore = choicesKeyOf(rec);
		const loadedPage = rec.basePage;
		rec.basePage = result.data;
		takeColumnRef(rec, result.data);
		if (choicesKeyOf(rec) !== choicesBefore) this.emitChoicesOf(rec);
		// Ink drawn while this read was in flight is in the frame of the size the
		// editor latched then (`rec.fontRefPx`, through setFontRefPx). From here
		// on the size stored with the note wins (fontRefPx), so that ink moves
		// into it, in place, once: the latch then names the stored size, and a
		// later adoption of the same record finds nothing left to move. Without
		// this the stroke jumped by stored/latched after it landed and was saved
		// at the wrong place.
		const stored = result.data.fontRefPx;
		const latched = rec.fontRefPx;
		let reframed = false;
		if (stored !== undefined && latched !== undefined && stored > 0 && latched > 0 && stored !== latched) {
			const savedIds = new Set(result.data.strokes.map((stroke) => stroke.id));
			const scaled = rec.strokes.filter((stroke) => rec.localStrokeIds.has(stroke.id) && !savedIds.has(stroke.id));
			scaleKept(rec, scaled, stored / latched);
			if (scaled.length > 0) reframed = true;
			reframeGroups(rec, scaled, stored / latched);
			rec.fontRefPx = stored;
		}
		// The remote page owns saved order and unchanged cached IDs. Only an
		// actual session operation may override its copy of an ID; a missing
		// locally changed ID is a deletion. Cached strokes absent remotely do
		// not resurrect. New local ink follows the remote ink in session order.
		const local = new Map(rec.strokes.map((stroke) => [stroke.id, stroke]));
		// Except a piece this session's eraser cut: it stands where the stroke it was cut from stands in the file's order,
		// under the strokes drawn across that stroke, the pieces of one stroke in the order the cut left them. A piece cut
		// again follows the nearest stroke it came from that the file holds; with none there it follows the remote ink.
		const fileIds = new Set(result.data.strokes.map((stroke) => stroke.id));
		// This note's version wins over the file's for a stroke it changed and no save seen landed holds (cut, erased,
		// moved or reshaped, an undone cut included), and for a member of an attached group it changed so: when the file
		// no longer holds that stroke, the other side cut or erased it too, and the file's pieces of it are not taken, or
		// its line would be drawn twice. This note's version stands where the first of those pieces stood.
		// A stroke this note drew or changed whose change a landed save put in the file is the file's again: present, the
		// file's version stands. A change whose save is queued, failed or replaced in the queue stays this note's, with the
		// version it changed: "saved" is one line, the save seen landed. Asked first, so a save seen landed at this read is.
		takeLandedChanges(rec, this.host.sidecarLanded?.bind(this.host));
		const inFile = (id: string): boolean => changeSaved(rec, id);
		const pending = unsavedChanges(rec);
		const handed = handedIds(rec);
		const notSaved = (id: string): boolean => (pending?.has(id) ?? false) || handed.has(id);
		// Every version the other side may hold of a stroke this note changed: before each change not yet handed or handed
		// to a save not seen landed, and before each change a landed save put in the file.
		const mine = new Map<string, InkStroke[]>();
		const addMine = (id: string, was: InkStroke): void => {
			const list = mine.get(id);
			if (list) list.push(was);
			else mine.set(id, [was]);
		};
		for (const [id, was] of pending ?? []) if (was && !fileIds.has(id)) addMine(id, was);
		for (const [id, was] of handedBefore(rec)) if (rec.localStrokeIds.has(id) && !fileIds.has(id)) addMine(id, was);
		// And each version a landed save put in the file, of every stroke this note changed and holds as its own that the file
		// lacks: one an undo brought back has no before-copy, the undo under the lock or handed to a save replaced in the queue.
		const landedOf = new Set([...(pending?.keys() ?? []), ...handed, ...mine.keys()]);
		for (const id of landedOf) if (rec.localStrokeIds.has(id) && !fileIds.has(id)) for (const was of landedVersions(rec, id)) addMine(id, was);
		if (loadedPage && rec.attachments !== undefined) {
			const changed = groupChangedHere(rec);
			for (const g of [...(loadedPage.attachments ?? []), ...rec.attachments]) {
				if (isOpaqueAttachment(g) || !changed(g.id)) continue;
				for (const id of g.strokeIds) {
					const held = local.get(id);
					if (held && !fileIds.has(id) && !notSaved(id) && !inFile(id)) addMine(id, held);
				}
			}
		}
		const own = (id: string): boolean => local.has(id) || notSaved(id) || rec.localStrokeIds.has(id);
		// The other side may have moved its pieces of a stroke after its cut: a moved piece is that stroke's too. Asked only
		// on the walk below, where a yes drops this note's own version and the file's ink stays; never where this note's
		// version wins, since there a yes takes the file's stroke away, and a paste of a piece is shaped as a moved piece.
		// Not a stroke that is a piece, unmoved, of a stroke this note holds or of a version of it a landed save put in the
		// file: that stroke's piece it is, never a moved piece of another (an evenly drawn run shifted along itself still fits).
		const cutOfHeld = new Map<string, boolean>();
		const movedFrom = (s: InkStroke, was: InkStroke): boolean => {
			if (!movedPieceOf(s, was)) return false;
			let held = cutOfHeld.get(s.id);
			if (held === undefined) {
				held = [...local.values()].some((h) => pieceOf(s, h) || landedVersions(rec, h.id).some((v) => pieceOf(s, v)));
				cutOfHeld.set(s.id, held);
			}
			return !held;
		};
		const remainOf = new Map<string, string>();
		if (mine.size > 0) {
			for (const saved of result.data.strokes) {
				if (own(saved.id)) continue;
				const source = [...mine].find(([, versions]) => versions.some((was) => pieceOf(saved, was)));
				if (source) remainOf.set(saved.id, source[0]);
			}
		}
		// A stroke whose change a landed save put in the file, and which the file no longer holds, is dropped only where the
		// file shows the other side's act on it: a piece of a version of it, or of the stroke a cut here took it from, or
		// that stroke whole. With none the other side's page never held it, or erased it whole, and the two cannot be told
		// apart: it stays this note's, once.
		const others = result.data.strokes.filter((s) => !own(s.id));
		const actedOn = new Map<string, boolean>();
		const dropped = (id: string): boolean => {
			if (!inFile(id) || fileIds.has(id)) return false;
			let hit = actedOn.get(id);
			if (hit !== undefined) return hit;
			hit = false;
			const walked = new Set<string>();
			for (let x: string | undefined = id; x !== undefined && !walked.has(x) && !hit; x = cutSource(rec, x)) {
				walked.add(x);
				if (x !== id && fileIds.has(x)) hit = true;
				for (const was of [local.get(x), ...landedVersions(rec, x)]) if (was && others.some((s) => pieceOf(s, was) || movedFrom(s, was))) hit = true;
			}
			actedOn.set(id, hit);
			return hit;
		};
		const anchored = new Set(remainOf.values());
		const cutPieces = new Map<string, InkStroke[]>();
		for (const stroke of rec.strokes) {
			if (fileIds.has(stroke.id) || !rec.localStrokeIds.has(stroke.id) || dropped(stroke.id)) continue;
			let source = cutSource(rec, stroke.id);
			if (source === undefined) continue;
			const walked = new Set<string>();
			while (source !== undefined && !fileIds.has(source) && !anchored.has(source) && !walked.has(source)) {
				walked.add(source);
				source = cutSource(rec, source);
			}
			if (source === undefined || !(fileIds.has(source) || anchored.has(source))) continue;
			const list = cutPieces.get(source);
			if (list) list.push(stroke);
			else cutPieces.set(source, [stroke]);
		}
		const merged: InkStroke[] = [];
		const seen = new Set<string>();
		for (const saved of result.data.strokes) {
			if (seen.has(saved.id)) continue;
			seen.add(saved.id);
			const source = remainOf.get(saved.id);
			if (source !== undefined) {
				// The other side's piece of a stroke this note changed: this note's version goes here, once.
				if (seen.has(source)) continue;
				seen.add(source);
				const held = local.get(source);
				if (held) merged.push(held);
				for (const piece of cutPieces.get(source) ?? []) {
					merged.push(piece);
					seen.add(piece.id);
				}
				continue;
			}
			const stroke = rec.localStrokeIds.has(saved.id) && !inFile(saved.id) ? local.get(saved.id) : saved;
			if (stroke) merged.push(stroke);
			for (const piece of cutPieces.get(saved.id) ?? []) {
				merged.push(piece);
				seen.add(piece.id);
			}
		}
		for (const stroke of rec.strokes) {
			if (!seen.has(stroke.id) && ((rec.localStrokeIds.has(stroke.id) && !dropped(stroke.id)) || mine.has(stroke.id))) {
				merged.push(stroke);
				seen.add(stroke.id);
			}
		}
		rec.strokes = merged;
		// The note's file read for the first time under this record: a list set while the read was out stands beside the
		// file's groups, never over them.
		if (loadedPage === null) firstReadMerge(rec);
		return result.data.strokes.length > 0 || reframed;
	}

	/** Capture only an in-memory identity; this never claims or loads a note. */
	function captureHistoryIdentity(this: InlineInkStore, path: string): symbol {
		return this.record(path).historyIdentity;
	}

	/** A removed record cannot resolve, even if its path or durable id is reused. */
	function pathForHistoryIdentity(this: InlineInkStore, identity: symbol): string | null {
		for (const [path, rec] of this.byPath) {
			if (rec.historyIdentity === identity) return path;
		}
		return null;
	}

	/** The note's record takes a new identity: every ink step recorded on it so far resolves to nothing. */
	function renewHistoryIdentity(this: InlineInkStore, path: string): void {
		const rec = this.byPath.get(path);
		if (rec) rec.historyIdentity = Symbol("inline ink history");
	}

	/** The page id the session knows for this note (post-load/claim), if any. */
	function pageIdOf(this: InlineInkStore, path: string): string | null {
		return this.byPath.get(path)?.pageId ?? null;
	}

	/**
	 * Where the note carrying this page id lives NOW, or null.
	 *
	 * The inverse of pageIdOf, and the reason ops carry an identity: a rename
	 * re-keys this map, so an op recorded before it names a path nothing
	 * lives at. A scan, because renames and undos are not hot paths and the
	 * map holds only notes this session has touched.
	 */
	function pathForPageId(this: InlineInkStore, pageId: string): string | null {
		for (const [path, rec] of this.byPath) {
			if (rec.pageId === pageId) return path;
		}
		return null;
	}

	/** Fail-closed flag: the persisted payload was unreadable (see NoteRecord). */
	function isDamagedLocked(this: InlineInkStore, path: string): boolean {
		return this.byPath.get(path)?.damagedLocked ?? false;
	}

	/**
	 * Whether this note's ink may be deleted, and on what terms.
	 *
	 * A DISCRIMINATOR, not a boolean, because the four states are four
	 * different actions and a caller that rounds them together produces the
	 * defect this exists to fix: a note whose save lock silently drops every
	 * write, told that a copy was kept.
	 *
	 * - `ready`    the ordinary writable note.
	 * - `damaged`  the EXISTING intentional session-only branch. The file on
	 *              disk is the artifact being protected, the wipe writes
	 *              nothing there, and only session strokes clear. Kept
	 *              distinct rather than folded into `blocked`.
	 * - `blocked`  a lock under which `snapshot()` refuses, so nothing this
	 *              command does can reach disk.
	 * - `unknown`  no record, no host, or no page id: nothing to say.
	 *
	 * FUTURE AND DUPLICATE TAKE PRECEDENCE OVER DAMAGED, deliberately: a note
	 * can carry both, and the session-only branch is only correct when the
	 * damage is the ONLY reason the write would not land.
	 *
	 * `legacy` is reported as blocked alongside them. The 17:22 ruling
	 * names future and duplicate explicitly and does not name legacy; it is
	 * included here because `snapshot()` refuses for it identically, so the
	 * write dies in exactly the same place - and because a legacy note's
	 * saved ink never reaches memory at all (`adoptSidecar` returns before the
	 * merge), which makes a "copy is kept" claim about it doubly untrue. Named
	 * in the handback as an extension beyond the literal ruling rather than
	 * folded in silently.
	 */
	function deleteAllReadiness(this: InlineInkStore, path: string): InlineDeleteReadiness {
		const rec = this.byPath.get(path);
		if (!rec || !this.host) return { kind: "unknown" };

		// KNOWN LOCKS ARE ANSWERED BEFORE MISSING IDENTITY, and the order is
		// the point rather than a tidy-up. A future-locked or duplicate-locked
		// record that has no page id yet is a REACHABLE state, and testing the
		// id first reported it as `unknown` - collapsing a lock this store
		// already knows about into "we know nothing", and losing the typed
		// reason a refusal is supposed to be able to name.
		if (rec.futureLocked) return { kind: "blocked", lock: "future" };
		if (rec.duplicateLocked) return { kind: "blocked", lock: "duplicate" };
		if (rec.legacyLocked) return { kind: "blocked", lock: "legacy" };

		if (!rec.pageId) return { kind: "unknown" };

		// SETTLED, OR NOTHING. A record still loading, claiming or reloading
		// can qualify as ready and then change under the command's own awaits,
		// and the two ends of this command do not even read the same list:
		// `captureDeleteAll` certifies RAW `rec.strokes`, while the clear runs
		// through `strokes(path)`, which filters to local ids while `reloading`.
		//
		// The dangerous shape is the EMPTY one. An unsettled record holds no
		// strokes in memory yet its sidecar can be full of ink, so a capture
		// taken there is empty - and an empty capture is exactly the case the
		// command lets past its backup verification, on the reasoning that
		// there was nothing to preserve. That reasoning is only true once the
		// record is settled; before that it is "I have not looked", which is
		// the fail-open shape: could-not-preserve read as nothing-to-preserve.
		if (
			rec.load !== "yes" ||
			rec.loadInFlight !== null ||
			rec.claimInFlight !== null ||
			rec.reloading
		) {
			return { kind: "unsettled" };
		}

		// A lock from a read that threw is not damage: the file may be healthy,
		// so the session-only clear that damage allows would discard ink the
		// user was told is only waiting to be saved. Refuse instead.
		if (rec.damagedLocked && (rec.damageSilent || rec.transientNoticed)) {
			return { kind: "blocked", lock: "transient" };
		}
		if (rec.damagedLocked) return { kind: "damaged" };
		return { kind: "ready" };
	}

	/**
	 * An immutable, ordered record of exactly the ink a delete-all would
	 * destroy, taken synchronously before any await.
	 *
	 * INCLUDES EACH TARGETED STROKE'S `unknownByObject` ENTRY. A stroke's
	 * forward-compatible keys are content this command is about to destroy
	 * just as much as its points are, and they are not carried on the stroke
	 * object - they sit beside it on the page, keyed by id. Comparing only
	 * `page.strokes` would certify a backup that had dropped them.
	 *
	 * Deep-copied through the same helper the adoption route uses, because the
	 * record's stroke objects are LIVE - `moveStrokes` translates them in
	 * place - so a shallow capture would silently follow the ink it is
	 * supposed to be a fixed record of.
	 */
	function captureDeleteAll(this: InlineInkStore, path: string): InlineDeleteCapture | null {
		const rec = this.byPath.get(path);
		if (!rec || !rec.pageId) return null;
		// Line anchors as a write leaves them, so the codec's fold changes nothing after this.
		settleLineAnchors();
		const unknown = rec.basePage?.unknownByObject ?? {};
		const targets: InlineDeleteTarget[] = rec.strokes.map((s) => ({
			stroke: deepCopy(s),
			unknown: unknown[s.id] ? deepCopy(unknown[s.id]!) : null,
		}));
		return {
			path,
			pageId: rec.pageId,
			identity: rec.historyIdentity,
			generation: rec.mutationGeneration,
			targets,
		};
	}

	/**
	 * Does the note RIGHT NOW hold exactly the ink the capture recorded?
	 *
	 * EXACT AND UNROUNDED, on purpose. This is the post-await qualification,
	 * and its job is to refuse when anything changed while the backup ran -
	 * including a change too small for the persisted codec to represent. A
	 * comparison at saved precision would call a sub-codec edit "unchanged"
	 * and clear ink the backup does not describe.
	 *
	 * AND THE GENERATION IS CHECKED ALONGSIDE THE CONTENT, not instead of it.
	 * The two catch opposite things and neither is redundant: the counter
	 * catches remove-and-re-add of identical ink, which compares equal because
	 * it IS equal; the content comparison catches a held stroke reference
	 * mutated in place, which leaves the counter alone. A guard that kept only
	 * one of them would pass exactly the case the other exists for.
	 */
	function currentMatchesCapture(this: InlineInkStore, capture: InlineDeleteCapture): boolean {
		const rec = this.byPath.get(capture.path);
		if (!rec || rec.pageId !== capture.pageId) return false;
		if (rec.historyIdentity !== capture.identity) return false;
		if (rec.mutationGeneration !== capture.generation) return false;
		const now = this.captureDeleteAll(capture.path);
		if (!now) return false;
		return JSON.stringify(now.targets) === JSON.stringify(capture.targets);
	}

	/**
	 * Does `page`, read back from the artifact `preserve` actually returned,
	 * contain the captured ink?
	 *
	 * AT PERSISTED PRECISION, and that asymmetry with the check above is the
	 * point: the trash copy is an ordinary save, so the only honest question
	 * is whether it holds what an ordinary save of the capture would have
	 * held. Comparing the raw capture against saved bytes would refuse every
	 * correct backup for rounding the codec is supposed to do.
	 *
	 * Payloads, not ids or counts: the capture is put through the real codec
	 * and the results compared whole, including each stroke's unknown keys.
	 *
	 * `raw` IS THE ARTIFACT'S OWN JSON, and it is what stops this refusing
	 * correct backups forever. `preserve` copies the sidecar's BYTES, while the
	 * capture is memory - and memory came from a parser that could invent values
	 * for fields the file omits (it stamped a missing `createdAt` with
	 * `Date.now()` before the fallback became a fixed 0). Memory then held the value stamped when the
	 * note opened, the readback held the value stamped at delete time, and no
	 * amount of round-tripping brought those together: the difference was WHEN
	 * each was invented, not how many times it was encoded. Measured, not
	 * assumed - putting both sides through one more codec pass leaves the case
	 * failing exactly as it did.
	 *
	 * So an INVENTED field the artifact does not carry is not compared. It
	 * cannot have been lost by a byte copy of a file that never held it, and a
	 * restore will re-invent it exactly as the open did. Everything else is
	 * compared in full, and a field the artifact DOES carry is compared even
	 * when it is one of these.
	 *
	 * ONLY `PARSER_INVENTED_STROKE_FIELDS` IS SKIPPED, deliberately, rather
	 * than every key the file happens to lack. The file and memory do not share
	 * a vocabulary - a v1 sidecar stores `pts` where this build writes `ptsd`,
	 * and neither is the in-memory `points` - so "skip what the artifact does
	 * not name" would drop a stroke's whole geometry on an older file and call
	 * an empty copy a match.
	 *
	 * Omitting `raw` compares everything, which is the correct answer for a
	 * caller that has no artifact text to speak for.
	 */
	function backupMatchesCapture(this: InlineInkStore, capture: InlineDeleteCapture, page: PageData, raw?: unknown): boolean {
		if (page.surface !== "inline") return false;
		if (page.pageId !== capture.pageId) return false;
		const asSaved = this.throughCodec(capture);
		if (asSaved === null) return false;
		const absent = inventedFieldsIn(raw);
		const got = page.strokes.map((s) => ({
			stroke: s,
			unknown: page.unknownByObject?.[s.id] ?? null,
		}));
		if (got.length !== asSaved.length) return false;
		return got.every((entry, i) => {
			const drop = absent?.get(entry.stroke.id);
			return (
				JSON.stringify(withoutFields(entry, drop)) ===
				JSON.stringify(withoutFields(asSaved[i], drop))
			);
		});
	}

	/** True when `page` fails the backup check and passes it with every stroke's line anchor set aside on both sides. */
	function backupDiffersInAnchorsOnly(this: InlineInkStore, capture: InlineDeleteCapture, page: PageData, raw?: unknown): boolean {
		if (this.backupMatchesCapture(capture, page, raw)) return false;
		const bare = {
			...capture,
			targets: capture.targets.map((t) => ({ stroke: withoutAnchor(t.stroke), unknown: t.unknown })),
		};
		return this.backupMatchesCapture(bare, { ...page, strokes: page.strokes.map(withoutAnchor) }, raw);
	}

	/** The capture as the ordinary persisted codec would have written it. */
	function throughCodec(this: InlineInkStore, capture: InlineDeleteCapture): unknown[] | null {
		try {
			const page = emptyPage(capture.pageId);
			page.surface = "inline";
			page.strokes = capture.targets.map((t) => t.stroke);
			for (const t of capture.targets) {
				if (t.unknown) page.unknownByObject[t.stroke.id] = t.unknown;
			}
			const round = parsePage(serializePage(page), capture.pageId);
			if (round.damaged) return null;
			return round.data.strokes.map((s) => ({
				stroke: s,
				unknown: round.data.unknownByObject?.[s.id] ?? null,
			}));
		} catch (err) {
			console.error("[handwriting] could not round-trip the delete-all capture", err);
			return null;
		}
	}

	/**
	 * Is this note a Handwriting page, meaning it carries spatial state? True when the
	 * session has strokes or an id for it, or the note's frontmatter already
	 * carries a `handwriting-page-id` (cheap metadata read, no file I/O). Drives
	 * presentation only (the `handwriting-page` class); never mutates anything.
	 */
	function isHandwritingPage(this: InlineInkStore, path: string): boolean {
		const rec = this.byPath.get(path);
		if (rec && (rec.strokes.length > 0 || rec.pageId)) return true;
		return (this.host?.readPageId(path) ?? null) !== null;
	}

export function installInlineInkStoreLoad(proto: InlineInkStore): void {
	installMethods(proto, {
		isLoaded,
		ensureLoaded,
		refreshOnReopen,
		loadRecord,
		trackLoad,
		retryDamaged,
		holdUnreadQuietly,
		adoptSidecar,
		captureHistoryIdentity,
		pathForHistoryIdentity,
		renewHistoryIdentity,
		pageIdOf,
		pathForPageId,
		isDamagedLocked,
		deleteAllReadiness,
		captureDeleteAll,
		currentMatchesCapture,
		backupMatchesCapture,
		backupDiffersInAnchorsOnly,
		throughCodec,
		isHandwritingPage,
	});
}
