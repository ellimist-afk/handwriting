import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { InkTool } from "../ink/Stroke";
import { Platform } from "obsidian";
import { getPenToolsMode, onPenToolsChanged, penSeenThisSession, penToolsVisible } from "../inline/PenToolsMode";
import { deviceHasTouch } from "../inline/DeviceInput";
import { getInkColorHex } from "../ink/InkColor";
import { armMouseInkQuietlyEverywhere, getInkSizeMult, getInlineTool, penReticleEnabled, pickStripColor, releaseMouseInkQuietlyEverywhere } from "../inline/InkOverlay";
import { applyInkSize, applyToolbarPlacement, commitEraserRadius, getEraserRadiusPx, getEraserWholeStrokes, getInlineEraserMode, getInlineLassoMode, getInlinePanMode, getInlineSpaceMode, getToolbarCorner, persistEraserModeNow, setEraserRadiusPx, setEraserWholeStrokes, setInkSizeMult } from "../inline/InkOverlay";
import { mouseInkEnabled } from "../inline/MouseInk";
import { penInkEnabled } from "../inline/PenInk";
import { MobileTools, type MobileToolsHost } from "../inline/MobileTools";
import { clipboardSize } from "../inline/InkClipboard";
import { colorsFor } from "../ink/InkColor";
import { applyInkPreset, forgetInkPreset, inkPresetsFor, starInkPreset } from "../ink/InkPresets";
import { installMethods } from "../inline/InstallMethods";
import type { PdfInkController } from "./PdfInkController";
import { landWaitingPastes } from "./PdfInkSelection";
import { joinPdfViewList } from "./PdfViewList";

declare module "./PdfInkController" {
	interface PdfInkController {
		ensureTools(): void;
		ensureToolsInner(): void;
		buildTools(): void;
		followPagePanel(): void;
		stripExec(id: string): void;
		refreshStrip(): void;
		mount(): void;
		unmount(): void;
		forgetHistory(): void;
	}
}


	function ensureTools(this: PdfInkController): void {
		try {
			this.ensureToolsInner();
		} catch (err) {
			console.error("[handwriting] pdf pen tools strip failed to mount", err);
		}
	}

	function ensureToolsInner(this: PdfInkController): void {
		const want =
			this.mounted &&
			penToolsVisible(getPenToolsMode(), Platform.isMobileApp, penSeenThisSession());
		if (want && this.tools?.stale()) {
			this.tools.destroy();
			this.tools = null;
		}
		if (want === (this.tools !== null)) return;
		if (!want) {
			this.tools?.destroy();
			this.tools = null;
			return;
		}
		this.buildTools();
	}

	function buildTools(this: PdfInkController): void {
		this.tools = new MobileTools(this.root, {
			mouseInkOn: () => mouseInkEnabled(),
			recordingOn: () => diagnosticsEnabled(),
			armMouseInkQuietly: () => armMouseInkQuietlyEverywhere(),
			disarmMouseInkQuietly: () => releaseMouseInkQuietlyEverywhere(),
			toast: (message) => this.notify(message),
			exec: (id) => this.stripExec(id),
			activeTool: () => getInlineTool(),
			setPlacement: (corner) => applyToolbarPlacement(corner),
			eraserOn: () => getInlineEraserMode(),
			eraserWholeStroke: () => getEraserWholeStrokes(),
			setEraserWholeStroke: (on) => {
				setEraserWholeStrokes(on);
				persistEraserModeNow(on);
			},
			lassoOn: () => getInlineLassoMode(),
			spaceOn: () => getInlineSpaceMode(),
			panOn: () => getInlinePanMode(),
			toolColor: (tool) => getInkColorHex(tool as InkTool),
			eraserRadiusPx: () => getEraserRadiusPx(),
			setEraserRadiusPx: (px, commit) => {
				setEraserRadiusPx(px);
				if (commit) commitEraserRadius();
			},
			canUndo: () => this.history.depth.done > 0,
			canRedo: () => this.history.depth.undone > 0,
			canPasteInk: () => clipboardSize() > 0 && this.documentId() !== null,
			hasInkSelection: () => this.hasSelection,
			...pdfSelectionColour(this),
			paletteFor: (tool) => colorsFor(tool as InkTool),
			pickColor: (name, hex) => pickStripColor(name, hex),
			presetsFor: (tool) => inkPresetsFor(tool as InkTool),
			applyPreset: (tool, index) => applyInkPreset(tool as InkTool, index),
			starPreset: (tool) => starInkPreset(tool as InkTool),
			forgetPreset: (tool, index) => forgetInkPreset(tool as InkTool, index),
			inkSizeMult: (tool) => getInkSizeMult(tool as InkTool),
			setInkSizeMult: (tool, mult, commit) => {
				if (commit) applyInkSize(tool as InkTool, mult);
				else setInkSizeMult(tool as InkTool, mult);
			},
			setEditorFocus: () => {},
			penInksHere: () => penInkEnabled(),
			hasTouch: () => deviceHasTouch(),
		});
		this.tools.setCorner(getToolbarCorner());
		this.followPagePanel();
	}

	function followPagePanel(this: PdfInkController): void {
		const panel = this.root.querySelector?.<HTMLElement>(".pdf-content-container > .pdf-sidebar-container");
		if (!this.tools || (!panel && !this.tools.panelTold)) return;
		const { left } = this.root.getBoundingClientRect();
		const box = panel?.getBoundingClientRect();
		this.tools.keepRightOf(box && box.left < left + 1 ? Math.max(0, box.right - left) : 0);
		this.win.cancelAnimationFrame(this.panelFrame);
		if (panel?.getAnimations().length) this.panelFrame = this.win.requestAnimationFrame(() => this.followPagePanel());
	}

	function stripExec(this: PdfInkController, id: string): void {
		if (id === "editor:undo" || id === "editor:redo") {
			this.historyStep(id === "editor:redo");
			return;
		}
		if (id === "handwriting:delete-selected-ink") {
			this.deleteSelectionCommand();
			return;
		}
		if (id === "handwriting:copy-selected-ink") {
			this.copySelection();
			return;
		}
		if (id === "handwriting:cut-selected-ink") {
			this.cutSelectionCommand();
			return;
		}
		if (id === "handwriting:paste-ink") {
			this.pasteFromClipboard();
			return;
		}
		this.exec(id);
	}

	function refreshStrip(this: PdfInkController): void {
		this.tools?.setCorner(getToolbarCorner());
		this.tools?.refresh();
		this.textBar()?.toolMaybeChanged();
		if (!penReticleEnabled()) this.hideCursor();
	}

	function mount(this: PdfInkController): void {
		this.mounted = true;
		this.unwatchPenTools?.();
		this.unwatchPenTools = onPenToolsChanged(() => this.ensureTools());
		this.disposers.push(joinPdfViewList(this));
		this.ensureTools();
		const mo = new MutationObserver((mutations) => {
			this.putBackTaken(mutations);
			const records = mutations.filter((m) => !this.isOwnMutation(m));
			if (records.length === 0) return;
			this.invalidateProbe();
			const turn = this.viewTurn();
			const turned = turn !== null && turn !== 0;
			if (turned) for (const pageNumber of this.pageSize.keys()) this.rotated.add(pageNumber);
			if (turn === 0) for (const pageNumber of this.warnedRotated) if (!this.rotated.has(pageNumber)) this.warnedRotated.delete(pageNumber);
			const frame = this.frame;
			if (frame && !this.idle) {
				const el = this.pageElement(frame.scroller, this.strokePageNumber);
				const box = frame.boxes.find((b) => b.pageNumber === this.strokePageNumber);
				if (turned || (el && box && Math.abs(el.clientWidth - box.widthPx) > 1)) {
					this.clearSnapPreview();
					this.penUp();
				}
			}
			if (this.inkedPageShownBare(records)) this.syncShownBare();
			else this.scheduleThrottled();
			if (!this.boundScroller?.isConnected || records.some(({ target }) => (target as Element).matches(".pdf-content-container, .pdf-sidebar-container"))) this.followPagePanel();
		});
		mo.observe(this.root, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["style", "width", "height", "class", "data-main-rotation", "data-view"],
		});
		this.disposers.push(() => mo.disconnect());

		this.disposers.push(() => {
			this.router?.dispose();
			this.ro?.disconnect();
			this.boundScroller?.removeEventListener("scroll", this.onScroll);
		});

		this.root.addEventListener("keydown", this.handleKeyDown, { capture: true });
		this.disposers.push(() =>
			this.root.removeEventListener("keydown", this.handleKeyDown, { capture: true })
		);
		this.root.addEventListener("paste", this.handlePaste, { capture: true });
		this.disposers.push(() =>
			this.root.removeEventListener("paste", this.handlePaste, { capture: true })
		);
		this.disposers.push(this.mountTextBar());

		this.schedule();
	}

	function unmount(this: PdfInkController): void {
		this.router?.finishActiveStroke();
		this.flushEditFrame(false);
		landWaitingPastes(this, false);
		this.persistLive();
		this.emptyPageNotice.forgetAll();
		this.claimedPages.clear();
		this.mounted = false;
		this.releaseFocusBinding();
		this.unwatchPenTools?.();
		this.unwatchPenTools = null;
		this.palmShield.dispose();
		this.pinchBridge.dispose();
		if (this.trailingSync !== null) {
			this.win.clearTimeout(this.trailingSync);
			this.trailingSync = null;
		}
		for (const d of this.disposers) d();
		this.disposers = [];
		this.router = null;
		this.resetGestureState();
		this.history.clear();
		this.tools?.destroy();
		this.tools = null;
		this.dropOverlays();
		this.boundScroller = null;
		this.cursorScroller = null;
		this.band = null;
	}

	function forgetHistory(this: PdfInkController): void {
		this.pinchBridge.forgetSettle();
		if (this.router?.abandonActiveStroke()) this.strokeAbandoned();
		this.history.clear();
		this.pageSize.clear();
		this.rotated.clear();
		this.warnedRotated.clear();
		this.resetGestureState();
		this.liveDirty = false;
		this.warnedNoId = false;
		this.warnedInkNotReady = false;
	}

export function pdfSelectionColour(
	controller: PdfInkController
): Pick<MobileToolsHost, "strokeSelected" | "recolourSelected" | "inkGestureLive"> {
	return {
		strokeSelected: () => controller.hasSelection,
		recolourSelected: (tool, hex) => {
			landWaitingPastes(controller);
			return controller.recolourInk(controller.selected, tool as InkTool, hex);
		},
		inkGestureLive: () => !controller.idle,
	};
}

export function installPdfTools(proto: PdfInkController): void {
	installMethods(proto, {
		ensureTools,
		ensureToolsInner,
		buildTools,
		followPagePanel,
		stripExec,
		refreshStrip,
		mount,
		unmount,
		forgetHistory,
	});
}
