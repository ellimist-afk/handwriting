import { installMethods } from "../inline/InstallMethods";
import { App, Modal, Notice, TFile } from "obsidian";
import { SLIDES_SIDECAR_SUFFIX } from "../slides/SlidesInkSurface";
import { isBoardInkId } from "../board/BoardId";
import { deleteAllInkOn, inlineInk, InkOverlayPlugin, overlayForActiveEditor } from "../inline/InkOverlay";
import { endLiveGesturesOn } from "../inline/InkOverlayGestureEnd";
import { landPastesOn } from "../pdf/PdfInkSelection";
import { deleteAllBackupFailureText } from "../util/DeleteAllBackupNotice";
import { type InkStroke } from "./Stroke";
import { emptyPage, parsePage, serializePage, type PdfLinkData } from "../model/PageData";
import type { InkPresence, InlineDeleteCapture } from "../inline/InlineInkStore";
import { PageStore } from "../persistence/PageStore";
import { runDetached } from "../util/Detached";
import type { HandwritingPlugin } from "../main";
import { tl } from "../i18n/tl";

declare module "../main" {
	interface HandwritingPlugin {
		deleteAllPdfInk(id: string, path?: string): Promise<void>;
		deleteAllInkOrSaySo(path: string, overlay?: InkOverlayPlugin | null): void;
		captureDeleteAllTarget(path: string, overlay?: InkOverlayPlugin | null): DeleteAllTarget;
		sameDeleteAllTarget(target: DeleteAllTarget): boolean;
		qualifiedDeleteAllPresence(target: DeleteAllTarget): InkPresence | "invalid-target";
		deleteAllInkNow(target: DeleteAllTarget): void;
		confirmDeleteAllInk(target: DeleteAllTarget): void;
		confirmedDeleteAllInk(target: DeleteAllTarget): void;
		deleteAllInk(target: DeleteAllTarget): Promise<void>;
		noteNameFor(pageId: string): string;
		notePathFor(pageId: string): string | null;
	}
}

export const PDF_INK_NOT_READY = tl("Handwriting: this PDF's ink storage is not ready. nothing was deleted.");
const PDF_INK_NO_BACKUP = tl("Handwriting: this PDF's ink cannot be deleted.");
const PDF_INK_BACKUP_UNVERIFIED =
	tl("Handwriting: this PDF's ink cannot be deleted right now. try again in a moment.");
const PDF_INK_CHANGED_DURING_BACKUP =
	tl("Handwriting: the ink changed while its backup was being made. nothing was deleted. run Delete all ink again if you still want to remove it.");

async function backupHoldsCapture(
capture: InlineDeleteCapture,
at: string,
read: (path: string) => Promise<string>
): Promise<BackupVerdict> {
	try {
	const text = await read(at);
		const raw: unknown = JSON.parse(text);
		if ((raw as { pageId?: unknown } | null)?.pageId !== capture.pageId) return "other";
		const parsed = parsePage(text, capture.pageId);
		if (parsed.damaged || parsed.futureVersion !== undefined) return "other";
		if (inlineInk.backupMatchesCapture(capture, parsed.data, raw)) return "holds";
		return inlineInk.backupDiffersInAnchorsOnly(capture, parsed.data, raw) ? "anchors" : "other";
	} catch (err) {
		console.error("[handwriting] could not read back the delete-all backup", at, err);
		return "other";
	}
}

type BackupVerdict = "holds" | "anchors" | "other";

async function backupHoldsStrokes(
	pageId: string,
	strokes: readonly InkStroke[],
	at: string,
	read: (path: string) => Promise<string>,
	links?: PdfLinkData[]
): Promise<boolean> {
	try {
		const raw: unknown = JSON.parse(await read(at));
		if ((raw as { pageId?: unknown } | null)?.pageId !== pageId) return false;
		const copy = parsePage(JSON.stringify(raw), pageId);
		if (copy.damaged || copy.futureVersion !== undefined) return false;
		const expected = emptyPage(pageId);
		expected.strokes = [...strokes];
		const asSaved = parsePage(serializePage(expected), pageId);
		if (asSaved.damaged) return false;
		if (JSON.stringify(copy.data.strokes) !== JSON.stringify(asSaved.data.strokes)) return false;
		links?.push(...(copy.data.pdfLinks ?? []));
		return true;
	} catch (err) {
		console.error("[handwriting] could not read back the PDF delete-all backup", at, err);
		return false;
	}
}

type DeleteAllTarget = Readonly<{ file: TFile; path: string; overlay?: InkOverlayPlugin | null }> | null;

export type DeleteAllRefusal =
	| "locked-future"
	| "locked-duplicate"
	| "locked-legacy"
	| "locked-transient"
	| "unknown-readiness"
	| "unknown-holds-ink"
	| "target-lost"
	| "unsettled-record"
	| "no-capture"
	| "backup-missing"
	| "backup-unverified"
	| "readiness-lost"
	| "changed-during-backup";

export const DELETE_ALL_REFUSED = tl("Handwriting: your ink cannot be deleted.");

export const DELETE_ALL_NO_INK = tl("Handwriting: no ink on this note.");

export const DELETE_ALL_TEMPORARY =
	tl("Handwriting: your ink cannot be deleted right now. try again in a moment.");

const DELETE_ALL_REFUSAL_TEXT: Record<DeleteAllRefusal, string | null> = {
	"locked-future": DELETE_ALL_REFUSED,
	"locked-duplicate": DELETE_ALL_REFUSED,
	"locked-legacy": DELETE_ALL_REFUSED,
	"locked-transient":
		tl("Handwriting: this note's ink file could not be read yet. New ink on it is not saved until it loads."),
	"unknown-readiness": DELETE_ALL_NO_INK,
	"unknown-holds-ink": DELETE_ALL_REFUSED,
	"unsettled-record": DELETE_ALL_TEMPORARY,
	"readiness-lost": DELETE_ALL_TEMPORARY,
	"changed-during-backup": DELETE_ALL_TEMPORARY,
	"backup-unverified": DELETE_ALL_TEMPORARY,
	"no-capture": DELETE_ALL_REFUSED,
	"backup-missing": DELETE_ALL_REFUSED,
	"target-lost": DELETE_ALL_REFUSED,
};

function reportDeleteAllRefusal(reason: DeleteAllRefusal): void {
	const text = DELETE_ALL_REFUSAL_TEXT[reason];
	if (text !== null) new Notice(text);
}

export const DELETE_ALL_REFUSALS = Object.keys(DELETE_ALL_REFUSAL_TEXT) as DeleteAllRefusal[];

export function deleteAllRefusalText(reason: DeleteAllRefusal): string | null {
	return DELETE_ALL_REFUSAL_TEXT[reason];
}

function finishDeleteAllInk(path: string, kept: string | null, overlay?: InkOverlayPlugin | null): void {
	if (overlay === undefined) {
		const n = deleteAllInkOn(path);
		reportDeleteAllResult(n, kept);
		return;
	}
	reportDeleteAllResult(deleteAllInkOn(path, overlay), kept);
}

function reportDeleteAllResult(n: number | null, kept: string | null): void {
	if (n === null) {
		new Notice(tl("Handwriting: open the note in editing view to delete its ink."));
		return;
	}
	const what = n === 1 ? "1 stroke" : `${n} strokes`;
	new Notice(
		kept
			? tl("Handwriting: removed {what}. Undo restores them; a copy is kept in {kept}.", { what, kept })
			: tl("Handwriting: removed {what}. Undo restores them.", { what })
	);
}

export function bindRecoveryNotices(
	store: PageStore,
	noteNameFor: (pageId: string) => string
): void {
	store.onRecovered = (pageId, keptAs) => {
		new Notice(
			tl("Handwriting recovered the ink on \"{noteNameFor}\" from an interrupted save. The unreadable file is kept as {keptAs}.", { noteNameFor: noteNameFor(pageId), keptAs }),
			15000
		);
	};
	store.onInkTrashRestored = (pageId, restoredTo) => {
		new Notice(
			tl("Handwriting restored the ink on “{noteNameFor}” from trash. the file is at {restoredTo}", { noteNameFor: noteNameFor(pageId), restoredTo }),
			15000
		);
	};
	store.onFlushPromoted = (pageId, keptAs) => {
		new Notice(
			tl("Handwriting restored ink on \"{noteNameFor}\" from a save that was cut off. The page as it was before is kept as {keptAs}", { noteNameFor: noteNameFor(pageId), keptAs }),
			15000
		);
	};
	store.onFlushKeptAside = (pageId, keptAs) => {
		new Notice(
			tl("Handwriting found ink on \"{noteNameFor}\" from a save that was cut off. It does not match the saved page, so the page was left as it was. That ink is kept as {keptAs}", { noteNameFor: noteNameFor(pageId), keptAs }),
			15000
		);
	};
}

	async function deleteAllPdfInk(this: HandwritingPlugin, id: string, path?: string): Promise<void> {
		if (!this.pdfStore.canPersist(id)) {
			new Notice(PDF_INK_NOT_READY);
			return;
		}
		landPastesOn(this, id);
		const before = this.pdfInkSnapshot(id);
		if (before === null) {
			new Notice(PDF_INK_NOT_READY);
			return;
		}
		let owed = path === undefined ? [] : this.pdfInkOwedWith(path, id);
		const readIn: string[] = [];
		try {
			if (path !== undefined && owed.some((other) => other.reachedIf !== undefined)) {
				for (const other of owed) {
					if (other.reachedIf === undefined) continue;
					if (await otherInkUnreadable(this, other.id)) {
						new Notice(PDF_INK_NOT_READY);
						return;
					}
					if (this.pdfStore.generation(other.id) === null) readIn.push(other.id);
					await this.pdfStore.ensureLoaded(other.id);
					if (!this.pdfStore.inkReady(other.id)) await this.pdfStore.settle();
				}
				owed = this.pdfInkOwedWith(path, id);
				if (owed.some((other) => other.reachedIf !== undefined)) {
					new Notice(PDF_INK_NOT_READY);
					return;
				}
			}
			const inks: { id: string; keep: ReadonlySet<string> | null; before: string }[] = [{ id, keep: null, before }];
			for (const other of owed) {
				if (await otherInkUnreadable(this, other.id)) {
					new Notice(PDF_INK_NOT_READY);
					return;
				}
				if (this.pdfStore.generation(other.id) === null) readIn.push(other.id);
				await this.pdfStore.ensureLoaded(other.id);
				if (!this.pdfStore.inkReady(other.id)) await this.pdfStore.settle();
				if (!this.pdfStore.canPersist(other.id)) {
					new Notice(PDF_INK_NOT_READY);
					return;
				}
				const was = this.pdfInkSnapshot(other.id);
				if (was === null) {
					new Notice(PDF_INK_NOT_READY);
					return;
				}
				const keep = other.keep === null ? null : new Set(other.keep);
				if (this.pdfStore.strokes(other.id).every((s) => keep?.has(s.id) === true)) continue;
				inks.push({ id: other.id, keep, before: was });
			}
			const copies: { kept: string | null; ok: boolean; links: PdfLinkData[]; text: string }[] = [];
			for (const ink of inks) {
				let kept: string | null = null;
				try {
					kept = await this.store.preserve(ink.id);
				} catch (err) {
					console.error("[handwriting] delete-all-pdf-ink backup failed", err);
					new Notice(deleteAllBackupFailureText(err, "PDF"));
					return;
				}
				const kept0 = kept;
				const links: PdfLinkData[] = [];
				const readBack = { text: "" };
				const readCopy = async (p: string): Promise<string> => {
					readBack.text = await this.store.readText(p);
					return readBack.text;
				};
				const copyOk =
					(JSON.parse(ink.before) as InkStroke[]).length === 0 ||
					(kept0 !== null &&
						kept0.trim() !== "" &&
						(await backupHoldsStrokes(ink.id, JSON.parse(ink.before) as InkStroke[], kept0, readCopy, links)));
				copies.push({ kept, ok: copyOk, links, text: readBack.text });
			}
			const asked = (list: readonly unknown[]): string => JSON.stringify(list, (_, v: unknown) => (typeof v === "function" ? "unread" : v));
			if (path !== undefined && asked(this.pdfInkOwedWith(path, id)) !== asked(owed)) {
				new Notice(PDF_INK_CHANGED_DURING_BACKUP);
				return;
			}
			for (const ink of inks) {
				landPastesOn(this, ink.id);
				if (ink.id !== id && this.pdfStore.generation(ink.id) === null) {
					new Notice(PDF_INK_CHANGED_DURING_BACKUP);
					return;
				}
				if (!this.pdfStore.canPersist(ink.id)) {
					new Notice(PDF_INK_NOT_READY);
					return;
				}
				if (this.pdfInkSnapshot(ink.id) !== ink.before) {
					new Notice(PDF_INK_CHANGED_DURING_BACKUP);
					return;
				}
			}
			const cleared = new Set(inks.map((ink) => ink.id));
			for (const [root, controller] of this.pdfInk) {
				const on = this.pdfIds.get(root);
				if (on !== undefined && cleared.has(on) && !controller.idle) {
					new Notice(PDF_INK_CHANGED_DURING_BACKUP);
					return;
				}
			}
			const bad = copies.find((copy) => !copy.ok);
			if (bad !== undefined) {
				new Notice(bad.kept === null || bad.kept.trim() === "" ? PDF_INK_NO_BACKUP : PDF_INK_BACKUP_UNVERIFIED);
				return;
			}
			const removed: number[] = [];
			for (const [i, ink] of inks.entries()) {
				const strokes = this.pdfStore.strokes(ink.id);
				const left = ink.keep === null ? [] : strokes.filter((s) => ink.keep!.has(s.id));
				removed.push(strokes.length - left.length);
				if (copies[i]!.text !== "") this.pdfStore.keepWrittenNumbers(ink.id, copies[i]!.text);
				this.pdfStore.replaceAll(ink.id, left);
				const taken = ink.keep === null ? strokes : strokes.filter((s) => !ink.keep!.has(s.id));
				this.pdfStore.dropLinksCleared(ink.id, taken, copies[i]!.links);
			}
			for (const [root, controller] of this.pdfInk) {
				const on = this.pdfIds.get(root);
				if (on !== undefined && cleared.has(on)) {
					controller.forgetHistory();
					controller.refresh();
				}
			}
			for (const [i, copy] of copies.entries()) {
				const n = removed[i]!;
				const what = n === 1 ? "1 stroke" : `${n} strokes`;
				new Notice(
					copy.kept
						? tl("Handwriting: removed {what}. A copy is kept in {kept}.", { what, kept: copy.kept })
						: tl("Handwriting: removed {what}.", { what })
				);
			}
		} finally {
			for (const other of readIn) {
				if ([...this.pdfIds.values()].includes(other) || this.pdfLeaving?.(other) === true) continue;
				const generation = this.pdfStore.generation(other);
				if (generation === null) continue;
				await this.pdfStore.settle();
				if (!(await this.store.flushPage(other))) continue;
				if ([...this.pdfIds.values()].includes(other)) continue;
				this.pdfStore.forgetIfUnchanged(other, generation);
			}
		}
	}

	async function otherInkUnreadable(plugin: HandwritingPlugin, id: string): Promise<boolean> {
		if (plugin.pdfStore.generation(id) !== null) return false;
		try {
			const adapter = plugin.app.vault.adapter;
			const at = await plugin.store.resolvePath(id);
			if (!(await adapter.exists(at))) return false;
			const page = parsePage(await adapter.read(at), id);
			return page.damaged === true || page.futureVersion !== undefined;
		} catch {
			return true;
		}
	}

	export async function pdfDeleteAllStrokes(
		plugin: HandwritingPlugin,
		id: string,
		others: readonly { id: string; keep: readonly string[] | null; reachedIf?: (claims: readonly string[]) => boolean }[]
	): Promise<number | null> {
		const going = new Set(plugin.pdfStore.strokes(id).map((s) => s.id));
		for (const other of others) {
			if (plugin.pdfStore.generation(other.id) !== null && !plugin.pdfStore.inkReady(other.id)) await plugin.pdfStore.settle();
			let strokes: readonly InkStroke[];
			let claims: readonly string[];
			if (plugin.pdfStore.inkReady(other.id)) {
				strokes = plugin.pdfStore.strokes(other.id);
				claims = plugin.pdfStore.claimedInstances((i) => i === other.id)[0]?.paths ?? [];
			} else if (plugin.pdfStore.generation(other.id) !== null) return null;
			else {
				try {
					const adapter = plugin.app.vault.adapter;
					const at = await plugin.store.resolvePath(other.id);
					if (!(await adapter.exists(at))) continue;
					const page = parsePage(await adapter.read(at), other.id);
					if (page.damaged || page.futureVersion !== undefined) return null;
					strokes = page.data.strokes.filter((s) => typeof s.page === "number");
					claims = page.data.pdfPaths ?? [];
				} catch {
					return null;
				}
			}
			if (other.reachedIf !== undefined && !other.reachedIf(claims)) continue;
			const keep = other.keep === null ? null : new Set(other.keep);
			for (const s of strokes) if (keep === null || !keep.has(s.id)) going.add(s.id);
		}
		return going.size;
	}

	function deleteAllInkOrSaySo(this: HandwritingPlugin, path: string, overlay?: InkOverlayPlugin | null): void {
		const target = this.captureDeleteAllTarget(path, overlay);
		if (target?.overlay === null) {
			new Notice(tl("Handwriting: open the note in editing view to delete its ink."));
			return;
		}
		if (this.qualifiedDeleteAllPresence(target) === "unknown") {
			runDetached(
				inlineInk.ensureLoaded(path).then(() => this.deleteAllInkNow(target)),
				`read ink before deleting all of it on ${path}`,
				() => new Notice(DELETE_ALL_REFUSED)
			);
			return;
		}
		this.deleteAllInkNow(target);
	}

	function captureDeleteAllTarget(this: HandwritingPlugin, path: string, overlay?: InkOverlayPlugin | null): DeleteAllTarget {
		const file = this.app.vault.getFileByPath(path);
		if (file === null) return null;
		const active = this.app.workspace?.activeEditor;
		const selected = overlay !== undefined
			? overlay
			: active
				? active.editor && active.file === file
					? overlayForActiveEditor(active.editor, file)
					: null
				: undefined;
		return { file, path, overlay: selected };
	}

	function sameDeleteAllTarget(this: HandwritingPlugin, target: DeleteAllTarget): boolean {
		if (target === null) return false;
		return (
			!this.unloaded &&
			target.file.extension === "md" &&
			target.file.path === target.path &&
			this.app.vault.getAbstractFileByPath(target.path) === target.file
		);
	}

	function qualifiedDeleteAllPresence(this: HandwritingPlugin, target: DeleteAllTarget): InkPresence | "invalid-target" {
		if (!this.sameDeleteAllTarget(target)) return "invalid-target";
		if (!inlineInk.hasHost()) return "unknown";
		const presence = inlineInk.inkPresence(target!.path);
		if (presence !== "none") return presence;
		const cache = this.app.metadataCache.getFileCache(target!.file);
		return cache === null || cache === undefined ? "unknown" : "none";
	}

	function deleteAllInkNow(this: HandwritingPlugin, target: DeleteAllTarget): void {
		const presence = this.qualifiedDeleteAllPresence(target);
		if (presence === "ink") this.confirmDeleteAllInk(target);
		else if (presence === "none") new Notice(DELETE_ALL_NO_INK);
		else new Notice(DELETE_ALL_REFUSED);
	}

	export function confirmDeleteAllInk(this: HandwritingPlugin, target: DeleteAllTarget): void {
		if (target === null) return;
		const count = inlineInk.strokes(target.path).length;
		if (count === 0) return;
		const id = inlineInk.pageIdOf(target.path);
		new ConfirmDeleteInkModal(this.app, count, "note", () =>
			this.confirmedDeleteAllInk(target)
		, () => (id ? this.store.trashFolderFor(id) : Promise.resolve(`${this.store.inkFolder()}/trash`))).open();
	}

	function confirmedDeleteAllInk(this: HandwritingPlugin, target: DeleteAllTarget): void {
		if (!target || !this.sameDeleteAllTarget(target)) {
			new Notice(DELETE_ALL_REFUSED);
			return;
		}
		runDetached(this.deleteAllInk(target), `delete all ink on ${target.path}`);
	}

	async function deleteAllInk(this: HandwritingPlugin, target: DeleteAllTarget): Promise<void> {
		if (!target || !this.sameDeleteAllTarget(target)) {
			reportDeleteAllRefusal("target-lost");
			return;
		}
		const path = target.path;

		const readiness = inlineInk.deleteAllReadiness(path);
		if (readiness.kind === "blocked") {
			reportDeleteAllRefusal(`locked-${readiness.lock}`);
			return;
		}

		if (readiness.kind === "unknown") {
			const presence = this.qualifiedDeleteAllPresence(target);
			reportDeleteAllRefusal(presence === "none" ? "unknown-readiness" : "unknown-holds-ink");
			return;
		}

		if (readiness.kind === "unsettled") {
			reportDeleteAllRefusal("unsettled-record");
			return;
		}

		if (readiness.kind !== "ready") {
			finishDeleteAllInk(path, null, target.overlay);
			return;
		}

		endLiveGesturesOn(path);
		const capture = inlineInk.captureDeleteAll(path);
		if (capture === null) {
			reportDeleteAllRefusal("no-capture");
			return;
		}

		const keepCopy = async (): Promise<string | null | undefined> => {
			try {
				return await this.store.preserve(capture.pageId);
			} catch (err) {
				console.error("[handwriting] delete-all-ink backup failed", err);
				new Notice(deleteAllBackupFailureText(err, "note"));
				return undefined;
			}
		};
		let kept = await keepCopy();
		if (kept === undefined) return;

		if (capture.targets.length > 0) {
			if (kept === null || kept.trim() === "") {
				reportDeleteAllRefusal("backup-missing");
				return;
			}
			const read = (p: string): Promise<string> => this.app.vault.adapter.read(p);
			let verdict = await backupHoldsCapture(capture, kept, read);
			if (verdict === "anchors") {
				if (!this.sameDeleteAllTarget(target)) {
					reportDeleteAllRefusal("target-lost");
					return;
				}
				if (inlineInk.deleteAllReadiness(path).kind !== "ready") {
					reportDeleteAllRefusal("readiness-lost");
					return;
				}
				if (!inlineInk.currentMatchesCapture(capture)) {
					reportDeleteAllRefusal("changed-during-backup");
					return;
				}
				inlineInk.save(path);
				kept = await keepCopy();
				if (kept === undefined) return;
				if (kept === null || kept.trim() === "") {
					reportDeleteAllRefusal("backup-missing");
					return;
				}
				verdict = await backupHoldsCapture(capture, kept, read);
			}
			if (verdict !== "holds") {
				reportDeleteAllRefusal("backup-unverified");
				return;
			}
		}

		if (!target || !this.sameDeleteAllTarget(target)) {
			reportDeleteAllRefusal("target-lost");
			return;
		}
		if (inlineInk.deleteAllReadiness(path).kind !== "ready") {
			reportDeleteAllRefusal("readiness-lost");
			return;
		}
		if (!inlineInk.currentMatchesCapture(capture)) {
			reportDeleteAllRefusal("changed-during-backup");
			return;
		}

		finishDeleteAllInk(path, kept, target.overlay);
	}

	export function noteNameFor(this: HandwritingPlugin, pageId: string): string {
		return this.notePathFor(pageId) ?? tl("an unnamed page ({pageId}…)", { pageId: pageId.slice(0, 8) });
	}

	export function notePathFor(this: HandwritingPlugin, pageId: string): string | null {
		const noteId = pageId.endsWith(SLIDES_SIDECAR_SUFFIX)
			? pageId.slice(0, -SLIDES_SIDECAR_SUFFIX.length)
			: pageId;
		const board = isBoardInkId(pageId) ? this.settings?.boardOwners?.[pageId] : undefined;
		if (board) return board;
		const known = this.pageIds.owner(noteId);
		if (known) return known;
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (this.recentPageIdFor(f) === noteId) return f.path;
		}
		for (const [root, id] of this.pdfIds) {
			const at = id === pageId ? this.pdfFiles.get(root) : undefined;
			if (at) return at;
		}
		return this.pdfPathById?.get(pageId) ?? null;
	}

export class ConfirmDeleteInkModal extends Modal {
	constructor(
		app: App,
		private count: number,
		private noun: "note" | "PDF",
		private onConfirm: () => void,
		private trashDir: () => Promise<string>
	) {
		super(app);
	}

	async onOpen(): Promise<void> {
		this.titleEl.setText(tl("Delete all ink on this {noun}?", { noun: this.noun }));
		const trashDir = await this.trashDir();
		const what = this.count === 1 ? "1 stroke" : tl("{count} strokes", { count: this.count });
		this.contentEl.createEl("p", {
			text:
				this.noun === "note"
					? tl("{what} will be removed. Undo (Ctrl+Z) restores them while the note stays open, and a copy of the saved ink is kept in the vault's {trashDir} folder.", { what, trashDir })
					: tl("{what} will be removed from every page of this document. A copy of the saved ink is kept in the vault's {trashDir} folder.", { what, trashDir }),
		});
		const row = this.contentEl.createDiv({ cls: "modal-button-container" });
		const del = row.createEl("button", { text: tl("Delete all ink"), cls: "mod-warning" });
		del.addEventListener("click", () => {
			this.close();
			this.onConfirm();
		});
		const cancel = row.createEl("button", { text: tl("Cancel") });
		cancel.addEventListener("click", () => this.close());
		cancel.focus();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export function installDeleteAllInk(proto: HandwritingPlugin): void {
	installMethods(proto, {
		deleteAllPdfInk,
		deleteAllInkOrSaySo,
		captureDeleteAllTarget,
		sameDeleteAllTarget,
		qualifiedDeleteAllPresence,
		deleteAllInkNow,
		confirmDeleteAllInk,
		confirmedDeleteAllInk,
		deleteAllInk,
		noteNameFor,
		notePathFor,
	});
}
