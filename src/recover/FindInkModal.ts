import { App, Modal, Notice, Platform } from "obsidian";
import { BLOCK_ID_SUFFIX, noteIdOfBlock } from "../blocks/BlockIdentity";
import { isOwnBlockPath, type BlockKeepHost } from "../blocks/BlockKeep";
import { blockKeepHost } from "../blocks/BlockKeepWiring";
import { isDraftBlock } from "../blocks/BlockMake";
import { isPlacedPage } from "../blocks/BlockPlaceSave";
import { blockFrame } from "../blocks/BlockSvgWriter";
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
	newNoteDoesParts,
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
		if (plugin.pdfStore?.claimWaiting?.(pageId) === true) return "wait";
		if (plugin.pdfLeaving?.(pageId) === true || plugin.pdfLeftForTrash?.(pageId) === true || owed.has(pageId)) return "wait";
		if (plugin.pdfCarryOwed?.has(pageId) === true || plugin.pdfOpeningCarry?.has(pageId) === true) return "wait";
		return null;
	};
}

export function findInkLookups(plugin: HandwritingPlugin): FindInkLookups {
	const censusReady = plugin.pageIdWatchReady;
	const byId = new Map<string, Set<string>>();
	if (censusReady) {
		for (const file of plugin.app.vault.getMarkdownFiles()) {
			const id = plugin.recentPageIdFor(file);
			if (id !== undefined) byId.set(id, (byId.get(id) ?? new Set<string>()).add(file.path));
		}
	}
	const notesFor = (pageId: string): string[] => {
		const notes = new Set(byId.get(pageId));
		const owner = plugin.pageIds.owner(pageId);
		if (owner !== undefined) notes.add(owner);
		return [...notes];
	};
	const boardAt = (inkId: string): string | null => {
		const owners = plugin.settings.boardOwners;
		const path = Object.prototype.hasOwnProperty.call(owners, inkId) ? owners[inkId] : undefined;
		return path !== undefined && plugin.app.vault.getAbstractFileByPath(path) !== null ? path : null;
	};
	const boardUnclaimed = (inkId: string): boolean =>
		!Object.prototype.hasOwnProperty.call(plugin.settings.boardOwners, inkId) && plugin.settings.boardReleased[inkId] !== true;
	return {
		censusReady,
		notesFor,
		pdfHeadAt: async (path) => {
			const file = plugin.app.vault.getFileByPath(path);
			if (!file || file.extension.toLowerCase() !== "pdf") return null;
			return readPdfHead(plugin.pdfHeadSource(file));
		},
		pending: pendingFor(plugin),
		pdfWaiting: (path) => plugin.pdfStore.waitingDeletions().has(path),
		shownPath: (pageId) => plugin.store.resolvePath(pageId),
		boardClaimed: (inkId) => boardAt(inkId) !== null,
		boardAt,
		boardUnclaimed,
		blockEmbedded: blockEmbeddedIn(plugin, notesFor),
		blockDrawn: (pageId, page) =>
			isPlacedPage(page) && blockFrame(page) !== null && !isDraftBlock(pageId) &&
			notesFor(noteIdOfBlock(pageId) ?? "").some((note) => plugin.blockPictures?.heldBy(pageId, note) === true && plugin.blockPlaced?.shows(note, pageId) !== false),
	};
}

function blockEmbeddedIn(plugin: HandwritingPlugin, notesFor: (pageId: string) => string[]): (pageId: string) => Promise<boolean> {
	let read: { host: BlockKeepHost; paths: string[]; unread: boolean } | null = null;
	let marks: Promise<Set<string> | null> | null = null, looked: Promise<void> | undefined;
	return async (pageId) => {
		const noteId = noteIdOfBlock(pageId);
		const n = Number(pageId.slice(pageId.lastIndexOf(BLOCK_ID_SUFFIX) + BLOCK_ID_SUFFIX.length));
		if (noteId === null || !Number.isInteger(n)) return true;
		await (looked ??= plugin.blockPlaced?.listAgain?.().catch(() => undefined));
		if (read === null) {
			const { vault, metadataCache } = plugin.app;
			const host = blockKeepHost(plugin);
			const paths = new Set<string>();
			host.embedsElsewhere((path) => {
				paths.add(path);
				return false;
			}, "");
			read = { host, paths: [...paths], unread: vault.getMarkdownFiles().some((file) => metadataCache.getFileCache(file) === null) };
		}
		const { host, paths, unread } = read;
		if (unread) return true;
		const notes = notesFor(noteId);
		if (paths.some((path) => notes.some((note) => isOwnBlockPath(path, note, n)))) return true;
		const ids = await (marks ??= marksOf(plugin, host, paths));
		return ids === null || ids.has(pageId);
	};
}

async function marksOf(plugin: HandwritingPlugin, host: BlockKeepHost, paths: readonly string[]): Promise<Set<string> | null> {
	const ids = new Set<string>();
	for (const path of paths) {
		if (plugin.app.vault.getFileByPath(path) === null) continue;
		try {
			const mark = await host.markAt(path);
			if (mark !== null) ids.add(mark.pageId);
		} catch {
			return null;
		}
	}
	return ids;
}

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
	const recover = async (row: FoundRow): Promise<boolean> => {
		const result = await recoverRow(row, recoverHostFor(plugin, replaceHostFor(plugin, findInkLookups(plugin))));
		const line = result.recovered ? result.line : result.reason;
		if (line !== null) new Notice(line);
		return result.recovered;
	};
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
		const replace = row.canPutBack ? this.replace : undefined;
		if (replace || (!row.canPutBack && this.recover && canRecover(row))) {
			const look = this.looks?.get(row) ?? plainLook(row);
			const restores = replace !== undefined && look.hasInk === null;
			if (replace && look.hasInk !== null) box.createEl("p", { cls: "handwriting-recover-ink-stop", text: hasInkLine(look.hasInk) });
			const recover = this.recover && canRecover(row) ? this.recover : null;
			if (restores || recover !== null) {
				const acts = box.createDiv({ cls: "handwriting-recover-ink-acts" });
				if (replace && restores) {
					acts.createEl("button", { text: FIND_INK_WORDS.restore, cls: "mod-cta" }).addEventListener("click", () => {
						this.runOne(() => replace(row), "replace orphaned ink");
					});
					acts.createSpan({ cls: "handwriting-recover-ink-does", text: restoreDoes(row, look) ?? "" });
				}
				if (recover !== null) {
					acts.createEl("button", { text: RECOVER_WORDS.newNote }).addEventListener("click", () => {
						this.runOne(() => recover(row), "recover orphaned ink");
					});
					const { before, name, after } = newNoteDoesParts(look);
					const does = acts.createSpan({ cls: "handwriting-recover-ink-does", text: before });
					if (name !== null) does.createEl("strong", { text: name });
					if (after !== "") does.createSpan({ text: after });
				}
			}
		}
		const foot = box.createDiv({ cls: "handwriting-recover-ink-foot" });
		foot.createEl("button", { text: showFileLabel(this.host), cls: "handwriting-recover-ink-show" }).addEventListener("click", () => {
			runDetached(this.show(row), "show an orphaned ink file");
		});
	}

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
