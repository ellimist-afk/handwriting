import { isolateHistory } from "@codemirror/commands";
import { EditorSelection, type SelectionRange, type Text as CmText } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { MarkdownView, TFile, type App, type Menu } from "obsidian";
import type { HandwritingPlugin } from "../main";
import { newPageId } from "../model/PageData";
import { MD_VERSION, parseMarkdownPage } from "../model/MarkdownPage";
import { textColumn } from "../inline/ContentOrigin";
import { hasEmptyFrontmatterBlock, hasFrontmatterBlock } from "../inline/InlineClaim";
import { letInkStay } from "../inline/InkAboveBlock";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { paperRowPx } from "../inline/PaperPlan";
import { fontZoomFactor } from "../inline/ZoomScale";
import { runDetached } from "../util/Detached";
import { tl } from "../i18n/tl";
import { askBlockInsert } from "./BlockInsertAsk";
import { showNewBlock } from "./BlockInView";
import { placeDraft } from "./BlockEmbedExtension";
import { BlockMakeFailed, BlockPictureFailed, makeDraft, type BlockMakeHost, type BlockSize } from "./BlockMake";
import type { BlockSvgWriter } from "./BlockSvgWriter";
import { blockInsertPoint } from "./BlockPlace";
import { readBlockPlaces } from "./BlockPlaceSave";

declare module "../main" {
	interface HandwritingPlugin {
		blockPictures?: BlockSvgWriter;
	}
}

const ID_SHOWN_BOUND_MS = 3000;
const ID_SHOWN_POLL_MS = 50;

export function editorViewOf(view: MarkdownView): EditorView | null {
	const cm = (view.editor as unknown as { cm?: EditorView } | undefined)?.cm;
	return cm && typeof cm.dispatch === "function" ? cm : null;
}

export function canInsertBlock(view: unknown): view is MarkdownView {
	return view instanceof MarkdownView && view.getMode() === "source" && view.file?.extension === "md" && editorViewOf(view) !== null;
}

export function measureBlockSize(cm: EditorView, fontRefPx: number | null): BlockSize {
	const style = getComputedStyle(cm.contentDOM);
	const pad = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
	const zoom = fontRefPx === null ? 1 : fontZoomFactor(Number.parseFloat(style.fontSize), fontRefPx);
	const text = textColumn(cm.contentDOM)?.width ?? cm.contentDOM.clientWidth - pad;
	return { width: text / zoom, rowPx: paperRowPx(style.lineHeight, cm.defaultLineHeight) / zoom };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

async function namesIn(app: App, folder: string): Promise<string[]> {
	try {
		return (await app.vault.adapter.list(folder)).files.map((f) => f.slice(f.lastIndexOf("/") + 1));
	} catch (err) {
		if (!(await app.vault.adapter.exists(folder))) return [];
		throw err;
	}
}

const isFenceLine = (line: string): boolean => /^---[^\S\n]*$/.test(line);

function editorFrontmatter(doc: CmText): string {
	if (doc.lines < 2 || !isFenceLine(doc.line(1).text.replace(/^\uFEFF/, ""))) return "";
	for (let i = 2; i <= doc.lines; i++) {
		if (isFenceLine(doc.line(i).text)) return doc.sliceString(0, doc.line(i).to);
	}
	return "";
}

export function blockFileNames(plugin: HandwritingPlugin): Pick<BlockMakeHost, "inkFileNames" | "namesBesideNote" | "randomValues"> {
	const app = plugin.app;
	return {
		randomValues: (into) => void crypto.getRandomValues(into),
		inkFileNames: async () => {
			const out: string[] = [];
			for (const folder of plugin.store.searchFolders()) {
				out.push(...(await namesIn(app, folder)), ...(await namesIn(app, plugin.store.trashDirIn(folder))));
			}
			return out;
		},
		namesBesideNote: async (notePath) => {
			const file = app.vault.getFileByPath(notePath);
			return file?.parent ? file.parent.children.map((c) => c.name) : [];
		},
	};
}

export function blockMakeHost(plugin: HandwritingPlugin, cm: EditorView, pictures: BlockSvgWriter): BlockMakeHost {
	return {
		...blockFileNames(plugin),
		readPageId: (notePath) => plugin.notePageId(notePath),
		claimId: async (notePath, proposedId) => {
			const claimed = await plugin.claimNotePageId(notePath, proposedId);
			if (claimed.futureVersion !== undefined) return claimed;
			for (let waited = 0; !editorFrontmatter(cm.state.doc).includes(claimed.pageId); waited += ID_SHOWN_POLL_MS) {
				if (waited >= ID_SHOWN_BOUND_MS) throw new BlockMakeFailed("the note's page id did not show in the editor");
				await sleep(ID_SHOWN_POLL_MS);
			}
			return claimed;
		},
		newPageId: () => newPageId(),
		savePage: (pageId, page, notePath) => pictures.savesFor(notePath).saveNow(pageId, page),
		pictureOutcome: (pageId) => pictures.outcomeOf(pageId),
		noteHolding: (noteId, source) => pictures.noteHolding(noteId, source),
		sleep,
		placedIds: blockPlacedIds,
		placesRead: blockPlacesRead,
		refusal: async (notePath) => {
			if (inlineInk.isDuplicateLocked(notePath)) return "page-id-shared";
			const held = plugin.notePageId(notePath) !== null;
			const file = plugin.app.vault.getFileByPath(notePath);
			if (!file) return held ? null : "note-gone";
			try {
				const text = await plugin.app.vault.cachedRead(file);
				const version = parseMarkdownPage(text).version;
				if (version !== undefined && version > MD_VERSION) return "newer-format";
				if (held) return null;
				if (plugin.app.metadataCache.getFileCache(file)?.frontmatter === undefined && hasFrontmatterBlock(text) && !hasEmptyFrontmatterBlock(text)) {
					return "frontmatter-unreadable";
				}
			} catch {
				return null;
			}
			return null;
		},
		duplicateLocked: (notePath) => inlineInk.isDuplicateLocked(notePath),
	};
}

export function blockPlacedIds(notePath: string): string[] {
	return [...readBlockPlaces(inlineInk.blockPlaces(notePath) ?? []).known];
}

export function blockPlacesRead(notePath: string): Promise<unknown> {
	return inlineInk.ensureLoaded(notePath).catch(() => false);
}

export function selectionOffEmbed(doc: CmText, selection: EditorSelection, from: number, to: number): EditorSelection {
	const on = (r: SelectionRange): boolean => r.from <= to && r.to >= from;
	if (!selection.ranges.some(on)) return selection;
	const line = doc.lineAt(from);
	const off = line.number < doc.lines ? doc.line(line.number + 1).from : line.number > 1 ? doc.line(line.number - 1).to : null;
	if (off === null) return selection;
	return EditorSelection.create(selection.ranges.map((r) => (on(r) ? EditorSelection.cursor(off) : r)), selection.mainIndex);
}

function reason(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export async function insertHandwritingBlock(plugin: HandwritingPlugin, view: MarkdownView): Promise<void> {
	if (!canInsertBlock(view)) return;
	const pictures = plugin.blockPictures;
	const file = view.file;
	const cm = editorViewOf(view);
	if (!(file instanceof TFile) || cm === null || pictures === undefined) return;
	if (!(await askBlockInsert(plugin.app))) return;
	try {
		await inlineInk.ensureLoaded(file.path).catch(() => false);
		const draft = await makeDraft(blockMakeHost(plugin, cm, pictures), () => file.path, measureBlockSize(cm, inlineInk.fontRefPx(file.path)));
		if (view.file !== file || !cm.dom.isConnected) throw new BlockMakeFailed("the note was closed before its block went in");
		const from = blockInsertPoint(cm.state.doc.toString(), cm.state.selection.main.head);
		cm.dispatch({ effects: [...letInkStay(cm, file.path, from), placeDraft.of({ pageId: draft.pageId, from, page: draft.page, draft: true })], annotations: isolateHistory.of("full") });
		showNewBlock(cm, draft.pageId, from);
	} catch (err) {
		if (err instanceof BlockPictureFailed) return;
		console.error(`[handwriting] the handwriting block was not made: ${reason(err)}`);
	}
}

export function registerBlockMenu(plugin: HandwritingPlugin): void {
	plugin.registerEvent(
		plugin.app.workspace.on("editor-menu", (menu: Menu, _editor, info) => {
			if (!canInsertBlock(info)) return;
			menu.addItem((item) =>
				item
					.setTitle(tl("Insert handwriting block"))
					.setIcon("pencil")
					.onClick(() => runDetached(insertHandwritingBlock(plugin, info), "insert a handwriting block"))
			);
		})
	);
}
