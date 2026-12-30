import { carryImageFiles } from "../images/NoteImageFiles";
import type { TFile } from "obsidian";
import { drawnBox } from "../ink/StrokeOutline";
import { inlineInk } from "../inline/InkOverlay";
import type { HandwritingPlugin } from "../main";
import { newPageId, parsePage, serializePage, type PageData } from "../model/PageData";
import { forkHostFor, type ForkHostSources } from "../persistence/ForkResolution";
import { blockNewNoteRow, FIND_INK_RULE_WORDS, FIND_INK_WORDS, inkReadStamp, rowReason, type FindInkLookups, type FoundRow } from "./FindInk";
import { isBlockPageId } from "../blocks/BlockIdentity";
import { BLOCK_PLACED_KEY } from "../blocks/BlockPlaceSave";
import { SLIDES_SIDECAR_SUFFIX, slidesSidecarId } from "../slides/SlidesSections";
import { deckForKeptSlides, type KeptDeck, type SlideNote } from "./KeptSlides";
import { withoutPairFields } from "./ReplaceInk";
import { tl } from "../i18n/tl";

export interface RecoverHost extends ForkHostSources {
	checkNoteRestore?(pageId: string, toFile?: boolean, fresh?: TFile): void;
	restoreOpen?(pageId: string, data: PageData, askBeforeHandOver?: () => void, handOverPdf?: (transfer: () => boolean) => Promise<boolean>, fresh?: TFile): Promise<boolean>;
	store: ForkHostSources["store"] & {
		resolvePath(pageId: string): Promise<string>;
		load(pageId: string, options: { restore?: boolean }): Promise<unknown>;
	};
	lookups: FindInkLookups;
	newNoteFolder(oldNotePath: string | null): string;
	noteOpen(pageId: string): boolean;
	pages: import("../persistence/PageStore").PageStore;
	current(path: string, file: TFile): boolean;
	createNote(path: string): Promise<TFile>;
	claimId(path: string, proposedId: string, file: TFile): Promise<{ pageId: string; futureVersion?: number; written?: boolean; content?: string }>;
	newPageId(): string;
	idReads(path: string, pageId: string, boundMs: number): Promise<boolean>;
	openNote(path: string, file: TFile): Promise<void>;
	slides?: {
		notes(ruled: boolean): Iterable<SlideNote>;
		write(path: string, file: TFile, was: string, text: string): Promise<void>;
	};
}

export type RecoverResult = { recovered: true; path: string; pageId: string; line: string | null } | { recovered: false; reason: string };

export const RECOVER_WORDS = Object.freeze({
	newNote: tl("New note"),
	ending: ".recover",
	untitled: tl("Untitled"),
	notOpened: tl("Your ink is in a new note, {name}.", { name: "{name}" }),
	notFinished: tl("New note did not finish. Close and re-open the list to try again."),
});

export function notOpenedLine(name: string): string {
	return RECOVER_WORDS.notOpened.replace("{name}", () => name);
}

const ID_READ_BOUND_MS = 5000;

export function canRecover(row: FoundRow): boolean {
	return (row.canPutBack || blockNewNoteRow(row)) && !row.pdf && !(row.presentation && row.notes.length > 0) && row.boardPaths === undefined;
}

function blockAsNotePage(page: PageData): PageData | null {
	if (page.surface !== "block") return null;
	const unknownTop = Object.create(null) as Record<string, unknown>;
	for (const [key, value] of Object.entries(page.unknownTop)) if (key !== BLOCK_PLACED_KEY) unknownTop[key] = value;
	const { blockBox: _box, ...rest } = page;
	return { ...rest, strokes: strokesAtTextEdge(page), surface: "inline", unknownTop };
}

const PLACE_STEPS = 100;

function strokesAtTextEdge(page: PageData): PageData["strokes"] {
	if (page.textBoxes.length > 0 || page.images.length > 0 || (page.attachments?.length ?? 0) > 0) return page.strokes;
	let left = Infinity;
	for (const s of page.strokes) if (s.points.length > 0) left = Math.min(left, drawnBox(s).x);
	const by = Math.floor(left * PLACE_STEPS);
	if (!Number.isFinite(by) || by === 0) return page.strokes;
	return page.strokes.map((s) => ({
		...s,
		points: s.points.map((p) => ({ ...p, x: (Math.round(p.x * PLACE_STEPS) - by) / PLACE_STEPS })),
		bbox: { ...s.bbox, x: s.bbox.x - by / PLACE_STEPS },
	}));
}

const notRecovered = (reason: string): RecoverResult => ({ recovered: false, reason });

export async function recoverRow(row: FoundRow, host: RecoverHost): Promise<RecoverResult> {
	const look = host.lookups;
	if (!look.censusReady) return notRecovered(FIND_INK_RULE_WORDS.loading);
	if (!canRecover(row) || row.pageId === null || row.readStamp === null) return notRecovered(rowReason(row) ?? FIND_INK_RULE_WORDS.unreadable);
	const held = look.pending?.(row.pageId) ?? null;
	if (held === "wait" || (row.kind === "live" && held !== null)) return notRecovered(FIND_INK_RULE_WORDS.moving);
	let text: string;
	try {
		text = await host.adapter.read(row.path);
	} catch {
		return notRecovered(FIND_INK_WORDS.changed);
	}
	if ((await inkReadStamp(text)) !== row.readStamp) return notRecovered(FIND_INK_WORDS.changed);
	const read = pageFrom(text, row.pageId);
	const own = read !== null && isBlockPageId(row.pageId) ? blockAsNotePage(read) : read;
	if (own === null) return notRecovered(FIND_INK_RULE_WORDS.unreadable);
	let deck: KeptDeck | null = null;
	if (row.presentation) {
		if (!host.slides) return notRecovered(RECOVER_WORDS.notFinished);
		try {
			deck = await deckForKeptSlides(own, host.slides.notes((own.slides?.length ?? 0) > 1));
		} catch {
			return notRecovered(RECOVER_WORDS.notFinished);
		}
	}
	const page = deck?.page ?? own;
	const oldNote = row.notes.length === 1 ? (row.notes[0] ?? null) : (deck?.from ?? null);
	const name = `${oldNote !== null ? shortName(oldNote) : `${RECOVER_WORDS.untitled} ${dayName(row.date)}`}${RECOVER_WORDS.ending}`;
	let path: string;
	let pageId: string;
	let file: TFile;
	let content: string;
	try {
		path = await freePath(host, host.newNoteFolder(oldNote), name);
		pageId = host.newPageId();
		const inkId = deck === null ? pageId : slidesSidecarId(pageId);
		const { pages } = host;
		const scheduled = pages.scheduled.get(inkId) ?? 0;
		const folder = pages.folder;
		const paths = pages.inkFolders().flatMap(dir => [...new Set([pageId, inkId])].flatMap(id => {
			const live = pages.pathIn(dir, id);
			return [live, pages.carrierFor(live), ...pages.scratchCandidates(id, live)];
		}));
		const disk = () => Promise.all(paths.map(p => host.adapter.stat(p)));
		let record = inlineInk.byPath.get(path);
		let history = record?.historyIdentity;

		const empty = (evidence: unknown[], open?: boolean): boolean => {
			if (evidence.some(value => value !== null) || scheduled !== 0 || (pages.scheduled.get(inkId) ?? 0) !== scheduled ||
				pages.folder !== folder || pages.migrating || pages.hasQueuedWrite(inkId) || pages.latestUnlanded(inkId) !== null ||
				pages.readSaveRecord(inkId) !== null || pages.inFlight.has(inkId) || pages.carriedInFlight.has(inkId) || pages.savesInFlight.has(inkId) ||
				pages.tails.has(inkId) || pages.failures.has(inkId) || pages.pendingConflict.has(inkId) || pages.twoFolderForks.has(inkId) ||
				pages.moving.has(inkId) || pages.movedIds.has(inkId) || pages.liveMoveRetries.has(inkId) || pages.removals.has(inkId) ||
				pages.knownHash.has(inkId) || pages.knownMtime.has(inkId) || pages.unreadable.has(inkId) ||
				pages.removedWithQueued.has(inkId) || pages.carriersWritten.has(inkId) ||
				pages.preservedAdoptions.has(inkId) || pages.displacedProvisional.has(inkId)) return false;
			const pane = inlineInk.byPath.get(path);
			if (open !== undefined && open !== !!pane) return false;
			for (const [other, entry] of inlineInk.byPath) if (other !== path && entry.pageId === pageId) return false;
			if (!pane) return !record && !host.noteOpen(pageId);
			if (!record) {
				record = pane;
				history = pane.historyIdentity;
			}
			return pane === record && pane.historyIdentity === history && pane.pageId === pageId &&
				pane.load === "yes" && pane.loadInFlight === null && !pane.reloading && !pane.legacyLocked && !pane.damagedLocked &&
				!pane.futureLocked && !pane.duplicateLocked && !pane.claimInFlight && !pane.claimRefused && !pane.claimFollowUpArmed &&
				!pane.lastAdoptFound && pane.basePage === null && pane.mutationGeneration === 0 && !pane.localStrokeIds.size &&
				!pane.strokes.length && !inlineInk.images(path).length && !pane.attachments?.length && !pane.choices &&
				inlineInk.noteRestoreBlock(pageId, [], true) === "writable";
		};
		const requireEmpty = (evidence: unknown[], open?: boolean): void => {
			if (!empty(evidence, open)) throw new Error("destination-occupied");
		};

		if (host.store.scheduled !== pages.scheduled || !host.store.fileMark || host.asksAfterCopyItself) return notRecovered(RECOVER_WORDS.notFinished);
		requireEmpty(await disk(), false);
		host.checkNoteRestore?.(pageId, true);
		file = await host.createNote(path);
		if (!host.current(path, file)) return notRecovered(RECOVER_WORDS.notFinished);
		const claimed = await host.claimId(path, pageId, file);
		if (claimed.futureVersion !== undefined || claimed.pageId !== pageId || claimed.written !== true || typeof claimed.content !== "string" ||
			claimed.content !== "---\nhandwriting-page-id: " + pageId + "\n---\n") return notRecovered(RECOVER_WORDS.notFinished);
		content = claimed.content;
		const check = (open?: boolean, evidence: unknown[] = []): void => {
			if (!host.current(path, file)) throw new Error("file-changed");
			host.checkNoteRestore?.(pageId, false, file);
			requireEmpty(evidence, open);
		};
		const verify = async (prior: unknown): Promise<void> => {
			const [sidecars, markdown] = await Promise.all([disk(), host.adapter.read(path)]);
			if (markdown !== content) throw new Error("claim-changed");
			check(undefined, [prior, ...sidecars]);
		};
		check();
		await verify(null);
		if (deck !== null) {
			const text = content + deck.body;
			await host.slides?.write(path, file, content, text);
			content = text;
			await verify(null);
		}
		if (page.images.length) {
			const destination = await host.store.resolvePath(inkId);
			check();
			await carryImageFiles(host.adapter, row.path, destination, page, inkId);
			await verify(null);
		}
		if (!(await writeInk(host, inkId, page, file, check, verify))) return notRecovered(RECOVER_WORDS.notFinished);
	} catch {
		return notRecovered(RECOVER_WORDS.notFinished);
	}
	try {
		if (host.current(path, file) && await host.idReads(path, pageId, ID_READ_BOUND_MS) &&
			await host.adapter.read(path) === content && host.current(path, file)) {
			await host.openNote(path, file);
			return { recovered: true, path, pageId, line: null };
		}
	} catch {
		/* empty */
	}
	return { recovered: true, path, pageId, line: notOpenedLine(shortName(path)) };
}

function shortName(path: string): string {
	const base = path.slice(path.lastIndexOf("/") + 1);
	const dot = base.lastIndexOf(".");
	return dot > 0 ? base.slice(0, dot) : base;
}

function dayName(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export async function newNoteName(row: FoundRow, host: Pick<RecoverHost, "adapter" | "newNoteFolder">): Promise<string | null> {
	const oldNote = row.notes.length === 1 ? (row.notes[0] ?? null) : null;
	if (oldNote === null) return null;
	return shortName(await freePath(host, host.newNoteFolder(oldNote), `${shortName(oldNote)}${RECOVER_WORDS.ending}`));
}

async function freePath(host: Pick<RecoverHost, "adapter">, folder: string, name: string): Promise<string> {
	const dir = folder === "" || folder === "/" ? "" : `${folder.replace(/\/+$/, "")}/`;
	for (let n = 1; n < 1000; n++) {
		const path = `${dir}${n === 1 ? name : `${name}-${n}`}.md`;
		if ((await host.adapter.stat(path)) === null) return path;
	}
	throw new Error("no free name for the new note");
}

async function writeInk(
	host: RecoverHost, pageId: string, page: PageData, file: TFile,
	check: (open?: boolean) => void, verify: (prior: unknown) => Promise<void>,
): Promise<boolean> {
	const { store } = host;
	const fork = forkHostFor({
		...host,
		store: {
			scheduled: store.scheduled,
			fileMark: id => store.fileMark!(id),
			resolvePath: id => store.resolvePath(id),
			preserve: async (id, tag) => {
				check();
				const kept = await store.preserve(id, tag);
				await verify(kept);
				return kept;
			},
			saveNow: (id, data) => {
				check(id.endsWith(SLIDES_SIDECAR_SUFFIX) ? undefined : false);
				return store.saveNow(id, data);
			},
		},
		checkNoteRestore: (id, toFile) => {
			if (host.noteOpen(id)) host.checkNoteRestore?.(id, toFile, file);
			check();
		},
		restoreOpen: async (id, data, ask) => {
			await verify(null);
			if (!host.noteOpen(id)) return false;
			check(true);
			const restored = await host.restoreOpen?.(id, data, () => {
				ask?.();
				check(true);
			}, undefined, file);
			if (!restored) await verify(null);
			return restored ?? false;
		},
	});
	if (fork.restore === undefined) return false;
	check();
	await verify(await store.load(pageId, { restore: false }));
	const data: PageData = { ...page, pageId };
	await fork.restore(pageId, data);
	return landed(host, pageId, data);
}

function pageFrom(text: string, id: string): PageData | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
	} catch {
		return null;
	}
	if (raw && typeof raw === "object" && "flushBase" in raw) raw = (raw as { page?: unknown }).page;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const parsed = parsePage(JSON.stringify(raw), id);
	return parsed.recovered || parsed.damaged || parsed.futureVersion !== undefined ? null : withoutPairFields(parsed.data);
}

async function landed(host: RecoverHost, id: string, page: PageData): Promise<boolean> {
	let text: string;
	try {
		text = await host.adapter.read(await host.store.resolvePath(id));
	} catch {
		return false;
	}
	const parsed = parsePage(text, id);
	if (parsed.damaged) return false;
	const onDisk = parsePage(serializePage(parsed.data), id).data;
	const wanted = parsePage(serializePage(page), id).data;
	const same = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i]));
	return (
		same(onDisk.strokes, wanted.strokes) &&
		same(onDisk.textBoxes, wanted.textBoxes) &&
		same(onDisk.images, wanted.images) &&
		same(onDisk.attachments ?? [], wanted.attachments ?? []) &&
		same(onDisk.slides ?? [], wanted.slides ?? [])
	);
}

function idReadsIn(plugin: HandwritingPlugin, path: string, pageId: string, boundMs: number): Promise<boolean> {
	if (plugin.notePageId(path) === pageId) return Promise.resolve(true);
	const cache = plugin.app.metadataCache;
	return new Promise<boolean>((done) => {
		let finished = false;
		const end = (read: boolean): void => {
			if (finished) return;
			finished = true;
			cache.offref(ref);
			window.clearTimeout(timer);
			done(read);
		};
		const ref = cache.on("changed", (file: TFile) => {
			if (file.path === path && plugin.notePageId(path) === pageId) end(true);
		});
		const timer = window.setTimeout(() => end(plugin.notePageId(path) === pageId), boundMs);
	});
}

function* slideNotes(plugin: HandwritingPlugin, ruled: boolean): Generator<SlideNote> {
	const { app } = plugin;
	const files = app.vault.getMarkdownFiles();
	const note = (file: TFile): SlideNote => ({ path: file.path, read: () => app.vault.cachedRead(file) });
	for (const file of files) if (plugin.recentPageIdFor(file) !== undefined) yield note(file);
	for (const file of files) {
		if (plugin.recentPageIdFor(file) !== undefined) continue;
		const sections = ruled ? app.metadataCache.getFileCache(file)?.sections : undefined;
		if (sections === undefined || sections.some((section) => section.type === "thematicBreak")) yield note(file);
	}
}

export function recoverHostFor(plugin: HandwritingPlugin, sources: ForkHostSources & Pick<RecoverHost, "store" | "lookups">): RecoverHost {
	const app = plugin.app;
	const current = (path: string, file: TFile) => file.path === path && app.vault.getFileByPath(path) === file;
	return {
		...sources,
		pages: plugin.store,
		current,
		noteOpen: (id) => {
			for (const rec of inlineInk.byPath.values()) if (rec.pageId === id) return true;
			return false;
		},
		newNoteFolder: (oldNotePath) => app.fileManager.getNewFileParent(oldNotePath ?? app.workspace.getActiveFile()?.path ?? "").path,
		createNote: path => app.vault.create(path, ""),
		claimId: (path, proposedId, file) => plugin.claimNotePageId(path, proposedId, {
			file, markdown: "", current: () => current(path, file),
		}),
		newPageId: () => newPageId(),
		idReads: (path, pageId, boundMs) => idReadsIn(plugin, path, pageId, boundMs),
		openNote: async (path, file) => {
			const leaf = app.workspace.getLeaf("tab");
			if (!current(path, file)) throw new Error("file-changed");
			await leaf.openFile(file);
		},
		slides: {
			notes: (ruled) => slideNotes(plugin, ruled),
			write: async (path, file, was, text) => {
				await app.vault.process(file, (data) => {
					if (!current(path, file) || data !== was) throw new Error("file-changed");
					return text;
				});
			},
		},
	};
}
