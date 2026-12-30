import { releasedTarget } from "./BlockPasteOrigin";
import { TFile } from "obsidian";
import type { HandwritingPlugin } from "../main";
import { parsePage, serializePage, type PageData } from "../model/PageData";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { svgEmbedsIn } from "./BlockEmbed";
import { contentStamp, contentStampSliced, WRITE_MAX_RETRIES, type PageStore } from "../persistence/PageStore";
import { endReadMarks, keepFileAsCopy, ownWriteStampOf } from "../persistence/PageStoreWrite";
import { currentBlockRead } from "../persistence/PageStoreLoad";
import { listTogether } from "../persistence/PageStorePaths";
import type { InkStroke } from "../ink/Stroke";
import { strokeRev } from "../ink/StrokeRev";
import { isBlockPageId, noteIdOfBlock } from "./BlockIdentity";
import { BLOCK_SLICE_MS, NO_BLOCK_HOLDER, type BlockSvgHost, type BlockSvgWriter } from "./BlockSvgWriter";
import { bindBlockPermission, blockHeldAway, holdsBlocks, type BlockOwners } from "./BlockOwnership";
import type { BlockHit } from "./BlockHits";
import type { BlockEmbedHost } from "./BlockEmbedExtension";
import { paperRowPx } from "../inline/PaperPlan";
import { isOpaqueAttachment } from "../inline/InkAttachments";
import { writeOverSvg } from "../export/AutoSvgCopyHost";
import { blockKeeper } from "./BlockKeepWiring";
import {
	afterBlockContact, beginBlockRead, beginDirectBlockWrite, bindRefusedBlockRead, blockContactDown, blockEditWaiting, blockInUse, blockPenClosed, finishBlockRead,
	type BlockRead, type DirectBlockWrite,
} from "./BlockInkSession";
import { inlineInk, instances } from "../inline/InkOverlayRegistry";
import { UnreadableFrontmatterError } from "../inline/InlineClaim";
import { copySavePending, sayInkNotSaved } from "../inline/InlineInkStorePersist";
import type { BlockKeeper } from "./BlockKeep";
import type { BlockPlacesHost } from "./BlockEmbedExtension";
import { blockFileNames, blockPlacedIds, blockPlacesRead } from "./BlockInsert";
import { blockNumberHeld, clearDrafts, draftHeldBy, draftSaveOwed, draftSaved, dropDraft, freeBlockNumber, holdDraftSave, isDraftBlock, isDroppedDraft, isMovedDraftId, NewerFormatFailed, onDraftSaved, openDrafts, saveDraftsAtClose, saveDraftsAtQuit, type DraftSaveHost } from "./BlockMake";
import { isPlacedPage, placeRemoved, placeSet, placeTakenOut, placesMoved, readBlockPlaces } from "./BlockPlaceSave";
import { binBlock, binBlockEnded, binnedBlock, binnedBlockBack, forgetBlockPage, liveBlockPage } from "./BlockInkSession";
import { nextFreePictureName, ownPictureBeside } from "./BlockSvgWriter";
import { askBlockRemove } from "./BlockRemoveAsk";
import { DRAFT_SAVE_RETRY_MS } from "./BlockMake";
import { runDetached } from "../util/Detached";
import { stripMarkdownExtension } from "../util/MarkdownPath";
import { readSvgCopyMarker } from "../ink/SvgExport";

export type AskedBlockSaves = Map<string, PageData>;

function blockOwners(plugin: HandwritingPlugin): BlockOwners {
	return {
		censusDone: () => plugin.pageIdWatchReady,
		noteIdOf: (path) => {
			const current = plugin.notePageId(path);
			const file = plugin.app.vault.getFileByPath?.(path);
			const recent = file && plugin.recentPageIdFor?.(file);
			if (recent && current && current !== recent) return null;
			return plugin.pageIds.renamedId?.(path, current) ?? current;
		},
		knownOwner: (noteId, notePath) => plugin.settings.pageOwners[noteId] === notePath || plugin.pageIds.mintedBy(noteId, notePath),
		duplicateLocked: (notePath) => inlineInk.isDuplicateLocked(notePath),
		onChange: (run) => plugin.pageIds.onChange(run),
		noteUnread: (path) => {
			const file = plugin.app.vault.getFileByPath?.(path);
			return !!file && !plugin.app.metadataCache.getFileCache(file) && !plugin.declaimTimers?.has(path);
		},
		onNoteRead: (run) => {
			const cache = plugin.app.metadataCache;
			const ref = cache?.on?.("changed", (file) => run(file.path));
			return () => cache?.offref?.(ref);
		},
	};
}

export function blockSvgHost(plugin: HandwritingPlugin, asked: AskedBlockSaves): BlockSvgHost {
	const app = plugin.app;
	const store = (): PageStore => plugin.store;
	const owners = blockOwners(plugin);
	const fileAt = (path: string): TFile | null => {
		const f = app.vault.getAbstractFileByPath(path);
		return f instanceof TFile ? f : null;
	};
	const owner = (id: string) => plugin.pageIds.owner(id) ?? null;
	const followNote = (source: string, previous?: ReturnType<BlockSvgWriter["notePath"]>, fromStore = false) => {
		let file = fileAt(source);
		if (previous && !file) return previous;
		const path = () => (file ??= fileAt(source))?.path ?? source;
		path.awaitingId = (id: string) => {
			const note = fileAt(path());
			const noteId = noteIdOfBlock(id);
			if (!note || !noteId || owners.duplicateLocked(note.path)) return false;
			const holder = owner(noteId);
			if (holder && holder !== note.path) return false;
			return owners.noteIdOf(note.path) === null && (!app.metadataCache.getFileCache(note) || !holder || !fromStore && file === note);
		};
		return path;
	};
	return {
		followNote,
		holderOf: noteId => plugin.pageIds.owner(noteId) ?? null,
		noteForId: (noteId, source) => {
			if (!source || !fileAt(source) || owners.noteIdOf(source) !== noteId) return null;
			return holdsBlocks(noteId, source, owner, owners) ? source : null;
		},
		svgEmbedsOf: async (notePath, pageId) => {
			const file = fileAt(notePath);
			if (!file) return null;
			const stable = fileAt(notePath) === file;
			const current = () => {
				const now = fileAt(notePath);
				return file.path === notePath && !!now && (!stable || now === file);
			};
			const markdown = await (app.vault.read?.(file) ?? app.vault.cachedRead(file)).catch(() => null);
			if (markdown === null || !current()) return null;
			if (parseMarkdownPage(markdown).pageId !== noteIdOfBlock(pageId)) return null;
			const links = new Set(svgEmbedsIn(markdown).map(e => e.link));
			const out: string[] = [];
			for (const e of app.metadataCache.getFileCache(file)?.embeds ?? []) {
				const link = e.link.split("#")[0] ?? "";
				if (link && markdown.includes(link)) links.add(link);
			}
			for (const link of links) {
				const dest = app.metadataCache.getFirstLinkpathDest(link, notePath);
				if (!dest && link.toLowerCase().endsWith(".svg")) return null;
				if (dest?.extension === "svg" && !(await app.vault.adapter.exists(dest.path))) return null;
				if (dest?.extension === "svg" && !out.includes(dest.path)) out.push(dest.path);
			}
			return current() ? out : null;
		},
		verifiedStamp: async (id, stamp) => {
			const pages = store();
			const file = await pages.resolveFor(id);
			if (!file.found || stamp === undefined) return false;
			const text = await pages.readText(file.path);
			return !pages.hasQueuedWrite(id) && pages.latestUnlanded(id) === null &&
				pages.knownHash.get(id) === stamp && contentStamp(text) === stamp;
		},
		hasQueuedWrite: (pageId) => store().hasQueuedWrite(pageId),
		landedPage: async (pageId, pause) => {
			const page = asked.get(pageId);
			if (page === undefined || store().hasQueuedWrite(pageId) || store().latestUnlanded(pageId) !== null) return null;
			const stamp = store().knownHash.get(pageId);
			const strokes = page.strokes.slice();
			const revs = strokes.map(strokeRev);
			const out = await landedRoundTrip(page, strokes, pageId, pause);
			const moved =
				out === null ||
				asked.get(pageId) !== page ||
				store().hasQueuedWrite(pageId) ||
				store().latestUnlanded(pageId) !== null ||
				store().knownHash.get(pageId) !== stamp ||
				page.strokes.length !== strokes.length ||
				strokes.some((s, i) => page.strokes[i] !== s || strokeRev(s) !== revs[i]);
			return moved ? null : { page: out, stamp };
		},
		fileHolds: async (pageId, stamp) => {
			const path = store().resolved.get(pageId);
			if (stamp === undefined || path === undefined) return false;
			const text = await app.vault.adapter.read(path).catch(() => null);
			return text !== null && (await contentStampSliced(text, store().penPause(false, pageId))) === stamp;
		},
		exists: (path) => app.vault.adapter.exists(path),
		read: (path) => app.vault.adapter.read(path),
		stat: async (path) => {
			const st = await app.vault.adapter.stat(path);
			return st ? { mtime: st.mtime, size: st.size } : null;
		},
		create: async (path, text) => {
			await app.vault.create(path, text);
		},
		modify: async (path, text) => {
			await writeOverSvg(app, path, text);
		},
	};
}

const FIRST_PIECE_POINTS = 2000;
const FIRST_STAND_INS = 200;

export async function landedRoundTrip(
	page: PageData,
	strokes: readonly InkStroke[],
	pageId: string,
	pause: () => Promise<boolean>,
	now: () => number = () => performance.now()
): Promise<PageData | null> {
	if (new Set(strokes.map((s) => s.id)).size !== strokes.length) {
		console.debug("[handwriting] a block page repeats a stroke id, so its picture reads the page whole");
		return parsePage(serializePage({ ...page, strokes: [...strokes] }), pageId).data;
	}
	const head = parsePage(serializePage({ ...page, attachments: [], strokes: [] }), pageId).data;
	const unknown = Object.assign(Object.create(null) as PageData["unknownByObject"], head.unknownByObject);
	const out: InkStroke[] = [];
	let budget = FIRST_PIECE_POINTS;
	for (let i = 0; i < strokes.length; ) {
		if (!(await pause())) return null;
		let j = i;
		let points = 0;
		do points += strokes[j++]!.points.length;
		while (j < strokes.length && points + strokes[j]!.points.length <= budget);
		const t0 = now();
		const piece = parsePage(serializePage({ ...page, textBoxes: [], images: [], attachments: [], strokes: strokes.slice(i, j) }), pageId).data;
		const ms = now() - t0;
		out.push(...piece.strokes);
		Object.assign(unknown, piece.unknownByObject);
		budget = Math.max(1, Math.floor((points * BLOCK_SLICE_MS) / 2 / Math.max(ms, 0.05)));
		i = j;
	}
	const attachments: NonNullable<PageData["attachments"]> = [];
	const groups = page.attachments;
	if (groups?.length) {
		let limit = FIRST_STAND_INS;
		const byId = new Map<string, InkStroke>();
		for (let i = 0; i < groups.length; ) {
			if (!(await pause())) return null;
			const start = now();
			if (i === 0) for (const s of out) byId.set(s.id, s);
			const named = new Set<string>();
			let j = i;
			while (j < groups.length) {
				const group = groups[j]!;
				if (!isOpaqueAttachment(group)) {
					const extra = new Set<string>();
					for (const id of group.strokeIds) if (byId.has(id) && !named.has(id)) extra.add(id);
					if (j > i && named.size + extra.size > limit) break;
					for (const id of extra) named.add(id);
				}
				j++;
				if (named.size > limit) {
					console.debug("[handwriting] one attachment exceeds the block picture budget", named.size, limit);
					break;
				}
			}
			const standIns = Array.from(named, (id) => {
				const s = byId.get(id)!;
				return { ...s, points: s.points.slice(0, 1) };
			});
			const part = { ...page, textBoxes: [], images: [], attachments: groups.slice(i, j), strokes: standIns };
			const tail = parsePage(serializePage(part), pageId).data;
			if (tail.attachments) for (const group of tail.attachments) attachments.push(group);
			Object.assign(unknown, tail.unknownByObject);
			const ms = now() - start;
			if (named.size) limit = Math.max(1, Math.floor((named.size * BLOCK_SLICE_MS) / 2 / Math.max(ms, 0.05)));
			i = j;
		}
	}
	return { ...head, strokes: out, unknownByObject: unknown, ...(attachments.length ? { attachments } : {}) };
}

declare module "../main" {
	interface HandwritingPlugin {
		blockPlaced?: BlockPlacesHost;
		blockDraftsAtClose?: () => Promise<boolean>;
		blockDraftsOwed?: () => boolean;
		blockDraftsAtQuit?: () => Promise<void>;
	}
}

function holdsInk(page: PageData | null | undefined): boolean {
	return !!page && (page.strokes.length > 0 || page.textBoxes.length > 0 || page.images.length > 0);
}

let draftPlugin: HandwritingPlugin | null = null;

async function livePage(plugin: HandwritingPlugin, pageId: string): Promise<PageData | null> {
	const pending = plugin.store.latestUnlanded(pageId);
	if (pending) return pending;
	try {
		const file = await plugin.store.resolveFor(pageId);
		if (!file.found) return null;
		const read = parsePage(await plugin.store.readText(file.path), pageId);
		return read.damaged || read.futureVersion !== undefined ? null : read.data;
	} catch {
		return null;
	}
}

function pictureBeside(notePath: string, pageId: string): string {
	return `${stripMarkdownExtension(notePath)}${pageId.slice(pageId.lastIndexOf(".block"))}.svg`;
}

function ownPictureOf(plugin: HandwritingPlugin, notePath: string, pageId: string): Promise<string | null> {
	const adapter = plugin.app.vault.adapter;
	return ownPictureBeside(notePath, pageId, (path) => adapter.exists(path), async (path) => readSvgCopyMarker(await adapter.read(path)));
}

const LIST_QUIET_MS = 2000, LIST_LATEST_MS = 10_000;

export function blockPlacesHost(plugin: HandwritingPlugin, keeper: BlockKeeper): BlockPlacesHost {
	const app = plugin.app;
	type Change = (list: readonly unknown[]) => readonly unknown[] | null;
	const asked = new Map<string, Change[]>();
	const made = new Map<string, readonly string[]>();
	const inked = new Map<string, ReadonlySet<string>>();
	const loads = new Set<string>();
	const binned = new Set<string>();
	const listeners = new Set<(notePath: string) => void>();
	const tell = (notePath: string): void => {
		for (const run of [...listeners]) run(notePath);
	};
	const listNow = (notePath: string): readonly unknown[] | undefined => {
		let list = inlineInk.blockPlaces(notePath);
		if (list === undefined) return undefined;
		for (const change of asked.get(notePath) ?? []) list = change(list) ?? list;
		return list;
	};
	const change = (notePath: string, run: Change): Promise<boolean> => {
		const queue = asked.get(notePath) ?? [];
		queue.push(run);
		asked.set(notePath, queue);
		const done = (): void => {
			const at = queue.indexOf(run);
			if (at >= 0) queue.splice(at, 1);
			if (queue.length === 0 && asked.get(notePath) === queue) asked.delete(notePath);
		};
		const saved = inlineInk.setBlockPlaces(notePath, run).finally(done);
		tell(notePath);
		return saved;
	};
	const save = (notePath: string, run: Change): void => runDetached(change(notePath, run), "save where a handwriting block is");
	const again = new Map<string, number>();
	plugin.register(() => again.forEach((timer) => window.clearTimeout(timer)));
	const saveTillLanded = (pageId: string): void => {
		window.clearTimeout(again.get(pageId));
		const noteId = noteIdOfBlock(pageId)!, path = plugin.pageIds.owner(noteId);
		const page = plugin.store.latestUnlanded(pageId), note = plugin.store.latestUnlanded(noteId);
		if (path === undefined || (page === null && note === null)) return void again.delete(pageId);
		again.set(pageId, window.setTimeout(() => saveTillLanded(pageId), DRAFT_SAVE_RETRY_MS));
		if (note !== null) save(path, (list) => [...list]);
		if (page !== null && plugin.blockPictures?.heldBy(pageId, path)) plugin.blockPictures.savesFor(path).schedule(pageId, page);
	};
	let listed: readonly string[] | null = null;
	let waiting = 0, opened: number | undefined;
	const stopWaiting = (): void => window.clearTimeout(waiting);
	const namesNone = (notePath: string): boolean => readBlockPlaces(inlineInk.blockPlaces(notePath) ?? []).known.size === 0;
	const quiet = (since: number): boolean =>
		window.document?.visibilityState !== "hidden" && plugin.store.pensDown.size === 0 && ![...instances].some((pane) => pane.router?.anyPenDown()) &&
		![...inlineInk.byPath.values()].some((rec) => rec.loadInFlight !== null) && plugin.store.timers.size === 0 && (Date.now() - since >= LIST_LATEST_MS || !(plugin.store.busy || inlineInk.parkedInk() ||
			copySavePending(inlineInk) || blockEditWaiting() || plugin.blockDraftsOwed?.() === true || plugin.pdfStore?.parkedInk() === true));
	const listShared = async (): Promise<void> => {
		listed = await plugin.store.listIds("");
		stopWaiting();
		await Promise.all([...made.keys()].filter(namesNone).map(listMade));
	};
	const listWhenQuiet = (since = Date.now()): void => {
		stopWaiting();
		waiting = window.setTimeout(() => (quiet(since) ? runDetached(listShared(), "list a note's handwriting blocks") : listWhenQuiet(since)), LIST_QUIET_MS);
	};
	plugin.register(stopWaiting);
	if (typeof app.workspace?.on === "function") plugin.registerEvent?.(app.workspace.on("quit", stopWaiting));
	const listMade = async (notePath: string): Promise<void> => {
		const noteId = plugin.notePageId(notePath);
		if (noteId === null) return void inked.set(notePath, inked.get(notePath) ?? new Set());
		const own = new RegExp(`^${noteId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.block([1-9][0-9]*)\\.json$`);
		const ids = new Set<string>(), none = namesNone(notePath);
		if (none) for (const id of [...(listed ?? []), ...(made.get(notePath) ?? []), ...plugin.store.resolved.keys()]) if (noteIdOfBlock(id) === noteId) ids.add(id);
		for (const folder of none ? [] : plugin.store.searchFolders()) {
			const names = await listTogether(app.vault.adapter, folder).then((l) => l.files, () => [] as string[]);
			for (const name of names) {
				const m = own.exec(name.slice(name.lastIndexOf("/") + 1));
				if (m) ids.add(`${noteId}.block${m[1]}`);
			}
		}
		for (const id of readBlockPlaces(inlineInk.blockPlaces(notePath) ?? []).known) if (noteIdOfBlock(id) === noteId) ids.add(id);
		const out: string[] = [];
		const ink = new Set<string>();
		for (const id of ids) {
			const page = await livePage(plugin, id);
			if (!isPlacedPage(page)) continue;
			out.push(id);
			if (holdsInk(page)) ink.add(id);
		}
		const before = made.get(notePath) ?? [];
		const inkBefore = inked.get(notePath) ?? new Set<string>();
		made.set(notePath, out);
		if (!none || listed !== null || inked.has(notePath)) inked.set(notePath, ink);
		if (out.length !== before.length || out.some((id, i) => id !== before[i]) || ink.size !== inkBefore.size || [...ink].some((id) => !inkBefore.has(id))) tell(notePath);
	};
	const holdsInkNow = (notePath: string, pageId: string): boolean =>
		holdsInk(liveBlockPage(pageId)) || holdsInk(plugin.store.latestUnlanded(pageId)) || (inked.get(notePath)?.has(pageId) ?? false);
	const drawnWith = (notePath: string, list: readonly unknown[]) => {
		const { places, twice, known } = readBlockPlaces(list);
		const shown = new Set([...places.map((p) => p.pageId), ...twice]);
		const lost = (id: string): boolean => !known.has(id) || (!shown.has(id) && holdsInkNow(notePath, id));
		return { places, twice, unplaced: (made.get(notePath) ?? []).filter((id) => lost(id) && !binned.has(id)) };
	};
	const pictureChanged = (file: { path: string }): void => {
		if (!file.path.toLowerCase().endsWith(".svg")) return;
		for (const notePath of made.keys()) {
			if (!file.path.toLowerCase().startsWith(`${stripMarkdownExtension(notePath)}.block`.toLowerCase())) continue;
			runDetached(listMade(notePath), "list a note's handwriting blocks");
			if (namesNone(notePath)) listWhenQuiet();
		}
	};
	if (typeof app.vault.on === "function") {
		plugin.registerEvent?.(app.vault.on("create", pictureChanged));
		plugin.registerEvent?.(app.vault.on("modify", pictureChanged));
	}
	plugin.register(
		inlineInk.onBlockPlacesChanged((notePath) => {
			if (made.has(notePath)) runDetached(listMade(notePath), "list a note's handwriting blocks");
			tell(notePath);
		})
	);
	return {
		read: (notePath) => {
			const list = listNow(notePath);
			if (list === undefined) {
				if (!loads.has(notePath)) {
					loads.add(notePath);
					runDetached(inlineInk.ensureLoaded(notePath).then(() => (listNow(notePath) && loads.delete(notePath), tell(notePath))), "read a note's handwriting block places");
				}
				return undefined;
			}
			if (!made.has(notePath)) {
				made.set(notePath, []);
				if (listed === null && namesNone(notePath)) listWhenQuiet(opened ??= Date.now());
				runDetached(listMade(notePath), "list a note's handwriting blocks");
			}
			return drawnWith(notePath, list);
		},
		shows: (notePath, pageId) => {
			if (binned.has(pageId)) return false;
			if (!inked.has(notePath)) return null;
			const { places, twice, unplaced } = drawnWith(notePath, listNow(notePath) ?? []);
			return holdsInkNow(notePath, pageId) && [...places.map((p) => p.pageId), ...twice, ...unplaced].includes(pageId);
		},
		lost: (notePath) => drawnWith(notePath, listNow(notePath) ?? []).unplaced,
		watch: (run) => {
			listeners.add(run);
			return () => void listeners.delete(run);
		},
		listAgain: listShared,
		set: (notePath, place, under) => save(notePath, (list) => placeSet(list, place, under)),
		move: (notePath, at) => {
			const list = listNow(notePath);
			if (list !== undefined && placesMoved(list, at) === null) return;
			save(notePath, (now) => placesMoved(now, at));
		},
		takeOut: (notePath, pageId) => {
			save(notePath, (list) => placeTakenOut(list, pageId));
			runDetached(listMade(notePath), "list a note's handwriting blocks");
		},
		picture: (notePath, pageId) => {
			const path = pictureBeside(notePath, pageId);
			return app.vault.getAbstractFileByPath(path) instanceof TFile ? path : null;
		},
		ownPicture: (notePath, pageId) => ownPictureOf(plugin, notePath, pageId),
		remove: async (notePath, askedId, picturePath, draft) => {
			let pageId = askedId;
			const unfollow = onDraftSaved((from, to) => {
				if (from === askedId) pageId = to;
			});
			try {
				if (!(await askBlockRemove(app, holdsInk(liveBlockPage(pageId) ?? (await livePage(plugin, pageId)))))) return false;
				if (draft && isDraftBlock(pageId)) {
					if (!holdsInk(liveBlockPage(pageId))) {
						dropDraft(pageId);
						return true;
					}
					await saveDraftsAtQuit();
					if (isDraftBlock(pageId)) return false;
				}
			} finally {
				unfollow();
			}
			if (!(await change(notePath, () => null))) return false;
			const own = (await ownPictureOf(plugin, notePath, pageId)) ?? picturePath ?? null;
			binned.add(pageId);
			binBlock(pageId);
			let removed = true;
			try {
				removed = await keeper.remove(pageId, own);
			} finally {
				if (removed) await change(notePath, (list) => placeRemoved(list, pageId));
				else binned.delete(pageId);
				binBlockEnded(pageId, removed);
				tell(notePath);
			}
			if (!removed) saveTillLanded(pageId);
			return removed;
		},
	};
}

async function picturesFollowNote(plugin: HandwritingPlugin, notePath: string, oldPath: string): Promise<void> {
	const app = plugin.app;
	const slash = oldPath.lastIndexOf("/");
	const folder = app.vault.getAbstractFileByPath(slash < 0 ? "/" : oldPath.slice(0, slash));
	const children = (folder as { children?: readonly { path: string; name: string }[] } | null)?.children ?? [];
	const stem = stripMarkdownExtension(oldPath.slice(slash + 1)).toLowerCase();
	for (const child of [...children]) {
		const name = child.name.toLowerCase();
		const tail = name.startsWith(`${stem}.block`) ? /^\.block([1-9][0-9]*)(-[0-9]+)?\.svg$/.exec(name.slice(stem.length)) : null;
		if (!tail || !(child instanceof TFile)) continue;
		const mark = readSvgCopyMarker(await app.vault.adapter.read(child.path).catch(() => ""));
		if (!mark || !isBlockPageId(mark.pageId) || !isPlacedPage(await livePage(plugin, mark.pageId))) continue;
		let target: string | null = `${stripMarkdownExtension(notePath)}.block${tail[1]}${tail[2] ?? ""}.svg`;
		if (target === child.path) continue;
		if (await app.vault.adapter.exists(target)) target = await nextFreePictureName(notePath, mark.pageId, (path) => app.vault.adapter.exists(path));
		if (target === null || target === child.path) continue;
		await app.fileManager.renameFile(child, target);
	}
}

export function blockPicturesFollowNote(plugin: HandwritingPlugin, oldPath: string, notePath: string): void {
	runDetached(picturesFollowNote(plugin, notePath, oldPath), "move a renamed note's handwriting block pictures");
}

export function blockEmbedHost(plugin: HandwritingPlugin): BlockEmbedHost {
	const app = plugin.app;
	const keeper = blockKeeper(plugin);
	draftPlugin = plugin;
	openDrafts();
	plugin.blockDraftsAtClose = saveDraftsAtClose;
	plugin.blockDraftsOwed = draftSaveOwed;
	plugin.blockDraftsAtQuit = saveDraftsAtQuit;
	plugin.register(() => {
		if (draftPlugin === plugin) draftPlugin = null;
		clearDrafts();
	});
	const places = blockPlacesHost(plugin, keeper);
	plugin.blockPlaced = places;
	const host: BlockEmbedHost = {
		places,
		onPictureLost: (path, id) => release((hit) => hit.pageId === id && hit.picturePath === path),
		onSvgChange: (run) => {
			const changed = (file: { path: string }, oldPath?: string) => {
				if (file.path.endsWith(".svg")) run(file.path);
				if (oldPath?.endsWith(".svg")) run(oldPath);
			};
			const refs = [
				app.vault.on("modify", changed),
				app.vault.on("create", changed),
				app.vault.on("delete", changed),
				app.vault.on("rename", changed),
			];
			return () => refs.forEach((ref) => app.vault.offref(ref));
		},
		resolveSvg: (link, sourcePath) => {
			const dest = app.metadataCache.getFirstLinkpathDest(link, sourcePath);
			return dest && dest.extension === "svg" ? dest.path : null;
		},
		pictureSrc: (path) => {
			const file = app.vault.getAbstractFileByPath(path);
			return file instanceof TFile ? app.vault.getResourcePath(file) : null;
		},
		stat: async (path) => {
			const st = await app.vault.adapter.stat(path);
			return st ? { mtime: st.mtime, size: st.size } : null;
		},
		read: (path) => app.vault.adapter.read(path),
		loadBlock: async (pageId) => readableBlock(plugin.store, await plugin.store.load(pageId, { reloadRead: true, restore: binnedBlock(pageId)?.gone !== false })),
		blockReadRefused: (pageId) => blockReadRefused(plugin.store, pageId),
		blockRemoval: (pageId) => plugin.store.removals?.get(pageId) ?? 0,
		blockReadStamp: (pageId, page) => currentBlockRead(plugin.store, pageId, page),
		acceptBlockRead: (pageId) => endReadMarks(plugin.store, pageId),
		keepWaitingBlock: (pageId, page, base) => plugin.store.keepWaitingBlock(pageId, page, base),
		rowPx: (view) => paperRowPx(getComputedStyle(view.contentDOM).lineHeight, view.defaultLineHeight),
		guideColor: (view) => getComputedStyle(view.dom).getPropertyValue("--text-faint").trim() || "#888888",
		noteFor: (noteId) => {
			const path = plugin.pageIds.owner(noteId);
			return path !== undefined && app.vault.getAbstractFileByPath(path) instanceof TFile ? path : null;
		},
		owners: blockOwners(plugin),
		keep: keeper,
	};
	const held = (id: string, source?: string) => !!source && !isMovedDraftId(id) && (draftHeldBy(id, source) || !blockHeldAway(id, source, host.noteFor, host.owners));
	plugin.register(onDraftSaved((draftId, pageId) => {
		if (pageId !== draftId) forgetBlockPage(draftId);
	}));
	plugin.register(bindBlockPermission(held, op => {
		const source = op.historyIdentity && inlineInk.pathForHistoryIdentity(op.historyIdentity);
		if (!source || !app.vault.getAbstractFileByPath(source) || held(op.path, source)) return false;
		const id = noteIdOfBlock(op.path);
		const current = host.owners!.noteIdOf(source);
		return current === null || (current === id && (!!id && (!plugin.pageIds.owner(id) || inlineInk.isDuplicateLocked(source))));
	}, path => !!app.vault.getAbstractFileByPath(path), (_id, source) => host.owners!.noteIdOf(source) === null));
	let previous = plugin.pageIds.snapshot();
	let revision = 0;
	function release(lost: (hit: BlockHit) => boolean): void {
		const owners = previous, change = ++revision;
		previous = plugin.pageIds.snapshot();
		for (const overlay of instances) {
			const place = overlay.penBlock;
			if (place && lost(place.hit)) overlay.penBlock = null;
			const contact = overlay.blockContact;
			if (contact && "hit" in contact && lost(contact.hit)) contact.loseBlock();
			overlay.eraserBlocks?.lose(lost);
			const tag = overlay.blockSelectionTag;
			const selected = tag && tag.revision === overlay.selection.revision && !overlay.selection.isEmpty;
			const origin = selected ? tag : place;
			if (tag && lost(tag.hit)) {
				tag.unwatch();
				overlay.blockSelectionTag = null;
				if (tag.revision === overlay.selection.revision) {
					overlay.selection.clear();
					overlay.redrawSelectionUI();
					overlay.refreshStrip();
				}
			}
			if (!origin || !lost(origin.hit)) continue;
			const former = noteIdOfBlock(origin.pageId), path = origin.hit.sourcePath;
			if (former && path && owners[former] === path && !plugin.pageIds.owner(former) &&
				!app.vault.getAbstractFileByPath(path) && !app.vault.getFileByPath(path)) {
				releasedTarget(overlay, path, former, () => revision === change ? app.vault.getFileByPath(path) : null);
			}
		}
	}
	plugin.register(host.owners!.onChange(() => release((hit) => !held(hit.pageId, hit.sourcePath))));
	plugin.register(bindRefusedBlockRead(refusedBlockReader(plugin, host)));
	return host;
}

function readableBlock(store: PageStore, read: Awaited<ReturnType<PageStore["load"]>>): PageData | null {
	if (read && store.readStamps && !store.readStamps.has(read.data)) return null;
	return read && !read.damaged && !read.transient && read.futureVersion === undefined && read.data.surface === "block" ? read.data : null;
}

function refusedBlockReader(plugin: HandwritingPlugin, host: BlockEmbedHost): (id: string) => void {
	const out = new Set<string>();
	return (id) => {
		if (out.has(id) || blockPenClosed(id)) return;
		out.add(id);
		const store = plugin.store;
		const removalOf = () => store.removals?.get(id) ?? 0;
		const removal = removalOf();
		const read = beginBlockRead(id, undefined, removal, (pageId, page, base) => store.keepWaitingBlock(pageId, page, base));
		const idle = () => new Promise<void>((free) => afterBlockContact(id, free));
		const again = async () => {
			let page: PageData | null = null;
			try {
				page = readableBlock(store, await store.load(id, { reloadRead: true, restore: false }));
			} catch (err) {
				console.error("[handwriting] a handwriting block could not be read again after a refused read", id, err);
			}
			while (blockContactDown(id)) await idle();
			const stamp = page && currentBlockRead(store, id, page);
			const current = () => !!page && removal === removalOf() && !blockReadRefused(store, id) && typeof stamp === "string" &&
				currentBlockRead(store, id, page) === stamp;
			if (page && page.pageId === id && page.surface === "block" && current()) {
				finishBlockRead(id, read, page, () => host.acceptBlockRead?.(id), { removal, current, closed: false });
			} else {
				finishBlockRead(id, read, null);
			}
		};
		again()
			.catch((err: unknown) => console.error("[handwriting] a handwriting block could not be read again after a refused read", id, err))
			.finally(() => out.delete(id));
	};
}

const tookWritten = new WeakMap<PageStore, Map<string, unknown>>();

export function blockReadRefused(store: PageStore, pageId: string): boolean {
	const last = store.lastDiskRead?.get(pageId);
	if (!last || last.stamp !== null) return false;
	const known = store.knownHash?.get(pageId);
	return !(tookWritten.get(store)?.get(pageId) === last && known !== undefined && ownWriteStampOf(store, pageId) === known);
}

const WRITTEN_LOOK_AGAIN_MS = 100;
const WRITTEN_READ_AGAIN_MAX_MS = 2000;

function readWrittenBlocks(store: PageStore, loadPage: PageStore["load"] | null, writer: BlockSvgWriter): (id: string, page: PageData) => () => void {
	const waits = new Set<number>();
	const dispose = writer.dispose.bind(writer);
	writer.dispose = () => {
		for (const timer of waits) window.clearTimeout(timer);
		waits.clear();
		dispose();
	};
	const lookAgain = (ms = WRITTEN_LOOK_AGAIN_MS) => new Promise<void>((go) => {
		const timer = window.setTimeout(() => {
			waits.delete(timer);
			go();
		}, ms);
		waits.add(timer);
	});
	const removalOf = (id: string) => store.removals?.get(id) ?? 0;
	const keep = (id: string, page: PageData, base: PageData) => store.keepWaitingBlock(id, page, base);
	const stampOf = (id: string, page: PageData) => (store.readStamps && store.lastDiskRead ? currentBlockRead(store, id, page) : undefined);
	const gaveUp = (id: string) => !!store.pending?.has(id) && !store.timers?.has(id) && !store.maxTimers?.has(id) &&
		(store.failures?.get(id) ?? 0) > WRITE_MAX_RETRIES;
	const asRead = (id: string, page: PageData) => parsePage(serializePage(page), id).data;
	const readAgain = async (id: string, write: DirectBlockWrite, held: BlockRead | undefined, written: PageData | undefined): Promise<void> => {
		let out = held;
		const idle = () => new Promise<void>((free) => afterBlockContact(id, free));
		try {
			while (write.current() && (store.hasQueuedWrite(id) || store.latestUnlanded(id) !== null) && !gaveUp(id)) await lookAgain();
			while (write.current() && blockContactDown(id)) await idle();
			if (!write.current() || !loadPage || !blockInUse(id)) return;
			const removal = removalOf(id);
			for (let tries = 0; ; tries++) {
				const read = beginBlockRead(id, undefined, removal, keep);
				if (out) finishBlockRead(id, out, undefined);
				out = read;
				const queued = gaveUp(id) ? store.latestUnlanded(id) : null;
				if (queued) {
					out = undefined;
					const current = () => write.current() && removal === removalOf(id) && store.latestUnlanded(id) === queued;
					if (queued.pageId === id && queued.surface === "block") finishBlockRead(id, read, asRead(id, queued), undefined, { removal, current, closed: false });
					else finishBlockRead(id, read, null);
					return;
				}
				let page: PageData | null = null;
				try {
					page = readableBlock(store, await loadPage(id, { reloadRead: true }));
				} catch (err) {
					console.error("[handwriting] a handwriting block could not be read again after its file was written", id, err);
				}
				while (blockContactDown(id)) await idle();
				const stamp = page && stampOf(id, page);
				const current = () => !!page && removal === removalOf(id) && stamp !== null && store.lastDiskRead?.get(id)?.stamp !== null &&
					stampOf(id, page) === stamp;
				const keepFile = () => {
					if (stamp) keepFileAsCopy(store, id, stamp);
				};
				if (page && page.pageId === id && current()) {
					out = undefined;
					finishBlockRead(id, read, page, () => endReadMarks(store, id), { removal, current, closed: false, keepFile });
					return;
				}
				if (written && written.pageId === id && written.surface === "block" && store.hasLanded?.(written) === true) {
					const bytes = contentStamp(serializePage(written));
					const landed = () => write.current() && removal === removalOf(id) && !store.hasQueuedWrite(id) && store.latestUnlanded(id) === null &&
						ownWriteStampOf(store, id) === bytes && store.knownHash?.get(id) === bytes;
					if (landed()) {
						out = undefined;
						const keepLanded = () => keepFileAsCopy(store, id, bytes);
						let marks = tookWritten.get(store);
						if (!marks) tookWritten.set(store, (marks = new Map<string, unknown>()));
						marks.set(id, store.lastDiskRead?.get(id));
						finishBlockRead(id, read, asRead(id, written), undefined, { removal, current: landed, closed: false, keepFile: keepLanded });
						return;
					}
				}
				if (write.current() && removal === removalOf(id)) {
					await lookAgain(Math.min(WRITTEN_LOOK_AGAIN_MS * 2 ** tries, WRITTEN_READ_AGAIN_MAX_MS));
					while (write.current() && blockContactDown(id)) await idle();
				}
				if (!write.current() || removal !== removalOf(id)) {
					out = undefined;
					finishBlockRead(id, read, null);
					return;
				}
			}
		} finally {
			if (out) finishBlockRead(id, out, undefined);
		}
	};
	return (id, page) => {
		const write = beginDirectBlockWrite(id);
		if (!write) return () => {};
		const held = blockInUse(id) ? beginBlockRead(id, undefined, removalOf(id), keep) : undefined;
		return () => {
			readAgain(id, write, held, page)
				.catch((err: unknown) => console.error("[handwriting] a handwriting block could not take its written file", id, err))
				.finally(() => write.end());
		};
	};
}

export function writeBlockPicturesOnSaves(store: PageStore, writer: BlockSvgWriter, asked: AskedBlockSaves): void {
	const loadPage = typeof store.load === "function" ? store.load.bind(store) : null;
	if (loadPage) {
		store.load = async (id, options) => {
			const bin = binnedBlock(id);
			const read = await loadPage(id, options);
			if (isBlockPageId(id) && read && !read.damaged && !read.transient && read.futureVersion === undefined &&
				read.data.surface === "block" && !store.hasQueuedWrite(id) && store.latestUnlanded(id) === null) {
				binnedBlockBack(id, bin);
				asked.set(id, read.data);
				writer.reopened(id).catch(report);
			}
			return read;
		};
	}
	const schedulePage = store.schedule.bind(store);
	const savePageNow = store.saveNow.bind(store);
	const report = (err: unknown) => console.error("[handwriting] the handwriting block's picture could not be written", err);
	const written = readWrittenBlocks(store, loadPage, writer);
	store.schedule = (id, page, by) => {
		if (!isBlockPageId(id)) {
			schedulePage(id, page, by);
			return;
		}
		const settled = written(id, page);
		try {
			schedulePage(id, page, by);
		} finally {
			settled();
		}
		asked.set(id, page);
		writer.savedFromStore(id).catch(report);
	};
	store.saveNow = (id, page, by) => {
		if (!isBlockPageId(id)) return savePageNow(id, page, by);
		asked.set(id, page);
		const settled = written(id, page);
		return savePageNow(id, page, by).finally(() => {
			if (asked.get(id) === page) writer.savedFromStore(id).catch(report);
			settled();
		});
	};
	writer.savesFor = (source, joined = false) => {
		const path = writer.notePath(source ?? null);
		const canSave = (id: string) => !isMovedDraftId(id) && writer.heldBy(id, path());
		const tell = (id: string) => {
			writer.saved(id, path(), path).catch(report);
		};
		const plugin = draftPlugin;
		const draftHost: DraftSaveHost | null = plugin === null ? null : {
			canSave: (id, note) => writer.heldBy(id, note),
			save: (id, page, note) => {
				schedulePage(id, page);
				asked.set(id, page);
				writer.saved(id, note).catch(report);
			},
			claimId: (note, proposedId) => plugin.claimNotePageId(note, proposedId),
			freeNumber: (noteId, note) => freeBlockNumber({ ...blockFileNames(plugin), placedIds: blockPlacedIds, placesRead: blockPlacesRead }, noteId, note),
			numberHeld: (id, note) => blockNumberHeld({ ...blockFileNames(plugin), placedIds: blockPlacedIds, placesRead: blockPlacesRead }, id, note),
			sleep: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
			notSaved: (note, err) => {
				if (plugin.app.vault.getAbstractFileByPath(note) === null) return;
				const why = err instanceof NewerFormatFailed ? "newer-format" : err instanceof UnreadableFrontmatterError ? "frontmatter-unreadable" : "id-not-written";
				sayInkNotSaved(inlineInk, inlineInk.record(note), why);
			},
			quiet: (note) => inlineInk.host?.panesQuiet?.(note) ?? true,
			namesBesideNote: blockFileNames(plugin).namesBesideNote,
			randomValues: blockFileNames(plugin).randomValues,
			placedIds: blockPlacedIds,
			pageThere: async (id) => {
				if (store.hasQueuedWrite(id) || store.latestUnlanded(id) !== null) return true;
				for (const folder of plugin.store.searchFolders()) if (await plugin.app.vault.adapter.exists(`${folder}/${id}.json`)) return true;
				return false;
			},
			wroteId: (noteId, note) => plugin.pageIds.mintedBy(noteId, note),
			sendNow: (note) => {
				store.flushDispatch();
				void inlineInk.ensureLoaded(note).catch(() => false).then(() => inlineInk.settle()).then(() => store.flushDispatch())
					.catch((err: unknown) => console.error("[handwriting] a new handwriting block's place was not sent at hide", err));
			},
		};
		return {
			notePath: path,
			schedule(id, page) {
				if (isDroppedDraft(id)) return;
				const bin = binnedBlock(id);
				if (bin?.gone) throw new Error(NO_BLOCK_HOLDER);
				if (bin) {
					bin.refused = () => writer.savesFor(source, joined).schedule(id, page);
					return;
				}
				const draft = isDraftBlock(id);
				const note = path();
				if (draft && draftHost !== null && note && !joined) {
					holdDraftSave(draftHost, id, page, note);
					return;
				}
				if (!source || !isBlockPageId(id) || isMovedDraftId(id) || (!joined && !canSave(id))) throw new Error(NO_BLOCK_HOLDER);
				schedulePage(id, page);
				asked.set(id, page);
				tell(id);
				if (draft) draftSaved(id, id, page);
			},
			async saveNow(id, page) {
				if (isDroppedDraft(id) || binnedBlock(id) || !canSave(id)) return false;
				asked.set(id, page);
				try {
					await savePageNow(id, page);
				} finally {
					if (asked.get(id) === page) tell(id);
				}
				return !store.hasQueuedWrite(id) && store.latestUnlanded(id) === null;
			},
		};
	};
}
