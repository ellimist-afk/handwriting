/**
 * The page store's load and recovery methods: reading a page from disk, the interrupted-save and trash lookups, the flush-carrier
 * recovery and the free-name helpers they use. They are methods of PageStore, installed on its prototype when PageStore.ts loads.
 */
import { ensureFolder } from "./InkFolder";
import { emptyPage, PageData, parsePage, ParseResult, serializePage } from "../model/PageData";
import { installMethods } from "../inline/InstallMethods";
import { contentStamp, folderOf, type LoadResult, stripJson, type PageStore } from "./PageStore";
import { markLoadedRead } from "./PageStoreWrite";

declare module "./PageStore" {
	interface PageStore {
		load(pageId: string, options?: { restore?: boolean; reloadRead?: boolean }): Promise<LoadResult | null>;
		loadFromDisk(pageId: string, options: { restore?: boolean; reloadRead?: boolean }): Promise<LoadResult | null>;
		findInterruptedSave(pageId: string, final: string): Promise<{ tmp: string; live: string; text: string; result: ParseResult } | null>;
		restoreFromTrash(pageId: string): Promise<ParseResult | null>;
		restoreFirstOf(pageId: string, candidates: Array<{ file: string; home: string }>): Promise<ParseResult | null>;
		promoteTmpOverDamaged(pageId: string, final: string, damagedMtime: number, damagedStamp: string): Promise<ParseResult | null>;
		carrierFor(final: string): string;
		parseCarrier(text: string, pageId: string): { page: PageData; base: string | null; inFlight: Array<string | null> | null } | null;
		recoverFlushCarrier(pageId: string, final: string, liveMtime: number, liveStamp: string | null): Promise<ParseResult | null>;
		freeDamagedPath(final: string, mtime: number): Promise<string>;
		freeKeptPath(final: string, label: string, mtime: number): Promise<string>;
	}
}

function generationOf(file: string, prefix: string): number {
	const name = (file.split("/").pop() ?? "").slice(prefix.length, -".json".length);
	const m = /^(\d+)(?:-(\d+))?$/.exec(name);
	if (!m) return -1;
	return Number(m[1]) * 1000 + Number(m[2] ?? 1);
}

/**
 * The same sort key for a copy `remove` set aside because another device
 * wrote it: `<pageId>-<stamp>[-<n>]-external.json` reads as the plain name
 * would, any other name -1.
 */
function externalGenerationOf(file: string, prefix: string): number {
	const name = file.split("/").pop() ?? "";
	const tag = "-external.json";
	if (!name.endsWith(tag)) return -1;
	return generationOf(name.slice(0, -tag.length) + ".json", prefix);
}

/**
 * Does `page` hold every stroke id of the live file's page? False when the
 * live bytes do not parse whole: a partial read proves nothing. A page in a
 * newer format than this build reads is a partial read too, even when every
 * stroke it shows decoded (parsePage reports it without `damaged`).
 */
function holdsEveryStroke(page: PageData, liveText: string | null, pageId: string): boolean {
	if (liveText === null) return false;
	const live = parsePage(liveText, pageId);
	if (live.damaged || live.futureVersion !== undefined) return false;
	const ids = new Set(page.strokes.map((s) => s.id));
	return live.data.strokes.every((s) => ids.has(s.id));
}

/**
 * Is a background flush's carrier the successor of the live bytes beside it (`liveText`, null when there is no live
 * file)? Load promotes it when it is, and remove files its page as the newest plain generation, so a note deleted
 * without being opened restores the ink an open would have shown.
 *
 * With no live file, yes, as an interrupted save is. Built on exactly the live bytes, yes. Built on other bytes, it is
 * still the successor when a save that was already in flight when the carrier was written landed first and moved the
 * live file on, and the carrier names those bytes' exact stamp among its saves in flight: its page was composed after
 * that save left the queue, so it is the newer page whatever it erased, split or undid. A carrier that cannot say
 * which bytes its saves wrote (an older build's carrier, or a save whose bytes were not known yet) is the successor
 * only when it also holds every stroke the live page has. Stroke ids alone also match bytes another device wrote after
 * moving a stroke, and promoting those would move the stroke back. Anything else, no.
 */
export function carrierSucceeds(
	carrier: { page: PageData; base: string | null; inFlight: Array<string | null> | null },
	liveText: string | null,
	pageId: string
): boolean {
	if (liveText === null) return true;
	const liveStamp = contentStamp(liveText);
	if (carrier.base === liveStamp) return true;
	if (carrier.inFlight !== null && carrier.inFlight.includes(liveStamp)) return true;
	const cannotSay = carrier.inFlight === null || carrier.inFlight.includes(null);
	return cannotSay && holdsEveryStroke(carrier.page, liveText, pageId);
}

/**
 * A second look at a file `exists` answered false for. Obsidian's `exists` answers false on any error (a denied
 * access, a busy disk), so false alone does not say the file is missing, and a load that took it as missing wrote a
 * carrier or an older trash generation over the live ink. `stat` is asked once: a file it meets is "present" (one the
 * process may open but not list), a not-found or a null answer is "absent", and any other error is "unseen": the file
 * may be there, and the caller must not act as if it were not.
 *
 * A not-found error with no code counts as absent: the mobile host sets ENOENT only when its message says "does not
 * exist", and a page with no ink file must still open blank there. The gap this leaves: a file that IS there, whose
 * look fails with no code, cannot be told from a missing one and is still taken as missing.
 */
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


	/**
	 * `restore: false` skips the trash lookup and answers null as if the trash
	 * were empty, leaving it untouched. For ids that must never come back from
	 * the trash: a PDF id is content-derived, so a new same-bytes file would
	 * otherwise revive a retired copy's ink.
	 *
	 * A result with `transient` set means the read itself threw: the file may
	 * be healthy and simply not readable yet (a sync client mid-write, a cloud
	 * placeholder). It still carries `damaged`, so every caller keeps failing
	 * closed, and the poll keeps watching the page (see observeUnreadable).
	 */
	async function load(this: PageStore, pageId: string, options: { restore?: boolean; reloadRead?: boolean } = {}): Promise<LoadResult | null> {
		// The page is opened again: a deleted note's move of its live file still to be tried is not this page's now, and
		// the file stays where the load finds it.
		this.dropLiveMoveRetry(pageId);
		// A page with a write queued is live in memory and disk is behind it.
		// Reading disk here would move the baseline to whatever revision is
		// there now (another device's, a rename's) and the queued write would
		// then land over it with no conflict copy. So the answer is the page
		// held in memory, a copy because the writer still hashes its own, and
		// disk, the trash lookup and the baseline are not touched. This covers
		// every call: `restore` only decides the trash lookup for a missing
		// file, and a page with a queued write is not missing.
		const held = this.latestUnlanded(pageId);
		if (held) {
			return {
				data: {
					...held,
					textBoxes: held.textBoxes.map((t) => ({ ...t })),
					images: held.images.map((i) => ({ ...i })),
					strokes: held.strokes.map((st) => ({ ...st })),
				},
				recovered: false,
			};
		}
		const result = await this.loadFromDisk(pageId, options);
		if (!result?.damaged) this.unreadable.delete(pageId);
		return result;
	}

	async function loadFromDisk(this: PageStore, pageId: string, options: { restore?: boolean; reloadRead?: boolean }): Promise<LoadResult | null> {
		const adapter = this.app.vault.adapter;
		let readFrom: string | undefined;
		try {
			// Not `path()` alone: a page can still be sitting in the default
			// folder if a folder change was interrupted, or because this device's
			// data.json never named the folder the vault actually uses. See
			// resolvePath - which also PINS what it finds, so the save that
			// follows this load writes to the file the load read. Inside the
			// try because it builds paths, and path() asserts.
			let final = await this.resolvePath(pageId);
			readFrom = final;
			// `exists` answers false on any error, so a false is looked at once more (lookPastExists). A live file
			// that could not be looked at ends this load as a read that threw (the catch below), not as a page with
			// no ink file, whose carrier or trash generation would then be written over it.
			let look = (await adapter.exists(final)) ? null : await lookPastExists(adapter, final);
			if (look?.kind === "unseen") throw look.err;
			// Absent here: each other folder's file is looked at once more, and the first one met is read and pinned.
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
				// Stat BEFORE read, deliberately: if an external writer lands
				// between the two, the recorded mtime is then OLDER than the
				// file, and the next write sees a mismatch and preserves the
				// external state as a conflict. The reverse order (read, then
				// stat) records THEIR mtime against OUR content, and the guard
				// would then miss the revision and clobber it. A false
				// conflict is recoverable; a missed one is not.
				const st = look === null ? await adapter.stat(final).catch(() => null) : { mtime: look.mtime };
				const text = await adapter.read(final);
				const result = parsePage(text, pageId);
				if (!result.damaged) {
					if (st) this.knownMtime.set(pageId, st.mtime);
					const stamp = contentStamp(text);
					this.knownHash.set(pageId, stamp);
					markLoadedRead(this, pageId, stamp, options.reloadRead === true);
					// A LOAD HIT confirms the pin. `resolveFor` has just proven
					// no copy exists in any other well-known folder, and the
					// page has now been READ from this one, so it is no longer
					// merely where this device wrote blind - it is where the
					// page is. Later resolves stop paying for the extra look.
					this.provisional.delete(pageId);
					// Both well-known folders held this page and neither copy
					// held the other: keep the one not served as a fork pair.
					await this.preserveTwoFolderFork(pageId, final, text);
					// A background flush (`flushDispatch`) left its carrier and the
					// app was killed before the chained save landed: the carrier
					// holds the newest strokes.
					return (await this.recoverFlushCarrier(pageId, final, st?.mtime ?? 0, contentStamp(text))) ?? result;
				}
				// The main file is corrupt. Exactly one recovery case: its own
				// interrupted save is a complete, current-format page for this
				// id. Anything less keeps the read-only lock.
				this.unreadable.set(pageId, contentStamp(text));
				// Not when the only fault is ink under a key this build does not
				// read: that file is most likely a newer build's, and a leftover
				// save put in its place would become the page on every device.
				// It keeps its place, locked, as when no save was left behind.
				if (result.onlyUnknownPointKeys) return { ...result, damagedPath: final };
				return (
					(await this.promoteTmpOverDamaged(pageId, final, st?.mtime ?? 0, contentStamp(text))) ?? {
						...result,
						damagedPath: final,
					}
				);
			}
			// No live sidecar. An interrupted save's .tmp is looked for beside
			// the resolved path first, then beside the page's name in every
			// other folder it can be served from (findInterruptedSave).
			//
			// The .tmp is judged BEFORE a background flush's carrier (R2). The
			// carrier used to be promoted first, unconditionally, so a carrier
			// from an older flush beat the newer save whose .tmp was waiting
			// beside it and the newest strokes were gone with no message.
			// A usable .tmp is promoted below and the carrier
			// is then judged against it exactly as against a live file. With no
			// usable .tmp the carrier is promoted, as an interrupted save would be.
			const save = await this.findInterruptedSave(pageId, final);
			if (save === null || save.result.damaged) {
				const carried = await this.recoverFlushCarrier(pageId, final, 0, null);
				if (carried !== null) return carried;
			}
			if (save !== null) {
				const { tmp, live, text, result } = save;
				// PROMOTED, not just read. Recovering the content and leaving
				// it in the .tmp meant the only copy on disk was still the
				// scratch file the next save writes to - so that save opened
				// by overwriting the very bytes it had just recovered from,
				// and a failure mid-write took them with it. Renaming makes
				// the recovered page a real sidecar first, and the next save
				// then has something to fall back to like any other page.
				//
				// Damage is not promoted: it may still be recoverable by hand,
				// and a corrupt file in the live path is worse than one in a
				// .tmp nobody is reading.
				if (result.damaged) this.unreadable.set(pageId, contentStamp(text));
				if (!result.damaged) {
					try {
						// Into the .tmp's OWN folder: a save interrupted in the
						// other well-known folder comes back there, where the
						// vault's other devices can see it.
						await this.putAtLiveName(pageId, () => adapter.rename(tmp, live));
						// The page now exists, so where it exists is settled -
						// a fact, not a provisional guess.
						this.resolved.set(pageId, live);
						this.provisional.delete(pageId);
						const st = await adapter.stat(live).catch(() => null);
						if (st) this.knownMtime.set(pageId, st.mtime);
						this.knownHash.set(pageId, contentStamp(text));
						// A carrier beside it is now judged against the promoted
						// page: built on its bytes, or holding every stroke it has,
						// the carrier is promoted and this page kept as superseded;
						// otherwise the carrier's page is kept aside and announced.
						const carried = await this.recoverFlushCarrier(pageId, live, st?.mtime ?? 0, contentStamp(text));
						if (carried !== null) return carried;
					} catch (err) {
						// The content is in hand either way; the caller gets it
						// and the next save will write it out properly.
						console.error("[handwriting] could not promote a recovered .tmp", pageId, err);
					}
				}
				return {
					...result,
					recovered: true,
					problem: result.problem ?? "recovered from interrupted write",
					...(result.damaged ? { damagedPath: tmp } : {}),
				};
			}
		} catch (err) {
			// Nothing usable came back, so callers must still fail closed
			// (render nothing, write nothing) or this placeholder becomes the
			// file's new contents. But a THROW is not a bad payload: the file
			// may be healthy and not readable yet - a sync client mid-write, a
			// cloud placeholder, a busy disk at vault open. Reporting it as
			// damage told users a good file was broken and locked the note
			// until a reopen. It is `transient`: still `damaged` for
			// every caller that fails closed on that flag, and watched by the
			// poll so the next successful read heals it.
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
		// No live sidecar and no interrupted write. Before calling this page
		// blank, look in our own trash: a note restored from Obsidian's
		// .trash, or undeleted by a sync client, comes back carrying the id
		// its ink is filed under, and that ink was recycled when the note
		// went. Nothing ever brought it back, so the note reopened empty and
		// the next stroke began a SECOND sidecar under the same id, diverging
		// from the copy sitting in the trash folder.
		const restored = options.restore === false ? null : await this.restoreFromTrash(pageId);
		if (restored === null) this.observedMissing.add(pageId);
		return restored;
	}

	/**
	 * The interrupted save to recover from when no live sidecar exists, or
	 * null: the `.tmp` beside `final` (the resolved path) first, then the
	 * `.tmp` beside the page's name in every other folder a page can be
	 * served from, in `searchFolders` order.
	 *
	 * A page served from the OTHER well-known folder is saved there, beside
	 * the file the write found (writeNow), and after a restart nothing
	 * remembers that: the pin is gone, `findSidecar` sees only final names
	 * and answers the configured folder, and only THAT folder's `.tmp` was
	 * checked. The intact save next door was never considered, so a page
	 * whose new bytes sat complete on disk read as absent, and the next
	 * stroke started a second sidecar beside them.
	 *
	 * The first candidate that is a complete page for THIS id wins, so the
	 * resolved path keeps the precedence it has today and a scratch file for
	 * some other page is never promoted under this one's name. A candidate
	 * that will not parse is reported only when no candidate does, and is
	 * never promoted (load explains why). Costs one `exists` per extra
	 * folder, only on a load that found no live sidecar.
	 */
	async function findInterruptedSave(this: PageStore,
		pageId: string,
		final: string
	): Promise<{ tmp: string; live: string; text: string; result: ParseResult } | null> {
		const adapter = this.app.vault.adapter;
		const candidates = [final];
		for (const folder of this.searchFolders()) {
			const live = this.pathIn(folder, pageId);
			if (!candidates.includes(live)) candidates.push(live);
		}
		let damaged: { tmp: string; live: string; text: string; result: ParseResult } | null = null;
		for (const live of candidates) {
			const tmp = this.tmpFor(live);
			if (!(await adapter.exists(tmp))) continue;
			const text = await adapter.read(tmp);
			const result = parsePage(text, pageId);
			if (result.damaged) {
				damaged ??= { tmp, live, text, result };
				continue;
			}
			if (result.data.pageId !== pageId) continue;
			return { tmp, live, text, result };
		}
		return damaged;
	}

	/**
	 * The newest trashed generation for this page, moved back into place.
	 *
	 * Only ever reached when the live path and the .tmp are both absent, so
	 * this can never displace a real file. Candidates are matched by name and
	 * then CONFIRMED by the pageId inside them, because the name alone is
	 * ambiguous: pdf instance ids are `pdf-<hex>` and `pdf-<hex>-2`, so one
	 * page's trash prefix can match another page's generations.
	 *
	 * A generation that will not parse is left where it is. It may still be
	 * recoverable by hand, and promoting damage over a page the caller would
	 * otherwise treat as absent turns a recoverable problem into a locked one.
	 *
	 * EVERY well-known folder's trash is searched, and the page is restored
	 * into the folder whose trash held it - not into the configured one. A
	 * device configured for `.handwriting` restoring a note whose ink was
	 * recycled from `handwriting/` used to put the live file in `.handwriting/`,
	 * where sync cannot see it, while the other device (which had the deletion)
	 * opened the note blank and started a second sidecar on its first stroke.
	 *
	 * An `-external` copy is the fallback: the live file `remove` found
	 * written by another device and set aside. It is tried, newest first and
	 * through the same checks, only when no plain generation restores, so a
	 * note whose live ink came from another device comes back with that ink
	 * instead of opening blank. When a plain one restores, every `-external`
	 * copy stays in the trash.
	 *
	 * Every other TAGGED generation is never a candidate here. A
	 * `-wipe` one is preserve()'s own Delete-all safety copy: it exists so the
	 * user's own trash still holds ink they deliberately wiped. Deleting a
	 * note right after a wipe recycles nothing new (the live file is provably
	 * empty), so without this exclusion the wipe copy would be the only
	 * generation on disk and restoring the note would silently bring back ink
	 * the user chose to erase. The others are what `remove` found beside the
	 * page: `-tmp` an interrupted save, `-flush` a background-flush carrier,
	 * `-superseded` a save that failed after the delete, older than the
	 * queued state the delete recycled. Each is kept for the user to recover
	 * by hand; none is this page's last live state, and promoting one would
	 * put an unfinished or older save in the live file with no message.
	 */
	async function restoreFromTrash(this: PageStore, pageId: string): Promise<ParseResult | null> {
		const adapter = this.app.vault.adapter;
		if (typeof adapter.list !== "function") return null;
		const list = adapter.list.bind(adapter);
		const prefix = `${pageId}-`;
		// Tagged with the folder that owns the trash, because that folder is
		// where the page goes back to.
		const plain: Array<{ file: string; home: string; gen: number }> = [];
		const external: Array<{ file: string; home: string; gen: number }> = [];
		for (const home of this.searchFolders()) {
			let files: string[];
			try {
				files = (await list(this.trashDirIn(home))).files;
			} catch {
				// Listed once more first: the desktop adapter stats each entry with no catch, so one file gone
				// between its read and its stat (a sync tool's temporary file) rejects the whole listing once,
				// and the note opened blank with its ink in the trash. A second rejection is no trash there
				// yet, or one that cannot be enumerated: skipped, as before.
				try {
					files = (await list(this.trashDirIn(home))).files;
				} catch {
					continue;
				}
			}
			for (const f of files) {
				const name = f.split("/").pop() ?? "";
				if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
				// A plain generation, `<pageId>-<stamp>[-<n>].json`, or an
				// `-external` one. Every other tagged name reads -1 in both.
				const gen = generationOf(f, prefix);
				if (gen >= 0) {
					plain.push({ file: f, home, gen });
					continue;
				}
				const ext = externalGenerationOf(f, prefix);
				if (ext >= 0) external.push({ file: f, home, gen: ext });
			}
		}
		// Newest first, ACROSS the folders. The names carry a wall-clock stamp
		// and a counter, so lexical order is wrong once the counter reaches two
		// digits; the generations are few, so this compares the numbers. Equal
		// stamps keep the folder order above, which is the configured folder
		// first - the same tie-break every other lookup here makes.
		plain.sort((a, b) => b.gen - a.gen);
		external.sort((a, b) => b.gen - a.gen);
		// One list, plain first: an `-external` copy is still tried only when no
		// plain generation restores, and one tried after a plain one failed is
		// looked past like any older generation (restoreFirstOf).
		return await this.restoreFirstOf(pageId, [...plain, ...external]);
	}

	/**
	 * The first candidate, in the order given, that parses undamaged with this
	 * page id is renamed back onto the live path in its own folder. Null when
	 * none does.
	 *
	 * The FIRST candidate, the newest (plain, or with no plain one the newest
	 * `-external` copy), is read a second time, at once, when its read throws
	 * or its bytes do not parse whole. Passing over it on one failed
	 * look moved the next older generation back instead, and that became the
	 * page: every later load finds the live file and never looks in the trash
	 * again, so the newer strokes stayed there. A second failure ends as before
	 * (the next candidate is tried), so a file held open past the second read,
	 * or bytes that stay cut short or carry a newer build's strokes, still lose
	 * to an older generation; the newest is left in the trash untouched. Older
	 * candidates are read once, as before.
	 *
	 * Before any LATER candidate is moved back, the live paths are looked at
	 * once more. A newer one that failed may have failed because it is no
	 * longer in the trash: another device restored the note, sync took the
	 * generation out and is writing the live file this older one would be
	 * renamed onto, over the newest ink where the host allows it. A live file
	 * that has landed is loaded as any live page is, and every generation
	 * stays in the trash.
	 */
	async function restoreFirstOf(this: PageStore,
		pageId: string,
		candidates: Array<{ file: string; home: string }>,
	): Promise<ParseResult | null> {
		const adapter = this.app.vault.adapter;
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
			if (index > 0 && (await this.findSidecar(pageId)).found) return await this.loadFromDisk(pageId, { restore: false });
			const final = this.pathIn(home, pageId);
			try {
				await ensureFolder(adapter, home);
				await this.putAtLiveName(pageId, () => adapter.rename(file, final));
			} catch (err) {
				// The ink is still in the trash and still readable; returning
				// it un-restored is better than failing the load.
				console.error("[handwriting] could not restore recycled ink", pageId, err);
				return { ...parsed, recovered: true, fromInkTrash: true, problem: "recovered from the ink trash" };
			}
			const st = await adapter.stat(final).catch(() => null);
			// Restored into the folder its own trash belongs to, and that is
			// now where the page lives: this path is only reached when it lived
			// nowhere. A file that provably exists: not a provisional pin.
			this.resolved.set(pageId, final);
			this.provisional.delete(pageId);
			if (st) this.knownMtime.set(pageId, st.mtime);
			this.knownHash.set(pageId, contentStamp(text));
			// The RESTORE's own callback, not the corrupt-file promotion's.
			// Raising `onRecovered` here announced a trash restore as an
			// interrupted save and called `final` - the live sidecar the ink
			// was just renamed back into, and the only copy of it - the
			// unreadable file. Same value, correct claim.
			this.onInkTrashRestored?.(pageId, final);
			return { ...parsed, recovered: true, fromInkTrash: true, problem: "restored from the ink trash" };
		}
		return null;
	}

	/**
	 * Corrupt main file, complete interrupted save beside it: keep the corrupt
	 * bytes under a collision-proof name, promote the .tmp, and record the
	 * promoted content as this session's own so the next save is not a false
	 * conflict. Refuses (returns null; the caller stays read-only) when the
	 * .tmp is missing, corrupt, for another page id, or a newer schema. Never
	 * chooses between two VALID files.
	 *
	 * The decision is made TWICE. The screening below runs off the queue, so
	 * a hopeless candidate never queues work behind pending writes; but by the
	 * time our turn arrives a save, a sync, or another device can have
	 * replaced either file. Acting on the first reading is how a main file
	 * that has since become readable gets renamed away as "damaged" and
	 * overwritten by a stale snapshot. So every condition is proven again
	 * inside the queued operation, immediately before either rename, against
	 * the bytes on disk at that moment. If either file has moved on, neither
	 * is touched: the newly observed state is returned when there is one, and
	 * otherwise the note stays read-only.
	 */
	async function promoteTmpOverDamaged(this: PageStore,
		pageId: string,
		/** The file load() actually read - not necessarily the configured one. */
		final: string,
		damagedMtime: number,
		damagedStamp: string
	): Promise<ParseResult | null> {
		const adapter = this.app.vault.adapter;
		const tmp = this.tmpFor(final);

		// Screening, off the queue. Everything here is proven again in `run`.
		if (!(await adapter.exists(tmp))) return null;
		let text: string;
		try {
			text = await adapter.read(tmp);
		} catch {
			return null;
		}
		const candidate = parsePage(text, pageId);
		if (candidate.damaged) return null;
		if (candidate.futureVersion !== undefined) return null;
		if (candidate.data.pageId !== pageId) return null;
		const tmpStamp = contentStamp(text);

		type Outcome =
			| { kind: "promoted"; keptAs: string; text: string }
			| { kind: "observed"; result: ParseResult }
			| { kind: "abandoned" };

		const run = async (): Promise<Outcome> => {
			// (1) the main file is still there.
			if (!(await adapter.exists(final))) return { kind: "abandoned" };
			// (2) and still holds the exact bytes that were judged corrupt.
			// Stat before read, for the reason load() documents.
			const st = await adapter.stat(final).catch(() => null);
			const finalText = await adapter.read(final);
			if (contentStamp(finalText) !== damagedStamp) {
				// Those bytes are gone. Whatever replaced them is the answer,
				// and the .tmp is left exactly where it is. A readable
				// replacement also becomes this session's baseline, since this
				// is the read that observed it.
				const reparsed = parsePage(finalText, pageId);
				if (!reparsed.damaged) {
					if (st) this.knownMtime.set(pageId, st.mtime);
					this.knownHash.set(pageId, contentStamp(finalText));
				}
				return { kind: "observed", result: reparsed };
			}
			// (3) the interrupted save is still there and unchanged.
			if (!(await adapter.exists(tmp))) return { kind: "abandoned" };
			const tmpText = await adapter.read(tmp);
			if (contentStamp(tmpText) !== tmpStamp) return { kind: "abandoned" };
			// (4) and is still a complete, current-format page for this id.
			const recheck = parsePage(tmpText, pageId);
			if (recheck.damaged) return { kind: "abandoned" };
			if (recheck.futureVersion !== undefined) return { kind: "abandoned" };
			if (recheck.data.pageId !== pageId) return { kind: "abandoned" };
			// (5) both files are what was inspected. Only now does anything move.
			const keptAs = await this.freeDamagedPath(final, damagedMtime);
			await this.putAtLiveName(pageId, async () => {
				await adapter.rename(final, keptAs);
				await adapter.rename(tmp, final);
			});
			const after = await adapter.stat(final).catch(() => null);
			if (after) this.knownMtime.set(pageId, after.mtime);
			this.knownHash.set(pageId, contentStamp(tmpText));
			return { kind: "promoted", keptAs, text: tmpText };
		};

		const chained = this.chainBehindAll(pageId, run);
		let outcome: Outcome;
		try {
			outcome = await chained;
		} catch (err) {
			// Whatever landed stays where it is: a kept copy, a missing main
			// file and an intact .tmp are all recoverable by a later load.
			console.error("[handwriting] sidecar recovery failed", pageId, err);
			return null;
		}
		if (outcome.kind === "abandoned") return null;
		if (outcome.kind === "observed") return outcome.result;
		this.onRecovered?.(pageId, outcome.keptAs);
		return {
			...parsePage(outcome.text, pageId),
			recovered: true,
			problem: "main file unreadable; recovered the interrupted save",
			damagedKeptAs: outcome.keptAs,
		};
	}

	/** The background flush's own file beside `final`; never the shared .tmp. */
	function carrierFor(this: PageStore, final: string): string {
		return `${final}.flush`;
	}

	/**
	 * Read a flush carrier: the page it holds, the stamp of the live bytes it
	 * was built on (null when there was no live file yet), and the saves that
	 * were in flight when it was written (null when it cannot say: an older
	 * build's carrier has no such list). Null when it is not a complete,
	 * current-format page for this id.
	 */
	function parseCarrier(this: PageStore,
		text: string,
		pageId: string
	): { page: PageData; base: string | null; inFlight: Array<string | null> | null } | null {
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
		return { page: parsed.data, base: flushBase, inFlight };
	}

	/**
	 * A background flush's carrier beside the page.
	 *
	 * With a valid live file (`liveStamp` its bytes): a carrier built on
	 * exactly those bytes is their successor, so it is promoted and the old
	 * live file is kept beside it as `<name>.superseded-<mtime>.json`. A carrier
	 * built on anything else is not chosen over the live file - timestamps are
	 * not evidence, sync keeps mtimes - so its page is kept aside as
	 * `<name>.flush-conflict-<mtime>.json` and the live file stands. With no
	 * live file (`liveStamp` null) the carrier is promoted, as an interrupted
	 * save is. A carrier built on other bytes is promoted too when a save in
	 * flight when it was written landed first and the carrier names the live
	 * bytes' exact stamp among its saves in flight, whatever strokes it
	 * erased. One that cannot say (an older build's carrier, or a save whose
	 * bytes were not known yet) must also hold every stroke of the live page;
	 * stroke ids alone cannot tell that save from another device's edit that
	 * moved a stroke. Nothing is deleted except the carrier itself, and only
	 * once its page is written elsewhere. Null when there is no usable
	 * carrier, when either file changed under us, or when the carrier was
	 * kept aside (announced through `onFlushKeptAside`). A live file `exists`
	 * misses is looked past (lookPastExists); with `liveStamp` null, one that
	 * could not be looked at rejects with the look's error, the carrier left
	 * where it is, so the load ends as a read that threw.
	 */
	async function recoverFlushCarrier(this: PageStore,
		pageId: string,
		final: string,
		liveMtime: number,
		liveStamp: string | null
	): Promise<LoadResult | null> {
		const adapter = this.app.vault.adapter;
		const carrier = this.carrierFor(final);
		// The load ends locked, as a read that threw (:300-308); the carrier stays.
		const locked = (err: unknown): LoadResult => {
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
		// `exists` answers false on any error, so a false is looked at once more (lookPastExists), as the live file's is.
		if (!(await adapter.exists(carrier))) {
			const look = await lookPastExists(adapter, carrier);
			if (look.kind === "absent") return null;
			// Returned, not thrown: the :275 caller's own catch would serve the page writable.
			if (look.kind === "unseen") return locked(look.err);
		}
		// The .tmp this run marked as this session's, if it did.
		let markedTmp: string | null = null;
		// `stuck`: the carrier's page is placed but its remove failed; the load ends locked, the carrier kept.
		type Outcome =
			| { kind: "promoted"; keptAs: string | null; text: string; stuck?: { err: unknown } }
			| { kind: "aside"; keptAs: string }
			| { kind: "none"; stuck?: { err: unknown } }
			| { kind: "unseen"; err: unknown };
		// A remove of the carrier answers null once it is gone, or its error.
		const failed = (err: unknown): { err: unknown } => ({ err });
		const run = async (): Promise<Outcome> => {
			if (!(await adapter.exists(carrier))) {
				const look = await lookPastExists(adapter, carrier);
				if (look.kind === "absent") return { kind: "none" };
				// Thrown: the catch below ends the load locked, the carrier kept.
				if (look.kind === "unseen") throw look.err;
			}
			const carrierText = await adapter.read(carrier);
			const parsed = this.parseCarrier(carrierText, pageId);
			if (parsed === null) return { kind: "none" };
			// The live file is looked at again here, after the queue: one can have landed since the load's look. A
			// false from `exists` is looked past as there. One that could not be looked at is not taken as missing:
			// with live bytes in hand the stamps then differ and nothing moves; with none, the load ends as a read
			// that threw.
			let liveText: string | null = null;
			if (await adapter.exists(final)) {
				liveText = await adapter.read(final);
			} else {
				const look = await lookPastExists(adapter, final);
				if (look.kind === "present") liveText = await adapter.read(final);
				else if (look.kind === "unseen" && liveStamp === null) return { kind: "unseen", err: look.err };
			}
			const liveNow = liveText === null ? null : contentStamp(liveText);
			if (liveNow !== liveStamp) return { kind: "none" };
			const pageText = serializePage(parsed.page);
			// The live file already holds the carrier's page (an earlier run promoted it and the remove failed): no copy.
			if (liveText === pageText) {
				// On the device before the carrier, its only other copy, goes (flushToDisk): another writer may have put it there.
				const flushedLive = this.flushToDisk(final);
				if (flushedLive) await flushedLive;
				const stuck = await adapter.remove(carrier).then(() => null, failed);
				return stuck ? { kind: "none", stuck } : { kind: "none" };
			}
			// Not the live bytes' successor (carrierSucceeds, which `liveText`
			// feeds: the bytes `liveStamp` names, checked just above): it stays
			// aside, and is named to the user.
			if (!carrierSucceeds(parsed, liveText, pageId)) {
				const mtime = (await adapter.stat(carrier).catch(() => null))?.mtime ?? 0;
				// freeKeptPath's names, except one already holding this page (an earlier run whose remove failed) is reused.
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
				// On the device before the carrier, its only other copy, goes (flushToDisk).
				const flushedAside = this.flushToDisk(aside);
				if (flushedAside) await flushedAside;
				// Named by the load whose remove lands, once.
				const stuck = await adapter.remove(carrier).then(() => null, failed);
				if (stuck) return { kind: "none", stuck };
				console.warn("[handwriting] background flush was built on other bytes; kept it as", aside);
				return { kind: "aside", keptAs: aside };
			}
			let keptAs: string | null = null;
			const tmp = this.tmpFor(final);
			if (liveStamp === null) await ensureFolder(adapter, folderOf(final));
			// A .tmp already there, this session's or not, is kept as a conflict copy before the name is reused.
			// One holding this run's page (an earlier run that failed past the write) is written over, not kept again.
			if ((await adapter.exists(tmp)) && (await adapter.read(tmp).catch(() => null)) !== pageText) {
				const tst = await adapter.stat(tmp).catch(() => null);
				const stranded = await this.freeConflictPath(final, tst?.mtime ?? 0);
				await adapter.rename(tmp, stranded);
				this.parkConflict(pageId, stranded);
			}
			this.ownTmp.add(tmp);
			markedTmp = tmp;
			await adapter.write(tmp, pageText);
			// On the device before the carrier, its only other copy, goes (flushToDisk).
			const flushed = this.flushToDisk(tmp);
			if (flushed) await flushed;
			if (liveStamp !== null) {
				keptAs = await this.freeKeptPath(final, "superseded", liveMtime);
				await adapter.rename(final, keptAs);
			}
			// The live name is reached only by this rename, refused if a file landed there.
			try {
				await adapter.rename(tmp, final);
			} catch (err) {
				// Not this session's any more: the next save keeps it as a copy, and the next launch promotes it.
				this.ownTmp.delete(tmp);
				if (!(await adapter.exists(final))) throw err;
				// A file landed at the live name: the carrier's page is kept aside and named, and the carrier goes after.
				const mtime = (await adapter.stat(carrier).catch(() => null))?.mtime ?? 0;
				const aside = await this.freeKeptPath(final, "flush-conflict", mtime);
				await adapter.rename(tmp, aside);
				// Named by the load whose remove lands: the next one finds this copy above and adds none.
				const stuck = await adapter.remove(carrier).then(() => null, failed);
				if (stuck) return { kind: "none", stuck };
				console.warn("[handwriting] a file landed at the page's name during flush recovery; kept the flush as", aside);
				return { kind: "aside", keptAs: aside };
			}
			this.ownTmp.delete(tmp);
			// Named now even if the remove fails: no later load knows `keptAs`, and the page is live from here.
			const stuck = await adapter.remove(carrier).then(() => null, failed);
			if (stuck) return { kind: "promoted", keptAs, text: pageText, stuck };
			const after = await adapter.stat(final).catch(() => null);
			if (after) this.knownMtime.set(pageId, after.mtime);
			this.knownHash.set(pageId, contentStamp(pageText));
			return { kind: "promoted", keptAs, text: pageText };
		};
		let outcome: Outcome;
		try {
			outcome = await this.putAtLiveName(pageId, () => this.chainBehindAll(pageId, run));
		} catch (err) {
			console.error("[handwriting] background flush recovery failed", pageId, err);
			// The carrier stays and the load ends locked, as a read that threw; a .tmp this run wrote is kept by the next save.
			if (markedTmp !== null) this.ownTmp.delete(markedTmp);
			return locked(err);
		}
		// Only a load with no live bytes in hand (`liveStamp` null) gets this, inside its own try: it ends as a read
		// that threw, and the carrier stays.
		if (outcome.kind === "unseen") throw outcome.err;
		if (outcome.kind === "aside") this.onFlushKeptAside?.(pageId, outcome.keptAs);
		if (outcome.kind === "promoted" && outcome.keptAs !== null) this.onFlushPromoted?.(pageId, outcome.keptAs);
		if (outcome.kind !== "aside" && outcome.stuck) {
			console.error("[handwriting] background flush recovery failed", pageId, outcome.stuck.err);
			return locked(outcome.stuck.err);
		}
		if (outcome.kind !== "promoted") return null;
		return {
			...parsePage(outcome.text, pageId),
			recovered: true,
			problem: "recovered strokes from an interrupted background save",
		};
	}

	/** A never-taken name for a corrupt main file that is being moved aside. */
	async function freeDamagedPath(this: PageStore, final: string, mtime: number): Promise<string> {
		return this.freeKeptPath(final, "damaged", mtime);
	}

	/** A never-taken `<name>.<label>-<mtime>.json` beside `final`. */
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
		carrierFor,
		parseCarrier,
		recoverFlushCarrier,
		freeDamagedPath,
		freeKeptPath,
	});
}
