import { adoptImages, imagesDirty, imagesOf } from "../images/NoteImageStore";
import { InkStroke, settleLineAnchors } from "../ink/Stroke";
import { emptyPage, PageData, parsePage, serializePage } from "../model/PageData";
import { installMethods } from "./InstallMethods";
import { changeSaved, cutReadFor, cutSource, handedBefore, handedIds, landedVersions, scaleKept, takeLandedChanges, unsavedChanges } from "./InlineInkStoreCommit";
import { RESOLVED_NOTICE, retryCopyWhenOpened, beforeAdoption, holdFirstAbsence, owesClear, firstReadMerge, groupChangedHere, healOwedMerge, pathNow, shownBeforeRead, tellWhatTheReadChanged } from "./InlineInkStorePersist";
import { traceHeldRead } from "../diag/NoteTraceRows";
import { isOpaqueAttachment } from "./InkAttachments";
import { takeColumnRef } from "../ink/ColumnRef";
import { rawBlockPlaces } from "../blocks/BlockPlaceSave";
import { choicesKeyOf, inkFingerprint, type InlineDeleteCapture, type InlineDeleteReadiness, type InlineDeleteTarget, type NoteRecord, PARSER_INVENTED_STROKE_FIELDS, type InlineInkStore } from "./InlineInkStore";
import { linesRead, linesWait, textForLines } from "./MovedLines";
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
		adoptSidecar(rec: NoteRecord, id: string, current?: () => boolean): Promise<boolean>;
		captureHistoryIdentity(path: string): symbol;
		pathForHistoryIdentity(identity: symbol): string | null;
		renewHistoryIdentity(path: string): void;
		retireHistoryIdentity(identity: symbol): void;
		historyIdentityRetired(identity: symbol): boolean;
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

const TRANSIENT_SILENCE_MS = 60_000;

const NEAR = 0.02;

function pieceOf(piece: InkStroke, f: InkStroke): boolean {
	if (piece.createdAt !== f.createdAt || piece.tool !== f.tool || piece.color !== f.color || piece.width !== f.width) return false;
	const p = piece.points, q = f.points;
	if (p.length < 2 || q.length < 2) return false;
	if (p.length === q.length && p.every((pt, i) => near(pt, q[i]!))) return false;
	const inner = p.slice(1, -1);
	if (inner.length === 0) {
		for (let i = 0; i < q.length - 1; i++) if (onSegment(p[0]!, q[i]!, q[i + 1]!) && onSegment(p[1]!, q[i]!, q[i + 1]!)) return true;
		return false;
	}
	for (let k = 1; k + inner.length < q.length; k++) {
		if (!inner.every((pt, j) => near(pt, q[k + j]!))) continue;
		if (onSegment(p[0]!, q[k - 1]!, q[k]!) && onSegment(p[p.length - 1]!, q[k + inner.length - 1]!, q[k + inner.length]!)) return true;
	}
	return false;
}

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

export function cutPair(parent: InkStroke, left: InkStroke, right: InkStroke, sampleEnds = false): boolean {
	const points = parent.points, a = left.points, b = right.points;
	const end = a.length - 1, start = points.length - b.length + 1;
	if (end < 1 || b.length < 2 || end > start || left.id === right.id) return false;
	const style = (s: InkStroke) => [s.createdAt, s.tool, s.color, s.width, s.widthMode, s.pressureProfile,
		s.pressureSensitivity, s.gen, s.device, s.page, sampleEnds ? undefined : s.lineAnchor];
	const key = JSON.stringify(style(parent));
	if (JSON.stringify(style(left)) !== key || JSON.stringify(style(right)) !== key) return false;
	type Point = InkStroke["points"][number];
	const exact = (p: Point, q: Point) => p.x === q.x && p.y === q.y && p.t === q.t &&
		p.pressure === q.pressure && p.tiltX === q.tiltX && p.tiltY === q.tiltY;
	if (!a.slice(0, -1).every((p, i) => exact(p, points[i]!)) ||
		!b.slice(1).every((p, i) => exact(p, points[start + i]!))) return false;
	const place = (p: Point, from: Point, to: Point): [number, number] | undefined => {
		if (!sampleEnds && [from, to].some(q => q.x === p.x && q.y === p.y)) return undefined;
		let low = 0, high = 1;
		for (const [at, was, next, half] of [[p.x, from.x, to.x, 0.005], [p.y, from.y, to.y, 0.005],
			[p.pressure, from.pressure, to.pressure, 0.0005], [p.t, from.t, to.t, 0.5]] as const) {
			const way = next - was, off = at - was, room = half + 1e-9;
			if (way === 0 && Math.abs(off) > room) return undefined;
			if (way === 0) continue;
			low = Math.max(low, Math.min((off - room) / way, (off + room) / way));
			high = Math.min(high, Math.max((off - room) / way, (off + room) / way));
		}
		return low <= high && p.tiltX === from.tiltX && p.tiltY === from.tiltY ? [low, high] : undefined;
	};
	const u = place(a[end]!, points[end - 1]!, points[end]!);
	const v = place(b[0]!, points[start - 1]!, points[start]!);
	return u !== undefined && v !== undefined && end + u[0] < start + v[1];
}

function deepCopy<T>(value: T): T {
	return typeof structuredClone === "function"
		? structuredClone(value)
		: (JSON.parse(JSON.stringify(value)) as T);
}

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

function withoutAnchor(stroke: InkStroke): InkStroke {
	const { lineAnchor: _anchor, ...rest } = stroke;
	return rest;
}

function inkOnly(stroke: InkStroke): string {
	return JSON.stringify({ ...withoutAnchor(stroke), points: stroke.points });
}

function withoutFields(entry: unknown, drop: Set<string> | undefined): unknown {
	if (!drop || drop.size === 0) return entry;
	const { stroke, unknown } = entry as { stroke: InkStroke; unknown: unknown };
	const kept = { ...(stroke as unknown as Record<string, unknown>) };
	for (const field of drop) delete kept[field];
	return { stroke: kept, unknown };
}


	function isLoaded(this: InlineInkStore, path: string): boolean {
		const rec = this.byPath.get(path);
		return rec !== undefined && rec.load === "yes" && !rec.damagedLocked;
	}

	async function ensureLoaded(this: InlineInkStore, path: string, paneAsks = false): Promise<boolean> {
		this.gainedPageId(path);
		const rec = this.record(path);
		if (paneAsks && rec.duplicateLocked) retryCopyWhenOpened(rec);
		if (!this.host) return false;
		if (rec.load === "loading") return rec.loadInFlight ?? false;
		if (rec.load === "yes" && rec.damagedLocked) {
			const before = shownBeforeRead(this, path, rec);
			let changed: boolean;
			try {
				changed = await this.retryDamaged(rec);
			} catch (err) {
				const now = pathNow(this, path, rec);
				traceHeldRead(rec.damagedLocked, false, before.ref, now === null ? null : this.fontRefPx(now), { ink: false, reread: false });
				throw err;
			}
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
		const now = pathNow(this, path, rec);
		if (now !== null) tellWhatTheReadChanged(this, now, rec, before);
		return changed;
	}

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
		const admitted = (): boolean => rec.mutationGeneration === generation && this.pageIdOf(path) === id &&
			!host.hasQueuedWrite?.(id) && (host.panesQuiet?.(path) ?? true);
		if (!changed || this.byPath.get(path) !== rec || !admitted()) return false;
		const before = shownBeforeRead(this, path, rec);
		const adopted = await this.adoptExternal(path, admitted);
		if (adopted.outcome !== "adopted") return false;
		const now = pathNow(this, path, rec);
		if (now !== null) tellWhatTheReadChanged(this, now, rec, before, adopted.changed);
		return adopted.changed;
	}

	function loadRecord(this: InlineInkStore,
		path: string,
		rec: NoteRecord,
		fallback?: Pick<NoteRecord, "basePage">
	): Promise<boolean> {
		const finish = (changed: boolean): boolean => {
			if (fallback && rec.basePage === null) {
				rec.basePage = fallback.basePage;
				changed = rec.strokes.length > 0 || imagesOf(rec).length > 0;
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
				console.error("[handwriting] ink file load rejected", err);
				this.holdUnreadQuietly(rec);
				finish(false);
				throw err;
			}
		});
	}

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

	async function retryDamaged(this: InlineInkStore, rec: NoteRecord): Promise<boolean> {
		if (!this.host || !rec.pageId) return false;
		rec.load = "loading";
		rec.damagedLocked = false;
		const id = rec.pageId;
		const loaded = rec.basePage;
		const unloaded = loaded === null;
		const shownBefore = unloaded ? JSON.stringify(rec.attachments ?? []) : null;
		let changed = await this.trackLoad(rec, async () => {
			const before = inkFingerprint(rec.strokes);
			let c: boolean;
			try {
				c = await this.adoptSidecar(rec, id);
				if (owesClear(rec) && !rec.lastAdoptFound) holdFirstAbsence(rec);
			} catch (err) {
				this.holdUnreadQuietly(rec);
				rec.load = "yes";
				throw err;
			}
			rec.load = "yes";
			return c || inkFingerprint(rec.strokes) !== before;
		});
		if (!rec.damagedLocked && !rec.legacyLocked && !rec.futureLocked) {
			const told = !rec.damageSilent;
			const freed = !rec.noticed && owesClear(rec);
			rec.damageSilent = false;
			rec.transientSince = null;
			rec.transientNoticed = false;
			rec.noticed = false;
			if (told) this.host.notify(
				freed ? RESOLVED_NOTICE : rec.lastAdoptFound
					? tl("Handwriting: this note's ink file is readable again. The saved ink is restored and saving is back on.")
					: tl("Handwriting: this note's damaged ink file is gone. The note starts fresh, and saving is back on.")
			);
			const owed = healOwedMerge(rec, loaded);
			if (owed === null && unloaded && rec.lastAdoptFound && rec.basePage !== null) {
				if (JSON.stringify(rec.attachments ?? rec.basePage.attachments ?? []) !== shownBefore) changed = true;
			}
			if (owed === null ? rec.strokes.length > 0 || imagesDirty(rec) || rec.localStrokeIds.size > 0 : owed) this.schedule(rec);
		}
		return changed;
	}

	function holdUnreadQuietly(this: InlineInkStore, rec: NoteRecord): void {
		rec.damagedLocked = true;
		const now = Date.now();
		if (rec.transientSince === null) rec.transientSince = now;
		if (!rec.transientNoticed) {
			rec.damageSilent = true;
			if (now - rec.transientSince >= TRANSIENT_SILENCE_MS) this.noticeTransient(rec);
		}
	}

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

	async function adoptSidecar(this: InlineInkStore, rec: NoteRecord, id: string, current?: () => boolean): Promise<boolean> {
		if (!this.host) return false;
		const text = linesWait(id) ? await textForLines(this, rec) : null;
		const result = await this.host.loadSidecar(id);
		if (current && !current()) return false;
		rec.lastAdoptFound = result !== null;
		if (!result) return false;
		if (result.damaged && result.transient) {
			this.holdUnreadQuietly(rec);
			return false;
		}
		if (result.damaged) {
			rec.damagedLocked = true;
			rec.damageSilent = false;
			rec.transientSince = null;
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
			rec.legacyLocked = true;
			return false;
		}
		if (result.futureVersion !== undefined) {
			rec.futureLocked = true;
			if (result.data.strokes.length === 0 && result.data.images.length === 0) return false;
		}
		if (result.futureVersion === undefined) linesRead(this, pathNow(this, "", rec) ?? "", rec, id, result.data, text);
		const confirmed = cutReadFor(rec, this.host);
		const origin = beforeAdoption(this, rec);
		const choicesBefore = choicesKeyOf(rec);
		const loadedPage = rec.basePage;
		adoptImages(rec, result.data.images);
		rec.basePage = result.data;
		takeColumnRef(rec, result.data);
		if (choicesKeyOf(rec) !== choicesBefore) this.emitChoicesOf(rec);
		if (rec.blockPlaces === undefined && (rawBlockPlaces(loadedPage).length || rawBlockPlaces(result.data).length)) this.emitBlockPlacesOf(rec);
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
		const local = new Map(rec.strokes.map((stroke) => [stroke.id, stroke]));
		const fileIds = new Set(result.data.strokes.map((stroke) => stroke.id));
		takeLandedChanges(rec, this.host.sidecarLanded?.bind(this.host));
		const inFile = (id: string): boolean => changeSaved(rec, id);
		const pending = unsavedChanges(rec);
		const handed = handedIds(rec);
		const notSaved = (id: string): boolean => (pending?.has(id) ?? false) || handed.has(id);
		const mine = new Map<string, InkStroke[]>();
		const addMine = (id: string, was: InkStroke): void => {
			const list = mine.get(id);
			if (list) list.push(was);
			else mine.set(id, [was]);
		};
		for (const [id, was] of pending ?? []) if (was && !fileIds.has(id)) addMine(id, was);
		for (const [id, was] of handedBefore(rec)) if (rec.localStrokeIds.has(id) && !fileIds.has(id)) addMine(id, was);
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
		const plausible = new Map<number, Set<InkStroke>>();
		const include = (stroke: InkStroke) => {
			const bucket = plausible.get(stroke.createdAt);
			if (bucket) bucket.add(stroke);
			else plausible.set(stroke.createdAt, new Set([stroke]));
		};
		if (mine.size || rec.localStrokeIds.size) {
			for (const stroke of loadedPage?.strokes ?? []) include(stroke);
			for (const stroke of rec.strokes) if (!notSaved(stroke.id) || !cutSource(rec, stroke.id)) include(stroke);
			for (const versions of mine.values()) for (const stroke of versions) include(stroke);
			for (const id of rec.localStrokeIds) for (const was of landedVersions(rec, id)) include(was);
		}
		const descendsFrom = (child: string, ancestor: string): boolean => {
			const seen = new Set<string>();
			for (let x: string | undefined = child; x !== undefined; x = cutSource(rec, x)) {
				if (seen.has(x)) return false;
				seen.add(x);
			}
			return seen.has(ancestor);
		};
		const unambiguous = (piece: InkStroke, id: string): boolean => {
			let alternative: string | undefined;
			for (const other of plausible.get(piece.createdAt) ?? []) {
				if (other.id === id || other.id === alternative || !pieceOf(piece, other)) continue;
				if (alternative !== undefined) return false;
				alternative = other.id;
			}
			if (alternative === undefined) return true;
			if (!local.has(id) || local.has(alternative) || fileIds.has(alternative)) return false;
			if (inFile(id) && landedVersions(rec, alternative).length && descendsFrom(id, alternative)) return true;
			return notSaved(id) && notSaved(alternative) && mine.has(alternative) &&
				landedVersions(rec, id).length > 0 && descendsFrom(alternative, id);
		};
		const remainOf = new Map<string, string>();
		if (mine.size > 0) {
			for (const saved of result.data.strokes) {
				if (own(saved.id)) continue;
				const source = [...mine].find(([id, versions]) => versions.some((was) => pieceOf(saved, was)) && unambiguous(saved, id));
				if (source) remainOf.set(saved.id, source[0]);
			}
		}
		const others = result.data.strokes.filter((s) => !own(s.id));
		const recutLeaf = (id: string): boolean => {
			const leaf = local.get(id), cut = cutSource(rec, id);
			if (!leaf || cut === undefined || cutSource(rec, cut) === undefined ||
				!rec.strokes.some(s => s.id !== id && cutSource(rec, s.id) === cut && fileIds.has(s.id))) return false;
			if (!confirmed(leaf) || mine.has(id) || notSaved(id) || landedVersions(rec, id).length) return false;
			const chain = new Set<string>();
			for (let parent = cutSource(rec, id); parent !== undefined; parent = cutSource(rec, parent)) {
				if (chain.has(parent) || local.has(parent) || fileIds.has(parent) || !inFile(parent) ||
					notSaved(parent)) return false;
				const versions = landedVersions(rec, parent), was = versions.at(-1);
				if (!was) return false;
				const same = versions.filter(v => v === was || inkOnly(v) === inkOnly(was));
				if (!same.some(confirmed)) {
					if (same.length !== versions.length || cutSource(rec, parent) !== undefined) return false;
					const root = loadedPage?.strokes.filter(s => s.id === parent);
					if (root?.length !== 1 || JSON.stringify(root[0]) !== JSON.stringify(was)) return false;
				}
				chain.add(parent);
			}
			const parts = others.filter(piece => pieceOf(piece, leaf));
			const [left, right] = parts;
			if (parts.length !== 2 || !left || !right) return false;
			const saved = parsePage(serializePage({ ...emptyPage(id), surface: "inline", strokes: [leaf] }), id).data.strokes[0];
			if (!saved || !cutPair(saved, left, right, true) ||
				result.data.strokes[result.data.strokes.indexOf(left) + 1] !== right ||
				parts.some(part => result.data.unknownByObject[part.id] || cutSource(rec, part.id) !== undefined ||
					landedVersions(rec, part.id).length || loadedPage?.strokes.some(s => s.id === part.id))) return false;
			return parts.every(piece => {
				const matches = new Set<string>();
				for (const candidate of plausible.get(piece.createdAt) ?? []) {
					if (candidate.id === id) continue;
					if (!chain.has(candidate.id) && candidate.points.length === piece.points.length &&
						candidate.tool === piece.tool && candidate.width === piece.width && candidate.color === piece.color &&
						candidate.points.every((p, i) => near(p, piece.points[i]!))) return false;
					if (!pieceOf(piece, candidate)) continue;
					if (!chain.has(candidate.id)) return false;
					matches.add(candidate.id);
				}
				return matches.size === chain.size;
			});
		};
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
				for (const was of [local.get(x), ...landedVersions(rec, x)]) if (was && others.some((s) => (pieceOf(s, was) || movedFrom(s, was)) && unambiguous(s, was.id))) hit = true;
			}
			if (!hit) hit = recutLeaf(id);
			actedOn.set(id, hit);
			return hit;
		};
		const anchored = new Set(remainOf.values());
		const cutPieces = new Map<string, InkStroke[]>();
		const heldOrder = origin?.strokes ?? loadedPage?.strokes ?? [];
		const heldIds = new Set(heldOrder.map(s => s.id));
		const vanished = new Map<string, InkStroke[]>();
		for (const stroke of rec.strokes) {
			if (fileIds.has(stroke.id) || !rec.localStrokeIds.has(stroke.id) || dropped(stroke.id)) continue;
			let source = cutSource(rec, stroke.id);
			if (source === undefined) continue;
			const walked = new Set<string>();
			let prior: string | undefined;
			while (source !== undefined && !fileIds.has(source) && !anchored.has(source) && !walked.has(source)) {
				if (prior === undefined && heldIds.has(source)) prior = source;
				walked.add(source);
				source = cutSource(rec, source);
			}
			if (source === undefined || !(fileIds.has(source) || anchored.has(source))) {
				if (prior !== undefined) {
					const run = vanished.get(prior);
					if (run) run.push(stroke);
					else vanished.set(prior, [stroke]);
				}
				continue;
			}
			const list = cutPieces.get(source);
			if (list) list.push(stroke);
			else cutPieces.set(source, [stroke]);
		}
		let merged: InkStroke[] = [];
		const seen = new Set<string>();
		for (const saved of result.data.strokes) {
			if (seen.has(saved.id)) continue;
			seen.add(saved.id);
			const source = remainOf.get(saved.id);
			if (source !== undefined) {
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
		if (vanished.size) {
			const positions = new Map<string, number>();
			const repeated = new Set<string>();
			for (const [i, stroke] of merged.entries()) {
				if (positions.has(stroke.id)) repeated.add(stroke.id);
				positions.set(stroke.id, i);
			}
			const spans = new Map<string, { start: number; end: number }>();
			for (const [id, pieces] of cutPieces) {
				if (!heldIds.has(id) || positions.has(id) || !pieces.length) continue;
				const start = positions.get(pieces[0]!.id);
				if (start === undefined || !pieces.every((piece, i) =>
					!repeated.has(piece.id) && merged[start + i] === piece && descendsFrom(piece.id, id))) continue;
				spans.set(id, { start, end: start + pieces.length });
			}
			if (vanished.size === 1) {
				const prior = heldOrder.findIndex(s => vanished.has(s.id));
				const neighbour = heldOrder[prior + 1];
				const run = prior >= 0 ? vanished.get(heldOrder[prior]!.id) : undefined;
				if (run && neighbour && !positions.has(neighbour.id) && !spans.has(neighbour.id) &&
					!fileIds.has(neighbour.id) && !rec.localStrokeIds.has(neighbour.id) && !notSaved(neighbour.id) &&
					!(origin ?? loadedPage)?.unknownByObject[neighbour.id]) {
					const possible = result.data.strokes.filter(s => s.createdAt === neighbour.createdAt &&
						s.color === neighbour.color && s.tool === neighbour.tool && s.width === neighbour.width);
					const [left, right] = possible;
					const fresh = (p: InkStroke) => !heldIds.has(p.id) && !own(p.id) && !repeated.has(p.id) &&
						!landedVersions(rec, p.id).length && cutSource(rec, p.id) === undefined && !result.data.unknownByObject[p.id];
					const start = left && positions.get(left.id);
					const possibleSource = (p: InkStroke, other: InkStroke) => pieceOf(p, other) ||
						(p.points.length === other.points.length && p.points.every((q, i) => near(q, other.points[i]!)));
					const sample = (p: InkStroke["points"][number]) => [p.x, p.y, p.t, p.pressure, p.tiltX, p.tiltY].join(",");
					const original = new Set(heldOrder[prior]!.points.map(sample));
					const crossing = new Set(run.flatMap(piece => piece.points.filter(p => original.has(sample(p))).map(p => p.x + "," + p.y)));
					const retained = (p: InkStroke["points"][number]) => crossing.has(p.x + "," + p.y);
					if (possible.length === 2 && left && right && start !== undefined && fresh(left) && fresh(right) &&
						merged[start] === left && merged[start + 1] === right && cutPair(neighbour, left, right) &&
						!heldOrder.slice(0, prior).some(s => (spans.get(s.id)?.end ?? ((positions.get(s.id) ?? -1) + 1)) > start) &&
						!heldOrder.slice(prior + 2).some(s => (spans.get(s.id)?.start ?? positions.get(s.id) ?? merged.length) < start + 2) &&
						!heldOrder.some(other => other !== neighbour && (possibleSource(left, other) || possibleSource(right, other))) &&
						(left.points.slice(0, -1).some(retained) || right.points.slice(1).some(retained))) {
						spans.set(neighbour.id, { start, end: start + 2 });
					}
				}
			}
			const ceiling = new Map<string, number>();
			let above = merged.length;
			for (let i = heldOrder.length - 1; i >= 0; i--) {
				const id = heldOrder[i]!.id;
				if (vanished.has(id)) ceiling.set(id, above);
				above = Math.min(above, positions.get(id) ?? spans.get(id)?.start ?? above);
			}
			const ordered: InkStroke[] = [];
			let below = 0, next = 0;
			for (const { id } of heldOrder) {
				const run = vanished.get(id);
				const upper = ceiling.get(id);
				if (run && upper !== undefined && (below === upper || (below < upper && upper < merged.length))) {
					while (next < upper) ordered.push(merged[next++]!);
					for (const piece of run) {
						ordered.push(piece);
						seen.add(piece.id);
					}
				}
				below = Math.max(below, spans.get(id)?.end ?? ((positions.get(id) ?? -1) + 1));
			}
			while (next < merged.length) ordered.push(merged[next++]!);
			merged = ordered;
		}
		for (const stroke of rec.strokes) {
			if (!seen.has(stroke.id) && ((rec.localStrokeIds.has(stroke.id) && !dropped(stroke.id)) || mine.has(stroke.id))) {
				merged.push(stroke);
				seen.add(stroke.id);
			}
		}
		rec.strokes = merged;
		if (loadedPage === null) firstReadMerge(rec);
		return result.data.strokes.length > 0 || result.data.images.length > 0 || !!loadedPage?.images.length || reframed;
	}

	const retiredIdentities = new WeakMap<InlineInkStore, Set<symbol>>();

	function captureHistoryIdentity(this: InlineInkStore, path: string): symbol {
		return this.record(path).historyIdentity;
	}

	function pathForHistoryIdentity(this: InlineInkStore, identity: symbol): string | null {
		for (const [path, rec] of this.byPath) {
			if (rec.historyIdentity === identity) return path;
		}
		return null;
	}

	function renewHistoryIdentity(this: InlineInkStore, path: string): void {
		const rec = this.byPath.get(path);
		if (!rec) return;
		this.retireHistoryIdentity(rec.historyIdentity);
		rec.historyIdentity = Symbol("inline ink history");
	}

	function retireHistoryIdentity(this: InlineInkStore, identity: symbol): void {
		let gone = retiredIdentities.get(this);
		if (!gone) retiredIdentities.set(this, gone = new Set<symbol>());
		gone.add(identity);
	}

	function historyIdentityRetired(this: InlineInkStore, identity: symbol): boolean {
		return retiredIdentities.get(this)?.has(identity) === true;
	}

	function pageIdOf(this: InlineInkStore, path: string): string | null {
		return this.byPath.get(path)?.pageId ?? null;
	}

	function pathForPageId(this: InlineInkStore, pageId: string): string | null {
		for (const [path, rec] of this.byPath) {
			if (rec.pageId === pageId) return path;
		}
		return null;
	}

	function isDamagedLocked(this: InlineInkStore, path: string): boolean {
		return this.byPath.get(path)?.damagedLocked ?? false;
	}

	function deleteAllReadiness(this: InlineInkStore, path: string): InlineDeleteReadiness {
		const rec = this.byPath.get(path);
		if (!rec || !this.host) return { kind: "unknown" };

		if (rec.futureLocked) return { kind: "blocked", lock: "future" };
		if (rec.duplicateLocked) return { kind: "blocked", lock: "duplicate" };
		if (rec.legacyLocked) return { kind: "blocked", lock: "legacy" };

		if (!rec.pageId) return { kind: "unknown" };

		if (
			rec.load !== "yes" ||
			rec.loadInFlight !== null ||
			rec.claimInFlight !== null ||
			rec.reloading
		) {
			return { kind: "unsettled" };
		}

		if (rec.damagedLocked && (rec.damageSilent || rec.transientNoticed)) {
			return { kind: "blocked", lock: "transient" };
		}
		if (rec.damagedLocked) return { kind: "damaged" };
		return { kind: "ready" };
	}

	function captureDeleteAll(this: InlineInkStore, path: string): InlineDeleteCapture | null {
		const rec = this.byPath.get(path);
		if (!rec || !rec.pageId) return null;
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

	function currentMatchesCapture(this: InlineInkStore, capture: InlineDeleteCapture): boolean {
		const rec = this.byPath.get(capture.path);
		if (!rec || rec.pageId !== capture.pageId) return false;
		if (rec.historyIdentity !== capture.identity) return false;
		if (rec.mutationGeneration !== capture.generation) return false;
		const now = this.captureDeleteAll(capture.path);
		if (!now) return false;
		return JSON.stringify(now.targets) === JSON.stringify(capture.targets);
	}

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

	function backupDiffersInAnchorsOnly(this: InlineInkStore, capture: InlineDeleteCapture, page: PageData, raw?: unknown): boolean {
		if (this.backupMatchesCapture(capture, page, raw)) return false;
		const bare = {
			...capture,
			targets: capture.targets.map((t) => ({ stroke: withoutAnchor(t.stroke), unknown: t.unknown })),
		};
		return this.backupMatchesCapture(bare, { ...page, strokes: page.strokes.map(withoutAnchor) }, raw);
	}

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

	function isHandwritingPage(this: InlineInkStore, path: string): boolean {
		const rec = this.byPath.get(path);
		if (rec && (rec.strokes.length > 0 || imagesOf(rec).length > 0 || rec.pageId)) return true;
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
		retireHistoryIdentity,
		historyIdentityRetired,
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
