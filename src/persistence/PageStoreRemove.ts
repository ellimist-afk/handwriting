import { carryImageFiles } from "../images/NoteImageFiles";
import { ensureFolder } from "./InkFolder";
import { PageData, parsePage, serializePage } from "../model/PageData";
import { runDetached } from "../util/Detached";
import { installMethods } from "../inline/InstallMethods";
import { contentStamp, folderOf, WRITE_MAX_RETRIES, WRITE_RETRY_MS, type PageStore } from "./PageStore";
import { carrierSucceeds, namesThisPage, restoreTriesAnother } from "./PageStoreLoad";

type CloneEnd = "cloned" | "none" | "unreadable" | "exists";
type CloneStep = ((page: PageData) => PageData | null | Promise<PageData | null>) & { over?: () => boolean };

export class PageRefused extends Error {
	constructor(readonly id: string, message: string) { super(message); }
}

declare module "./PageStore" {
	interface PageStore {
		clone(fromId: string, toId: string, ready?: CloneStep): Promise<CloneEnd>;
		discardPending(pageId: string): void;
		remove(pageId: string): Promise<boolean>;
		recycleFailedWrite(pageId: string, data: PageData, home: string | undefined, retriesLeft: number, tag?: string): void;
		dropLiveMoveRetry(pageId: string): void;
		dropLiveMoveRetries(): void;
	}
}

function holdsChoice(page: PageData): boolean {
	return page.noteCanvas !== undefined || page.notePaper !== undefined;
}

function samePage(read: PageData, inMemory: PageData, pageId: string): boolean {
	return serializePage(read) === serializePage(parsePage(serializePage(inMemory), pageId).data);
}

const landedMoves = new WeakSet<() => Promise<void>>();

const scratchOwed = new WeakMap<PageStore, Set<string>>();

function owedScratch(store: PageStore): Set<string> {
	let owed = scratchOwed.get(store);
	if (owed === undefined) scratchOwed.set(store, (owed = new Set()));
	return owed;
}


	async function clone(this: PageStore, fromId: string, toId: string, ready?: CloneStep): Promise<CloneEnd> {
		const adapter = this.app.vault.adapter, waits: Promise<void>[] = [];
		let result: CloneEnd = "none";
		const run = async (): Promise<void> => {
			const { path: src, found } = await this.resolveFor(fromId);
			if (!(await adapter.exists(src))) {
				if (found) throw new PageRefused(fromId, `${src} was there and is not found now`);
				result = "none";
				return;
			}
			const home = folderOf(src);
			const dest = this.pathIn(home, toId);
			if (await adapter.exists(dest)) {
				result = "exists";
				return;
			}
			let text: string;
			try {
				text = await adapter.read(src);
			} catch (err) {
				throw new PageRefused(fromId, (err as Error).message);
			}
			const parsed = parsePage(text, fromId);
			if (parsed.damaged || parsed.futureVersion !== undefined) {
				result = "unreadable";
				return;
			}
			const { folder } = this;
			const still = (): void => {
				if (waits.length > 0 && (ready?.over?.() || this.movingFolder || this.folder !== folder)) throw new Error(`the copy of ${fromId} was ended`);
			};
			const write = async (page: PageData | null): Promise<void> => {
				if (!page) return;
				const out = serializePage({ ...page, pageId: toId });
				still();
				await ensureFolder(adapter, home);
				const tmp = this.tmpFor(dest);
				await carryImageFiles(adapter, src, dest, parsed.data, toId);
				still();
				await adapter.write(tmp, out);
				still();
				await adapter.rename(tmp, dest);
				still();
				this.resolved.set(toId, dest);
				const st = await adapter.stat(dest).catch(() => null);
				if (st) this.knownMtime.set(toId, st.mtime);
				this.knownHash.set(toId, contentStamp(out));
				result = "cloned";
			};
			const step = ready ? ready(parsed.data) : parsed.data;
			if (!(step instanceof Promise)) return write(step);
			waits.push(step.then(write));
		};
		const chained = this.chain(fromId, async () => {
			await run();
		});
		this.tails.set(toId, chained.catch(() => undefined));
		await chained;
		await Promise.all(waits);
		return result;
	}

	function discardPending(this: PageStore, pageId: string): void {
		this.pending.delete(pageId);
		this.pendingWriter.delete(pageId);
		this.pendingCovers.delete(pageId);
		this.clearTimers(pageId);
	}

	async function remove(this: PageStore, pageId: string): Promise<boolean> {
		let waiting = this.liveMoveRetries.get(pageId);
		this.dropLiveMoveRetry(pageId);
		this.removals.set(pageId, (this.removals.get(pageId) ?? 0) + 1);
		const adapter = this.app.vault.adapter;
		const queued = this.pending.get(pageId);
		if (queued !== undefined || (this.inFlight.get(pageId)?.length ?? 0) > 1) this.removedWithQueued.set(pageId, this.removals.get(pageId) ?? 0);
		const queuedCovers = this.pendingCovers.get(pageId);
		const carrierWritten = this.carriersWritten.get(pageId);
		this.pending.delete(pageId);
		this.pendingWriter.delete(pageId);
		this.pendingCovers.delete(pageId);
		this.contentCheckedAt.delete(pageId);
		this.observedMissing.delete(pageId);
		this.lastWriter.delete(pageId);
		this.consumedSeq.delete(pageId);
		const pinned = this.resolved.get(pageId);
		this.resolved.delete(pageId);
		this.provisional.delete(pageId);
		this.displacedProvisional.delete(pageId);
		this.clearTimers(pageId);
		let gone = false;
		const run = async (): Promise<void> => {
			const knownHash = this.knownHash.get(pageId);
			const knownMtime = this.knownMtime.get(pageId);
			this.knownMtime.delete(pageId);
			this.knownHash.delete(pageId);
			let final: string | undefined = pinned;
			let recycled = false;
			let queuedLetGo = false;
			let liveMoved: string | null | undefined;
			const dropJudged = async (path: string): Promise<void> => {
				try {
					await adapter.remove(path);
				} catch (err) {
					console.error("[handwriting] could not remove a judged copy from the trash", path, err);
				}
			};
			const moveLive = async (at: string): Promise<void> => {
				if (!(await adapter.exists(at))) return;
				const home = folderOf(at);
				await ensureFolder(adapter, this.trashDirIn(home));
				const moved = await this.freeTrashPath(pageId, home, "external");
				await carryImageFiles(adapter, at, moved);
				await adapter.rename(at, moved);
				const text = await adapter.read(moved).catch(() => null);
				if (text !== null && knownHash !== undefined && contentStamp(text) === knownHash) await dropJudged(moved);
			};
			const recycleScratch = async (at: string): Promise<boolean> => {
				const carrier = this.carrierFor(at);
				let tmpOpens: string | undefined;
				let allGone = true;
				const owed = owedScratch(this);
				if (owed.has(pageId) && liveMoved === null) liveMoved = undefined;
				const besides = [at];
				for (const folder of this.searchFolders()) {
					const other = this.pathIn(folder, pageId);
					if (!besides.includes(other)) besides.push(other);
				}
				for (const beside of besides) {
					const home = folderOf(beside);
					const scratch = await this.scratchFiles(pageId, beside).catch((err: unknown) => {
						console.error("[handwriting] could not list a deleted page's folder for its interrupted saves", pageId, err);
						allGone = false;
						return this.scratchCandidates(pageId, beside);
					});
					for (const tmp of scratch) {
						let out = false;
						try {
							if (await adapter.exists(tmp)) {
								await ensureFolder(adapter, this.trashDirIn(home));
								const moved = await this.freeTrashPath(pageId, home, "tmp");
								await carryImageFiles(adapter, tmp, moved);
								await adapter.rename(tmp, moved);
								out = true;
								if (queued === undefined && liveMoved === null && tmpOpens === undefined) {
									const text = await adapter.read(moved).catch(() => null);
									const parsed = text === null ? null : parsePage(text, pageId);
								const names = this.scratchCandidates(pageId, beside).includes(tmp) || (text !== null && parsed !== null && namesThisPage(text, parsed, pageId));
								if (text !== null && parsed !== null && !parsed.damaged && parsed.data.pageId === pageId && names) {
										const plain = await this.freeTrashPath(pageId, home);
										await adapter.rename(moved, plain);
										tmpOpens = text;
									}
								}
							}
						} catch (err) {
							console.error("[handwriting] could not recycle an interrupted save", tmp, err);
							if (!out) allGone = false;
						}
						this.ownTmp.delete(tmp);
					}
				}
				if (allGone) owed.delete(pageId);
				else if (queued !== undefined || liveMoved !== null || tmpOpens !== undefined) owed.add(pageId);
				const home = folderOf(at);
				try {
					if (await adapter.exists(carrier)) {
						const covered =
							carrierWritten !== undefined && queuedCovers !== undefined && queuedCovers >= carrierWritten;
						await ensureFolder(adapter, this.trashDirIn(home));
						const dest = await this.freeTrashPath(pageId, home, "flush");
						await carryImageFiles(adapter, carrier, dest);
						await adapter.rename(carrier, dest);
						const parsed = this.parseCarrier(await adapter.read(dest), pageId);
						if (parsed !== null && covered && queued !== undefined && samePage(parsed.page, queued, pageId)) {
							await dropJudged(dest);
						} else if (parsed !== null) {
							const base = tmpOpens ?? liveMoved;
							const opens = queued === undefined && base !== undefined && carrierSucceeds(parsed, base, pageId);
							const to = await this.freeTrashPath(pageId, home, opens ? undefined : "flush");
							await adapter.write(to, serializePage(parsed.page));
							const flushed = this.flushToDisk(to);
							if (flushed) await flushed;
							await dropJudged(dest);
						}
					}
				} catch (err) {
					console.error("[handwriting] could not recycle a background flush", carrier, err);
				}
				return allGone;
			};
			const stampAt = async (at: string): Promise<string | undefined> => {
				try {
					return contentStamp(await adapter.read(at));
				} catch {
					return undefined;
				}
			};
			const retryMove = (at: string, left: number, found: string | undefined): void => {
				const take = async (): Promise<void> => {
					try {
						await moveLive(at);
					} catch (err) {
						console.error("[handwriting] sidecar recycle failed again", pageId, err);
						if (left > 1) retryMove(at, left - 1, await stampAt(at));
						return;
					}
					if (await recycleScratch(at)) landedMoves.add(take);
				};
				const entry = { timer: 0, at, take };
				entry.timer = window.setTimeout(() => {
					const again = async (): Promise<void> => {
						if (this.liveMoveRetries.get(pageId) !== entry) return;
						if (this.pending.has(pageId) || this.resolved.has(pageId)) {
							this.liveMoveRetries.delete(pageId);
							return;
						}
						if (found !== undefined && (await adapter.exists(at))) {
							const now = await stampAt(at);
							if (now === undefined) {
								if (left > 1 && this.liveMoveRetries.get(pageId) === entry) retryMove(at, left - 1, found);
								else if (this.liveMoveRetries.get(pageId) === entry) this.liveMoveRetries.delete(pageId);
								return;
							}
							if (now !== found) {
								if (this.liveMoveRetries.get(pageId) === entry) this.liveMoveRetries.delete(pageId);
								return;
							}
						}
						try {
							await moveLive(at);
						} catch (err) {
							console.error("[handwriting] sidecar recycle failed again", pageId, err);
							if (left > 1 && this.liveMoveRetries.get(pageId) === entry) retryMove(at, left - 1, found);
							else if (this.liveMoveRetries.get(pageId) === entry) this.liveMoveRetries.delete(pageId);
							return;
						}
						if (this.liveMoveRetries.get(pageId) === entry) this.liveMoveRetries.delete(pageId);
						await recycleScratch(at);
					};
					runDetached(this.chain(pageId, again), `move a deleted note's ink file into the trash again ${pageId}`);
				}, WRITE_RETRY_MS);
				this.liveMoveRetries.set(pageId, entry);
			};
			const armed = this.liveMoveRetries.get(pageId);
			if (armed !== undefined) {
				this.dropLiveMoveRetry(pageId);
				waiting = armed;
			}
			let took = false;
			try {
				if (final === undefined || !(await adapter.exists(final))) {
					const now = await this.findSidecar(pageId);
					if (now.found || final === undefined) final = now.path;
				}
				if (queued !== undefined) {
					const empty =
						queued.strokes.length === 0 &&
						queued.textBoxes.length === 0 &&
						queued.images.length === 0 &&
						Object.keys(queued.unknownTop).length === 0 &&
						!holdsChoice(queued);
					if (!empty) {
						const home = folderOf(final);
						await ensureFolder(adapter, this.trashDirIn(home));
						const to = await this.freeTrashPath(pageId, home);
						if (queued.images.length) await carryImageFiles(adapter, final, to, queued);
						await adapter.write(to, serializePage(queued));
						const flushed = this.flushToDisk(to);
						if (flushed) await flushed;
					}
					queuedLetGo = true;
					await moveLive(final);
				} else if (waiting !== undefined && waiting.at === final) {
					took = true;
					await waiting.take();
					gone = landedMoves.has(waiting.take);
				} else if (await adapter.exists(final)) {
					const home = folderOf(final);
					await ensureFolder(adapter, this.trashDirIn(home));
					const moved = await this.freeTrashPath(pageId, home);
					await carryImageFiles(adapter, final, moved);
					await adapter.rename(final, moved);
					let empty = false;
					try {
						const text = await adapter.read(moved);
						liveMoved = text;
						const parsed = parsePage(text, pageId);
						empty =
							!parsed.damaged &&
							parsed.futureVersion === undefined &&
							parsed.data.strokes.length === 0 &&
							parsed.data.textBoxes.length === 0 &&
							parsed.data.images.length === 0 &&
							Object.keys(parsed.data.unknownTop).length === 0 &&
							!holdsChoice(parsed.data);
					} catch {
						/* empty */
					}
					if (empty && !(await restoreTriesAnother(this, pageId, moved))) await dropJudged(moved);
				} else {
					liveMoved = null;
				}
				if (!took) gone = true;
				recycled = true;
			} catch (err) {
				console.error("[handwriting] sidecar recycle failed", pageId, err);
				if (!queuedLetGo) {
					if (knownMtime !== undefined && !this.knownMtime.has(pageId)) this.knownMtime.set(pageId, knownMtime);
					if (knownHash !== undefined && !this.knownHash.has(pageId)) this.knownHash.set(pageId, knownHash);
				}
				if (queued !== undefined && !queuedLetGo && !this.pending.has(pageId)) {
					this.pending.set(pageId, queued);
					this.pendingCovers.set(pageId, queuedCovers);
				} else if (queuedLetGo && final !== undefined) {
					retryMove(final, WRITE_MAX_RETRIES, await stampAt(final));
				}
			}
			if (final !== undefined && recycled && !took && !(await recycleScratch(final))) gone = false;
		};
		await this.chain(pageId, run);
		return gone;
	}

	function recycleFailedWrite(this: PageStore,
		pageId: string,
		data: PageData,
		home: string | undefined,
		retriesLeft: number,
		tag?: string
	): void {
		const empty =
			data.strokes.length === 0 &&
			data.textBoxes.length === 0 &&
			data.images.length === 0 &&
			Object.keys(data.unknownTop).length === 0 &&
			!holdsChoice(data);
		if (empty) return;
		const adapter = this.app.vault.adapter;
		const run = async (): Promise<void> => {
			let folder = home;
			try {
				if (folder === undefined) folder = folderOf((await this.findSidecar(pageId)).path);
				await ensureFolder(adapter, this.trashDirIn(folder));
				if (data.images.length) await carryImageFiles(adapter, this.pathIn(folder, pageId), this.trashDirIn(folder) + "/page", data);
				await adapter.write(await this.freeTrashPath(pageId, folder, tag), serializePage(data));
			} catch (err) {
				console.error("[handwriting] recycle of a save that failed after its note was deleted failed", pageId, err);
				if (retriesLeft > 0) {
					window.setTimeout(() => this.recycleFailedWrite(pageId, data, folder, retriesLeft - 1, tag), WRITE_RETRY_MS);
				} else {
					this.onWriteError?.(pageId, String(err));
				}
			}
		};
		runDetached(this.chain(pageId, run), `recycle a save that failed after its note was deleted ${pageId}`);
	}

	function dropLiveMoveRetry(this: PageStore, pageId: string): void {
		const entry = this.liveMoveRetries.get(pageId);
		if (entry === undefined) return;
		window.clearTimeout(entry.timer);
		this.liveMoveRetries.delete(pageId);
	}

	function dropLiveMoveRetries(this: PageStore): void {
		for (const entry of this.liveMoveRetries.values()) window.clearTimeout(entry.timer);
		this.liveMoveRetries.clear();
	}

export function installPageStoreRemove(proto: PageStore): void {
	installMethods(proto, {
		clone,
		discardPending,
		remove,
		recycleFailedWrite,
		dropLiveMoveRetry,
		dropLiveMoveRetries,
	});
}
