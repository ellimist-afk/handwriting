import { boardTrashHolds } from "../board/BoardStore";
import { imagesOf } from "../images/NoteImageStore";
import { App, Modal, Notice, type TFile } from "obsidian";
import { repairPageId } from "../persistence/PageIdentity";
import type { HandwritingPlugin } from "../main";
import { inkExternallyReloaded, inlineInk } from "../inline/InkOverlay";
import { endLiveGesturesOn } from "../inline/InkOverlayGestureEnd";
import { handOverInk } from "../inline/InkOverlayReload";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { landPastesOn } from "../pdf/PdfInkSelection";
import { activeSlidesActions } from "../slides/SlidesController";
import { slidesDeckHolds } from "../slides/SlidesPersistence";
import { FIND_INK_WORDS, type FindInkLookups, type FoundRow } from "./FindInk";
import { replaceRow, type OpenNote, type OpenPdf, type ReplaceHost } from "./ReplaceInk";
import { tl } from "../i18n/tl";

class ReplaceAskModal extends Modal {
	private answered = false;
	private cancel: HTMLButtonElement | null = null;

	constructor(
		app: App,
		private readonly question: string,
		private readonly done: (yes: boolean) => void
	) {
		super(app);
	}

	onOpen(): void {
		this.contentEl.createEl("p", { text: this.question });
		const row = this.contentEl.createDiv({ cls: "modal-button-container" });
		row.createEl("button", { text: FIND_INK_WORDS.restore, cls: "mod-cta" }).addEventListener("click", () => this.answer(true));
		this.cancel = row.createEl("button", { text: tl("Cancel") });
		this.cancel.addEventListener("click", () => this.answer(false));
	}

	open(): void {
		super.open();
		this.cancel?.focus();
	}

	private answer(yes: boolean): void {
		this.answered = true;
		this.done(yes);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.answered) this.done(false);
	}
}

function openNoteOf(plugin: HandwritingPlugin): OpenNote | null {
	const surface = plugin.activeInkSurface();
	if (surface?.kind !== "inline") return null;
	const path = surface.overlay.filePath();
	if (!path) return null;
	const pageId = inlineInk.byPath.get(path)?.pageId ?? null;
	const doc = typeof activeDocument !== "undefined" ? activeDocument : typeof document !== "undefined" ? document : null;
	return { path, pageId, presentation: doc !== null && activeSlidesActions(doc) !== null };
}

function openPdfOf(plugin: HandwritingPlugin): OpenPdf | null {
	const surface = plugin.activeInkSurface();
	if (surface?.kind !== "pdf") return null;
	for (const [root, controller] of plugin.pdfInk) {
		if (controller !== surface.controller) continue;
		const path = plugin.pdfFiles.get(root);
		const pageId = plugin.pdfIds.get(root);
		if (path !== undefined && pageId !== undefined) return { path, pageId };
	}
	return null;
}

function endGesturesOn(pageId: string): void {
	for (const [path, rec] of inlineInk.byPath) if (rec.pageId === pageId) endLiveGesturesOn(path);
}

function checkNoteRestore(plugin: HandwritingPlugin, pageId: string, toFile = false, fresh?: TFile): void {
	const unrelated = fresh && ((repair: { path: string }) => {
		const id = repairPageId(repair);
		return repair !== fresh && repair.path !== fresh.path && !!id && id !== pageId;
	});
	const block = inlineInk.noteRestoreBlock(pageId, plugin.resolvingDuplicates, toFile, unrelated);
	if (block) throw new Error(block);
}

export function replaceHostFor(plugin: HandwritingPlugin, lookups: FindInkLookups): ReplaceHost {
	return {
		adapter: plugin.app.vault.adapter,
		store: plugin.store,
		checkNoteRestore: (pageId, toFile, fresh?: TFile) => checkNoteRestore(plugin, pageId, toFile, fresh),
		lookups,
		pathForNote: (pageId) => plugin.notePathFor(pageId),
		restoreOpen: async (pageId, data, askBeforeHandOver, _handOverPdf?: unknown, fresh?: TFile) => {
			checkNoteRestore(plugin, pageId, false, fresh);
			endGesturesOn(pageId);
			askBeforeHandOver?.();
			handOverInk(pageId, data.strokes.map((s) => s.id));
			const path = await inlineInk.restoreRevision(pageId, data);
			if (path) {
				inlineInk.renewHistoryIdentity(path);
				inkExternallyReloaded(path);
				return true;
			}
			if (plugin.pdfStore.restoreRevision(pageId, data)) {
				for (const [root, controller] of plugin.pdfInk) {
					if (plugin.pdfIds.get(root) !== pageId) continue;
					controller.forgetHistory();
					controller.refresh();
				}
			}
			return false;
		},
		duplicateLocked: (pageId) => inlineInk.duplicateLockedOn(pageId),
		deckHolds: (pageId) => slidesDeckHolds(pageId),
		pdfInkHeld: (pageId, page) =>
			plugin.pdfStore.generation(pageId) !== null && !plugin.pdfStore.inkReady(pageId) && !plugin.pdfStore.damagedLockLosesNothing(pageId, page),
		openNote: () => openNoteOf(plugin),
		openPdf: () => openPdfOf(plugin),
		confirm: (question) => new Promise<boolean>((done) => new ReplaceAskModal(plugin.app, question, done).open()),
		endGestures: async (pageId) => {
			endGesturesOn(pageId);
			landPastesOn(plugin, pageId);
		},
		pdfPaneUnsettled: (pdfPath) => {
			for (const [root, at] of plugin.pdfFiles) {
				if (at !== pdfPath) continue;
				const id = plugin.pdfIds.get(root);
				if (id === undefined || plugin.pdfStore.isEarlyBlank(id)) return true;
				if (plugin.pdfStore.generation(id) !== null && !plugin.pdfStore.inkReady(id)) return true;
			}
			return false;
		},
		pdfPaneBusy: (pageId) => {
			for (const [root, controller] of plugin.pdfInk) if (plugin.pdfIds.get(root) === pageId && !controller.idle) return true;
			return false;
		},
		noteHasMemoryInk: (pageId) => {
			if (isPdfInkId(pageId) && plugin.pdfStore.hasInk(pageId)) return true;
			for (const rec of inlineInk.byPath.values()) {
				if (rec.pageId !== pageId) continue;
				if (rec.strokes.length > 0 || imagesOf(rec).length > 0 || rec.damagedLocked || rec.legacyLocked || rec.futureLocked) return true;
			}
			return false;
		},
		noteLoading: (pageId) => {
			for (const rec of inlineInk.byPath.values()) if (rec.pageId === pageId && (rec.load === "loading" || rec.loadInFlight !== null)) return true;
			return false;
		},
		unclaimedNoteState: (path) => {
			const rec = inlineInk.byPath.get(path);
			const fileId = inlineInk.host?.readPageId(path) ?? null;
			if (
				rec?.duplicateLocked ||
				inlineInk.isDuplicateLocked(path) ||
				(fileId !== null && (lookups.notesFor(fileId).length > 1 || inlineInk.duplicateLockedOn(fileId)))
			) {
				return "two-notes";
			}
			if (!rec || rec.load !== "yes" || rec.loadInFlight !== null || rec.claimInFlight !== null) return "not-finished";
			if (rec.strokes.length > 0 || imagesOf(rec).length > 0) return "has-ink";
			if (rec.claimRefused || rec.futureLocked || rec.damagedLocked || rec.legacyLocked) return "not-finished";
			if (inlineInk.noteRestoreBlock(null, plugin.resolvingDuplicates)) return "not-finished";
			return "ready";
		},
		claimNoteId: async (path) => {
			if (inlineInk.noteRestoreBlock(null, plugin.resolvingDuplicates)) return null;
			const id = await inlineInk.claimNoteId(path);
			const timer = id === null ? undefined : plugin.declaimTimers.get(path);
			if (timer !== undefined) {
				window.clearTimeout(timer);
				plugin.declaimTimers.delete(path);
			}
			return id;
		},
		boardOwners: () => ({ rows: plugin.settings.boardOwners, save: () => plugin.saveSettingsNow() }),
		inkInTrash: (ids) => boardTrashHolds(plugin.app.vault.adapter, plugin.store.searchFolders().map((folder) => plugin.store.trashDirIn(folder)), ids),
	};
}

export async function replaceFromList(plugin: HandwritingPlugin, lookups: FindInkLookups, row: FoundRow): Promise<boolean> {
	const result = await replaceRow(row, replaceHostFor(plugin, lookups));
	if (!result.replaced && result.reason !== null) new Notice(result.reason);
	return result.replaced;
}
