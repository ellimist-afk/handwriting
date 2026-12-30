import { Command, Notice, Platform, Plugin, TFile, View } from "obsidian";
import {
	bindInkEscapeWindow,
	closeInlineInkDocument,
	peelInlineEscapeSelection,
	endLiveStrokesEverywhere,
	hidePenCursorsEverywhere,
	getInlineEraserMode,
	getInlineLassoMode,
	getInlinePanMode,
	getInlineSpaceMode,
	getInlineTool,
	InkOverlayPlugin,
	overlayForActiveEditor,
	refreshPenToolsAll,
	refreshAllStrips,
	setInlineEraserMode,
	setInlineLassoMode,
	setInlinePanMode,
	setInlineSpaceMode,
	setInlineTool,
} from "./inline/InkOverlay";
import { ownedNoticeHiders } from "./OwnedNotices";
import { InkTraceRecorder, resolveContentTracing } from "./diag/InkTrace";

declare const __HW_BUILD_SOURCE_COMMIT__: string;
declare const __HW_BUILD_SOURCE_TREE__: string;
declare const __HW_BUILD_DIRTY_STATUS__: string;
declare const __HW_BUILD_VERIFIED__: boolean;

function loadedBuild(version: string): {
	version: string;
	sourceCommit: string;
	sourceTree: string;
	dirtyStatus: string;
	verified: boolean;
} {
	return {
		version,
		sourceCommit: __HW_BUILD_SOURCE_COMMIT__,
		sourceTree: __HW_BUILD_SOURCE_TREE__,
		dirtyStatus: __HW_BUILD_DIRTY_STATUS__,
		verified: __HW_BUILD_VERIFIED__,
	};
}
import { NotePaper } from "./inline/NotePaper";
import {
	markPenSeen,
	penHardwareSeen,
	shouldRaiseStripOnPenOff,
} from "./inline/PenToolsMode";
import {
	CanvasNoteOverride,
} from "./inline/CanvasNoteOverride";
import { PenCommandHost } from "./inline/PenCommand";
import { refreshPenOnlyReading } from "./inline/PenOnlyTouch";
import { instances as noteOverlays } from "./inline/InkOverlay";
import { typingEverywhere } from "./images/NoteImageInput";
import { PdfInkController } from "./pdf/PdfInkController";
import { PdfInkStore } from "./pdf/PdfInkStore";
import type { BoardControllers } from "./board/BoardController";
import type { BoardStore } from "./board/BoardStore";
import { PageIdIndex } from "./model/PageIdIndex";
import { PageStore } from "./persistence/PageStore";
export { HandwritingSettingTab, gatedCommandGroups, type GatedCommandGroup, SYNC_ALL_TYPES_HINT } from "./settings/HandwritingSettingTab";
import { DEFAULT_SETTINGS, type HandwritingSettings } from "./settings/SettingsModel";
export type { HandwritingSettings } from "./settings/SettingsModel";
import { installPluginSettings } from "./settings/PluginSettings";
export { noticeBlocks } from "./view/Notices";
import { installDeleteAllInk } from "./ink/DeleteAllInk";
export { DELETE_ALL_REFUSED, DELETE_ALL_NO_INK, DELETE_ALL_TEMPORARY, DELETE_ALL_REFUSALS, deleteAllRefusalText, bindRecoveryNotices } from "./ink/DeleteAllInk";
import { installRecycleOnDelete } from "./ink/RecycleOnDelete";
import { installPdfClaims } from "./pdf/PdfClaims";
import { installPageIdentity } from "./persistence/PageIdentity";
import { installSnips } from "./export/Snips";
import { installHeaderActions } from "./view/HeaderActions";
import { installRegisterCommands } from "./commands/RegisterCommands";
import { installRegisterDiagCommands } from "./commands/RegisterDiagCommands";
import { installRegisterExportCommands } from "./commands/RegisterExportCommands";
import { installPluginApply } from "./PluginApply";
import { installPluginLifecycle } from "./PluginLifecycle";
import { installPluginOnload } from "./PluginOnload";
import { installPluginOnloadReload } from "./PluginOnloadReload";

const TRACE_UPLOAD_URL: string = "https://handwriting-traces.trace-worker.workers.dev";

export function penToggleNoticeText(on: boolean): string {
	return on ? "Handwriting: pen ink active" : "Handwriting: keyboard mode - pen ink paused, tap to type";
}

function ownedNotice(): (message: string) => void {
	let notice: Notice | null = null;
	const clear = (): void => {
		if (notice?.messageEl?.isConnected) notice.hide();
		notice = null;
	};
	ownedNoticeHiders.push(clear);
	return (message: string) => {
		clear();
		notice = new Notice(message);
	};
}

const showPenToggleNotice = ownedNotice();
const showEraserToggleNotice = ownedNotice();
const showLassoToggleNotice = ownedNotice();
const showSpaceToggleNotice = ownedNotice();
const showPanToggleNotice = ownedNotice();
const showMouseInkToggleNotice = ownedNotice();

export function hideOwnedNotices(): void {
	for (const hide of ownedNoticeHiders) hide();
}

const penInkCommandHost: PenCommandHost = {
	tool: () => getInlineTool(),
	tipMode: () =>
		getInlineEraserMode() || getInlineLassoMode() || getInlineSpaceMode() || getInlinePanMode(),
	pickPen: () => {
		setInlineTool("pen");
		setInlineEraserMode(false);
		setInlineLassoMode(false);
		setInlineSpaceMode(false);
		setInlinePanMode(false);
	},
	afterFlip: (on: boolean) => {
		endLiveStrokesEverywhere(!on);
		if (on || shouldRaiseStripOnPenOff(penHardwareSeen())) markPenSeen();
		refreshPenToolsAll();
		refreshAllStrips();
		refreshPenOnlyReading();
		if (!on) hidePenCursorsEverywhere();
		if (!on) typingEverywhere(noteOverlays);
	},
};

export default class HandwritingPlugin extends Plugin {
	store!: PageStore;
	settings: HandwritingSettings = { ...DEFAULT_SETTINGS };
	freshInstall = false;
	settingsDirty = false;
	settingsReadFailed = false;
	settingsBaseline: Record<string, unknown> = {};
	settingsTimer: number | null = null;
	settingsWriteAgain = false;
	settingsWriting: Promise<void> | null = null;
	settingsReading = false;
	settingsHideWrite: Promise<void> | null = null;
	settingsHideSent = 0;
	readonly gatedCommandDefs = new Map<string, Command>();

	pdfModifyTimers?: Map<string, { timer: number; panes: Set<HTMLElement> | null }>;

	pdfResolveTokens?: WeakMap<HTMLElement, object>;

	activeInkSurface(): { kind: "inline"; overlay: InkOverlayPlugin } | { kind: "pdf"; controller: PdfInkController } | null {
		const file = this.app.workspace.getActiveFile();
		if (!file) return null;
		if (file.extension.toLowerCase() === "canvas") return null;
		if (file.extension.toLowerCase() === "pdf") {
			const root = this.app.workspace.getActiveViewOfType(View)
				?.containerEl;
			if (root && this.pdfFiles.get(root) === file.path) {
				const focused = this.pdfInk.get(root);
				if (focused) return { kind: "pdf", controller: focused };
			}
			const holding = this.pdfControllerWithSelection(file.path);
			if (holding) return { kind: "pdf", controller: holding };
			for (const [anyRoot, at] of this.pdfFiles) {
				if (at !== file.path) continue;
				const controller = this.pdfInk.get(anyRoot);
				if (controller) return { kind: "pdf", controller };
			}
			return null;
		}
		const active = this.app.workspace.activeEditor;
		const editor = active?.editor;
		if (!active || !editor || active.file !== file) return null;
		const overlay = overlayForActiveEditor(editor, file);
		return overlay ? { kind: "inline", overlay } : null;
	}

	unloaded = false;
	statusBarReadFor: string | null = null;
	notePaper: NotePaper | null = null;
	canvasOverride: CanvasNoteOverride | null = null;
	headerActionRefresh: (() => void) | null = null;

	pdfInk = new Map<HTMLElement, PdfInkController>();
	pollStats = { ticks: 0, hidden: 0, spaced: 0, checks: 0 };
	pdfIds = new Map<HTMLElement, string>();
	pdfFiles = new Map<HTMLElement, string>();
	pdfPathById?: Map<string, string>;
	pdfResolving?: Map<HTMLElement, { id: string; path: string }>;
	pdfStore = new PdfInkStore({
		afterLayout: (start) => {
			this.app.workspace.onLayoutReady(() => {
				if (this.unloaded) return;
				start();
			});
		},
	});
	pdfCalibration = false;
	pageIds = new PageIdIndex();
	ambiguousIds = new Map<string, string[]>();
	pageIdWatchReady = false;
	pendingRecycle = new Map<string, { timer: number; path: string }>();
	declaimTimers = new Map<string, number>();
	declaimedPaths = new Set<string>();
	badPageIds = new Set<string>();
	resolvingDuplicates = new Set<TFile>();

	installEscapeWindows(): {open(win: Window): void; close(win: Window): void} {
		const windows = new Map<Window, {doc: Document; dispose(): void}>();
		let disposed = false;
		const open = (win: Window): void => {
			if (disposed || windows.has(win)) return;
			const doc = win.document;
			const dispose = bindInkEscapeWindow(win, event => {
				if (peelInlineEscapeSelection(doc, event)) return true;
				for (const [root, controller] of this.pdfInk) {
					if (root.ownerDocument === doc && controller.peelEscapeSelection(event)) return true;
				}
				return false;
			});
			windows.set(win, {doc, dispose});
		};
		const close = (win: Window): void => {
			const entry = windows.get(win);
			if (!entry) return;
			entry.dispose();
			windows.delete(win);
			closeInlineInkDocument(entry.doc);
			for (const [root, controller] of [...this.pdfInk]) {
				if (root.ownerDocument !== entry.doc) continue;
				controller.unmount();
				const id = this.pdfIds.get(root);
				this.pdfInk.delete(root);
				this.pdfIds.delete(root);
				this.pdfFiles.delete(root);
				if (id) this.releasePdfId(id);
			}
		};
		open(window);
		this.app.workspace.onLayoutReady(() => {
			if (this.unloaded) return;
			this.app.workspace.iterateAllLeaves(leaf => {
				const win = leaf.view.containerEl.ownerDocument.defaultView;
				if (win) open(win);
			});
		});
		this.register(() => {
			disposed = true;
			for (const entry of windows.values()) entry.dispose();
			windows.clear();
		});
		return {open, close};
	}

	readonly inkTrace = new InkTraceRecorder(
		() => resolveContentTracing(),
		() => {
			const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.();
			return base && this.manifest.dir ? `${base}/${this.manifest.dir}` : null;
		}
	);

	async onload(): Promise<void> {
		await this.onloadDevice();
		this.onloadStore();
		await this.loadSettings();
		this.attachPdfPendingDeletes();

		this.onloadViews();

		this.onloadEmbeds();
		this.onloadNoteChrome();
		this.onloadLiveReload();
		this.registerCommands({ TRACE_UPLOAD_URL, loadedBuild, penInkCommandHost, penToggleNoticeText, platformOs, showPenToggleNotice, showEraserToggleNotice, showLassoToggleNotice, showSpaceToggleNotice, showPanToggleNotice, showMouseInkToggleNotice });


		this.onloadVaultEvents();

		this.onloadWorkspace();
		this.startBoardInk();

		this.onloadFlushAndForeground();

		this.onloadPageIdWatch();
	}

	recordingBadge: HTMLElement | null = null;

	slidesWriter: string | null = null;

	boards: BoardControllers | null = null;
	boardStore: BoardStore | null = null;

	inkFolderMoveInFlight = false;

	booxModeApplied: boolean | undefined;
}

export { HandwritingPlugin };

function platformOs(): string {
	if (Platform.isIosApp) return "ios";
	if (Platform.isAndroidApp) return "android";
	if (Platform.isWin) return "windows";
	if (Platform.isMacOS) return "macos";
	if (Platform.isLinux) return "linux";
	return "unknown";
}

installPluginSettings(HandwritingPlugin.prototype);
installDeleteAllInk(HandwritingPlugin.prototype);
installRecycleOnDelete(HandwritingPlugin.prototype);
installPdfClaims(HandwritingPlugin.prototype);
installPageIdentity(HandwritingPlugin.prototype);
installSnips(HandwritingPlugin.prototype);
installHeaderActions(HandwritingPlugin.prototype);
installRegisterCommands(HandwritingPlugin.prototype);
installRegisterDiagCommands(HandwritingPlugin.prototype);
installRegisterExportCommands(HandwritingPlugin.prototype);
installPluginApply(HandwritingPlugin.prototype);
installPluginLifecycle(HandwritingPlugin.prototype);
installPluginOnload(HandwritingPlugin.prototype);
installPluginOnloadReload(HandwritingPlugin.prototype);
