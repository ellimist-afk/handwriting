import { isBoardInkId } from "../board/BoardId";
import { carryImageFiles } from "../images/NoteImageFiles";
import { ensureFolder, InkFolderListingFailed } from "./InkFolder";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { emptyPage, PageData, parsePage, ParseResult, SCHEMA_VERSION, serializePage } from "../model/PageData";
import { installMethods } from "../inline/InstallMethods";
import { contentStamp, folderOf, type LoadResult, stripJson, type PageStore } from "./PageStore";
import { boardSaves, currentCarrier, forgetUnverified, keepFileAsCopy, markLoadedRead } from "./PageStoreWrite";
import { stillReads } from "./StillReads";

declare module "./PageStore" {
	interface PageStore {
		load(pageId: string, options?: { restore?: boolean; reloadRead?: boolean; inspectReplace?: (occupied?: boolean) => void; everyScratch?: boolean }): Promise<LoadResult | null>;
		loadFromDisk(pageId: string, options: { restore?: boolean; reloadRead?: boolean; everyScratch?: boolean }): Promise<LoadResult | null>;
		findInterruptedSave(pageId: string, final: string, knownOnly?: boolean): Promise<{ tmp: string; live: string; text: string; result: ParseResult } | null>;
		restoreFromTrash(pageId: string): Promise<ParseResult | null>;
		restoreFirstOf(pageId: string, candidates: Array<{ file: string; home: string }>): Promise<ParseResult | null>;
		promoteTmpOverDamaged(pageId: string, final: string, damagedMtime: number, damagedStamp: string): Promise<ParseResult | null>;
		scratchCandidates(pageId: string, final: string): string[];
		scratchFiles(pageId: string, final: string): Promise<string[]>;
		settleLeftoverSaves(pageId: string, final: string, liveText: string | null, mayPromote: boolean, at?: string): Promise<false | { opens: string; put: PutIn }>;
		carrierFor(final: string): string;
		parseCarrier(text: string, pageId: string): { page: PageData; base: string | null; inFlight: Array<string | null> | null; legacyFirstNote?: true } | null;
		recoverFlushCarrier(pageId: string, final: string, liveMtime: number, liveStamp: string | null, inspection?: undefined, displaced?: boolean): Promise<ParseResult | null>;
		freeDamagedPath(final: string, mtime: number): Promise<string>;
		freeKeptPath(final: string, label: string, mtime: number): Promise<string>;
	}
}

const recoveredBlocks = new WeakMap<PageData, number>();

export function currentBlockRead(store: PageStore, pageId: string, page: PageData): string | null {
	const stamp = store.readStamps.get(page);
	const last = store.lastDiskRead.get(pageId);
	const order = recoveredBlocks.get(page);
	return stamp && last?.stamp === stamp && (order === undefined || last.order === order) ? stamp : null;
}

function recordRecovery(store: PageStore, pageId: string, result: ParseResult, text: string,
	order: number, removal: number | undefined): boolean {
	if (result.data.surface === "canvas-board") store.readStamps.set(result.data, contentStamp(text));
	if (result.data.surface !== "block") return true;
	if (store.removals.get(pageId) !== removal || (store.lastDiskRead.get(pageId)?.order ?? 0) > order) {
		store.readStamps.set(result.data, null);
		return false;
	}
	const stamp = result.futureVersion === undefined ? contentStamp(text) : null;
	store.lastDiskRead.set(pageId, { order, stamp });
	store.readStamps.set(result.data, stamp);
	recoveredBlocks.set(result.data, order);
	return true;
}

function generationOf(file: string, prefix: string): number {
	const name = (file.split("/").pop() ?? "").slice(prefix.length, -".json".length);
	const m = /^(\d+)(?:-(\d+))?$/.exec(name);
	if (!m) return -1;
	return Number(m[1]) * 1000 + Number(m[2] ?? 1);
}

function externalGenerationOf(file: string, prefix: string): number {
	const name = file.split("/").pop() ?? "";
	const tag = "-external.json";
	if (!name.endsWith(tag)) return -1;
	return generationOf(name.slice(0, -tag.length) + ".json", prefix);
}

function holdsEveryStroke(page: PageData, liveText: string | null, pageId: string): boolean {
	if (liveText === null) return false;
	const live = parsePage(liveText, pageId);
	if (live.damaged || live.futureVersion !== undefined) return false;
	const ids = new Set(page.strokes.map((s) => s.id));
	return live.data.strokes.every((s) => ids.has(s.id)) && live.data.images.every((i) => page.images.some((saved) => saved.id === i.id));
}

export function namesThisPage(text: string, parsed: ParseResult, pageId: string): boolean {
	if (parsed.damaged || parsed.recovered || parsed.futureVersion !== undefined || parsed.data.pageId !== pageId) return false;
	let raw: unknown;
	try {
		raw = JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text);
	} catch {
		return false;
	}
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
	const said = raw as { pageId?: unknown; schemaVersion?: unknown };
	return said.pageId === pageId && said.schemaVersion === SCHEMA_VERSION;
}

export function carrierSucceeds(
	carrier: { page: PageData; base: string | null; inFlight: Array<string | null> | null; legacyFirstNote?: true },
	liveText: string | null,
	pageId: string
): boolean {
	if (liveText === null) return true;
	const liveStamp = contentStamp(liveText);
	if (carrier.base === liveStamp) return true;
	if (carrier.inFlight !== null && carrier.inFlight.includes(liveStamp)) return true;
	if (carrier.legacyFirstNote) {
		const live = parsePage(liveText, "");
		if (!live.damaged && live.futureVersion === undefined && live.data.pageId === pageId && live.data.surface === "inline") return false;
	}
	const cannotSay = carrier.inFlight === null || carrier.inFlight.includes(null);
	return cannotSay && holdsEveryStroke(carrier.page, liveText, pageId);
}

async function lookPastExists(
	adapter: PageStore["app"]["vault"]["adapter"],
	path: string
): Promise<{ kind: "present"; mtime: number } | { kind: "absent" } | { kind: "unseen"; err: unknown }> {
	try {
		const st = await adapter.stat(path);
		return st ? { kind: "present", mtime: st.mtime } : { kind: "absent" };
	} catch (err) {
		const code = (err as { code?: unknown } | null)?.code;
		if (typeof code !== "string" || code === "ENOENT") return { kind: "absent" };
		return { kind: "unseen", err };
	}
}

export async function restoreTriesAnother(store: PageStore, pageId: string, except: string): Promise<boolean> {
	const adapter = store.app.vault.adapter;
	if (typeof adapter.list !== "function") return false;
	const list = adapter.list.bind(adapter);
	const prefix = `${pageId}-`;
	try {
		for (const home of store.searchFolders()) {
			const dir = store.trashDirIn(home);
			if ((await adapter.stat(dir)) === null) continue;
			for (const f of (await list(dir)).files) {
				const name = f.split("/").pop() ?? "";
				if (`${dir}/${name}` === except || !name.startsWith(prefix) || !name.endsWith(".json")) continue;
				if (generationOf(f, prefix) >= 0 || externalGenerationOf(f, prefix) >= 0) return true;
			}
		}
	} catch {
		return true;
	}
	return false;
}

function pageOfThisNote(text: string, parsed: ParseResult, pageId: string, ours: boolean): boolean {
	if ((parsed.damaged && !parsed.onlyUnknownPointKeys) || parsed.data.pageId !== pageId) return false;
	let raw: unknown;
	try {
		raw = JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text);
	} catch {
		return false;
	}
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
	return ours || (raw as { pageId?: unknown }).pageId === pageId;
}

type PutIn =
	| { kind: "judged" }
	| { kind: "other"; text: string }
	| { kind: "unread" }
	| { kind: "moved" };

const owedPages = new WeakSet<PageData>();

async function oweSave(store: PageStore, pageId: string, live: string, judged: string, put: PutIn, removal: number | undefined): Promise<void> {
	const deleted = () => store.removals.get(pageId) !== removal;
	if (put.kind === "judged" || deleted()) return;
	const page = parsePage(judged, pageId);
	if (page.damaged) return;
	const found = put.kind === "other" ? parsePage(put.text, pageId) : null;
	if (put.kind === "other") keepFileAsCopy(store, pageId, contentStamp(put.text));
	const queue = () => {
		owedPages.add(page.data);
		store.schedule(pageId, page.data);
	};
	if (page.futureVersion === undefined && found?.futureVersion === undefined && !found?.onlyUnknownPointKeys) return queue();
	try {
		await store.chain(pageId, async () => {
			const adapter = store.app.vault.adapter;
			const st = await adapter.stat(live).catch(() => null);
			const kept = await store.freeConflictPath(live, st?.mtime ?? 0);
			if (!deleted()) await adapter.write(kept, judged);
		});
	} catch (err) {
		console.error("[handwriting] could not keep a recovered save beside a newer page", pageId, err);
		if (page.futureVersion === undefined && !deleted()) queue();
	}
}

const livePuts = new WeakMap<PageStore, Map<string, { out: number; begun: number }>>();

async function putLive<T>(store: PageStore, pageId: string, put: () => Promise<T>): Promise<T> {
	const pages = livePuts.get(store) ?? new Map<string, { out: number; begun: number }>();
	livePuts.set(store, pages);
	const puts = pages.get(pageId) ?? { out: 0, begun: 0 };
	pages.set(pageId, puts);
	puts.out++;
	puts.begun++;
	try {
		return await store.putAtLiveName(pageId, put);
	} finally {
		puts.out--;
	}
}

function standing(put: PutIn, judged: string, back: string | null): string | null {
	return put.kind === "other" ? put.text : put.kind === "moved" ? back : judged;
}

async function putIn(
	store: PageStore,
	pageId: string,
	tmp: string,
	live: string,
	judged: string,
	ours: boolean,
	aside?: string
): Promise<PutIn> {
	const adapter = store.app.vault.adapter;
	await adapter.rename(tmp, live);
	const text = await adapter.read(live).catch(() => null);
	if (text === null) return { kind: "unread" };
	if (text === judged) return { kind: "judged" };
	if (pageOfThisNote(text, parsePage(text, pageId), pageId, ours)) return { kind: "other", text };
	try {
		let back = aside;
		const via = ours ? tmp : store.saveTmpFor(live);
		if (aside !== undefined && (ours || !(await adapter.exists(via)))) {
			try {
				await adapter.rename(aside, via);
				back = via;
			} catch {
				/* empty */
			}
		}
		const st = await adapter.stat(live).catch(() => null);
		const kept = await store.freeConflictPath(live, st?.mtime ?? 0);
		await adapter.rename(live, kept);
		store.parkConflict(pageId, kept);
		if (back !== undefined) await adapter.rename(back, live);
	} catch (err) {
		console.error("[handwriting] could not move bytes that are not this page off its name", pageId, err);
	}
	return { kind: "moved" };
}

async function settleAround(store: PageStore, pageId: string, live: string, text: string | null): Promise<void> {
	await store.settleLeftoverSaves(pageId, live, text, false);
	for (const folder of store.searchFolders()) {
		const other = store.pathIn(folder, pageId);
		if (other !== live) await store.settleLeftoverSaves(pageId, live, text, false, other);
	}
}

async function inspectReplace(store: PageStore, id: string, check: (occupied?: boolean) => void,
	promote: (tmp: string, live: string, proof: { text: string; unchanged(): Promise<void>; fresh(): void }) => Promise<void>): Promise<LoadResult | null> {
	const adapter = store.app.vault.adapter;
	const folder = store.folder, pinned = store.resolved.get(id), mark = store.fileMark(id);
	const paths = store.searchFolders().map(f => store.pathIn(f, id));
	const final = pinned ?? paths[0]!;
	const refuse = (): never => { check(true); throw new Error("occupied"); };
	const fresh = () => {
		check();
		if (!paths.includes(final) || store.folder !== folder || store.resolved.get(id) !== pinned ||
			store.fileMark(id) !== mark || store.hasQueuedWrite(id) || store.latestUnlanded(id) ||
			store.unreadable.has(id) || store.failures.has(id) || store.pendingConflict.has(id) ||
			store.moving.has(id) || store.liveMoveRetries.has(id) || store.displacedProvisional.has(id) ||
			store.carriedInFlight.has(id) || store.savesInFlight.has(id) || store.twoFolderForks.has(id)) refuse();
	};
	const stat = async (path: string) => {
		const found = await adapter.exists(path);
		const st = await adapter.stat(path);
		fresh();
		if (found !== !!st) refuse();
		return st;
	};
	const whole = (text: string) => {
		const page = parsePage(text, id);
		if (page.damaged || page.recovered || page.futureVersion !== undefined || page.data.pageId !== id) refuse();
		return page;
	};
	const scan = async () => {
		const pending: string[] = [];
		for (const path of paths) {
			for (const scratch of [...(await store.scratchFiles(id, path)), store.carrierFor(path)]) {
				if (store.wholeTmp.has(scratch)) refuse();
				if (await stat(scratch)) pending.push(scratch);
			}
			if (path !== final && await stat(path)) refuse();
		}
		return { pending, live: await stat(final) };
	};
	fresh();
	const { pending, live } = await scan();
	if (pending.length) {
		if (live || pending.length !== 1) return refuse();
		const path = pending[0]!, text = await adapter.read(path);
		const unchanged = async (staged?: string) => {
			if (await adapter.read(path) !== text) refuse();
			if (staged !== undefined && await adapter.read(store.tmpFor(final)) !== staged) refuse();
			const again = await scan();
			const expected = staged === undefined ? [path] : [path, store.tmpFor(final)];
			if (again.live || again.pending.length !== expected.length || expected.some(p => !again.pending.includes(p))) refuse();
			if (await adapter.read(path) !== text) refuse();
			if (path === store.carrierFor(final)) {
				if (staged === undefined ? !!await stat(store.tmpFor(final)) : await adapter.read(store.tmpFor(final)) !== staged) refuse();
			}
			fresh();
		};
		const save = await store.findInterruptedSave(id, final);
		if (save && save.tmp === path && save.text === text) {
			whole(text);
			await promote(save.tmp, save.live, { text, unchanged, fresh });
		} else if (!save && path === store.carrierFor(final) && store.parseCarrier(text, id)) {
			await unchanged();
			await recoverFlushCarrier.call(store, id, final, 0, null, { text, unchanged, fresh });
		}
		return refuse();
	}
	const text = live && await adapter.read(final);
	const page = text === null ? null : whole(text);
	if (page && (page.data.strokes.length || page.data.images.length || page.data.textBoxes.length)) refuse();
	const again = await scan();
	if (again.pending.length || live?.mtime !== again.live?.mtime || !!live !== !!again.live) refuse();
	if (live && text !== null) {
		if (await adapter.read(final) !== text) refuse();
		fresh();
		store.knownMtime.set(id, live.mtime);
		store.knownHash.set(id, contentStamp(text));
	}
	return page;
}

	async function load(this: PageStore, pageId: string, options: { restore?: boolean; reloadRead?: boolean; inspectReplace?: (occupied?: boolean) => void; everyScratch?: boolean } = {}): Promise<LoadResult | null> {
		if (options.inspectReplace) return loadFromDisk.call(this, pageId, options);
		this.dropLiveMoveRetry(pageId);
		const held = this.latestUnlanded(pageId);
		if (held) {
			const result = {
				data: {
					...held,
					textBoxes: held.textBoxes.map((t) => ({ ...t })),
					images: held.images.map((i) => ({ ...i })),
					strokes: held.strokes.map((st) => ({ ...st, points: st.points.map((p) => ({ ...p })), ...(st.lineAnchor ? { lineAnchor: { ...st.lineAnchor } } : {}) })),
				},
				recovered: false,
			};
			this.readStamps.set(result.data, null);
			const board = boardSaves.get(held);
			if (board) boardSaves.set(result.data, board);
			return result;
		}
		forgetUnverified(this, pageId);
		const prior = this.lastDiskRead.get(pageId);
		const result = await this.loadFromDisk(pageId, options);
		if ((!result || result.transient) && prior && this.lastDiskRead.get(pageId) === prior) {
			this.lastDiskRead.set(pageId, { order: ++this.readOrder, stamp: null });
		}
		if (result && recoveredBlocks.has(result.data)) {
			const stamp = currentBlockRead(this, pageId, result.data);
			if (stamp) markLoadedRead(this, pageId, stamp, options.reloadRead === true);
		}
		if (!result?.damaged && (result?.data.surface !== "block" || currentBlockRead(this, pageId, result.data))) {
			this.unreadable.delete(pageId);
		}
		return result;
	}

	async function loadFromDisk(this: PageStore, pageId: string, options: { restore?: boolean; reloadRead?: boolean; inspectReplace?: (occupied?: boolean) => void; everyScratch?: boolean }): Promise<LoadResult | null> {
		const adapter = this.app.vault.adapter;
		const removal = this.removals.get(pageId);
		const putsOut = () => (livePuts.get(this)?.get(pageId)?.out ?? 0) > 0;
		const putsBegun = () => livePuts.get(this)?.get(pageId)?.begun ?? 0;
		const putting = putsOut();
		const begunBefore = putsBegun();
		const hashBefore = this.knownHash.get(pageId);
		const owedWaits = () => {
			const held = this.latestUnlanded(pageId);
			return held !== null && owedPages.has(held);
		};
		const promote = (tmp: string, live: string, proof: { text: string; unchanged(): Promise<void>; fresh(): void }) =>
			putLive(this, pageId, async () => {
				await proof.unchanged();
				proof.fresh();
				const put = await putIn(this, pageId, tmp, live, proof.text, this.scratchCandidates(pageId, live).includes(tmp));
				await oweSave(this, pageId, live, proof.text, put, removal);
			});
		if (options.inspectReplace) return inspectReplace(this, pageId, options.inspectReplace, promote);
		let readFrom: string | undefined;
		try {
			let final = await this.resolvePath(pageId);
			readFrom = final;
			let look = (await adapter.exists(final)) ? null : await lookPastExists(adapter, final);
			if (look?.kind === "unseen") throw look.err;
			for (const folder of look?.kind === "absent" ? this.searchFolders() : []) {
				const other = this.pathIn(folder, pageId);
				if (other === final) continue;
				const there = await lookPastExists(adapter, other);
				if (there.kind !== "present") continue;
				final = other;
				readFrom = other;
				look = there;
				this.resolved.set(pageId, other);
				this.provisional.delete(pageId);
				break;
			}
			if (look === null || look.kind === "present") {
				const readSt = look === null ? await adapter.stat(final).catch(() => null) : { mtime: look.mtime };
				const order = ++this.readOrder;
				const superseded = () => (this.lastDiskRead.get(pageId)?.order ?? 0) > order;
				const read = await adapter.read(final);
				if (superseded()) return this.loadFromDisk(pageId, options);
				const readResult = parsePage(read, pageId);
				if (!readResult.damaged) {
					const settled = await this.settleLeftoverSaves(pageId, final, read, true);
					const put: PutIn = settled === false ? { kind: "judged" } : settled.put;
					if (settled !== false && put.kind !== "unread") await oweSave(this, pageId, final, settled.opens, put, removal);
					if (put.kind === "judged" && superseded()) return this.loadFromDisk(pageId, options);
					const text = settled === false ? read : settled.opens;
					const result = settled === false ? readResult : parsePage(text, pageId);
					const st = settled === false ? readSt : await adapter.stat(final).catch(() => null);
					if (put.kind === "judged" && superseded()) return this.loadFromDisk(pageId, options);
					if (put.kind === "judged" && owedWaits()) return this.load(pageId, options);
					if (st) this.knownMtime.set(pageId, st.mtime);
					const stamp = contentStamp(text);
					this.lastDiskRead.set(pageId, { order, stamp: result.futureVersion === undefined ? stamp : null });
					this.readStamps.set(result.data, stamp);
					this.knownHash.set(pageId, stamp);
					markLoadedRead(this, pageId, stamp, options.reloadRead === true);
					this.provisional.delete(pageId);
					await this.preserveTwoFolderFork(pageId, final, text);
					const carried = await this.recoverFlushCarrier(pageId, final, st?.mtime ?? 0, contentStamp(text), undefined, put.kind !== "judged");
					if (put.kind === "unread" && (carried === null || carried.damaged)) await oweSave(this, pageId, final, text, put, removal);
					return carried ?? result;
				}
				this.lastDiskRead.set(pageId, { order, stamp: null });
				this.unreadable.set(pageId, contentStamp(read));
				if (readResult.onlyUnknownPointKeys) return { ...readResult, damagedPath: final };
				return (
					(await this.promoteTmpOverDamaged(pageId, final, readSt?.mtime ?? 0, contentStamp(read))) ?? {
						...readResult,
						damagedPath: final,
					}
				);
			}
			const save = await this.findInterruptedSave(pageId, final).catch((err: unknown) => {
				if (!(err instanceof InkFolderListingFailed) || !isPdfInkId(pageId) || options.everyScratch) throw err;
				return this.findInterruptedSave(pageId, final, true);
			});
			if (save === null || save.result.damaged) {
				const putBefore = putting || putsBegun() !== begunBefore;
				const carried = await this.recoverFlushCarrier(pageId, final, 0, null);
				if (carried !== null) return carried;
				if (owedWaits()) return this.load(pageId, options);
				const looks = putBefore || putsOut() || this.knownHash.get(pageId) !== hashBefore ? [final, ...this.searchFolders().map((f) => this.pathIn(f, pageId))] : [];
				for (const path of new Set(looks)) {
					const again = await lookPastExists(adapter, path);
					if (again.kind === "unseen") throw again.err;
					if (again.kind === "present") return this.loadFromDisk(pageId, options);
				}
			}
			if (save !== null) {
				const { tmp, live, text, result } = save;
				if (result.damaged) this.unreadable.set(pageId, contentStamp(text));
				const ours = this.scratchCandidates(pageId, live).includes(tmp);
				let put: PutIn = { kind: "judged" };
				if (!result.damaged) {
					try {
						const order = ++this.readOrder;
						put = await putLive(this, pageId, () => putIn(this, pageId, tmp, live, text, ours));
						if (put.kind !== "unread") await oweSave(this, pageId, live, text, put, removal);
						this.resolved.set(pageId, live);
						this.provisional.delete(pageId);
						const st = await adapter.stat(live).catch(() => null);
						if (put.kind === "judged" && (this.lastDiskRead.get(pageId)?.order ?? 0) > order) return this.loadFromDisk(pageId, options);
						if (st) this.knownMtime.set(pageId, st.mtime);
						const stamp = contentStamp(text);
						this.lastDiskRead.set(pageId, { order, stamp: result.futureVersion === undefined ? stamp : null });
						this.readStamps.set(result.data, stamp);
						this.knownHash.set(pageId, stamp);
						markLoadedRead(this, pageId, stamp, options.reloadRead === true);
						if (this.readSaveRecord(pageId)?.tmp === tmp) this.writeSaveRecord(pageId, null);
						await settleAround(this, pageId, live, standing(put, text, null));
						const carried = await this.recoverFlushCarrier(pageId, live, st?.mtime ?? 0, contentStamp(text), undefined, put.kind !== "judged");
						if (put.kind === "unread" && carried?.damaged) await oweSave(this, pageId, live, text, put, removal);
						if (carried !== null) return carried;
					} catch (err) {
						console.error("[handwriting] could not promote a recovered .tmp", pageId, err);
					}
				}
				if (put.kind === "unread") await oweSave(this, pageId, live, text, put, removal);
				return {
					...result,
					recovered: true,
					problem: result.problem ?? "recovered from interrupted write",
					...(result.damaged ? { damagedPath: tmp } : {}),
				};
			}
		} catch (err) {
			this.unreadable.set(pageId, null);
			return {
				data: emptyPage(pageId),
				recovered: true,
				damaged: true,
				problem: String(err),
				transient: true as const,
				...(readFrom !== undefined ? { damagedPath: readFrom } : {}),
			};
		}
		if (this.removals.get(pageId) !== removal) return null;
		const restored = options.restore === false ? null : await this.restoreFromTrash(pageId);
		if (restored === null) this.observedMissing.add(pageId);
		return restored;
	}

	async function findInterruptedSave(this: PageStore,
		pageId: string,
		final: string,
		knownOnly = false
	): Promise<{ tmp: string; live: string; text: string; result: ParseResult } | null> {
		const adapter = this.app.vault.adapter;
		const candidates = [final];
		for (const folder of this.searchFolders()) {
			const live = this.pathIn(folder, pageId);
			if (!candidates.includes(live)) candidates.push(live);
		}
		let damaged: { tmp: string; live: string; text: string; result: ParseResult } | null = null;
		for (const live of candidates) for (const tmp of knownOnly ? this.scratchCandidates(pageId, live) : await this.scratchFiles(pageId, live)) {
			if (!(await adapter.exists(tmp))) continue;
			let text: string;
			try {
				text = await adapter.read(tmp);
			} catch (err) {
				if ((await lookPastExists(adapter, tmp)).kind === "absent") continue;
				throw err;
			}
			const result = parsePage(text, pageId);
			if (result.damaged) {
				damaged ??= { tmp, live, text, result };
				continue;
			}
			if (result.data.pageId !== pageId) continue;
			if (!this.scratchCandidates(pageId, live).includes(tmp) && !namesThisPage(text, result, pageId)) continue;
			return { tmp, live, text, result };
		}
		return damaged;
	}

	function scratchCandidates(this: PageStore, pageId: string, final: string): string[] {
		return [this.saveTmpFor(final), this.tmpFor(final)];
	}

	async function scratchFiles(this: PageStore, pageId: string, final: string): Promise<string[]> {
		if (isBoardInkId(pageId)) return this.scratchCandidates(pageId, final);
		return [...this.scratchCandidates(pageId, final), ...(await this.otherSaveTmps(pageId, final))];
	}

	async function settleLeftoverSaves(this: PageStore, pageId: string, final: string, liveText: string | null, mayPromote: boolean, at: string = final): Promise<false | { opens: string; put: PutIn }> {
		const adapter = this.app.vault.adapter;
		const own = this.saveTmpFor(at);
		const found: string[] = [];
		const beside = await this.scratchFiles(pageId, at).catch(() => this.scratchCandidates(pageId, at));
		const left = at === final ? [] : this.scratchCandidates(pageId, at);
		for (const path of beside) if (!left.includes(path) && !this.ownTmp.has(path) && (await adapter.exists(path))) found.push(path);
		const old = this.tmpFor(at);
		if (found.includes(old) && (await adapter.exists(this.carrierFor(at)))) found.splice(found.indexOf(old), 1);
		if (found.length === 0) return false;
		let outcome: false | { opens: string; put: PutIn } = false;
		const run = async (): Promise<void> => {
			if ((await adapter.read(final).catch(() => null)) !== liveText) return;
			let current = liveText;
			for (const path of found) {
				if (this.ownTmp.has(path) || !(await adapter.exists(path))) continue;
				const text = await adapter.read(path).catch(() => null);
				const record = path === own ? this.readSaveRecord(pageId) : null;
				const parsed = text === null ? null : parsePage(text, pageId);
				if (
					mayPromote && liveText !== null && at === final && text !== null && record !== null && record.tmp === path &&
					record.base === contentStamp(liveText) && record.self === contentStamp(text) &&
					parsed !== null && !parsed.damaged && parsed.futureVersion === undefined && parsed.data.pageId === pageId
				) {
					const judged = text;
					const st = await adapter.stat(final).catch(() => null);
					const aside = await this.freeConflictPath(final, st?.mtime ?? 0);
					const put = await putLive(this, pageId, async () => {
						await adapter.rename(final, aside);
						return putIn(this, pageId, path, final, judged, true, aside);
					});
					this.writeSaveRecord(pageId, null);
					outcome = { opens: judged, put };
					if (put.kind === "moved") continue;
					if (put.kind === "unread") {
						this.parkConflict(pageId, aside);
						return;
					}
					const was = await adapter.read(aside).catch(() => null);
					if (put.kind === "judged" && was === liveText) await adapter.remove(aside);
					else this.parkConflict(pageId, aside);
					current = put.kind === "judged" ? judged : put.text;
					continue;
				}
				if ((text === null || text !== current) && at === final && !this.scratchCandidates(pageId, at).includes(path)) continue;
				const st = await adapter.stat(path).catch(() => null);
				const kept = await this.freeConflictPath(final, st?.mtime ?? 0);
				await adapter.rename(path, kept);
				const moved = await adapter.read(kept).catch(() => null);
				if (moved !== null && moved === current) await adapter.remove(kept);
				else this.parkConflict(pageId, kept);
			}
		};
		try {
			await this.chain(pageId, run);
		} catch (err) {
			console.error("[handwriting] could not settle a save's leftover scratch file", pageId, err);
		}
		return outcome;
	}

	async function restoreFromTrash(this: PageStore, pageId: string): Promise<ParseResult | null> {
		const adapter = this.app.vault.adapter;
		if (typeof adapter.list !== "function") return null;
		const list = adapter.list.bind(adapter);
		const removal = this.removals.get(pageId);
		const prefix = `${pageId}-`;
		const plain: Array<{ file: string; home: string; gen: number }> = [];
		const external: Array<{ file: string; home: string; gen: number }> = [];
		for (const home of this.searchFolders()) {
			let files: string[];
			try {
				files = (await list(this.trashDirIn(home))).files;
			} catch {
				try {
					files = (await list(this.trashDirIn(home))).files;
				} catch {
					continue;
				}
			}
			for (const f of files) {
				const name = f.split("/").pop() ?? "";
				if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
				const gen = generationOf(f, prefix);
				if (gen >= 0) {
					plain.push({ file: f, home, gen });
					continue;
				}
				const ext = externalGenerationOf(f, prefix);
				if (ext >= 0) external.push({ file: f, home, gen: ext });
			}
		}
		plain.sort((a, b) => b.gen - a.gen);
		external.sort((a, b) => b.gen - a.gen);
		if (this.removals.get(pageId) !== removal) return null;
		return await this.restoreFirstOf(pageId, [...plain, ...external]);
	}

	async function restoreFirstOf(this: PageStore,
		pageId: string,
		candidates: Array<{ file: string; home: string }>,
	): Promise<ParseResult | null> {
		const adapter = this.app.vault.adapter;
		const removal = this.removals.get(pageId);
		for (const [index, { file, home }] of candidates.entries()) {
			let text: string | null = null;
			let parsed: ParseResult | null = null;
			for (let attempt = index === 0 ? 2 : 1; attempt > 0; attempt--) {
				try {
					text = await adapter.read(file);
				} catch {
					text = null;
					continue;
				}
				parsed = parsePage(text, pageId);
				if (!parsed.damaged) break;
			}
			if (text === null || parsed === null || parsed.damaged || parsed.data.pageId !== pageId) continue;
			if ((await this.findSidecar(pageId)).found) return await this.loadFromDisk(pageId, { restore: false });
			const final = this.pathIn(home, pageId);
			const order = parsed.data.surface === "block" ? ++this.readOrder : 0;
			try {
				await ensureFolder(adapter, home);
				if (parsed.data.images.length) await carryImageFiles(adapter, file, final, parsed.data);
				if (this.removals.get(pageId) !== removal) return null;
				await putLive(this, pageId, () => adapter.rename(file, final));
			} catch (err) {
				console.error("[handwriting] could not restore recycled ink", pageId, err);
				return { ...parsed, recovered: true, fromInkTrash: true, problem: "recovered from the ink trash" };
			}
			const st = await adapter.stat(final).catch(() => null);
			this.resolved.set(pageId, final);
			this.provisional.delete(pageId);
			if (recordRecovery(this, pageId, parsed, text, order, removal)) {
				if (st) this.knownMtime.set(pageId, st.mtime);
				this.knownHash.set(pageId, contentStamp(text));
			}
			this.onInkTrashRestored?.(pageId, final);
			return { ...parsed, recovered: true, fromInkTrash: true, problem: "restored from the ink trash" };
		}
		return null;
	}

	async function promoteTmpOverDamaged(this: PageStore,
		pageId: string,
		final: string,
		damagedMtime: number,
		damagedStamp: string
	): Promise<ParseResult | null> {
		const adapter = this.app.vault.adapter;
		const removal = this.removals.get(pageId);

		const known = this.scratchCandidates(pageId, final);
		const screened = await (async (): Promise<{ tmp: string; text: string } | null> => {
			for (const path of await this.scratchFiles(pageId, final).catch(() => this.scratchCandidates(pageId, final))) {
				if (!(await adapter.exists(path))) continue;
				const read = await adapter.read(path).catch(() => null);
				if (read === null) continue;
				const candidate = parsePage(read, pageId);
				if (candidate.damaged || candidate.futureVersion !== undefined || candidate.data.pageId !== pageId) continue;
				if (!known.includes(path) && !namesThisPage(read, candidate, pageId)) continue;
				return { tmp: path, text: read };
			}
			return null;
		})();
		if (screened === null) return null;
		const { tmp } = screened;
		const tmpStamp = contentStamp(screened.text);

		type Outcome =
			| { kind: "promoted"; keptAs: string; result: ParseResult; text: string; put: PutIn; stands: string | null }
			| { kind: "observed"; result: ParseResult }
			| { kind: "abandoned" };

		const run = async (): Promise<Outcome> => {
			if (!(await adapter.exists(final))) return { kind: "abandoned" };
			const st = await adapter.stat(final).catch(() => null);
			const order = ++this.readOrder;
			const finalText = await adapter.read(final);
			if (contentStamp(finalText) !== damagedStamp) {
				const reparsed = parsePage(finalText, pageId);
				if (!reparsed.damaged && recordRecovery(this, pageId, reparsed, finalText, order, removal)) {
					if (st) this.knownMtime.set(pageId, st.mtime);
					this.knownHash.set(pageId, contentStamp(finalText));
				}
				return { kind: "observed", result: reparsed };
			}
			if (!(await adapter.exists(tmp))) return { kind: "abandoned" };
			const tmpText = await adapter.read(tmp);
			if (contentStamp(tmpText) !== tmpStamp) return { kind: "abandoned" };
			const recheck = parsePage(tmpText, pageId);
			if (recheck.damaged) return { kind: "abandoned" };
			if (recheck.futureVersion !== undefined) return { kind: "abandoned" };
			if (recheck.data.pageId !== pageId) return { kind: "abandoned" };
			if (!known.includes(tmp) && !namesThisPage(tmpText, recheck, pageId)) return { kind: "abandoned" };
			const keptAs = await this.freeDamagedPath(final, damagedMtime);
			const found = await putLive(this, pageId, async () => {
				await adapter.rename(final, keptAs);
				return putIn(this, pageId, tmp, final, tmpText, known.includes(tmp), keptAs);
			});
			const put = tmpText;
			const page = recheck;
			const after = await adapter.stat(final).catch(() => null);
			if (recordRecovery(this, pageId, page, put, order, removal)) {
				if (after) this.knownMtime.set(pageId, after.mtime);
				this.knownHash.set(pageId, contentStamp(put));
			}
			return { kind: "promoted", keptAs, result: page, text: put, put: found, stands: standing(found, put, finalText) };
		};

		const chained = this.chainBehindAll(pageId, run);
		let outcome: Outcome;
		try {
			outcome = await chained;
		} catch (err) {
			console.error("[handwriting] sidecar recovery failed", pageId, err);
			return null;
		}
		if (outcome.kind === "abandoned") return null;
		if (outcome.kind === "observed") return outcome.result;
		const repaired = { ...outcome.result, recovered: true, problem: "main file unreadable; recovered the interrupted save" };
		const { put } = outcome;
		if (put.kind !== "unread") await oweSave(this, pageId, final, outcome.text, put, removal);
		await settleAround(this, pageId, final, outcome.stands);
		if (put.kind !== "moved") this.onRecovered?.(pageId, outcome.keptAs);
		if (put.kind !== "judged") {
			const carried = await this.recoverFlushCarrier(pageId, final, this.knownMtime.get(pageId) ?? 0, contentStamp(outcome.text), undefined, true);
			if (put.kind === "unread" && (carried === null || carried.damaged)) await oweSave(this, pageId, final, outcome.text, put, removal);
			if (carried !== null) return carried;
			if (put.kind === "moved") return repaired;
		}
		return { ...repaired, damagedKeptAs: outcome.keptAs };
	}

	function carrierFor(this: PageStore, final: string): string {
		return `${final}.flush`;
	}

	function parseCarrier(this: PageStore,
		text: string,
		pageId: string
	): { page: PageData; base: string | null; inFlight: Array<string | null> | null; legacyFirstNote?: true } | null {
		let raw: unknown;
		try {
			raw = JSON.parse(text);
		} catch {
			return null;
		}
		if (!raw || typeof raw !== "object") return null;
		const { flushBase, flushInFlight, page } = raw as { flushBase?: unknown; flushInFlight?: unknown; page?: unknown };
		if (flushBase !== null && typeof flushBase !== "string") return null;
		const inFlight =
			Array.isArray(flushInFlight) && flushInFlight.every((s) => s === null || typeof s === "string")
				? (flushInFlight as Array<string | null>)
				: null;
		if (!page || typeof page !== "object") return null;
		const parsed = parsePage(JSON.stringify(page), pageId);
		if (parsed.damaged || parsed.futureVersion !== undefined || parsed.data.pageId !== pageId) return null;
		if (flushBase === null && !Object.prototype.hasOwnProperty.call(raw, "flushInFlight")
			&& parsed.data.surface === "inline" && (page as { pageId?: unknown }).pageId === pageId) {
			return { page: parsed.data, base: flushBase, inFlight, legacyFirstNote: true };
		}
		return { page: parsed.data, base: flushBase, inFlight };
	}

	async function recoverFlushCarrier(this: PageStore,
		pageId: string,
		final: string,
		liveMtime: number,
		liveStamp: string | null,
		inspection?: { text: string; unchanged(staged?: string): Promise<void>; fresh(): void },
		displaced = false
	): Promise<LoadResult | null> {
		const adapter = this.app.vault.adapter;
		const carrier = this.carrierFor(final);
		const removal = this.removals.get(pageId);
		let blockOrder = 0;
		const locked = (err: unknown): LoadResult => {
			if (inspection) throw err;
			this.unreadable.set(pageId, null);
			return {
				data: emptyPage(pageId),
				recovered: true,
				damaged: true,
				problem: String(err),
				transient: true as const,
				damagedPath: final,
			};
		};
		if (!(await adapter.exists(carrier))) {
			const look = await lookPastExists(adapter, carrier);
			if (look.kind === "absent") return null;
			if (look.kind === "unseen") return locked(look.err);
		}
		let markedTmp: string | null = null;
		type Outcome =
			| { kind: "promoted"; keptAs: string | null; text: string; stuck?: { err: unknown } }
			| { kind: "aside"; keptAs: string }
			| { kind: "none"; stuck?: { err: unknown } }
			| { kind: "unseen"; err: unknown };
		const failed = (err: unknown): { err: unknown } => ({ err });
		const run = async (): Promise<Outcome> => {
			if (!(await adapter.exists(carrier))) {
				const look = await lookPastExists(adapter, carrier);
				if (look.kind === "absent") return { kind: "none" };
				if (look.kind === "unseen") throw look.err;
			}
			const carrierText = await adapter.read(carrier);
			if (inspection && inspection.text !== carrierText) return { kind: "none" };
			if (!inspection && isBoardInkId(pageId) && this.hasQueuedWrite(pageId) && currentCarrier(this, pageId, carrierText)) return { kind: "none" };
			const parsed = this.parseCarrier(carrierText, pageId);
			if (parsed === null) return { kind: "none" };
			let liveText: string | null = null;
			if (await adapter.exists(final)) {
				liveText = await adapter.read(final);
			} else {
				const look = await lookPastExists(adapter, final);
				if (look.kind === "present") liveText = await adapter.read(final);
				else if (look.kind === "unseen" && liveStamp === null) return { kind: "unseen", err: look.err };
			}
			const liveNow = liveText === null ? null : contentStamp(liveText);
			if (liveNow !== liveStamp && !displaced) return { kind: "none" };
			const pageText = serializePage(parsed.page);
			if (liveText === pageText) {
				const flushedLive = this.flushToDisk(final);
				if (flushedLive) await flushedLive;
				if (!(await stillReads(adapter, carrier, carrierText))) {
					console.warn("[handwriting] left a background flush in place: it changed since this open read it", carrier);
					return { kind: "none" };
				}
				const stuck = await adapter.remove(carrier).then(() => null, failed);
				return stuck ? { kind: "none", stuck } : { kind: "none" };
			}
			if (liveNow !== liveStamp || !carrierSucceeds(parsed, liveText, pageId)) {
				const mtime = (await adapter.stat(carrier).catch(() => null))?.mtime ?? 0;
				const base = `${stripJson(final)}.flush-conflict-${mtime}`;
				let aside = `${base}.json`;
				let keptBefore = false;
				for (let n = 2; await adapter.exists(aside); n++) {
					if ((await adapter.read(aside).catch(() => null)) === pageText) {
						keptBefore = true;
						break;
					}
					aside = `${base}-${n}.json`;
				}
				if (!keptBefore) await adapter.write(aside, pageText);
				const flushedAside = this.flushToDisk(aside);
				if (flushedAside) await flushedAside;
				if (!(await stillReads(adapter, carrier, carrierText))) {
					console.warn("[handwriting] background flush was built on other bytes; kept it as", aside, "and left the flush, changed since, in place");
					return { kind: "aside", keptAs: aside };
				}
				const stuck = await adapter.remove(carrier).then(() => null, failed);
				if (stuck) return { kind: "none", stuck };
				console.warn("[handwriting] background flush was built on other bytes; kept it as", aside);
				return { kind: "aside", keptAs: aside };
			}
			let keptAs: string | null = null;
			const tmp = this.tmpFor(final);
			if (liveStamp === null) await ensureFolder(adapter, folderOf(final));
			if (inspection) {
				await inspection.unchanged();
				inspection.fresh();
			} else if ((await adapter.exists(tmp)) && (await adapter.read(tmp).catch(() => null)) !== pageText) {
				const tst = await adapter.stat(tmp).catch(() => null);
				const stranded = await this.freeConflictPath(final, tst?.mtime ?? 0);
				await adapter.rename(tmp, stranded);
				this.parkConflict(pageId, stranded);
			}
			this.ownTmp.add(tmp);
			markedTmp = tmp;
			await adapter.write(tmp, pageText);
			const flushed = this.flushToDisk(tmp);
			if (flushed) await flushed;
			if (liveStamp !== null) {
				keptAs = await this.freeKeptPath(final, "superseded", liveMtime);
				await adapter.rename(final, keptAs);
			}
			if (inspection) {
				await inspection.unchanged(pageText);
				inspection.fresh();
			}
			if (parsed.page.surface === "block") blockOrder = ++this.readOrder;
			try {
				await adapter.rename(tmp, final);
			} catch (err) {
				this.ownTmp.delete(tmp);
				if (!(await adapter.exists(final))) throw err;
				const mtime = (await adapter.stat(carrier).catch(() => null))?.mtime ?? 0;
				const aside = await this.freeKeptPath(final, "flush-conflict", mtime);
				await adapter.rename(tmp, aside);
				if (inspection) {
					try {
						if (await adapter.read(aside) !== pageText || await adapter.read(carrier) !== carrierText)
							return { kind: "aside", keptAs: aside };
						inspection.fresh();
					} catch {
						return { kind: "aside", keptAs: aside };
					}
					return { kind: "aside", keptAs: aside };
				}
				if (!(await stillReads(adapter, carrier, carrierText))) {
					console.warn("[handwriting] a file landed at the page's name during flush recovery; kept the flush as", aside, "and left the flush, changed since, in place");
					return { kind: "aside", keptAs: aside };
				}
				const stuck = await adapter.remove(carrier).then(() => null, failed);
				if (stuck) return { kind: "none", stuck };
				console.warn("[handwriting] a file landed at the page's name during flush recovery; kept the flush as", aside);
				return { kind: "aside", keptAs: aside };
			}
			this.ownTmp.delete(tmp);
			if (inspection) {
				if (await adapter.read(final) !== pageText || await adapter.read(carrier) !== carrierText) return { kind: "none" };
				inspection.fresh();
				return { kind: "promoted", keptAs, text: pageText };
			}
			if (await stillReads(adapter, carrier, carrierText)) {
				const stuck = await adapter.remove(carrier).then(() => null, failed);
				if (stuck) return { kind: "promoted", keptAs, text: pageText, stuck };
			} else console.warn("[handwriting] left a background flush in place: it changed since this open read it", carrier);
			const after = await adapter.stat(final).catch(() => null);
			if (!blockOrder || (this.removals.get(pageId) === removal && (this.lastDiskRead.get(pageId)?.order ?? 0) <= blockOrder)) {
				if (after) this.knownMtime.set(pageId, after.mtime);
				this.knownHash.set(pageId, contentStamp(pageText));
			}
			return { kind: "promoted", keptAs, text: pageText };
		};
		let outcome: Outcome;
		try {
			outcome = await putLive(this, pageId, () => this.chainBehindAll(pageId, run));
		} catch (err) {
			if (!inspection) console.error("[handwriting] background flush recovery failed", pageId, err);
			if (markedTmp !== null) this.ownTmp.delete(markedTmp);
			return locked(err);
		}
		if (outcome.kind === "unseen") throw outcome.err;
		if (outcome.kind === "aside") this.onFlushKeptAside?.(pageId, outcome.keptAs);
		if (outcome.kind === "promoted" && outcome.keptAs !== null) this.onFlushPromoted?.(pageId, outcome.keptAs);
		if (outcome.kind !== "aside" && outcome.stuck) {
			console.error("[handwriting] background flush recovery failed", pageId, outcome.stuck.err);
			return locked(outcome.stuck.err);
		}
		if (outcome.kind !== "promoted") return null;
		const result = parsePage(outcome.text, pageId);
		if (blockOrder || isBoardInkId(pageId)) recordRecovery(this, pageId, result, outcome.text, blockOrder, removal);
		return {
			...result,
			recovered: true,
			problem: "recovered strokes from an interrupted background save",
		};
	}

	async function freeDamagedPath(this: PageStore, final: string, mtime: number): Promise<string> {
		return this.freeKeptPath(final, "damaged", mtime);
	}

	async function freeKeptPath(this: PageStore, final: string, label: string, mtime: number): Promise<string> {
		const adapter = this.app.vault.adapter;
		const base = `${stripJson(final)}.${label}-${mtime}`;
		let candidate = `${base}.json`;
		for (let n = 2; await adapter.exists(candidate); n++) {
			candidate = `${base}-${n}.json`;
		}
		return candidate;
	}

export function installPageStoreLoad(proto: PageStore): void {
	installMethods(proto, {
		load,
		loadFromDisk,
		findInterruptedSave,
		restoreFromTrash,
		restoreFirstOf,
		promoteTmpOverDamaged,
		scratchCandidates,
		scratchFiles,
		settleLeftoverSaves,
		carrierFor,
		parseCarrier,
		recoverFlushCarrier,
		freeDamagedPath,
		freeKeptPath,
	});
}
