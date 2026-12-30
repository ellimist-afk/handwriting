import type { MarkdownView, TFile } from "obsidian";
import { reassignMarkdown } from "../inline/InlineClaim";
import { inlineInk } from "../inline/InkOverlayRegistry";
import type { HandwritingPlugin } from "../main";
import { parseMarkdownPage } from "../model/MarkdownPage";
import type { PageData } from "../model/PageData";
import type { PageStore } from "../persistence/PageStore";
import { slidesSidecarId } from "../slides/SlidesInkSurface";
import { runDetached } from "../util/Detached";
import { placesInEditor } from "./BlockEmbedExtension";
import { noteIdOfBlock } from "./BlockIdentity";
import { BLOCK_PLACES_KEY, isPlacedPage, placesForCopy, placesMoved, rawBlockPlaces, readBlockPlaces, type RawBlockPlaces } from "./BlockPlaceSave";

export interface CopiedBlocks {
	noteId: string;
	pages: string[];
	slides: boolean;
	list: (now?: string | null, held?: RawBlockPlaces) => unknown[];
}

interface CopyAsk {
	id: string;
	owner: TFile | null;
	newId: string;
	file: TFile;
	work: ReturnType<typeof copyWork>;
}

const works = new WeakMap<TFile, ReturnType<typeof copyWork>>();

const COPIES_MS = 1200;
const closing = new WeakMap<HandwritingPlugin, number>();
const STAYED_OPEN_MS = 10_000;
function waitsTill(plugin: HandwritingPlugin): number | undefined {
	const until = closing.get(plugin);
	return until !== undefined && Date.now() < until + STAYED_OPEN_MS ? until : undefined;
}

export async function endCopying(plugin: HandwritingPlugin): Promise<void> {
	const until = waitsTill(plugin) ?? Date.now() + COPIES_MS;
	closing.set(plugin, until);
	const running = (): ReturnType<typeof copyWork>[] => [...(plugin.resolvingDuplicates ?? [])].flatMap((file) => works.get(file) ?? []);
	while (running().some((work) => work.some()) && Date.now() < until) await new Promise((go) => window.setTimeout(go, 10));
	for (const work of running()) work.end();
}

export const listsBlocks = (id: string, ...paths: string[]): boolean =>
	paths.some((path) => [...readBlockPlaces(inlineInk.blockPlaces(path) ?? []).known].some((block) => noteIdOfBlock(block) === id));

export function copyWork(plugin: HandwritingPlugin, file: TFile, id: string, ownerPath: string, lock: () => void) {
	let blocks: boolean | undefined, ended = false, copied = false;
	const work = {
		over: (): boolean => (ended ||= Date.now() >= (waitsTill(plugin) ?? Infinity)),
		some: (): boolean => blocks ?? listsBlocks(id, ownerPath, file.path),
		has: (some: boolean): void => {
			blocks = some;
			if (some && work.over()) lock();
		},
		end: (): void => {
			ended = true;
			if (!copied && work.some()) lock();
		},
		run: async <T>(copying: Promise<T>): Promise<T> => {
			try {
				const cloned = await copying;
				if (!blocks || !work.over()) return cloned;
			} catch (err) {
				work.end();
				throw err;
			} finally {
				copied = true;
				blocks ??= false;
			}
			throw new Error("the copy of a note was ended");
		},
	};
	works.set(file, work);
	return work;
}

export function copyNoteBlocks(plugin: HandwritingPlugin, page: PageData, { id, newId, owner, file, work }: CopyAsk, copied: (blocks: CopiedBlocks) => void): PageData | Promise<PageData> {
	const saved = rawBlockPlaces(plugin.store.latestUnlanded(id) ?? page);
	const own = new Set([...readBlockPlaces(saved).known, ...((owner && plugin.blockPlaced?.lost?.(owner.path)) ?? [])].filter((block) => noteIdOfBlock(block) === id));
	work.has(own.size > 0);
	if (own.size === 0) return page;
	const shown = owner && editorText(plugin, owner);
	const raw = (owner && shown !== null && placesMoved(saved, placesInEditor(owner.path))) || saved;
	return (async () => {
		const [source, text] = await Promise.all([shown ?? (owner && noteText(plugin, owner)), noteText(plugin, file)]);
		const made = await copyPages(plugin.store, work.over, id, newId, own);
		const then = text && reassignMarkdown(text, newId).content;
		const blocks: CopiedBlocks = { noteId: newId, ...made, list: (now, held) => {
			const to = now ?? then, kept = readBlockPlaces(held ?? []).places;
			return placesForCopy(raw, id, newId, held ?? [], ({ pageId, from }) =>
				(source && to ? lineInCopy(from, source, to) : null) ?? kept.find((p) => p.pageId === pageId || p.pageId === newId + pageId.slice(id.length))?.from ?? from);
		} };
		copied(blocks);
		for (const block of made.pages) runDetached(plugin.blockPictures?.savedFromStore(block) ?? Promise.resolve(), "keep a copied handwriting block's picture as owed");
		return raw.length === 0 ? page : { ...page, unknownTop: { ...page.unknownTop, [BLOCK_PLACES_KEY]: blocks.list() } };
	})();
}

async function copyPages(store: PageStore, over: () => boolean, id: string, newId: string, own: ReadonlySet<string>): Promise<{ pages: string[]; slides: boolean }> {
	const deck = slidesSidecarId(id);
	const cut = new Set<string>(), there = over() ? [] : await store.listIds(id, cut, true);
	const all = [...new Set([...own, ...there.filter((block) => noteIdOfBlock(block) === id), deck])];
	const copies: { from: string; write: (yes: boolean) => Promise<string> }[] = [], cloned: string[] = [];
	try {
		for (const from of all) {
			if (from !== deck && store.hasQueuedWrite(from) && !(await store.flushPage(from))) throw new Error(`the save of ${from} has not landed`);
			if (cut.has(from)) await store.load(from, { restore: false });
			if (over()) break;
			let seen = false;
			const end = await new Promise<string>((done, stop) => {
				const clone = store.clone(from, newId + from.slice(id.length), Object.assign((page: PageData) => {
					seen = true;
					if (from !== deck && !own.has(from) && !isPlacedPage(page)) return null;
					done("read");
					return new Promise<PageData | null>((go) => void copies.push({ from, write: (yes) => (go(yes ? page : null), clone) }));
				}, { over }));
				clone.then(done, stop);
			});
			if (end === "exists" || (end === "none" && !seen && there.includes(from)) || (end === "unreadable" && from === deck)) throw new Error(`${from} was not copied: ${end}`);
		}
		for (const { from, write } of copies) if ((await write(true)) === "cloned") cloned.push(from);
	} finally {
		for (const { write } of copies) void write(false);
	}
	return { pages: cloned.filter((from) => from !== deck).map((from) => newId + from.slice(id.length)), slides: cloned.includes(deck) };
}

export function editorText(plugin: HandwritingPlugin, file: TFile): string | null {
	const views = (plugin.app.workspace.getLeavesOfType?.("markdown") ?? []).map((leaf) => leaf.view as MarkdownView);
	return views.find((view) => view.file === file && view.getMode?.() === "source")?.getViewData().replace(/\r\n/g, "\n") ?? null;
}

async function noteText(plugin: HandwritingPlugin, file: TFile): Promise<string | null> {
	return editorText(plugin, file) ?? (await plugin.app.vault.cachedRead(file).then((text) => text.replace(/\r\n/g, "\n"), () => null));
}

export function lineInCopy(from: number, source: string, copy: string): number | null {
	if (source === copy) return from;
	const under = from >= source.length, open = under && !source.endsWith("\n") ? 1 : 0;
	const own = parseMarkdownPage(source).rawBody, its = parseMarkdownPage(copy).rawBody;
	const end = copy.trimEnd(), whole = end.endsWith(`\n${own.trim()}`);
	if (own.trim() !== "" && !whole && `${its}\n`.startsWith(own.endsWith("\n") ? own : `${own}\n`)) {
		return Math.min(copy.length, from + open + copy.length - its.length - (source.length - own.length));
	}
	const last = (text: string): string => text.trimEnd().split("\n").pop()!;
	if (under && last(own) === last(its)) return copy.length;
	const was = (open ? `${source}\n` : source).split("\n"), is = copy.split("\n");
	const line = under ? was.length - 1 : source.slice(0, from).split("\n").length - 1;
	const start = (n: number): number => is.slice(0, n).reduce((at, l) => at + l.length + 1, 0);
	for (const step of [1, -1]) {
		let i = step > 0 ? line : line - 1;
		while (was[i]?.trim() === "") i += step;
		const text = was[i], at = text === undefined ? -1 : is.indexOf(text);
		if (text === undefined || at < 0 || is.lastIndexOf(text) !== at || was.indexOf(text) !== was.lastIndexOf(text)) continue;
		const to = at + line - i;
		if (to >= 0 && is.slice(Math.min(to, at + 1), Math.max(to, at)).every((l) => l.trim() === "")) return Math.min(copy.length, start(to));
	}
	const rest = `\n${was.slice(line).join("\n")}`.trimEnd();
	const next = was.slice(line).find((l) => l.trim() !== "");
	const often = (lines: string[]): number => lines.filter((l) => l === next).length;
	if (rest !== "" && end.endsWith(rest) && (whole || often(was) === often(is))) return end.length - rest.length + 1;
	if (under) return copy.length;
	return was.length === is.length ? start(line) : null;
}

const unseen = new WeakMap<TFile, CopiedBlocks>();

export function showCopiedBlocks(plugin: HandwritingPlugin, file: TFile, blocks: CopiedBlocks): void {
	unseen.set(file, blocks);
	copiedNoteSeen(plugin, file);
}

export function copiedNoteSeen(plugin: HandwritingPlugin, file: TFile): void {
	const blocks = unseen.get(file);
	if (!blocks || plugin.unloaded || plugin.recentPageIdFor(file) !== blocks.noteId) return;
	unseen.delete(file);
	plugin.pageIds.refreshHolders();
	runDetached(showBlocks(plugin, file, blocks), "show a copied note's handwriting blocks");
}

async function showBlocks(plugin: HandwritingPlugin, file: TFile, { noteId, pages, list }: CopiedBlocks): Promise<void> {
	const { store, blockPictures } = plugin;
	if (store.hasQueuedWrite(noteId)) await store.flushPage(noteId).catch(() => false);
	if (editorText(plugin, file) !== null && ![...placesInEditor(file.path).keys()].some((block) => noteIdOfBlock(block) === noteId)) {
		await inlineInk.setBlockPlaces(file.path, (held) => {
			const now = list(editorText(plugin, file), held);
			return JSON.stringify(now) === JSON.stringify(held) ? null : now;
		});
	}
	inlineInk.emitBlockPlaces(file.path);
	for (const block of pages) {
		const picture = store.load(block, { restore: false }).then(() => blockPictures?.savedFromStore(block));
		runDetached(picture, "write a copied handwriting block's picture");
		await picture.catch(() => undefined);
	}
}
