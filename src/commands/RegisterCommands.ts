import { Command, MarkdownView, Notice, Platform } from "obsidian";
import { picturePicker } from "../images/NoteImageInsert";
import { canInsertBlock, insertHandwritingBlock } from "../blocks/BlockInsert";
import {
	clearGatedCommandActions,
	gatedGeneratedCommands,
	inkColorCommandLabel,
	inkColorNames,
	setGatedCommandAction,
	setRetiredCommandAction,
} from "../CommandPaletteSplit";
import { activeSlidesActions, slidesInkEnabled } from "../slides/SlidesInkSurface";
import { slidesDeckHolds } from "../slides/SlidesPersistence";
import { presentationCommands, requestSlidesAction } from "../slides/SlidesTools";
import { getEraserRadiusPx, getInkSizeMult, getInlineEraserMode, getInlineLassoMode, getInlinePanMode, getInlineSpaceMode, getInlineTool, inkExternallyReloaded, inlineInk, overlayForActiveEditor, refreshAllStrips, refreshPenToolsAll, setInlineEraserMode, setInlineLassoMode, setInlinePanMode, setInlineSpaceMode, setInlineTool } from "../inline/InkOverlay";
import { INK_SIZE_STEPS, nextInkSize } from "../ink/InkSize";
import { nextEraserSize } from "../ink/EraserSize";
import { registerInkPresetCommands } from "../ink/InkPresetCommands";
import { colorsFor, getInkColorHex, HIGHLIGHTER_COLORS, inkColorLabel, nextInkColor } from "../ink/InkColor";
import { routineNoticesVisible } from "../diag/RoutineNotices";
import { mouseInkEnabled, setMouseInk } from "../inline/MouseInk";
import { togglePenOnly } from "../inline/PenOnlyTouch";
import { nextPaperStyle } from "../inline/Paper";
import { markPenSeen, penSeenThisSession, PenToolsMode, penToolsVisible, setPenToolsMode } from "../inline/PenToolsMode";
import type { NoteCanvasChoice } from "../inline/CanvasNoteOverride";
import { PEN_INK_TOGGLE } from "../inline/MobileTools";
import { keyboardOnOff, PenCommandHost, penOnOff, togglePenInput } from "../inline/PenCommand";
import { FORK_COPY_PLACEHOLDER, ForkHost, forkHostFor, refreshForks } from "../persistence/ForkResolution";
import { ForkResolutionModal } from "../persistence/ForkResolutionModal";
import { FIND_INK_WORDS } from "../recover/FindInk";
import { openFindInk } from "../recover/FindInkModal";
import { runDetached } from "../util/Detached";
import { installMethods } from "../inline/InstallMethods";
import type { HandwritingPlugin } from "../main";
import { tl } from "../i18n/tl";

declare module "../main" {
	interface HandwritingPlugin {
		registerCommands(deps: RegisterCommandsDeps): void;
		refreshColourCommandNames(): void;
	}
}

interface RegisterCommandsDeps {
	TRACE_UPLOAD_URL: string;
	loadedBuild: (version: string) => { version: string; sourceCommit: string; sourceTree: string; dirtyStatus: string; verified: boolean };
	penInkCommandHost: PenCommandHost;
	penToggleNoticeText: (on: boolean) => string;
	platformOs: () => string;
	showPenToggleNotice: (message: string) => void;
	showEraserToggleNotice: (message: string) => void;
	showLassoToggleNotice: (message: string) => void;
	showSpaceToggleNotice: (message: string) => void;
	showPanToggleNotice: (message: string) => void;
	showMouseInkToggleNotice: (message: string) => void;
}

	function registerCommands(this: HandwritingPlugin, { TRACE_UPLOAD_URL, loadedBuild, penInkCommandHost, penToggleNoticeText, platformOs, showPenToggleNotice, showEraserToggleNotice, showLassoToggleNotice, showSpaceToggleNotice, showPanToggleNotice, showMouseInkToggleNotice }: RegisterCommandsDeps): void {
		this.addCommand({
			id: "inline-tool-pen",
			name: tl("Keyboard on / off"),
			callback: () => {
				const on = keyboardOnOff(penInkCommandHost);
				if (routineNoticesVisible()) showPenToggleNotice(penToggleNoticeText(on));
			},
		});
		this.addCommand({
			id: "mouse-ink-toggle",
			name: tl("Mouse on / off"),
			callback: () => {
				const on = !mouseInkEnabled();
				setMouseInk(on);
				this.settings.mouseInk = on;
				runDetached(this.persistSettings(), "save the mouse ink setting");
				this.applyMouseInkUiFanout(on);
				showMouseInkToggleNotice(on ? tl("Handwriting: ink") : tl("Handwriting: cursor"));
			},
		});
		this.addCommand({
			id: "resolve-ink-fork",
			name: FORK_COPY_PLACEHOLDER.commandName,
			callback: () => {
				const host: ForkHost = forkHostFor({
					adapter: this.app.vault.adapter,
					store: this.store,
					deviceId: this.installId(),
					pathForNote: (pageId) => this.notePathFor(pageId),
					pathForPdf: async (pageId) => {
						const claimed = (await this.store.readPdfPaths(pageId)) ?? [];
						return claimed.find((p) => this.app.vault.getFileByPath(p) !== null) ?? claimed[claimed.length - 1] ?? null;
					},
					checkNoteRestore: (pageId, toFile) => {
						const block = inlineInk.noteRestoreBlock(pageId, this.resolvingDuplicates, toFile);
						if (block === "damaged") throw new Error("a note on the page is damage-locked");
						if (block === "reading") throw new Error("a note on the page is still read");
						if (block === "claiming") throw new Error("a note on the page is claiming its page id");
						if (block) throw new Error(block);
					},
					pdfRestoreGuard: this.pdfRestoreGuard?.bind(this),
					restoreOpen: async (pageId, data, askBeforeHandOver, handOverPdf) => {
						if (host.pdfPaneBusy?.(pageId) === true) throw new Error("a pane on the PDF is mid-gesture");
						host.checkNoteRestore?.(pageId);
						const path = await inlineInk.restoreRevision(pageId, data);
						if (path) {
							inlineInk.renewHistoryIdentity(path);
							inkExternallyReloaded(path);
							return true;
						}
						const transfer = () => {
							askBeforeHandOver?.();
							const restored = typeof handOverPdf === "function"
								? this.pdfStore.restoreRevision(pageId, data, "guarded")
								: this.pdfStore.restoreRevision(pageId, data);
							if (restored) {
								for (const [root, controller] of this.pdfInk) {
									if (this.pdfIds.get(root) !== pageId) continue;
									controller.forgetHistory();
									controller.refresh();
								}
								if (typeof handOverPdf === "function") return true;
							}
							return false;
						};
						return handOverPdf ? handOverPdf(transfer) : transfer();
					},
					duplicateLocked: (pageId) => inlineInk.duplicateLockedOn(pageId),
					deckHolds: (pageId) => slidesDeckHolds(pageId),
					pdfInkHeld: (pageId, page) =>
						this.pdfStore.generation(pageId) !== null &&
						!this.pdfStore.inkReady(pageId) &&
						!this.pdfStore.damagedLockLosesNothing(pageId, page),
					pdfPaneBusy: (pageId) => {
						for (const [root, controller] of this.pdfInk) if (this.pdfIds.get(root) === pageId && !controller.idle) return true;
						return false;
					},
				});
				runDetached(
					(async () => {
						for (const folder of this.store.inkFolders()) await refreshForks(host, folder);
						new ForkResolutionModal(this.app, host).open();
					})(),
					"open the fork resolution list"
				);
			},
		});
		this.addCommand({
			id: "find-orphaned-ink",
			name: FIND_INK_WORDS.command,
			callback: () => {
				runDetached(openFindInk(this), "open the orphaned ink list");
			},
		});
		for (const command of presentationCommands(
			() => activeSlidesActions(typeof activeDocument === "undefined" ? document : activeDocument),
			(target, action) => requestSlidesAction(this.app, target, action)
		)) this.addCommand(command);
		this.addCommand({
			id: "slides-ink-toggle",
			name: tl("Toggle slides ink"),
			callback: () => {
				const on = !slidesInkEnabled();
				this.settings.slidesInk = on;
				runDetached(this.persistSettings(), "save the slides ink setting");
				this.applySlidesInk(on);
				new Notice(
					on
						? tl("Handwriting: slides ink on (start a presentation, then draw)")
						: tl("Handwriting: slides ink off")
				);
			},
		});
				this.addCommand({
			id: "paper-cycle",
			name: tl("Paper: none / lines / grid / dots"),
			callback: () => {
				const next = nextPaperStyle(this.settings.paperStyle);
				this.settings.paperStyle = next;
				this.applyPaper(next);
				runDetached(this.persistSettings(), "save the paper style");
				if (routineNoticesVisible()) new Notice(`Handwriting: paper ${next}`);
			},
		});
		this.addCommand({
			id: "canvas-note-override-cycle",
			name: tl("Infinite canvas for this note"),
			checkCallback: (checking: boolean) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== "md") return false;
				if (checking) return true;
				const current: NoteCanvasChoice = this.canvasOverride?.choice(file.path) ?? "default";
				this.applyCanvasChoice(file.path, current === "default" ? true : current === true ? false : "default");
				return true;
			},
		});
		this.addCommand({
			id: "toolbar-zoom-bar-toggle",
			name: tl("Toolbar on / off"),
			callback: () => {
				const onScreen = (m: PenToolsMode): boolean => penToolsVisible(m, Platform.isMobileApp, penSeenThisSession());
				const hidden = !onScreen(this.settings.penTools);
				const remembered = this.settings.barsRestore?.penTools;
				const next: PenToolsMode = hidden ? (remembered && onScreen(remembered) ? remembered : "show") : "hide";
				this.settings.barsRestore = hidden
					? null
					: { penTools: this.settings.penTools, noteZoomControls: this.settings.noteZoomControls };
				this.settings.penTools = next;
				setPenToolsMode(next);
				refreshPenToolsAll();
				runDetached(this.persistSettings(), "save the toolbar visibility");
				if (routineNoticesVisible()) new Notice(`Handwriting: toolbar ${next === "hide" ? "off" : "on"}`);
			},
		});
		this.addCommand({
			id: "pen-only-toggle",
			name: tl("Toggle pen only mode on / off"),
			callback: () => {
				togglePenOnly();
			},
		});
		this.addCommand({
			id: "insert-block",
			name: tl("Insert handwriting block"),
			checkCallback: (checking: boolean) => {
				const view = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (!canInsertBlock(view)) return false;
				if (!checking) runDetached(insertHandwritingBlock(this, view), "insert a handwriting block");
				return true;
			},
		});
		this.addCommand({
			id: "insert-picture",
			name: tl("Insert image"),
			editorCheckCallback: (checking, editor, info) => {
				const pick = picturePicker(info.file && overlayForActiveEditor(editor, info.file), inlineInk);
				if (!checking) pick?.();
				return !!pick;
			},
		});
		clearGatedCommandActions();
		this.gatedCommandDefs.clear();
		setRetiredCommandAction(PEN_INK_TOGGLE, () => {
			const on = togglePenInput(penInkCommandHost);
			if (routineNoticesVisible()) showPenToggleNotice(penToggleNoticeText(on));
		});
		setRetiredCommandAction("inline-tool-pen", () => {
			const on = penOnOff(penInkCommandHost);
			if (routineNoticesVisible()) showPenToggleNotice(penToggleNoticeText(on));
		});
		const addGatedCommand = (cmd: Command): void => {
			this.gatedCommandDefs.set(cmd.id, { ...cmd });
			if (this.settings.colorSizeCommands) this.addCommand(cmd);
			else if (cmd.callback) setGatedCommandAction(cmd.id, cmd.callback);
		};
		addGatedCommand({
			id: "inline-tool-eraser",
			name: tl("Toggle eraser on / off"),
			callback: () => {
				const on = !getInlineEraserMode();
				setInlineEraserMode(on);
				this.enterTipMode(on);
				if (routineNoticesVisible()) showEraserToggleNotice(on ? "Handwriting: eraser" : this.tipModeOffNotice());
			},
		});
		addGatedCommand({
			id: "inline-tool-lasso",
			name: tl("Toggle lasso on / off"),
			callback: () => {
				const on = !getInlineLassoMode();
				setInlineLassoMode(on);
				this.enterTipMode(on);
				if (routineNoticesVisible()) showLassoToggleNotice(on ? "Handwriting: lasso" : this.tipModeOffNotice());
			},
		});
		addGatedCommand({
			id: "inline-tool-space",
			name: tl("Toggle insert space on / off"),
			callback: () => {
				const on = !getInlineSpaceMode();
				setInlineSpaceMode(on);
				this.enterTipMode(on);
				if (routineNoticesVisible()) showSpaceToggleNotice(on ? "Handwriting: insert space" : this.tipModeOffNotice());
			},
		});
		addGatedCommand({
			id: "inline-tool-pan",
			name: tl("Toggle pan on / off"),
			callback: () => {
				const on = !getInlinePanMode();
				setInlinePanMode(on);
				this.enterTipMode(on);
				if (routineNoticesVisible()) showPanToggleNotice(on ? "Handwriting: pan" : this.tipModeOffNotice());
			},
		});
		addGatedCommand({
			id: "eraser-size-cycle",
			name: tl("Eraser size: next"),
			callback: () => {
				const next = nextEraserSize(getEraserRadiusPx());
				runDetached(this.setEraserSize(next.radiusPx, next.name), "save the eraser size", () =>
					new Notice(tl("Handwriting: the eraser size changed, but the setting could not be saved"))
				);
			},
		});
		registerInkPresetCommands({ addCommand: addGatedCommand });
		for (const step of INK_SIZE_STEPS) {
			addGatedCommand({
				id: `ink-size-${step.name}`,
				name: tl("Ink size: {name}", { name: step.name }),
				callback: () => {
					runDetached(this.setInkSize(step.mult, step.name), "save the ink size", () =>
						new Notice(tl("Handwriting: the ink size changed, but the setting could not be saved."))
					);
				},
			});
		}
		addGatedCommand({
			id: "ink-size-cycle",
			name: tl("Ink size: next"),
			callback: () => {
				const next = nextInkSize(getInkSizeMult(getInlineTool()));
				runDetached(this.setInkSize(next.mult, next.name), "save the ink size", () =>
					new Notice(tl("Handwriting: the ink size changed, but the setting could not be saved"))
				);
			},
		});
		{
			const names = inkColorNames();
			{
				for (const name of names) {
					addGatedCommand({
						id: `ink-color-${name}`,
						name: tl("Ink color: {inkColorCommandLabel}", { inkColorCommandLabel: inkColorCommandLabel(name) }),
						callback: () => {
							const tool = getInlineTool();
							const choice = colorsFor(tool).find((c) => c.name === name);
							if (!choice) {
								new Notice(
									tl("Handwriting: the {tool} has no {name}. Its colors are {colorsFor}.", { tool, name, colorsFor: colorsFor(tool)
										.map((c) => c.name)
										.join(", ") })
								);
								return;
							}
							this.pickUpNib(tool);
							runDetached(this.setInkColor(tool, choice.hex, choice.title ?? choice.name), "save the ink color", () =>
								new Notice(tl("Handwriting: the ink color changed, but the setting could not be saved."))
							);
						},
					});
				}
				for (const [i, c] of HIGHLIGHTER_COLORS.entries()) {
					addGatedCommand({
						id: `highlighter-color-${c.name}`,
						name: tl("Highlighter color: {inkColorLabel}", { inkColorLabel: inkColorLabel("highlighter", i) }),
						callback: () => {
							const slot = colorsFor("highlighter")[i]!;
							this.pickUpNib("highlighter");
							runDetached(this.setInkColor("highlighter", slot.hex, slot.title ?? slot.name), "save the ink color", () =>
								new Notice(tl("Handwriting: the ink color changed, but the setting could not be saved."))
							);
						},
					});
				}
			}
		}
		this.registerExportSelectionCommands();
		addGatedCommand({
			id: "ink-color-cycle",
			name: tl("Ink color: next"),
			callback: () => {
				const tool = getInlineTool();
				const next = nextInkColor(tool, getInkColorHex(tool));
				this.pickUpNib(tool);
				runDetached(this.setInkColor(tool, next.hex, next.title ?? next.name), "save the ink color", () =>
					new Notice(tl("Handwriting: the ink color changed, but the setting could not be saved"))
				);
			},
		});
		addGatedCommand({
			id: "highlighter-color-cycle",
			name: tl("Highlighter color: next"),
			callback: () => {
				const next = nextInkColor("highlighter", getInkColorHex("highlighter"));
				this.pickUpNib("highlighter");
				runDetached(this.setInkColor("highlighter", next.hex, next.title ?? next.name), "save the ink color", () =>
					new Notice(tl("Handwriting: the ink color changed, but the setting could not be saved"))
				);
			},
		});
		addGatedCommand({
			id: "pen-color-cycle",
			name: tl("Pen color: next"),
			callback: () => {
				const next = nextInkColor("pen", getInkColorHex("pen"));
				this.pickUpNib("pen");
				runDetached(this.setInkColor("pen", next.hex, next.title ?? next.name), "save the ink color", () =>
					new Notice(tl("Handwriting: the ink color changed, but the setting could not be saved"))
				);
			},
		});
		this.addCommand({
			id: "inline-tool-highlighter",
			name: tl("Highlighter"),
			callback: () => {
				markPenSeen();
				refreshPenToolsAll();
				setInlineTool("highlighter");
				setInlineEraserMode(false);
				setInlineLassoMode(false);
				setInlineSpaceMode(false);
				setInlinePanMode(false);
				refreshAllStrips();
				if (routineNoticesVisible()) new Notice("Handwriting: highlighter");
			},
		});
		this.registerDiagCommands({ TRACE_UPLOAD_URL, loadedBuild, platformOs });
	}

	function refreshColourCommandNames(this: HandwritingPlugin): void {
		const live = new Map(gatedGeneratedCommands().map((c) => [c.id, c.name]));
		const registered = new Set(this.registeredGatedCommandIds());
		for (const [id, def] of this.gatedCommandDefs) {
			if (!id.startsWith("ink-color-") && !id.startsWith("highlighter-color-")) continue;
			const name = live.get(id);
			if (name === undefined || name === def.name) continue;
			def.name = name;
			if (registered.has(id)) this.addCommand({ ...def });
		}
	}

export function installRegisterCommands(proto: HandwritingPlugin): void {
	installMethods(proto, {
		registerCommands,
		refreshColourCommandNames,
	});
}
