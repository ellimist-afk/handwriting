import { carryImageFiles } from "../images/NoteImageFiles";
import { ensureFolder, noteCarrierDuringMove, pagePathDuringMove } from "./InkFolder";
import { emptyPage, PageData, parsePage, serializePage } from "../model/PageData";
import { isOpaqueAttachment, NOTE_LINK } from "../inline/InkAttachments";
import { runDetached } from "../util/Detached";
import { installMethods } from "../inline/InstallMethods";
import { contentStamp, folderOf, MAX_DIRTY_MS, type PageWriter, type PageStore } from "./PageStore";
import { boardSaves, cleanCarriers, ownWriteStampOf, pagesWithCoveredCarriers, rememberCarrierText, saveBase } from "./PageStoreWrite";
import { stillReads } from "./StillReads";

export type KeptAside = { kind: "moved"; to: string; stamp?: string; copied?: string; joined?: true } | { kind: "absent" } | { kind: "held" };

declare module "./PageStore" {
	interface PageStore {
		schedule(pageId: string, data: PageData, writer?: PageWriter): void;
		armQuiet(pageId: string): void;
		saveUnlessPenDown(pageId: string, label: string): void;
		saveAtBound(pageId: string): void;
		releaseHeld(): void;
		watchPens(): void;
		unwatchPens(): void;
		saveNow(pageId: string, data: PageData, writer?: PageWriter): Promise<void>;
		displaceForeignBatch(pageId: string, writer: PageWriter | undefined): void;
		clearTimers(pageId: string): void;
		flushDispatch(): void;
		writeTmpNow(pageId: string, data: PageData): Promise<void> | null;
		flushPage(pageId: string): Promise<boolean>;
		flush(): Promise<void>;
		beginFlush(pageId: string | null): () => void;
		flushingPage(pageId: string): boolean;
		keepAsideUnder(oldId: string, newId: string, own?: string, named?: () => boolean, copy?: boolean): Promise<KeptAside>;
		keepAsideUnderNow(oldId: string, newId: string, own?: string, copy?: boolean): Promise<KeptAside>;
		readOldPage(oldId: string): Promise<OldPage>;
		copyMoves?: Map<string, string>;
		copiedFrom?: Map<string, { to: string; stamp: string; written: string }>;
	}
}

export type OldPage = { kind: "held" } | { kind: "absent" } | { kind: "read"; text: string; onlyStrokes: boolean };

const DEBOUNCE_MS = 700;

const BOARD_READ_WAIT_MS = 250;

async function writeOnFlush(store: PageStore, pageId: string): Promise<void> {
	const page = store.pending.get(pageId);
	const read = page && boardSaves.get(page)?.waiting;
	if (read) {
		let timer = 0;
		const late = new Promise<void>((resolve) => {
			timer = window.setTimeout(resolve, BOARD_READ_WAIT_MS);
		});
		await Promise.race([read.catch(() => undefined), late]);
		window.clearTimeout(timer);
	}
	return store.writePending(pageId);
}

const STAMP_IN_FLIGHT_MAX_POINTS = 20_000;

function stampsInFlight(store: PageStore, pageId: string, data: PageData): Array<string | null> {
	const writer = store.pending.get(pageId) === data ? store.pendingWriter.get(pageId) : undefined;
	return [...(store.savesInFlight.get(pageId) ?? [])].flatMap((f) => {
		if (f.data === null || f.data === data || f.writer !== writer) return [f.stamp];
		try {
			const page = f.begun ?? f.data;
			let points = 0;
			for (const s of page.strokes) if ((points += s.points.length) > STAMP_IN_FLIGHT_MAX_POINTS) return [null];
			return [contentStamp(serializePage(page)), null];
		} catch {
			return [null];
		}
	});
}

	function schedule(this: PageStore, pageId: string, data: PageData, writer?: PageWriter): void {
		this.dropLiveMoveRetry(pageId);
		this.scheduled.set(pageId, (this.scheduled.get(pageId) ?? 0) + 1);
		this.displaceForeignBatch(pageId, writer);
		this.pending.set(pageId, data);
		this.pendingWriter.set(pageId, writer);
		this.pendingCovers.set(pageId, this.carriersWritten.get(pageId));
		const existing = this.timers.get(pageId);
		if (existing !== undefined) window.clearTimeout(existing);
		this.watchPens();
		this.armQuiet(pageId);
		if (!this.maxTimers.has(pageId)) {
			this.maxTimers.set(
				pageId,
				window.setTimeout(() => {
					this.maxTimers.delete(pageId);
					this.saveAtBound(pageId);
				}, MAX_DIRTY_MS)
			);
		}
	}

	function armQuiet(this: PageStore, pageId: string): void {
		const existing = this.timers.get(pageId);
		if (existing !== undefined) window.clearTimeout(existing);
		this.timers.set(
			pageId,
			window.setTimeout(() => {
				this.timers.delete(pageId);
				this.saveUnlessPenDown(pageId, `write queued sidecar ${pageId}`);
			}, DEBOUNCE_MS)
		);
	}

	function saveUnlessPenDown(this: PageStore, pageId: string, label: string): void {
		if ((this.pensDown?.size ?? 0) > 0) {
			this.heldForPen.add(pageId);
			return;
		}
		runDetached(this.writePending(pageId, true), label);
	}

	function saveAtBound(this: PageStore, pageId: string): void {
		if ((this.pensDown?.size ?? 0) === 0) {
			runDetached(this.writePending(pageId, true), `write bounded-dirty sidecar ${pageId}`);
			return;
		}
		if (this.heldPastBound.has(pageId)) return;
		this.heldPastBound.set(
			pageId,
			window.setTimeout(() => {
				this.heldPastBound.delete(pageId);
				this.pensDown.clear();
				runDetached(this.writePending(pageId), `write capped sidecar ${pageId}`);
			}, MAX_DIRTY_MS)
		);
	}

	function releaseHeld(this: PageStore): void {
		for (const wake of [...(this.parked ?? [])]) wake();
		const held = [...this.heldForPen];
		this.heldForPen.clear();
		for (const pageId of held) if (this.pending.has(pageId) && !this.heldPastBound.has(pageId)) this.armQuiet(pageId);
		const bound = [...this.heldPastBound.keys()];
		if (bound.length === 0) return;
		window.setTimeout(() => {
			for (const pageId of bound) {
				if (!this.heldPastBound.has(pageId)) continue;
				runDetached(this.writePending(pageId, true), `write bounded-dirty sidecar at the lift ${pageId}`);
			}
		}, 0);
	}

	function watchPens(this: PageStore): void {
		if (this.penWatch || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
		const win = window;
		const down = (e: PointerEvent): void => {
			if (e.pointerType === "pen") this.pensDown.add(e.pointerId);
		};
		const up = (e: PointerEvent): void => {
			if (e.pointerType !== "pen" || !this.pensDown.delete(e.pointerId)) return;
			if (this.pensDown.size === 0) this.releaseHeld();
		};
		const lost = (): void => {
			this.pensDown.clear();
			this.releaseHeld();
		};
		win.addEventListener("pointerdown", down, true);
		win.addEventListener("pointerup", up, true);
		win.addEventListener("pointercancel", up, true);
		win.addEventListener("blur", lost);
		this.penWatch = () => {
			win.removeEventListener("pointerdown", down, true);
			win.removeEventListener("pointerup", up, true);
			win.removeEventListener("pointercancel", up, true);
			win.removeEventListener("blur", lost);
		};
	}

	function unwatchPens(this: PageStore): void {
		this.penWatch?.();
		this.penWatch = null;
		this.pensDown?.clear();
		for (const wake of [...(this.parked ?? [])]) wake();
		this.heldForPen?.clear();
		for (const cap of this.heldPastBound?.values() ?? []) window.clearTimeout(cap);
		this.heldPastBound?.clear();
	}

	async function saveNow(this: PageStore, pageId: string, data: PageData, writer?: PageWriter): Promise<void> {
		this.dropLiveMoveRetry(pageId);
		this.scheduled.set(pageId, (this.scheduled.get(pageId) ?? 0) + 1);
		this.displaceForeignBatch(pageId, writer);
		this.pending.set(pageId, data);
		this.pendingWriter.set(pageId, writer);
		this.pendingCovers.set(pageId, this.carriersWritten.get(pageId));
		this.clearTimers(pageId);
		await this.writePending(pageId);
	}

	function displaceForeignBatch(this: PageStore, pageId: string, writer: PageWriter | undefined): void {
		if (writer === undefined) return;
		const queued = this.pendingWriter.get(pageId);
		if (queued === undefined || queued === writer) return;
		if (!this.pending.has(pageId)) return;
		runDetached(this.writePending(pageId), `write a displaced batch for ${pageId}`);
	}

	function clearTimers(this: PageStore, pageId: string): void {
		const quiet = this.timers.get(pageId);
		if (quiet !== undefined) {
			window.clearTimeout(quiet);
			this.timers.delete(pageId);
		}
		const max = this.maxTimers.get(pageId);
		if (max !== undefined) {
			window.clearTimeout(max);
			this.maxTimers.delete(pageId);
		}
		const cap = this.heldPastBound?.get(pageId);
		if (cap !== undefined) {
			window.clearTimeout(cap);
			this.heldPastBound.delete(pageId);
		}
		this.heldForPen?.delete(pageId);
	}

	function flushDispatch(this: PageStore): void {
		for (const pageId of new Set([...this.timers.keys(), ...this.maxTimers.keys()])) {
			this.clearTimers(pageId);
		}
		for (const id of [...this.pending.keys()]) {
			const data = this.pending.get(id);
			const dispatched = data === undefined ? null : this.writeTmpNow(id, data);
			if (dispatched === null) {
				runDetached(this.writePending(id), `background flush of ${id}`);
				continue;
			}
			runDetached(
				dispatched.then(
					() => writeOnFlush(this, id),
					() => this.writePending(id)
				),
				`background flush of ${id}`
			);
		}
		for (const id of [...this.inFlight.keys()]) {
			if (this.pending.has(id)) continue;
			const data = this.latestUnlanded(id);
			if (data === null) continue;
			const dispatched = this.writeTmpNow(id, data);
			if (dispatched === null) continue;
			const written = dispatched.then(
				() => undefined,
				(err: unknown) => console.error("[handwriting] background flush of a save in flight failed", id, err)
			);
			this.carriedInFlight.set(id, { generation: this.carriersWritten.get(id)!, data, written });
		}
		for (const id of pagesWithCoveredCarriers(this)) runDetached(cleanCarriers(this, id, true), `flush carrier cleanup of ${id}`);
	}

	function writeTmpNow(this: PageStore, pageId: string, data: PageData): Promise<void> | null {
		if (this.unreadable.has(pageId)) return null;
		try {
			const pinned = this.pinnedPath(pageId);
			const moving = this.migrating ? pagePathDuringMove(this.app.vault.adapter, pinned) : null;
			const carrier = this.carrierFor(moving ?? pinned);
			const base = saveBase(this, pageId, data) ?? null;
			const inFlight = stampsInFlight(this, pageId, data);
			const text = `{"flushBase":${JSON.stringify(base)},"flushInFlight":${JSON.stringify(inFlight)},"page":${serializePage(data)}}`;
			const generation = ++this.carrierGeneration;
			this.carriersWritten.set(pageId, generation);
			if (this.pending.get(pageId) === data) this.pendingCovers.set(pageId, generation);
			const written = this.app.vault.adapter.write(carrier, text);
			rememberCarrierText(this, pageId, generation, text, written, base, inFlight);
			if (this.migrating && moving === null) noteCarrierDuringMove(this.app.vault.adapter, carrier, written);
			return written;
		} catch (err) {
			console.error("[handwriting] background tmp write could not be dispatched", pageId, err);
			return null;
		}
	}

	async function flushPage(this: PageStore, pageId: string): Promise<boolean> {
		const end = this.beginFlush(pageId);
		try {
			this.clearTimers(pageId);
			if (this.pending.has(pageId)) await this.writePending(pageId);
			await this.tails.get(pageId);
		} finally {
			end();
		}
		return !this.pending.has(pageId) && !this.timers.has(pageId);
	}

	async function flush(this: PageStore): Promise<void> {
		const end = this.beginFlush(null);
		try {
			for (const pageId of new Set([...this.timers.keys(), ...this.maxTimers.keys()])) {
				this.clearTimers(pageId);
			}
			const ids = [...this.pending.keys()];
			await Promise.all(ids.map((id) => writeOnFlush(this, id)));
			await Promise.all([...this.tails.values()]);
			await Promise.all(pagesWithCoveredCarriers(this).map((id) => cleanCarriers(this, id, true)));
			this.unwatchPens();
			for (const pageId of this.pending.keys()) {
				if (this.timers.has(pageId) || this.maxTimers.has(pageId) || this.errorNotified.has(pageId)) continue;
				this.armQuiet(pageId);
			}
		} finally {
			end();
		}
	}

	function beginFlush(this: PageStore, pageId: string | null): () => void {
		const flushing = (this.flushing ??= new Map());
		flushing.set(pageId, (flushing.get(pageId) ?? 0) + 1);
		for (const wake of [...(this.parked ?? [])]) wake();
		return () => {
			const left = (flushing.get(pageId) ?? 1) - 1;
			if (left > 0) flushing.set(pageId, left);
			else flushing.delete(pageId);
		};
	}

	function flushingPage(this: PageStore, pageId: string): boolean {
		return (this.flushing?.size ?? 0) > 0 && (this.flushing.has(null) || this.flushing.has(pageId));
	}

	async function liveStamp(adapter: PageStore["app"]["vault"]["adapter"], path: string): Promise<string | null> {
		const text = await adapter.read(path).catch(() => null);
		return text === null ? null : contentStamp(text);
	}

	function holdsEverything(earlier: string, taking: string, pageId: string): boolean {
		const was = parsePage(earlier, pageId);
		const now = parsePage(taking, pageId);
		for (const side of [was, now]) {
			if (side.damaged || side.onlyUnknownPointKeys || side.futureVersion !== undefined) return false;
		}
		const a = was.data;
		const b = now.data;
		const hasIds = (from: ReadonlyArray<{ id: string }>, into: ReadonlyArray<{ id: string }>): boolean => {
			const ids = new Set(into.map((o) => o.id));
			return from.every((o) => ids.has(o.id));
		};
		if (!hasIds(a.strokes, b.strokes) || !hasIds(a.textBoxes, b.textBoxes) || !hasIds(a.images, b.images)) return false;
		const records = b.attachments ?? [];
		const readable = new Map(records.flatMap((r) => (isOpaqueAttachment(r) ? [] : [[r.id, r] as const])));
		const opaque = new Set(records.filter(isOpaqueAttachment).map((r) => JSON.stringify(r.raw)));
		for (const r of a.attachments ?? []) {
			if (isOpaqueAttachment(r)) {
				if (!opaque.has(JSON.stringify(r.raw))) return false;
				continue;
			}
			const there = readable.get(r.id);
			if (there === undefined || there[NOTE_LINK] !== r[NOTE_LINK]) return false;
		}
		const own = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);
		const same = (x: Record<string, unknown>, y: Record<string, unknown>, k: string): boolean => own(y, k) && JSON.stringify(x[k]) === JSON.stringify(y[k]);
		if (!Object.keys(a.unknownTop).every((k) => same(a.unknownTop, b.unknownTop, k))) return false;
		for (const [id, keys] of Object.entries(a.unknownByObject)) {
			const there = own(b.unknownByObject, id) ? b.unknownByObject[id] : undefined;
			if (there === undefined || !Object.keys(keys).every((k) => same(keys, there, k))) return false;
		}
		return true;
	}

	function pageObject(text: string): Record<string, unknown> | null {
		try {
			const parsed: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
			return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
		} catch {
			return null;
		}
	}

	function tmpFrom(final: string, oldId: string): string {
		return `${final.replace(/\.json$/, "")}+from-${oldId}.json.tmp`;
	}

	async function replaceLive(store: PageStore, to: string, tmp: string, written: string, newId: string, mine: string | undefined, byCopy: boolean): Promise<void> {
		const adapter = store.app.vault.adapter;
		if (await adapter.exists(to)) {
			const lst = await adapter.stat(to).catch(() => null);
			const live = await store.freeConflictPath(to, lst?.mtime ?? 0);
			await adapter.rename(to, live);
			const cur = mine === undefined ? null : await adapter.read(live).catch(() => null);
			if (cur !== null && contentStamp(cur) === mine && (byCopy || holdsEverything(cur, written, newId))) await adapter.remove(live);
		}
		if (await adapter.exists(to)) {
			const lst = await adapter.stat(to).catch(() => null);
			await adapter.rename(to, await store.freeConflictPath(to, lst?.mtime ?? 0));
		}
		try {
			await adapter.rename(tmp, to);
		} catch (err) {
			if (await stillReads(adapter, tmp, written)) await adapter.remove(tmp).catch(() => undefined);
			throw err;
		}
	}

	async function copiedBeside(store: PageStore, final: string, mtime: number, text: string, oldId: string, newId: string): Promise<string> {
		const adapter = store.app.vault.adapter;
		const raw = pageObject(text);
		if (raw !== null && (await adapter.read(final).catch(() => null)) === JSON.stringify({ ...raw, pageId: newId })) return final;
		const base = `${final.replace(/\.json$/, "")}.conflict-${mtime}`;
		for (let n = 1; ; n++) {
			const name = n === 1 ? `${base}.json` : `${base}-${n}.json`;
			if (!(await adapter.exists(name))) break;
			if ((await adapter.read(name).catch(() => null)) === text) return name;
		}
		await ensureFolder(adapter, folderOf(final));
		const to = await store.freeConflictPath(final, mtime);
		const tmp = tmpFrom(final, oldId);
		await adapter.write(tmp, text);
		try {
			await adapter.rename(tmp, to);
		} catch (err) {
			if (await stillReads(adapter, tmp, text)) await adapter.remove(tmp).catch(() => undefined);
			throw err;
		}
		return to;
	}

	async function readOldPage(this: PageStore, oldId: string): Promise<OldPage> {
		const end = this.beginFlush(oldId);
		const moving = (this.moving ??= new Map());
		moving.set(oldId, (moving.get(oldId) ?? 0) + 1);
		try {
			this.clearTimers(oldId);
			await this.writePending(oldId);
			if (this.pending.has(oldId)) return { kind: "held" };
			return await this.chain(oldId, async (): Promise<OldPage> => {
				const old = await this.findSidecar(oldId);
				if (!old.found) return { kind: "absent" };
				const text = await this.app.vault.adapter.read(old.path);
				const strokesOnly = serializePage({ ...emptyPage(oldId), strokes: parsePage(text, oldId).data.strokes });
				return { kind: "read", text, onlyStrokes: holdsEverything(text, strokesOnly, oldId) };
			});
		} finally {
			const left = (moving.get(oldId) ?? 1) - 1;
			if (left > 0) moving.set(oldId, left);
			else moving.delete(oldId);
			end();
		}
	}

	async function keepAsideUnder(this: PageStore,
		oldId: string,
		newId: string,
		own?: string,
		named?: () => boolean,
		copy?: boolean
	): Promise<KeptAside> {
		const end = this.beginFlush(oldId);
		const moving = (this.moving ??= new Map());
		moving.set(oldId, (moving.get(oldId) ?? 0) + 1);
		try {
			const copying = copy ?? (this.copyMoves?.get(oldId) === newId && this.movedIds?.get(oldId)?.to === newId);
			const kept = await this.keepAsideUnderNow(oldId, newId, own, copying);
			if (named !== undefined && kept.kind === "moved") {
				const movedIds = (this.movedIds ??= new Map());
				const before = movedIds.get(oldId);
				const stamp = kept.stamp ?? (before?.to === newId ? before.stamp : undefined);
				movedIds.set(oldId, { to: newId, named, ...(stamp !== undefined ? { stamp } : {}) });
				if (copying) (this.copyMoves ??= new Map()).set(oldId, newId);
				else this.copyMoves?.delete(oldId);
			}
			return kept;
		} finally {
			const left = (moving.get(oldId) ?? 1) - 1;
			if (left > 0) moving.set(oldId, left);
			else moving.delete(oldId);
			end();
		}
	}

	async function keepAsideUnderNow(this: PageStore,
		oldId: string,
		newId: string,
		own?: string,
		copy = false
	): Promise<KeptAside> {
		this.clearTimers(oldId);
		await this.writePending(oldId);
		if (this.pending.has(oldId)) return { kind: "held" };
		const adapter = this.app.vault.adapter;
		return this.chain(oldId, async () => {
			const old = await this.findSidecar(oldId);
			if (!old.found) return { kind: "absent" as const };
			const pinned = this.resolved.has(newId);
			const target = await this.resolveFor(newId);
			const home = target.found || pinned ? target.path : this.pathIn(folderOf(old.path), newId);
			const source = this.copiedFrom?.get(newId);
			const back = own === undefined && source !== undefined && source.to === oldId ? source : undefined;
			const mine = own ?? back?.stamp;
			const ours = target.found && mine !== undefined && (await liveStamp(adapter, target.path)) === mine;
			const placed = (text: string): boolean => back !== undefined && [back.written, ownWriteStampOf(this, oldId)].includes(contentStamp(text));
			const keepsTarget = async (text: string, written: string): Promise<boolean> =>
				ours && back !== undefined && !placed(text) && !holdsEverything((await adapter.read(target.path).catch(() => null)) ?? "", written, newId);
			let to: string;
			let stamp: string | undefined;
			if (copy) {
				const text = await adapter.read(old.path);
				const st = await adapter.stat(old.path).catch(() => null);
				const raw = pageObject(text);
				const written = raw === null ? null : JSON.stringify({ ...raw, pageId: newId });
				if ((target.found && !ours) || written === null || (await keepsTarget(text, written))) {
					await carryImageFiles(adapter, old.path, target.path, text);
					to = await copiedBeside(this, target.path, st?.mtime ?? 0, text, oldId, newId);
				} else {
					to = target.path;
					stamp = contentStamp(written);
					await ensureFolder(adapter, folderOf(to));
					await carryImageFiles(adapter, old.path, to, text, newId);
					const tmp = tmpFrom(to, oldId);
					await adapter.write(tmp, written);
					await replaceLive(this, to, tmp, written, newId, mine, placed(text));
					(this.copiedFrom ??= new Map()).set(oldId, { to: newId, stamp: contentStamp(text), written: stamp });
				}
				if (back !== undefined && ours) this.copiedFrom?.delete(newId);
				return { kind: "moved" as const, to, ...(stamp !== undefined ? { stamp } : {}), copied: text };
			}
			if (target.found && !ours) {
				const st = await adapter.stat(old.path).catch(() => null);
				to = await this.freeConflictPath(target.path, st?.mtime ?? 0);
				await carryImageFiles(adapter, old.path, to);
				await adapter.rename(old.path, to);
			} else {
				await ensureFolder(adapter, folderOf(home));
				const st = await adapter.stat(old.path).catch(() => null);
				const aside = await this.freeConflictPath(home, st?.mtime ?? 0);
				await carryImageFiles(adapter, old.path, aside);
				await adapter.rename(old.path, aside);
				const text = await adapter.read(aside);
				const raw = pageObject(text);
				if (raw === null) {
					to = aside;
				} else if (await keepsTarget(text, JSON.stringify({ ...raw, pageId: newId }))) {
					to = aside;
				} else {
					to = home;
					raw.pageId = newId;
					await carryImageFiles(adapter, old.path, home, text, newId);
					const written = JSON.stringify(raw);
					stamp = contentStamp(written);
					const tmp = tmpFrom(to, oldId);
					await adapter.write(tmp, written);
					const flushed = this.flushToDisk(tmp);
					if (flushed) await flushed;
					await replaceLive(this, to, tmp, written, newId, mine, placed(text));
					if (await stillReads(adapter, aside, text)) await adapter.remove(aside);
					else console.warn("[handwriting] left the old id's copy in place: it no longer reads as the bytes this move read", aside);
				}
			}
			if (back !== undefined && ours) this.copiedFrom?.delete(newId);
			if (await adapter.exists(old.path)) {
				const lst = await adapter.stat(old.path).catch(() => null);
				await ensureFolder(adapter, folderOf(home));
				await carryImageFiles(adapter, old.path, home);
				await adapter.rename(old.path, await this.freeConflictPath(home, lst?.mtime ?? 0));
			}
			this.resolved.delete(oldId);
			this.provisional.delete(oldId);
			this.displacedProvisional.delete(oldId);
			this.knownMtime.delete(oldId);
			this.knownHash.delete(oldId);
			this.contentCheckedAt.delete(oldId);
			this.observedMissing.delete(oldId);
			this.lastWriter.delete(oldId);
			this.consumedSeq.delete(oldId);
			return { kind: "moved" as const, to, ...(stamp !== undefined ? { stamp } : {}) };
		});
	}

export function installPageStoreSchedule(proto: PageStore): void {
	installMethods(proto, {
		schedule,
		armQuiet,
		saveUnlessPenDown,
		saveAtBound,
		releaseHeld,
		watchPens,
		unwatchPens,
		saveNow,
		displaceForeignBatch,
		clearTimers,
		flushDispatch,
		writeTmpNow,
		flushPage,
		flush,
		beginFlush,
		flushingPage,
		keepAsideUnder,
		keepAsideUnderNow,
		readOldPage,
	});
}
