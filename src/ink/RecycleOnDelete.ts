import { TFile, type TAbstractFile } from "obsidian";
import { isBoardInkId, isBoardPath } from "../board/BoardId";
import type { BoardFileStat } from "../board/BoardStore";
import { installMethods } from "../inline/InstallMethods";
import { inlineInk } from "../inline/InkOverlay";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { slidesLockLifted, slidesNoteIdChanged } from "../slides/SlidesPersistence";
import { runDetached } from "../util/Detached";
import { isMarkdownPath, stripMarkdownExtension } from "../util/MarkdownPath";
import type { HandwritingPlugin } from "../main";

declare module "../main" {
	interface HandwritingPlugin {
		onFileDeleted(file: TAbstractFile): Promise<void>;
		scheduleRecycle(pageId: string, deletedPath: string): void;
		recycleIfStillGone(pageId: string, deletedPath: string): Promise<void>;
		stemTwinExists(deletedPath: string): boolean;
		onBoardRenamed(file: TAbstractFile, oldPath: string): void;
		onBoardCreated(file: TAbstractFile): void;
	}
}

const isBoardFile = (file: TAbstractFile): boolean => file instanceof TFile && isBoardPath(file.path);

function boardStat(file: TAbstractFile): BoardFileStat | undefined {
	const stat = file instanceof TFile ? (file.stat as Partial<BoardFileStat> | undefined) : undefined;
	const mtime = stat?.mtime, size = stat?.size;
	if (typeof mtime !== "number" || !Number.isFinite(mtime) || typeof size !== "number" || !Number.isFinite(size)) return undefined;
	return { mtime, size };
}

export const RECYCLE_GRACE_MS = 10_000;

	async function onFileDeleted(this: HandwritingPlugin, file: TAbstractFile): Promise<void> {
		if (file instanceof TFile && file.extension === "pdf") {
			this.pdfStore.markDeletedPath(file.path, this.pdfDeleteContext());
			return;
		}
		if (isBoardFile(file)) {
			if (this.app.workspace.layoutReady) this.boardStore?.deleted(file.path, boardStat(file));
			else {
				watchBoardListing(this);
				this.boardStore?.deleted(file.path, boardStat(file), true);
			}
			return;
		}
		if (!(file instanceof TFile) || file.extension !== "md") return;
		const freed = this.pageIds.handleDelete(file.path);
		const pageId = this.recentPageIdFor(file) ?? freed[0];
		if (!pageId) {
			liftLocksLeftAlone(this, file);
			return;
		}
		if (isPdfInkId(pageId.toLowerCase())) return;
		if (isBoardInkId(pageId.toLowerCase())) return;
		const carriers = carriersOf(this, pageId, file);
		if (carriers.length === 1) {
			liftSoleCarrier(this, pageId, carriers[0]!);
			return;
		}
		if (carriers.length > 1) {
			if (this.pageIdWatchReady && this.pageIds.owner(pageId) === undefined) this.ambiguousIds.set(pageId, carriers);
			return;
		}
		this.ambiguousIds.delete(pageId);
		this.scheduleRecycle(pageId, file.path);
	}

	function carriersOf(plugin: HandwritingPlugin, id: string, deleted: TFile): string[] {
		const out: string[] = [];
		for (const f of plugin.app.vault.getMarkdownFiles()) {
			if (f !== deleted && plugin.recentPageIdFor(f) === id) out.push(f.path);
		}
		return out;
	}

	function liftSoleCarrier(plugin: HandwritingPlugin, id: string, path: string): void {
		const owner = plugin.pageIds.owner(id);
		if (owner !== undefined && owner !== path) {
			const ownerFile = plugin.app.vault.getFileByPath(owner);
			if (ownerFile && plugin.recentPageIdFor(ownerFile) !== id) {
				plugin.declaimLater(owner);
				return;
			}
		}
		plugin.pageIds.claimOwnership(id, path);
		plugin.ambiguousIds.delete(id);
		const wasLocked = inlineInk.isDuplicateLocked(path);
		inlineInk.clearDuplicateLock(path);
		if (wasLocked) slidesLockLifted(path);
		slidesNoteIdChanged(path);
		if (plugin.pageIdWatchReady) plugin.persistOwners();
	}

	function liftLocksLeftAlone(plugin: HandwritingPlugin, deleted: TFile): void {
		for (const [aid, paths] of [...plugin.ambiguousIds]) {
			if (!paths.includes(deleted.path)) continue;
			const carriers = carriersOf(plugin, aid, deleted);
			if (carriers.length === 1) liftSoleCarrier(plugin, aid, carriers[0]!);
			else if (carriers.length === 0) plugin.ambiguousIds.delete(aid);
		}
		for (const f of plugin.app.vault.getMarkdownFiles()) {
			if (f === deleted || !inlineInk.isDuplicateLocked(f.path)) continue;
			const id = plugin.recentPageIdFor(f);
			if (id === undefined || isPdfInkId(id.toLowerCase())) continue;
			const held = inlineInk.pageIdOf(f.path);
			if (held !== null && held !== id) continue;
			if (carriersOf(plugin, id, deleted).length === 1) liftSoleCarrier(plugin, id, f.path);
		}
	}

	function scheduleRecycle(this: HandwritingPlugin, pageId: string, deletedPath: string): void {
		const existing = this.pendingRecycle.get(pageId);
		if (existing !== undefined) window.clearTimeout(existing.timer);
		this.pendingRecycle.set(pageId, {
			path: deletedPath,
			timer: window.setTimeout(() => {
				this.pendingRecycle.delete(pageId);
				runDetached(this.recycleIfStillGone(pageId, deletedPath), `recycle ink for ${pageId}`);
			}, RECYCLE_GRACE_MS),
		});
	}

	async function recycleIfStillGone(this: HandwritingPlugin, pageId: string, deletedPath: string): Promise<void> {
		if (this.findOtherCarrier(pageId, "") !== null) return;
		if (this.stemTwinExists(deletedPath)) return;
		await this.store.remove(pageId);
		if (this.findOtherCarrier(pageId, "") !== null) return;
		delete this.settings.cameras[pageId];
		delete this.settings.pageOwners[pageId];
		this.settingsDirty = true;
		await this.flushSettings();
	}

	function stemTwinExists(this: HandwritingPlugin, deletedPath: string): boolean {
		if (!isMarkdownPath(deletedPath)) return false;
		const stem = stripMarkdownExtension(deletedPath);
		for (const f of this.app.vault.getFiles()) {
			if (f.extension === "md") continue;
			const dot = f.path.lastIndexOf(".");
			if (dot > f.path.lastIndexOf("/") && f.path.slice(0, dot) === stem) return true;
		}
		return false;
	}

	function onBoardRenamed(this: HandwritingPlugin, file: TAbstractFile, oldPath: string): void {
		const wasBoard = isBoardPath(oldPath);
		if (isBoardFile(file) && wasBoard) this.boardStore?.renamed(oldPath, file.path);
		else if (wasBoard) this.boardStore?.deleted(oldPath);
		else if (isBoardFile(file)) this.boardStore?.created(file.path);
	}

	function onBoardCreated(this: HandwritingPlugin, file: TAbstractFile): void {
		if (!isBoardFile(file)) return;
		if (!this.app.workspace.layoutReady) {
			watchBoardListing(this);
			this.boardStore?.listed(file.path, boardStat(file));
		} else this.boardStore?.created(file.path, boardStat(file));
	}

	function watchBoardListing(plugin: HandwritingPlugin): void {
		const store = plugin.boardStore;
		if (!store?.listingBegan()) return;
		plugin.app.workspace.onLayoutReady(() => {
			if (!plugin.unloaded && plugin.boardStore === store) store.listingRead();
		});
	}

export function installRecycleOnDelete(proto: HandwritingPlugin): void {
	installMethods(proto, {
		onFileDeleted,
		scheduleRecycle,
		recycleIfStillGone,
		stemTwinExists,
		onBoardRenamed,
		onBoardCreated,
	});
}
