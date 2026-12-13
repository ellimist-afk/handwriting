// The Recover ink list on screen and its plugin wiring; only its Restore and New note buttons write.
import { App, Modal, Notice, Platform } from "obsidian";
import type { HandwritingPlugin } from "../main";
import { readPdfHead } from "../pdf/PdfHead";
import { SLIDES_SIDECAR_SUFFIX } from "../slides/SlidesSections";
import { runDetached } from "../util/Detached";
import {
	dayGroups,
	FIND_INK_RULE_WORDS,
	FIND_INK_WORDS,
	findInkOffPage,
	hasInkLine,
	listNotice,
	lookRow,
	newNoteDoes,
	plainLook,
	restoreDoes,
	rowLine,
	rowName,
	showFile,
	showFileLabel,
	showsTime,
	timeOf,
	type FindInkAdapter,
	type FindInkLookups,
	type FindInkResult,
	type FoundRow,
	type LookSources,
	type RowLook,
	type ShowFileHost,
} from "./FindInk";
import { holdsAnything } from "./ReplaceInk";
import { replaceFromList, replaceHostFor } from "./ReplaceInkHost";
import { canRecover, newNoteName, RECOVER_WORDS, recoverHostFor, recoverRow } from "./RecoverInk";

/** The saved owed PDF leaves; the key PdfClaims.ts writes them under. */
const OWED_LEAVES_KEY = "handwriting-pdf-owed-leaves";

function owedLeaveIds(plugin: HandwritingPlugin): Set<string> {
	const ids = new Set<string>();
	let raw = plugin.app.loadLocalStorage(OWED_LEAVES_KEY) as unknown;
	try {
		if (typeof raw === "string") raw = JSON.parse(raw);
	} catch {
		raw = null;
	}
	if (!Array.isArray(raw)) return ids;
	for (const entry of raw as unknown[]) {
		const id = entry && typeof entry === "object" ? (entry as { id?: unknown }).id : undefined;
		if (typeof id === "string") ids.add(id);
	}
	return ids;
}

/** A save queued or running, or a timer holding the id: its files are left out of the list. */
function pendingFor(plugin: HandwritingPlugin): (pageId: string) => "busy" | "wait" | null {
	const owed = owedLeaveIds(plugin);
	const store = plugin.store;
	return (pageId) => {
		if (store.hasQueuedWrite(pageId) || store.tails.has(pageId) || store.moving.has(pageId)) return "busy";
		const noteId = pageId.endsWith(SLIDES_SIDECAR_SUFFIX) ? pageId.slice(0, -SLIDES_SIDECAR_SUFFIX.length) : pageId;
		if (store.liveMoveRetries.has(pageId) || plugin.pendingRecycle.has(noteId)) return "wait";
		for (const path of plugin.declaimTimers.keys()) if (plugin.pageIds.idsOf(path).includes(noteId)) return "wait";
		for (const f of Object.values(plugin.settings.partDoneFollows)) {
			if ([f.held, f.id].some((id) => id === pageId || id === noteId)) return "wait";
		}
		const pdfPath = plugin.pdfPathById?.get(pageId);
		if (pdfPath !== undefined && plugin.pdfStore.waitingDeletions().has(pdfPath)) return "wait";
		// A paired PDF's claim write still waiting: its file claims the old name.
		if (plugin.pdfStore?.claimWaiting?.(pageId) === true) return "wait";
		if (plugin.pdfLeaving?.(pageId) === true || plugin.pdfLeftForTrash?.(pageId) === true || owed.has(pageId)) return "wait";
		if (plugin.pdfCarryOwed?.has(pageId) === true || plugin.pdfOpeningCarry?.has(pageId) === true) return "wait";
		return null;
	};
}

/** The census's notes per page id, the ledger's owner included; PDF heads through the plugin's own source. */
export function findInkLookups(plugin: HandwritingPlugin): FindInkLookups {
	const censusReady = plugin.pageIdWatchReady;
	const byId = new Map<string, Set<string>>();
	if (censusReady) {
		for (const file of plugin.app.vault.getMarkdownFiles()) {
			const id = plugin.recentPageIdFor(file);
			if (id !== undefined) byId.set(id, (byId.get(id) ?? new Set<string>()).add(file.path));
		}
	}
	return {
		censusReady,
		notesFor: (pageId) => {
			const notes = new Set(byId.get(pageId));
			const owner = plugin.pageIds.owner(pageId);
			if (owner !== undefined) notes.add(owner);
			return [...notes];
		},
		pdfHeadAt: async (path) => {
			const file = plugin.app.vault.getFileByPath(path);
			if (!file || file.extension.toLowerCase() !== "pdf") return null;
			return readPdfHead(plugin.pdfHeadSource(file));
		},
		pending: pendingFor(plugin),
		pdfWaiting: (path) => plugin.pdfStore.waitingDeletions().has(path),
		shownPath: (pageId) => plugin.store.resolvePath(pageId),
	};
}

/** Electron's shell, where the desktop app serves it. */
function desktopShell(): { showItemInFolder: (fullPath: string) => void } | null {
	const w = window as { require?: (mod: string) => unknown };
	if (typeof w.require !== "function") return null;
	type Shell = { showItemInFolder?: (fullPath: string) => void };
	let electron: { shell?: Shell; remote?: { shell?: Shell } } | undefined;
	try {
		electron = w.require("electron") as typeof electron;
	} catch {
		return null;
	}
	const shell = electron?.shell ?? electron?.remote?.shell;
	if (typeof shell?.showItemInFolder !== "function") return null;
	return { showItemInFolder: (fullPath) => shell.showItemInFolder?.(fullPath) };
}

function showFileHost(plugin: HandwritingPlugin): ShowFileHost {
	const adapter = plugin.app.vault.adapter as unknown as { getFullPath?: (path: string) => string };
	const show = (text: string): void => {
		new Notice(text);
	};
	const copy = (text: string): Promise<void> => navigator.clipboard.writeText(text);
	return {
		isDesktopApp: Platform.isDesktopApp && desktopShell() !== null,
		isMacOS: Platform.isMacOS,
		getFullPath: (path) => (typeof adapter.getFullPath === "function" ? adapter.getFullPath(path) : path),
		reveal: (fullPath) => {
			desktopShell()?.showItemInFolder(fullPath);
		},
		show,
		copy,
	};
}

/** Runs the find through a list, stat and read adapter and opens the list; before the census it says so. */
export async function openFindInk(plugin: HandwritingPlugin): Promise<void> {
	const lookups = findInkLookups(plugin);
	const vault = plugin.app.vault.adapter;
	const adapter: FindInkAdapter = Object.freeze({
		exists: (path: string) => vault.exists(path),
		list: (path: string) => vault.list(path),
		stat: async (path: string) => {
			const s = await vault.stat(path);
			return s ? { mtime: s.mtime, size: s.size } : null;
		},
		read: (path: string) => vault.read(path),
	});
	const result = await findInkOffPage(adapter, plugin.store.inkFolders(), lookups);
	if (!result.ready) {
		new Notice(FIND_INK_RULE_WORDS.loading);
		return;
	}
	const replace = (row: FoundRow): Promise<boolean> => replaceFromList(plugin, findInkLookups(plugin), row);
	// New note shows its line, a refusal's or the note-not-opened one; true when a note was made.
	const recover = async (row: FoundRow): Promise<boolean> => {
		const result = await recoverRow(row, recoverHostFor(plugin, replaceHostFor(plugin, findInkLookups(plugin))));
		const line = result.recovered ? result.line : result.reason;
		if (line !== null) new Notice(line);
		return result.recovered;
	};
	// What the list reads once as it opens, never writes: has-ink by Restore's own rule, and New note's next free name.
	const replaceHost = replaceHostFor(plugin, lookups);
	const recoverHost = recoverHostFor(plugin, replaceHost);
	const sources: LookSources = {
		lookups,
		holdsInk: (id) => holdsAnything(replaceHost, id),
		newNoteName: (row) => newNoteName(row, recoverHost),
	};
	const looks = new Map<FoundRow, RowLook>();
	for (const row of result.rows) looks.set(row, await lookRow(row, sources));
	new FindInkModal(plugin.app, result, showFileHost(plugin), async (path) => (await vault.stat(path)) !== null, replace, recover, looks).open();
}

/** His line under the title and the line above the rows, then the rows under their days: name and time, line, Restore and New note, and Show file. */
export class FindInkModal extends Modal {
	private running = false;

	constructor(
		app: App,
		private readonly result: FindInkResult,
		private readonly host: ShowFileHost,
		private readonly stillThere: (path: string) => Promise<boolean>,
		private readonly replace?: (row: FoundRow) => Promise<boolean>,
		private readonly recover?: (row: FoundRow) => Promise<boolean>,
		private readonly looks?: ReadonlyMap<FoundRow, RowLook>
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle(FIND_INK_WORDS.title);
		if (this.result.rows.length > 0) contentEl.createEl("p", { text: FIND_INK_WORDS.tagline, cls: "handwriting-recover-ink-tagline" });
		const notice = listNotice(this.result);
		if (notice !== null) contentEl.createEl("p", { text: notice, cls: "handwriting-recover-ink-notice" });
		for (const group of dayGroups(this.result.rows)) {
			const day = contentEl.createDiv({ cls: "handwriting-recover-ink-day", text: group.day });
			if (group.date !== null) day.createSpan({ cls: "handwriting-recover-ink-date", text: group.date });
			for (const row of group.rows) this.drawRow(row);
		}
	}

	private drawRow(row: FoundRow): void {
		const box = this.contentEl.createDiv({ cls: "handwriting-recover-ink-row" });
		const top = box.createDiv({ cls: "handwriting-recover-ink-top" });
		top.createDiv({ cls: "handwriting-recover-ink-name", text: rowName(row) });
		if (showsTime(row)) top.createDiv({ cls: "handwriting-recover-ink-time", text: timeOf(row.date) });
		const line = rowLine(row);
		if (line !== "") box.createEl("p", { cls: "handwriting-recover-ink-line", text: line });
		const replace = this.replace;
		if (row.canPutBack && replace) {
			const look = this.looks?.get(row) ?? plainLook(row);
			if (look.hasInk !== null) box.createEl("p", { cls: "handwriting-recover-ink-stop", text: hasInkLine(look.hasInk) });
			const recover = this.recover && canRecover(row) ? this.recover : null;
			if (look.hasInk === null || recover !== null) {
				const acts = box.createDiv({ cls: "handwriting-recover-ink-acts" });
				if (look.hasInk === null) {
					acts.createEl("button", { text: FIND_INK_WORDS.restore, cls: "mod-cta" }).addEventListener("click", () => {
						this.runOne(() => replace(row), "replace orphaned ink");
					});
					acts.createSpan({ cls: "handwriting-recover-ink-does", text: restoreDoes(row, look) ?? "" });
				}
				if (recover !== null) {
					acts.createEl("button", { text: RECOVER_WORDS.newNote }).addEventListener("click", () => {
						this.runOne(() => recover(row), "recover orphaned ink");
					});
					acts.createSpan({ cls: "handwriting-recover-ink-does", text: newNoteDoes(look) });
				}
			}
		}
		const foot = box.createDiv({ cls: "handwriting-recover-ink-foot" });
		foot.createEl("button", { text: showFileLabel(this.host), cls: "handwriting-recover-ink-show" }).addEventListener("click", () => {
			runDetached(this.show(row), "show an orphaned ink file");
		});
	}

	/** One Restore or New note at a time: a press while one runs does nothing; the list closes when it made or restored. */
	private runOne(work: () => Promise<boolean>, label: string): void {
		if (this.running) return;
		this.running = true;
		runDetached(
			(async () => {
				try {
					if (await work()) this.close();
				} finally {
					this.running = false;
				}
			})(),
			label
		);
	}

	private async show(row: FoundRow): Promise<void> {
		if (!(await this.stillThere(row.path))) {
			new Notice(FIND_INK_WORDS.changed);
			return;
		}
		await showFile(row, this.host);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
