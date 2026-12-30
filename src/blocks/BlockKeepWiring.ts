import type { EditorView } from "@codemirror/view";
import { MarkdownView, TFile } from "obsidian";
import type { HandwritingPlugin } from "../main";
import { readSvgCopyMarker, type SvgCopyMarker } from "../ink/SvgExport";
import { BLOCK_MIN_ROWS, svgEmbedsIn } from "./BlockEmbed";
import { blockMakeHost, editorViewOf } from "./BlockInsert";
import { parsePage } from "../model/PageData";
import { BlockKeeper, copiedPage, linkPathFrom, type BlockKeepHost } from "./BlockKeep";
import { BlockMakeFailed, makeBlock } from "./BlockMake";
import { isPlacedPage, readBlockPlaces } from "./BlockPlaceSave";
import { noteIdOfBlock } from "./BlockIdentity";
import { inlineInk } from "../inline/InkOverlayRegistry";

const CATCH_UP_BOUND_MS = 3000;
const CATCH_UP_POLL_MS = 50;

function linkFile(link: string): string {
	return (link.split("|")[0] ?? "").split("#")[0]!.trim();
}

export function blockKeepHost(plugin: HandwritingPlugin): BlockKeepHost {
	const app = plugin.app;
	const resolveSvg = (link: string, notePath: string): string | null => {
		const dest = app.metadataCache.getFirstLinkpathDest(linkFile(link), notePath);
		return dest && dest.extension === "svg" ? dest.path : null;
	};
	const openNotes = (): { path: string; text: string }[] => {
		const out: { path: string; text: string }[] = [];
		for (const leaf of app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || !view.file) continue;
			const cm = editorViewOf(view);
			if (cm) out.push({ path: view.file.path, text: view.getMode() === "preview" ? view.getViewData() : cm.state.doc.toString() });
		}
		return out;
	};
	const savedLinks = (notePath: string): string[] => {
		const file = app.vault.getFileByPath(notePath);
		const embeds = file ? (app.metadataCache.getFileCache(file)?.embeds ?? []) : [];
		return embeds.map((e) => e.link).filter((l) => linkFile(l).toLowerCase().endsWith(".svg"));
	};
	return {
		noteId: (notePath) => plugin.notePageId(notePath),
		noteFor: (noteId, source) => {
			if (source !== undefined) return plugin.blockPictures?.noteHolding(noteId, source) ?? null;
			const path = plugin.pageIds.owner(noteId);
			return path !== undefined && app.vault.getAbstractFileByPath(path) instanceof TFile ? path : null;
		},
		resolveSvg,
		linkText: (path, notePath) => {
			const file = app.vault.getFileByPath(path);
			return file ? app.metadataCache.fileToLinktext(file, notePath, false) : path;
		},
		markAt: async (path): Promise<SvgCopyMarker | null> => readSvgCopyMarker(await app.vault.adapter.read(path)),
		embedLinksOf: (notePath) => {
			const open = openNotes().find((n) => n.path === notePath);
			return open ? svgEmbedsIn(open.text).map((e) => e.link) : savedLinks(notePath);
		},
		shownElsewhere: (path, except) => {
			const open = openNotes();
			const opened = new Set(open.map((n) => n.path));
			for (const n of open) {
				if (n.path !== except && svgEmbedsIn(n.text).some((e) => resolveSvg(e.link, n.path) === path)) return true;
			}
			for (const [source, dests] of Object.entries(app.metadataCache.resolvedLinks)) {
				if (source === except || opened.has(source) || !dests[path]) continue;
				if (savedLinks(source).some((l) => resolveSvg(l, source) === path)) return true;
			}
			return false;
		},
		embedsElsewhere: (test, except) => {
			const open = openNotes();
			const opened = new Set(open.map((n) => n.path));
			const pathOf = (link: string, source: string): string => resolveSvg(link, source) ?? linkPathFrom(link, source);
			for (const n of open) {
				if (n.path !== except && svgEmbedsIn(n.text).some((e) => test(pathOf(e.link, n.path)))) return true;
			}
			for (const file of app.vault.getMarkdownFiles()) {
				if (file.path === except || opened.has(file.path)) continue;
				if (savedLinks(file.path).some((l) => test(pathOf(l, file.path)))) return true;
			}
			return false;
		},
		loadPage: async (pageId, copyOnly) => {
			if (copyOnly) {
				const store = plugin.store;
				const pending = store.latestUnlanded(pageId);
				if (pending) return pending.surface === "block" ? copiedPage(pending, pageId) : null;
				const mark = store.fileMark(pageId);
				try {
					const file = await store.resolveFor(pageId);
					if (!file.found) return null;
					const bytes = await store.readText(file.path);
					if (plugin.store !== store || store.fileMark(pageId) !== mark ||
						store.hasQueuedWrite(pageId) || store.latestUnlanded(pageId)) return null;
					const read = parsePage(bytes, pageId);
					return !read.damaged && !read.recovered && read.futureVersion === undefined &&
						read.data.pageId === pageId && read.data.surface === "block" ? read.data : null;
				} catch { return null; }
			}
			const r = await plugin.store.load(pageId);
			return r && !r.damaged && !r.transient && r.futureVersion === undefined && r.data.surface === "block" ? r.data : null;
		},
		placed: async (pageId) => {
			const noteId = noteIdOfBlock(pageId);
			const owner = noteId === null ? undefined : plugin.pageIds.owner(noteId);
			if (owner !== undefined && readBlockPlaces(inlineInk.blockPlaces(owner) ?? []).known.has(pageId)) return true;
			const pending = plugin.store.latestUnlanded(pageId);
			if (pending) return isPlacedPage(pending);
			try {
				const file = await plugin.store.resolveFor(pageId);
				return file.found && isPlacedPage(parsePage(await plugin.store.readText(file.path), pageId).data);
			} catch {
				return false;
			}
		},
		removePage: (pageId) => plugin.store.remove(pageId),
		trashSvg: async (path) => {
			const file = app.vault.getFileByPath(path);
			if (file) await app.fileManager.trashFile(file);
		},
		stampOf: (pageId) => plugin.store.knownHash.get(pageId),
		createSvg: async (path, text, pageId, notePath) => {
			if (!path.toLowerCase().endsWith(".svg") || (await app.vault.adapter.exists(path))) return false;
			try {
				if (!plugin.blockPictures?.heldBy(pageId, notePath)) return false;
				await app.vault.create(path, text);
				return true;
			} catch (err) {
				console.error("[handwriting] the handwriting block picture could not be written again", err);
				return false;
			}
		},
		makeBlock: async (notePath, box, editor, claiming, initial) => {
			const pictures = plugin.blockPictures;
			if (pictures === undefined) return Promise.reject(new Error("the block pictures are not ready"));
			const made = blockMakeHost(plugin, editor as EditorView, pictures);
			const claimId: typeof made.claimId = async (path, proposedId) => {
				if (claiming && !claiming(proposedId)) throw new BlockMakeFailed("the embed the copy was for is gone");
				return made.claimId(path, proposedId);
			};
			const result = await makeBlock({ ...made, claimId }, notePath,
				{ width: box.width, rowPx: box.height / BLOCK_MIN_ROWS },
				initial ? id => copiedPage(initial, id) : undefined);
			return { ...result, populated: !!initial };
		},
		savePage: async (pageId, page, notePath) => {
			const pictures = plugin.blockPictures;
			if (!pictures?.heldBy(pageId, notePath)) return null;
			const picture = pictures.outcomeOf(pageId);
			if (!(await pictures.savesFor(notePath).saveNow(pageId, page))) return null;
			const outcome = await picture;
			return outcome.kind === "written" ? outcome.path : null;
		},
		setTimeout: (run, ms) => window.setTimeout(run, ms),
		clearTimeout: (timer) => window.clearTimeout(timer),
		catchUp: async (notePath, noteId) => {
			for (const leaf of app.workspace.getLeavesOfType("markdown")) {
				const view = leaf.view;
				if (view instanceof MarkdownView && view.file?.path === notePath) await view.save();
			}
			for (let waited = 0; plugin.notePageId(notePath) !== noteId && waited < CATCH_UP_BOUND_MS; waited += CATCH_UP_POLL_MS) {
				await new Promise((resolve) => window.setTimeout(resolve, CATCH_UP_POLL_MS));
			}
		},
	};
}

export function blockKeeper(plugin: HandwritingPlugin): BlockKeeper {
	const keeper = new BlockKeeper(blockKeepHost(plugin));
	plugin.register(() => keeper.dispose());
	return keeper;
}
