import { noteLanguage } from "../../src/blocks/blockEmbedDrawRig.test.util";
import { history } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { editorInfoField, editorLivePreviewField, MarkdownView, TFile } from "obsidian";
import { blockEmbedField, BlockInkWidget, BlockPlaceRunner, type BlockEmbedHost } from "../../src/blocks/BlockEmbedExtension";
import { bindBlockPermission, changeBlockStrokes, setBlockSaves } from "../../src/blocks/BlockInkSession";
import { insertHandwritingBlock } from "../../src/blocks/BlockInsert";
import { clearDrafts, draftSaved, isDraftBlock, newBlockPage } from "../../src/blocks/BlockMake";
import type { BlockKeepHost } from "../../src/blocks/BlockKeep";
import { blockKeepHost } from "../../src/blocks/BlockKeepWiring";
import { BLOCK_PLACES_KEY, isPlacedPage, markPlaced, placeRemoved, placeSet, placeTakenOut, placesMoved, rawBlockPlaces, readBlockPlaces, type RawBlockPlaces } from "../../src/blocks/BlockPlaceSave";
import { BlockSvgWriter, ownPictureBeside } from "../../src/blocks/BlockSvgWriter";
import { strokeFrom } from "../../src/ink/ScribbleErase.fixture";
import { inkToSvg, readSvgCopyMarker } from "../../src/ink/SvgExport";
import type { HandwritingPlugin } from "../../src/main";
import { emptyPage, parsePage, serializePage, type PageData } from "../../src/model/PageData";

export const path = "note.md";
export const noteId = "6128f6fb-7e34-43f0-8a01-a8b1e74098b9";
export const body = "A café by the lake.\n\nThe next morning.";
export const at = body.indexOf("The next");
export const pen = () => strokeFrom("first", [{ x: 100, y: 32 }, { x: 160, y: 52 }, { x: 220, y: 32 }]);

export interface Disk {
	pages: [string, string][];
	pictures: [string, string][];
}

export function oldFiles(id: string, picture: string, placed = false): Disk {
	const block = newBlockPage(id, { width: 640, rowPx: 24 });
	if (placed) markPlaced(block);
	block.strokes.push(pen());
	return {
		pages: [[noteId, serializePage(emptyPage(noteId))], [id, serializePage(block)]],
		pictures: [[picture, inkToSvg(block.strokes, null, { pageId: id, stamp: "saved" })]],
	};
}

function file(name: string) {
	return Object.assign(new TFile(), { path: name, name, extension: name.split(".").pop(), parent: { children: [] } });
}

export function openNote(disk?: Disk, hasId = true) {
	let owner = hasId ? noteId : null;
	const claims: string[] = [];
	const writes: string[] = [];
	const trash: string[] = [];
	const pages = new Map(disk?.pages ?? [[noteId, serializePage(emptyPage(noteId))]]);
	if (!hasId) pages.clear();
	const pictures = new Map(disk?.pictures);
	const note = file(path);
	const fileAt = (p: string) => p === path ? note : pictures.has(p) ? file(p) : null;
	const read = (id: string) => {
		const bytes = pages.get(id);
		return bytes === undefined ? null : parsePage(bytes, id);
	};
	const page = (id: string) => {
		const result = read(id);
		return result && !result.damaged && result.futureVersion === undefined ? result.data : null;
	};
	const put = (p: string, text: string) => {
		writes.push(p);
		pictures.set(p, text);
	};
	const writer = new BlockSvgWriter({
		noteForId: (id) => id === owner ? path : null,
		svgEmbedsOf: () => [],
		hasQueuedWrite: () => false,
		landedPage: (id) => {
			const data = page(id);
			return data ? { page: data, stamp: "saved" } : null;
		},
		exists: async (p) => pictures.has(p),
		read: async (p) => pictures.get(p) ?? "",
		stat: async (p) => pictures.has(p) ? { mtime: writes.length, size: pictures.get(p)!.length } : null,
		create: async (p, text) => put(p, text),
		modify: async (p, text) => put(p, text),
	});
	const save = (id: string, data: PageData) => {
		writes.push(id);
		pages.set(id, serializePage(data));
	};
	writer.savesFor = () => ({
		schedule: save,
		saveNow: async (id, data) => {
			save(id, data);
			await writer.saved(id, path);
			return true;
		},
	});
	setBlockSaves({
		schedule: (id, data) => {
			const draft = isDraftBlock(id);
			save(id, data);
			if (draft) draftSaved(id, id, data);
		},
	});
	bindBlockPermission(() => true);
	const plugin = {
		app: {
			loadLocalStorage: () => true,
			workspace: { getLeavesOfType: () => [] },
			vault: {
				getFileByPath: fileAt, getAbstractFileByPath: fileAt, getMarkdownFiles: () => [note],
				adapter: {
					list: async () => ({ files: [], folders: [] }), exists: async () => false,
					read: async (p: string) => pictures.get(p) ?? "",
				},
			},
			metadataCache: {
				getFileCache: () => ({}), resolvedLinks: {},
				fileToLinktext: (f: TFile) => f.path, getFirstLinkpathDest: fileAt,
			},
			fileManager: { trashFile: async (f: TFile) => { trash.push(f.path); pictures.delete(f.path); } },
		},
		pageIds: { owner: (id: string) => id === owner ? path : undefined },
		notePageId: () => owner,
		claimNotePageId: async (_path: string, proposed: string) => {
			claims.push(proposed);
			owner = proposed;
			cm.dispatch({ changes: { from: 0, insert: "---\nhandwriting-page-id: " + proposed + "\n---\n" } });
			return { pageId: proposed };
		},
		store: {
			searchFolders: () => [], hasQueuedWrite: () => false, latestUnlanded: () => null,
			saveNow: async (id: string, data: PageData) => { save(id, data); await writer.saved(id); },
			schedule: save, load: async (id: string) => read(id),
			remove: async (id: string) => { trash.push(id); return pages.delete(id); },
		},
		blockPictures: writer,
	} as unknown as HandwritingPlugin;
	const rawPlaces = (): RawBlockPlaces => rawBlockPlaces(page(noteId));
	const watchers = new Set<(notePath: string) => void>();
	const changePlaces = (change: (list: RawBlockPlaces) => RawBlockPlaces | null) => {
		const next = change(rawPlaces());
		if (next === null) return;
		const data = page(noteId) ?? emptyPage(noteId);
		if (next.length) data.unknownTop[BLOCK_PLACES_KEY] = [...next];
		else delete data.unknownTop[BLOCK_PLACES_KEY];
		save(noteId, data);
		for (const run of [...watchers]) run(path);
	};
	const pictureOf = (id: string) => "note" + id.slice(id.lastIndexOf(".block")) + ".svg";
	const keep: BlockKeepHost = {
		...blockKeepHost(plugin),
		placed: async (id) => readBlockPlaces(rawPlaces()).known.has(id) || isPlacedPage(page(id)),
	};
	const host: BlockEmbedHost = {
		resolveSvg: (link) => pictures.has(link) ? link : null,
		read: async (p) => pictures.get(p) ?? "",
		stat: async (p) => pictures.has(p) ? { mtime: 1, size: pictures.get(p)!.length } : null,
		loadBlock: keep.loadPage, rowPx: () => 24, guideColor: () => "#899bb3",
		noteFor: (id) => (id === owner ? path : null),
		places: {
			read: () => {
				const { places, twice, known } = readBlockPlaces(rawPlaces());
				const unplaced = [...pages.keys()].filter((id) => id !== noteId && !known.has(id) && isPlacedPage(page(id)));
				return { places, twice, unplaced };
			},
			shows: () => null,
			watch: (run) => {
				watchers.add(run);
				return () => void watchers.delete(run);
			},
			set: (_note, place) => changePlaces((list) => placeSet(list, place)),
			move: (_note, at) => changePlaces((list) => placesMoved(list, at)),
			takeOut: (_note, id) => changePlaces((list) => placeTakenOut(list, id)),
			picture: (_note, id) => (pictures.has(pictureOf(id)) ? pictureOf(id) : null),
			ownPicture: (note, id) => ownPictureBeside(note, id, async (p) => pictures.has(p), async (p) => readSvgCopyMarker(pictures.get(p) ?? "")),
			remove: async (_note, id) => {
				changePlaces((list) => placeRemoved(list, id));
				return true;
			},
		},
	};
	const field = blockEmbedField(host, {
		peek: (p) => readSvgCopyMarker(pictures.get(p) ?? ""),
		pageOf: page,
	});
	const state = (text: string, cursor: number) => EditorState.create({
		doc: text, selection: { anchor: cursor },
		extensions: [history(), editorInfoField, editorLivePreviewField, noteLanguage(), field],
	});
	const runners: BlockPlaceRunner[] = [];
	const runner = ViewPlugin.fromClass(class {
		readonly placing: BlockPlaceRunner;
		constructor(view: EditorView) { this.placing = new BlockPlaceRunner(view, host, field); }
		update(u: ViewUpdate) { this.placing.update(u.view, u.transactions); }
		destroy() { this.placing.destroy(); }
	});
	let cm: EditorView;
	function editor(text: string, cursor: number) {
		let placing: BlockPlaceRunner | null = null;
		const view = {
			state: state(text, cursor),
			contentDOM: { clientWidth: 640 }, defaultLineHeight: 24, dom: { isConnected: true },
			dispatch(spec: TransactionSpec) {
				const tr = view.state.update(spec);
				view.state = tr.state;
				placing?.update(view as unknown as EditorView, [tr]);
			},
		};
		cm = view as unknown as EditorView;
		placing = new BlockPlaceRunner(cm, host, field);
		runners.push(placing);
		return cm;
	}
	async function insert(view: EditorView) {
		cm = view;
		const markdown = Object.assign(new MarkdownView(undefined as never), {
			file: note, getMode: () => "source", editor: { cm },
		});
		await insertHandwritingBlock(plugin, markdown);
	}
	function blocks(view: EditorView) {
		const found: { from: number; to: number; id: string }[] = [];
		view.state.field(field).blocks.between(0, view.state.doc.length, (from, to, d) => {
			const widget: unknown = d.spec.widget;
			if (widget instanceof BlockInkWidget && d.spec.block) found.push({ from, to, id: widget.pageId });
		});
		return found;
	}
	function write(view: EditorView) {
		const shown = blocks(view);
		if (shown.length !== 1) throw Error("Expected one writable block");
		const id = shown[0]!.id;
		const base = view.state.field(field).placed.find((p) => p.pageId === id)?.page ?? page(id) ?? undefined;
		const changed = changeBlockStrokes(id, (before) => [...before, pen()], base, 24);
		if (!changed || page(id)?.strokes[0]?.id !== "first") throw Error("First stroke did not reach the store");
		return id;
	}
	return {
		field, runner, host, editor, insert, blocks, write, keep, claims, writes, trash, pages, pictures, page,
		snapshot: (): Disk => ({ pages: [...pages], pictures: [...pictures] }),
		close: () => {
			for (const placing of runners.splice(0)) placing.destroy();
			writer.dispose();
			setBlockSaves(null);
			clearDrafts();
		},
	};
}
