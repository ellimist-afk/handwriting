// Replace's plugin wiring: the fork window's write route, the list's lookups, the active pane and the question.
import { App, Modal, Notice } from "obsidian";
import type { HandwritingPlugin } from "../main";
import { inkExternallyReloaded, inlineInk } from "../inline/InkOverlay";
import { endLiveGesturesOn } from "../inline/InkOverlayGestureEnd";
import { handOverInk } from "../inline/InkOverlayReload";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { activeSlidesActions } from "../slides/SlidesController";
import { slidesDeckHolds } from "../slides/SlidesPersistence";
import { FIND_INK_WORDS, type FindInkLookups, type FoundRow } from "./FindInk";
import { replaceRow, type OpenNote, type OpenPdf, type ReplaceHost } from "./ReplaceInk";
import { tl } from "../i18n/tl";

/** The question before Restore: Restore or Cancel. */
class ReplaceAskModal extends Modal {
	private answered = false;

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
		const cancel = row.createEl("button", { text: tl("Cancel") });
		cancel.addEventListener("click", () => this.answer(false));
		cancel.focus();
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

/** Every pane on a note holding this page ends its erase, selection drag or insert-space drag. */
function endGesturesOn(pageId: string): void {
	for (const [path, rec] of inlineInk.byPath) if (rec.pageId === pageId) endLiveGesturesOn(path);
}

/** The host Replace runs on in the plugin, with the list's lookups read at the click. */
export function replaceHostFor(plugin: HandwritingPlugin, lookups: FindInkLookups): ReplaceHost {
	return {
		adapter: plugin.app.vault.adapter,
		store: plugin.store,
		lookups,
		pathForNote: (pageId) => plugin.notePathFor(pageId),
		// As the conflicts window: through the open note or PDF that holds the page, so the next save keeps it.
		restoreOpen: async (pageId, data) => {
			// Ended again just before the swap: a gesture begun since the first end, the copy included.
			endGesturesOn(pageId);
			// Before the swap: the note's open page id write leaves the kept page's ink at its own place.
			handOverInk(pageId, data.strokes.map((s) => s.id));
			const path = await inlineInk.restoreRevision(pageId, data);
			if (path) {
				// The note's ink undo steps go with the page they were made on.
				inlineInk.renewHistoryIdentity(path);
				inkExternallyReloaded(path);
				return true;
			}
			// No note took the ink: the marks made above stay unused and move nothing.
			if (plugin.pdfStore.restoreRevision(pageId, data)) {
				for (const [root, controller] of plugin.pdfInk) {
					if (plugin.pdfIds.get(root) !== pageId) continue;
					// The pane's undo steps go with the page they were made on.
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
		endGestures: async (pageId) => endGesturesOn(pageId),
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
			// The PDF store's record for this ink holds strokes, whatever its ink file holds.
			if (isPdfInkId(pageId) && plugin.pdfStore.hasInk(pageId)) return true;
			for (const rec of inlineInk.byPath.values()) {
				if (rec.pageId !== pageId) continue;
				if (rec.strokes.length > 0 || rec.damagedLocked || rec.legacyLocked || rec.futureLocked) return true;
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
			if (rec.strokes.length > 0) return "has-ink";
			if (rec.claimRefused || rec.futureLocked || rec.damagedLocked || rec.legacyLocked) return "not-finished";
			return "ready";
		},
		claimNoteId: async (path) => {
			const id = await inlineInk.claimNoteId(path);
			// The note carries its id now: the timer its id-less read started stops, as when that id is read.
			const timer = id === null ? undefined : plugin.declaimTimers.get(path);
			if (timer !== undefined) {
				window.clearTimeout(timer);
				plugin.declaimTimers.delete(path);
			}
			return id;
		},
	};
}

/** Replace from the list: its line on a refusal; true when the page was replaced. */
export async function replaceFromList(plugin: HandwritingPlugin, lookups: FindInkLookups, row: FoundRow): Promise<boolean> {
	const result = await replaceRow(row, replaceHostFor(plugin, lookups));
	if (!result.replaced && result.reason !== null) new Notice(result.reason);
	return result.replaced;
}
