import { Notice, Platform, TFile, View, type TAbstractFile } from "obsidian";
import { startUpdateNotice } from "./update/UpdateNotice";
import { HANDWRITING_DIAGNOSTICS_VIEW_TYPE, PenDiagnosticsView } from "./input/PenDiagnosticsView";
import { HANDWRITING_PEN_LAB_VIEW_TYPE, PenLabView } from "./view/PenLabView";
import { onSlidesCssChange, scanForSlides, setSlidesInk } from "./slides/SlidesInkSurface";
import { slidesNoteLeft, slidesNoteRenamed } from "./slides/SlidesPersistence";
import { addStripSurface, columnCssChangeAll, inkOverlayExtension, inlineInk, inlineReloadBindings, overlayForActiveEditor, paperCssChangeAll, refreshAllStrips, refreshPenToolsAll, repaintAllInkOverlays } from "./inline/InkOverlay";
import { renameOpenNote } from "./inline/InkOverlayReload";
import { copySaveHold, unreadOwnerRenamed } from "./persistence/PageIdentity";
import { resumeCopySaves } from "./inline/InlineInkStorePersist";
import { armForegroundRepaint } from "./inline/ForegroundRepaint";
import { syncUndoTraceForDiagnostics } from "./diag/UndoHistoryTrace";
import { surfaceExtents } from "./inline/SurfaceExtent";
import { noteCameras, setNoteCameraStore } from "./inline/NoteCamera";
import { setInkClipboardStore } from "./inline/InkClipboard";
import { inkReadableOnScreenEnabled, refreshInkTheme } from "./ink/InkTheme";
import { setDiagnosticsChangedListener } from "./diag/DiagSwitch";
import { isMarkdownPath } from "./util/MarkdownPath";
import { NotePaper } from "./inline/NotePaper";
import { embedInkChanged, embedInkFileOpened, embedInkRenamed, embedInkRepaintAll, initEmbedImages, initEmbedInkFontRef, initEmbedInkRefresh } from "./inline/EmbedInk";
import { initEmbedInkPrintPaper } from "./inline/EmbedInkPrint";
import { onInkChanged } from "./inline/InkEvents";
import { keepMovedLines, linesLanded, setMovedLineStore } from "./inline/MovedLines";
import { setLinkLookup } from "./inline/InkAttachments";
import { setPenHardwareStore } from "./inline/PenToolsMode";
import { setPalmLineStore } from "./input/PalmShield";
import { onPenOnlyChange, setPenOnlyStore, wirePenOnlyReading } from "./inline/PenOnlyTouch";
import { onStripFoldOrderChange } from "./inline/MobileTools";
import { penInkEnabled } from "./inline/PenInk";
import { setLegacyPressureStore } from "./settings/LegacyPressureLock";
import { canvasForNote, CanvasNoteOverride } from "./inline/CanvasNoteOverride";
import { rememberLinkRename } from "./settings/PluginSettings";
import { PageStore, WRITE_ATTEMPTS } from "./persistence/PageStore";
import { runDetached } from "./util/Detached";
import { initPressureGain, IOS_WEBKIT_CEILING, setPressureStore } from "./ink/PressureGain";
import { HandwritingSettingTab } from "./settings/HandwritingSettingTab";
import { blockNotice } from "./view/Notices";
import { bindRecoveryNotices } from "./ink/DeleteAllInk";
import { installMethods } from "./inline/InstallMethods";
import { PdfSeenPaths, seenPdf } from "./pdf/PdfSeenPaths";
import type { HandwritingPlugin } from "./main";
import { tl } from "./i18n/tl";
import { AutoSvgCopy } from "./export/AutoSvgCopy";
import { markOwedOnSaves, svgCopyHost, tellInkReads } from "./export/AutoSvgCopyHost";
import { BlockSvgWriter } from "./blocks/BlockSvgWriter";
import { blockEmbedHost, blockPicturesFollowNote, blockSvgHost, writeBlockPicturesOnSaves, type AskedBlockSaves } from "./blocks/BlockSvgWiring";
import { registerPlacedBlockPictures } from "./blocks/BlockPlaceRead";
import { blockEmbedExtension } from "./blocks/BlockEmbedExtension";
import { registerPictureEvents } from "./images/NoteImageInsert";
import { canInsertBlock, insertHandwritingBlock, registerBlockMenu } from "./blocks/BlockInsert";
import { setNoteBlockInsert } from "./inline/InkOverlayLifecycle";
import { withNoteFontZoom } from "./blocks/BlockFontZoom";
import { setBlockSaves } from "./blocks/BlockInkSession";
import { holdsDraft } from "./blocks/BlockMake";
import type { EditorView } from "@codemirror/view";
import { instances } from "./inline/InkOverlayRegistry";
import { repaintSurfaces } from "./inline/InkOverlayToolState";
import { remeasureBlocks } from "./blocks/BlockHits";

declare module "./main" {
	interface HandwritingPlugin {
		pdfSeen?: PdfSeenPaths;
		svgCopy?: AutoSvgCopy;
		svgCopyOn?: () => boolean;
	}
}

const PDF_SEEN_PATHS_KEY = "handwriting-pdf-seen-paths";
const PDF_SEEN_PATHS_EVENTS_KEY = "handwriting-pdf-seen-paths-events";

declare module "./main" {
	interface HandwritingPlugin {
		onloadDevice(): Promise<void>;
		onloadStore(): void;
		onloadViews(): void;
		onloadNoteChrome(): void;
		onloadVaultEvents(): void;
		onPdfCreated(file: TAbstractFile): void;
		notePdfPathsListed(): void;
		onloadWorkspace(): void;
		onloadFlushAndForeground(): void;
		onloadPageIdWatch(): void;
	}
}


	async function onloadDevice(this: HandwritingPlugin): Promise<void> {
		setPressureStore({
			load: (key) => this.app.loadLocalStorage(key) as string | null,
			save: (key, value) => this.app.saveLocalStorage(key, value),
		});
		setPenHardwareStore({
			load: (key) => this.app.loadLocalStorage(key) as string | boolean | null,
			save: (key, value) => this.app.saveLocalStorage(key, value),
		});
		setPalmLineStore({
			load: (key) => this.app.loadLocalStorage(key) as unknown,
			save: (key, value) => this.app.saveLocalStorage(key, value),
		});
		setMovedLineStore({
			load: (key) => this.app.loadLocalStorage(key) as unknown,
			save: (key, value) => this.app.saveLocalStorage(key, value),
		});
		setLinkLookup((name) => this.app.workspace.layoutReady ? this.app.metadataCache.getFirstLinkpathDest(name, "") : null);
		setPenOnlyStore({
			load: (key) => this.app.loadLocalStorage(key) as unknown,
			save: (key, value) => this.app.saveLocalStorage(key, value),
		});
		onPenOnlyChange(refreshAllStrips);
		onStripFoldOrderChange(() => {
			refreshPenToolsAll();
			for (const c of this.pdfInk.values()) c.ensureTools();
		});
		setLegacyPressureStore({
			load: (key) => this.app.loadLocalStorage(key) as unknown,
			save: (key, value) => this.app.saveLocalStorage(key, value),
		});
		const { setSideButtonStore } = await import("./inline/TipMode");
		setSideButtonStore({
			load: (key) => this.app.loadLocalStorage(key) as unknown,
			save: (key, value) => this.app.saveLocalStorage(key, value),
			defaultErases: Platform.isAndroidApp,
		});
		setNoteCameraStore({
			load: (key) => this.app.loadLocalStorage(key) as unknown,
			save: (key, value) => this.app.saveLocalStorage(key, value),
		});
		setInkClipboardStore({
			load: (key) => this.app.loadLocalStorage(key) as unknown,
			save: (key, value) => this.app.saveLocalStorage(key, value),
		});
		this.app.workspace.onLayoutReady(() => {
			if (this.unloaded) return;
			noteCameras.dropVanished((path) => this.app.vault.getAbstractFileByPath(path) !== null);
		});
		initPressureGain(Platform.isIosApp ? IOS_WEBKIT_CEILING : 0);
	}

	function onloadStore(this: HandwritingPlugin): void {
		this.store = new PageStore(this.app);
		this.store.useDeviceId(this.installId());
		const svgCopy = (this.svgCopy = new AutoSvgCopy(svgCopyHost(this, () => this.svgCopyOn?.() === true)));
		markOwedOnSaves(this.store, svgCopy);
		tellInkReads(this.store, svgCopy);
		this.register(() => svgCopy.dispose());
		const blockAsked: AskedBlockSaves = new Map();
		const blockPictures = new BlockSvgWriter(blockSvgHost(this, blockAsked));
		writeBlockPicturesOnSaves(this.store, blockPictures, blockAsked);
		this.blockPictures = blockPictures;
		this.register(() => blockPictures.dispose());
		const owedKeep = { load: (key: string) => this.app.loadLocalStorage(key) as unknown, save: (key: string, value: unknown) => this.app.saveLocalStorage(key, value) };
		blockPictures.keepOwed(owedKeep, () => this.pageIdWatchReady, (id) => this.store.load(id, { restore: false }))
			.catch((err) => console.error("[handwriting] the handwriting block pictures left owed could not be written", err));
		setBlockSaves(blockPictures.savesFor);
		this.register(() => setBlockSaves(null));
		this.store.onWriteError = (pageId, problem, preservedAs) => {
			const tries = [tl("one"), tl("two"), tl("three"), tl("four"), tl("five"), tl("six")][WRITE_ATTEMPTS - 1] ?? String(WRITE_ATTEMPTS);
			new Notice(
				tl("Handwriting could not save the ink on \"{noteNameFor}\" after {tries} tries. The ink stays on screen; your next change starts another try. Check disk space and permissions.{value} ({problem})", { noteNameFor: this.noteNameFor(pageId), tries, value: preservedAs
						? tl(" A version of this note's ink from another device is safe at {preservedAs}.", { preservedAs })
						: "", problem }),
				15000
			);
		};
		this.store.onConflict = (pageId, keptAs) => {
			new Notice(
				tl("Handwriting: the ink file for \"{noteNameFor}\" was changed outside this session, by sync or another device. That version is kept as {keptAs}. This session's ink is now saved.", { noteNameFor: this.noteNameFor(pageId), keptAs }),
				15000
			);
		};
		this.store.onLanded = linesLanded;
		bindRecoveryNotices(this.store, (pageId) => this.noteNameFor(pageId));
	}

	function onloadViews(this: HandwritingPlugin): void {
		this.registerView(HANDWRITING_PEN_LAB_VIEW_TYPE, (leaf) => new PenLabView(leaf));
		this.registerView(
			HANDWRITING_DIAGNOSTICS_VIEW_TYPE,
			(leaf) => new PenDiagnosticsView(leaf, this.manifest.version)
		);

		inlineInk.attachHost({
			readPageId: (path) => this.notePageId(path),
			claimId: (path, proposedId, paste) => paste ? this.claimNotePageId(path, proposedId, undefined, paste) : this.claimNotePageId(path, proposedId),
			loadSidecar: (pageId) => this.store.load(pageId),
			copySaveHold: (path, pageId, waiting) => copySaveHold(this, path, pageId, waiting),
			scheduleSidecar: (pageId, page) => this.store.schedule(pageId, page),
			inkTaken: (pageId) => this.endCopyWaits(pageId),
			scheduleSidecarNow: (pageId, page) => this.store.saveNow(pageId, page),
			prepareExternalAdoption: (pageId, outgoing) =>
				this.store.prepareExternalAdoption(pageId, outgoing),
			acceptExternalAdoption: (prepared) => this.store.acceptExternalAdoption(prepared),
			sidecarChanged: (pageId) => this.store.externallyChanged(pageId),
			hasQueuedWrite: (pageId) => this.store.hasQueuedWrite(pageId),
			sidecarLanded: (page) => this.store.hasLanded(page),
			watchInlineSave: (page, lifetime) => this.store.watchInlineSave(page, lifetime),
			sidecarSeen: (pageId) => this.store.knownHash.has(pageId),
			sidecarStamp: (pageId) => this.store.knownHash.get(pageId),
			noteText: async (path) => {
				const file = this.app.vault.getFileByPath(path);
				return file ? this.app.vault.cachedRead(file) : null;
			},
			panesQuiet: (path) => inlineReloadBindings().every(binding => binding.path !== path || binding.quiet),
			notify: (message) => blockNotice(message),
		});

		this.canvasOverride = new CanvasNoteOverride(this.app);
		this.canvasOverride.start(this);

		this.registerEditorExtension(inkOverlayExtension());
		this.registerEditorExtension(blockEmbedExtension(withNoteFontZoom(blockEmbedHost(this))));
		registerBlockMenu(this);
		setNoteBlockInsert({ can: canInsertBlock, insert: async (view) => (canInsertBlock(view) ? insertHandwritingBlock(this, view) : undefined) });
		registerPictureEvents(this, inlineInk, overlayForActiveEditor);
	}


	function onloadNoteChrome(this: HandwritingPlugin): void {
		initEmbedInkRefresh((p) => inlineInk.strokes(p));
		initEmbedImages(this, inlineInk);
		initEmbedInkFontRef((p) => inlineInk.fontRefPx(p));
		initEmbedInkPrintPaper(() => (this.app.vault as unknown as { getConfig(key: string): unknown }).getConfig("pdfExportSettings"));
		this.register(onInkChanged((p) => embedInkChanged(p)));
		registerPlacedBlockPictures(this);
		this.notePaper = new NotePaper(this.app, message => { blockNotice(message); });
		this.notePaper.start(this);
		this.registerHeaderActions();
		this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
			if (!(file instanceof TFile) || file.extension !== "md") return;
			(this as HandwritingPlugin & { slidesMenuFile?: { path: string; at: number } }).slidesMenuFile = {
				path: file.path, at: Date.now(),
			};
			const on = canvasForNote(file.path, this.settings.extendCanvasWhileScrolling);
			menu.addItem(item => item
				.setTitle(tl("Infinite canvas"))
				.setIcon("expand")
				.setChecked(on)
				.onClick(() => this.applyCanvasChoice(file.path, !on)));
		}));
		this.addSettingTab(new HandwritingSettingTab(this.app, this));
		const escapeWindows = this.installEscapeWindows();
		const popoutHides = new Map<Window, () => void>();
		const unwatchPopoutHide = (win: Window) => {
			popoutHides.get(win)?.();
			popoutHides.delete(win);
		};
		this.register(() => {
			for (const win of [...popoutHides.keys()]) unwatchPopoutHide(win);
		});
		const readingWindow: { onOpen?: (win: Window) => void; onClose?: (win: Window) => void } = {};
		this.registerEvent(
			this.app.workspace.on("window-open", (_ww, win) => {
				escapeWindows.open(win);
				this.applyPaperTo(win.document, this.settings.paperStyle);
				if (!popoutHides.has(win)) {
					const doc = win.document;
					const onHide = () => {
						if (doc.visibilityState === "hidden") this.flushOnWindowHide(win);
					};
					doc.addEventListener("visibilitychange", onHide);
					popoutHides.set(win, () => doc.removeEventListener("visibilitychange", onHide));
				}
				readingWindow.onOpen?.(win);
				window.setTimeout(() => this.app.workspace.trigger("handwriting-slides-documents-change"), 0);
			})
		);
		this.registerEvent(this.app.workspace.on("window-close", (_ww, win) => {
			unwatchPopoutHide(win);
			escapeWindows.close(win);
			readingWindow.onClose?.(win);
			window.setTimeout(() => this.app.workspace.trigger("handwriting-slides-documents-change"), 0);
		}));
		const ws = this.app.workspace;
		wirePenOnlyReading(window, () => !penInkEnabled(), {
			onWindowOpen: (cb) => {
				readingWindow.onOpen = cb;
			},
			onWindowClose: (cb) => {
				readingWindow.onClose = cb;
			},
			onLayoutChange: (cb) => this.registerEvent(ws.on("layout-change", cb)),
			leafWindows: () => {
				const wins: Window[] = [];
				ws.iterateAllLeaves((leaf) => {
					const w = leaf.view?.containerEl?.ownerDocument?.defaultView;
					if (w && !wins.includes(w)) wins.push(w);
				});
				return wins;
			},
		});
		this.registerInterval(window.setInterval(() => this.checkEinkHint(), 10_000));
	}


	function onloadVaultEvents(this: HandwritingPlugin): void {
		this.pdfSeen = new PdfSeenPaths(
			{
				load: () => this.app.loadLocalStorage(PDF_SEEN_PATHS_KEY) as unknown,
				save: (saved) => this.app.saveLocalStorage(PDF_SEEN_PATHS_KEY, saved),
			},
			{
				load: () => this.app.loadLocalStorage(PDF_SEEN_PATHS_EVENTS_KEY) as unknown,
				save: (saved) => this.app.saveLocalStorage(PDF_SEEN_PATHS_EVENTS_KEY, saved),
			}
		);
		this.register(() => this.pdfSeen?.flush());
		this.registerEvent(
			this.app.vault.on("delete", (file) =>
				runDetached(this.onFileDeleted(file), "preserve ink for a deleted note")
			)
		);

		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (file instanceof TFile && file.extension === "md") {
					inlineInk.handleRename(oldPath, file.path);
					embedInkRenamed(oldPath, file.path);
					slidesNoteRenamed(oldPath, file.path);
					surfaceExtents.handleRename(oldPath, file.path);
					noteCameras.handleRename(oldPath, file.path);
					renameOpenNote(oldPath, file.path);
					rememberLinkRename(this, oldPath, file.path);
					blockPicturesFollowNote(this, oldPath, file.path);
				} else if (file instanceof TFile && isMarkdownPath(oldPath)) {
					slidesNoteLeft(oldPath);
					renameOpenNote(oldPath, file.path, file);
				}
				if (file instanceof TFile && file.extension === "pdf") {
					this.pdfStore.notePdfRenamed(oldPath, file.path);
					this.pdfSeen?.renamed(oldPath, seenPdf(file));
				}
				if (file instanceof TFile && file.extension === "pdf") {
					const atRename = this.pdfStore.deletionAt(oldPath);
					for (const [root, p] of this.pdfFiles) {
						if (p !== oldPath) continue;
						this.pdfFiles.set(root, file.path);
						const id = this.pdfIds.get(root);
						if (id) this.pdfStore.renamePath(id, oldPath, file.path);
						this.notePdfPaneRenamed(root, oldPath, atRename, id || undefined);
					}
					this.movePdfModifiedOnRename(oldPath, file.path);
					const byId = this.pdfPathById;
					for (const [id, p] of byId ?? []) {
						if (p === oldPath) byId?.set(id, file.path);
					}
					if (this.pdfPaneHoldsClaim(file.path)) this.pdfRenamedWithPane(file, oldPath, atRename);
				}
				if (file instanceof TFile && file.extension === "pdf" && !this.pdfPaneHoldsClaim(file.path)) {
					runDetached(this.movePdfClaimOnRename(file, oldPath), `move the ink claim of ${oldPath} to ${file.path}`);
				}
			})
		);
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file instanceof TFile && file.extension === "pdf") this.schedulePdfModified(file.path);
			})
		);
		this.register(() => {
			for (const pending of this.pdfModifyTimers?.values() ?? []) window.clearTimeout(pending.timer);
			this.pdfModifyTimers?.clear();
		});
		this.registerEvent(this.app.vault.on("create", (file) => this.onPdfCreated(file)));
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (file instanceof TFile && file.extension === "pdf") this.pdfSeen?.left(file.path);
				if (file instanceof TFile && file.extension === "md") {
					slidesNoteLeft(file.path);
					inlineInk.handleDelete(file.path);
					surfaceExtents.handleDelete(file.path);
					noteCameras.handleDelete(file.path);
				}
			})
		);
	}

	function onPdfCreated(this: HandwritingPlugin, file: TAbstractFile): void {
		if (!(file instanceof TFile) || file.extension !== "pdf") return;
		if (!this.app.workspace.layoutReady) {
			if (!this.pdfSeen?.unknownBeforeListing(file.path)) {
				this.pdfSeen?.arrived(seenPdf(file));
				return;
			}
			const path = file.path;
			this.pdfStore.notePdfCreated(path);
			this.pdfStore.whenLayoutReady(() => {
				if (this.unloaded) return;
				if (this.app.vault.getFileByPath(path) !== null) this.pdfStore.notePdfCreated(path);
			});
			return;
		}
		this.pdfStore.notePdfCreated(file.path);
		this.pdfSeen?.arrived(seenPdf(file));
	}

	function notePdfPathsListed(this: HandwritingPlugin): void {
		this.pdfSeen?.listed(this.app.vault.getFiles().filter((f) => f.extension === "pdf").map(seenPdf));
	}

	function onloadWorkspace(this: HandwritingPlugin): void {
		const updateStatusBarClass = (): void => this.applyStatusBarVisibility();
		this.registerEvent(this.app.workspace.on("active-leaf-change", updateStatusBarClass));
		this.registerEvent(
			this.app.workspace.on("css-change", () => {
				refreshInkTheme(document);
				repaintAllInkOverlays();
				if (inkReadableOnScreenEnabled()) embedInkRepaintAll();
				paperCssChangeAll();
				columnCssChangeAll();
				refreshAllStrips();
				onSlidesCssChange();
			})
		);
		const repaintBlocks = (): void => {
			const views = new Set<EditorView>();
			for (const overlay of instances) views.add(overlay.view);
			const ws = this.app.workspace as { iterateAllLeaves?: (cb: (leaf: { view?: { editor?: { cm?: EditorView } } }) => void) => void };
			if (typeof ws.iterateAllLeaves === "function") ws.iterateAllLeaves((leaf) => {
				const cm = leaf.view?.editor?.cm;
				if (cm) views.add(cm);
			});
			for (const view of views) remeasureBlocks(view);
		};
		repaintSurfaces.add(repaintBlocks);
		this.register(() => void repaintSurfaces.delete(repaintBlocks));
		const syncPdfInk = () => this.syncPdfControllers();
		this.registerEvent(this.app.workspace.on("layout-change", syncPdfInk));
		this.registerEvent(this.app.workspace.on("active-leaf-change", syncPdfInk));
		this.register(() => {
			for (const c of this.pdfInk.values()) c.unmount();
			this.pdfInk.clear();
		});
		syncPdfInk();
		this.registerEvent(this.app.workspace.on("layout-change", () => scanForSlides()));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => scanForSlides()));
		if (this.settings.slidesInk) this.startSlidesInk();
		this.register(() => setSlidesInk(false));
		setDiagnosticsChangedListener(() => {
			syncUndoTraceForDiagnostics();
			this.syncRecordingBadge();
			refreshAllStrips();
		});
		this.register(() => setDiagnosticsChangedListener(null));
		this.register(
			addStripSurface(
				() => {
					for (const c of this.pdfInk.values()) {
						c.refreshStrip();
						c.syncForTool();
					}
				},
				() => {
					for (const c of this.pdfInk.values()) c.dissolveSelection();
				},
				() => {
					for (const c of this.pdfInk.values()) c.refresh();
				},
				() => {
					for (const c of this.pdfInk.values()) c.hideCursor();
				},
				(preserveMouse = false) => {
					for (const c of this.pdfInk.values()) c.endLiveStroke(preserveMouse);
				}
			)
		);
		this.registerEvent(this.app.workspace.on("file-open", updateStatusBarClass));
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => this.svgCopy?.activeChanged(this.app.workspace.getActiveFile()?.path ?? null))
		);
		this.registerEvent(this.app.workspace.on("file-open", (file) => this.svgCopy?.opened(file?.path ?? null)));
		this.registerEvent(
			this.app.workspace.on("file-open", (file) => {
				if (file) embedInkFileOpened(this.app.workspace.getActiveViewOfType(View)?.containerEl ?? null, file.path);
			})
		);
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (file.path === this.app.workspace.getActiveFile()?.path) {
					updateStatusBarClass();
				}
			})
		);
		this.app.workspace.onLayoutReady(() => {
			if (this.unloaded) return;
			updateStatusBarClass();
		});
		this.register(
			onInkChanged((p) => {
				if (p === this.app.workspace.getActiveFile()?.path) updateStatusBarClass();
			})
		);
	}

	function onloadFlushAndForeground(this: HandwritingPlugin): void {
		this.app.workspace.onLayoutReady(() => {
			if (this.unloaded) return;
			this.showWhatsNewIfDue();
			this.showScribbleHintIfDue();
			this.register(startUpdateNotice(this));
			this.notePdfPathsListed();
		});

		this.registerDomEvent(document, "visibilitychange", () => {
			if (document.visibilityState === "hidden") {
				this.flushOnHide();
				this.svgCopy?.hidden();
			}
		});
		if (Platform.isDesktopApp) this.registerDomEvent(window, "pagehide", (event?: PageTransitionEvent) => {
			if (event?.persisted === false) this.saveData = () => Promise.resolve();
		});
		this.registerDomEvent(window, "pagehide", () => this.flushOnHide());
		this.registerDomEvent(window, "blur", () => keepMovedLines());
		this.registerDomEvent(window, "pagehide", () => this.svgCopy?.hidden());
		this.registerEvent(this.app.workspace.on("quit", (tasks) => this.flushOnQuit(tasks)));

		this.register(
			armForegroundRepaint(
				{ doc: document, win: window, isMobileApp: Platform.isMobileApp },
				() => repaintAllInkOverlays()
			)
		);
	}

	function onloadPageIdWatch(this: HandwritingPlugin): void {
		const runCensus = () => {
			if (this.pageIdWatchReady) return;
			this.pageIdWatchReady = true;
			this.buildPageIdIndex();
			resumeCopySaves(inlineInk);
			for (const [path, rec] of [...inlineInk.byPath]) {
				const file = rec.claimRefused ? this.app.vault.getFileByPath(path) : null;
				if (!file || !this.app.metadataCache.getCache(path)) continue;
				const id = this.recentPageIdFor(file);
				if (!id || this.pageIds.owner(id) === path) this.checkPageIdentity(path);
			}
		};
		this.registerEvent(this.app.metadataCache.on("resolved", runCensus));
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (this.pageIdWatchReady && file.extension === "md") {
					this.checkPageIdentity(file.path);
				}
			})
		);
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (file instanceof TFile && file.extension === "md") {
					this.pageIds.handleRename(oldPath, file.path);
					unreadOwnerRenamed(this, oldPath, file.path);
					if (holdsDraft(file.path)) this.pageIds.refreshHolders();
					const pending = this.declaimTimers.get(oldPath);
					if (pending !== undefined) {
						window.clearTimeout(pending);
						this.declaimTimers.delete(oldPath);
						this.declaimLater(file.path);
					}
					if (this.declaimedPaths.delete(oldPath)) this.declaimedPaths.add(file.path);
					for (const paths of this.ambiguousIds.values()) {
						const i = paths.indexOf(oldPath);
						if (i >= 0) paths[i] = file.path;
					}
					if (this.pageIdWatchReady) this.persistOwners();
				} else if (file instanceof TFile && isMarkdownPath(oldPath)) {
					if (this.pageIds.handleDelete(oldPath).length > 0 && this.pageIdWatchReady) this.persistOwners();
				}
			})
		);
		if (
			this.app.workspace.layoutReady &&
			this.app.vault.getMarkdownFiles().every((f) => this.app.metadataCache.getFileCache(f) !== null)
		) {
			runCensus();
		}
	}

export function installPluginOnload(proto: HandwritingPlugin): void {
	installMethods(proto, {
		onloadDevice,
		onloadStore,
		onloadViews,
		onloadNoteChrome,
		onloadVaultEvents,
		onPdfCreated,
		notePdfPathsListed,
		onloadWorkspace,
		onloadFlushAndForeground,
		onloadPageIdWatch,
	});
}
