/** The automatic svg copy's view of the plugin, and the saves that mark a page owed a copy. */
import { TFile } from "obsidian";
import type { HandwritingPlugin } from "../main";
import { inlineInk } from "../inline/InkOverlay";
import { pageIdForPath } from "../inline/NoteChoiceHint";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { SLIDES_SIDECAR_SUFFIX } from "../slides/SlidesInkSurface";
import type { PageStore } from "../persistence/PageStore";
import { SVG_COPY_OWED_KEY, type AutoSvgCopy, type AutoSvgCopyHost } from "./AutoSvgCopy";

/** How long a wait for the pen's lift goes before the copier looks at the pen again. */
const PEN_LOOK_AGAIN_MS = 1000;

/** The copy writes .svg files only: any other path is refused before a write. */
function svgOnly(path: string): void {
	if (!path.endsWith(".svg")) throw new Error(`the svg copy writes only .svg files, not ${path}`);
}

export function svgCopyHost(plugin: HandwritingPlugin, enabled: () => boolean): AutoSvgCopyHost {
	const app = plugin.app;
	const store = (): PageStore => plugin.store;
	return {
		enabled,
		pathForPageId: (pageId) => inlineInk.pathForPageId(pageId),
		pageIdForPath: (path) => pageIdForPath(app, path),
		noteExists: (path) => app.vault.getAbstractFileByPath(path) instanceof TFile,
		// What "Export ink as SVG" writes: attached ink where the open pane shows it.
		strokes: (path) => (inlineInk.isLoaded(path) ? plugin.exportedStrokes(path) : null),
		noteInk: (path) => (inlineInk.isLoaded(path) ? inlineInk.strokes(path) : null),
		readOnly: (path) => inlineInk.isHeldReadOnly(path),
		landedStamp: (pageId) => store().knownHash.get(pageId),
		hasQueuedWrite: (pageId) => store().hasQueuedWrite(pageId),
		watchPens: () => store().watchPens(),
		pensDown: () => (store().pensDown?.size ?? 0) > 0,
		// Woken with the saves held for the pen (PageStore.parked): at the last lift, a blur or a flush.
		untilPensUp: () =>
			new Promise<void>((resolve) => {
				const parked = (store().parked ??= new Set());
				const wake = (): void => {
					window.clearTimeout(timer);
					parked.delete(wake);
					resolve();
				};
				const timer = window.setTimeout(wake, PEN_LOOK_AGAIN_MS);
				parked.add(wake);
			}),
		exists: (path) => app.vault.adapter.exists(path),
		read: (path) => app.vault.adapter.read(path),
		stat: async (path) => {
			const st = await app.vault.adapter.stat(path);
			return st ? { mtime: st.mtime, size: st.size } : null;
		},
		create: async (path, text) => {
			svgOnly(path);
			await app.vault.create(path, text);
		},
		modify: async (path, text) => {
			svgOnly(path);
			const file = app.vault.getAbstractFileByPath(path);
			if (file instanceof TFile) await app.vault.modify(file, text);
			else await app.vault.adapter.write(path, text);
		},
		loadOwed: () => app.loadLocalStorage(SVG_COPY_OWED_KEY) as unknown,
		saveOwed: (ids) => app.saveLocalStorage(SVG_COPY_OWED_KEY, JSON.stringify(ids)),
	};
}

/** A note's page: not a deck's (`<note id>.slides`) and not a PDF's. */
export function isNotePageId(pageId: string): boolean {
	return !pageId.endsWith(SLIDES_SIDECAR_SUFFIX) && !isPdfInkId(pageId);
}

/** Each save this device asks of a note's page marks it owed a copy, before the save is asked. */
export function markOwedOnSaves(store: PageStore, copier: AutoSvgCopy): void {
	const schedule = store.schedule.bind(store);
	const saveNow = store.saveNow.bind(store);
	const mark = (pageId: unknown): void => {
		try {
			if (typeof pageId === "string" && isNotePageId(pageId)) copier.markOwed(pageId);
		} catch (err) {
			console.error("[handwriting] marking the svg copy owed failed", err);
		}
	};
	store.schedule = (...args: Parameters<PageStore["schedule"]>) => {
		mark(args[0]);
		return schedule(...args);
	};
	store.saveNow = (...args: Parameters<PageStore["saveNow"]>) => {
		mark(args[0]);
		return saveNow(...args);
	};
}

/** Each readable read of a note's page, and each adoption of a synced one, tells the copier the ink read; the read's own answer is returned as it is. */
export function tellInkReads(store: PageStore, copier: AutoSvgCopy): void {
	const accept = store.acceptExternalAdoption.bind(store);
	store.acceptExternalAdoption = (prepared) => {
		accept(prepared);
		if (!isNotePageId(prepared.pageId)) return;
		try {
			copier.inkRead(prepared.pageId, prepared.data.strokes);
		} catch (err) {
			console.error("[handwriting] telling the svg copy the ink adopted failed", err);
		}
	};
	const load = store.load.bind(store);
	store.load = (...args: Parameters<PageStore["load"]>) => {
		const read = load(...args);
		const pageId = args[0];
		if (typeof pageId === "string" && isNotePageId(pageId)) {
			read.then(
				(result) => {
					try {
						if (result && !result.damaged && !result.transient && result.futureVersion === undefined) copier.inkRead(pageId, result.data.strokes);
					} catch (err) {
						console.error("[handwriting] telling the svg copy the ink read failed", err);
					}
				},
				() => {}
			);
		}
		return read;
	};
}
