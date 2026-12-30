import { Command, Notice, Platform, TFile } from "obsidian";
import { clearGatedCommandAction, gatedCommandActionIds, planGatedCommands, setGatedCommandAction } from "./CommandPaletteSplit";
import { setSlidesInk } from "./slides/SlidesInkSurface";
import { getInlineTool, hidePenCursorsEverywhere, inlineInk, inlineReloadBindings, refreshAllStrips, refreshPenToolsAll, setEraserRadiusPx, setInkSizeMult, setInlineEraserMode, setInlineLassoMode, setInlinePanMode, setInlineSpaceMode, setInlineTool } from "./inline/InkOverlay";
import { clampInkSize } from "./ink/InkSize";
import { clampEraserRadius } from "./ink/EraserSize";
import { consumeHintLagMs, discardHintSamples } from "./ink/LatencyEstimate";
import { noteLag, resetEinkHintProgress } from "./ink/EinkHint";
import { setInkColorHex } from "./ink/InkColor";
import { routineNoticesVisible } from "./diag/RoutineNotices";
import { armMouseInkQuietly, consumeMousePutDown, mouseInkEnabled } from "./inline/MouseInk";
import { paperClass, PaperStyle } from "./inline/Paper";
import { InkTool } from "./ink/Stroke";
import { clearPenHardwareSeen, markPenSeen, penSeenThisSession } from "./inline/PenToolsMode";
import { normalizeFoldOrder, setStripFoldOrder, setToolbarBlocks } from "./inline/MobileTools";
import { normalizeToolbarBlocks, type ToolbarBlocks } from "./inline/MobileToolsButtons";
import { runDetached } from "./util/Detached";
import { blockNotice } from "./view/Notices";
import { installMethods } from "./inline/InstallMethods";
import type { HandwritingPlugin } from "./main";
import { tl } from "./i18n/tl";

const PAGE_GUIDES_OFF_CLASS = "handwriting-page-guides-off";

declare module "./main" {
	interface HandwritingPlugin {
		pickUpNib(tool: InkTool): void;
		setInkColor(tool: InkTool, hex: string, name: string): Promise<void>;
		setInkSize(mult: number, name: string): Promise<void>;
		setEraserSize(radiusPx: number, name: string): Promise<void>;
		enterTipMode(on: boolean): void;
		applyStripFoldOrder(order: readonly string[]): void;
		applyToolbarBlocks(blocks: ToolbarBlocks | null): void;
		applyMouseInkUiFanout(on: boolean): void;
		tipModeOffNotice(): string;
		armTipModeInput(): boolean;
		applySlidesInk(on: boolean): void;
		applyPaper(style: PaperStyle, guidesOff?: boolean): void;
		applyPaperTo(doc: Document, style: PaperStyle, guidesOff?: boolean): void;
		reloadPanesHidden(mainDoc: { hidden: boolean }): boolean;
		applyStatusBarVisibility(): void;
		registeredGatedCommandIds(): string[];
		appCommandRegistry(): { removeCommand?(id: string): void } | undefined;
		gatedCommandRemovalAvailable(): boolean;
		removeGatedCommand(id: string): void;
		applyGatedCommandRegistration(): void;
		showScribbleHintIfDue(): void;
		checkEinkHint(): void;
	}
}


	function pickUpNib(this: HandwritingPlugin, tool: InkTool): void {
		markPenSeen();
		refreshPenToolsAll();
		setInlineTool(tool);
		setInlineEraserMode(false);
		setInlineLassoMode(false);
		setInlineSpaceMode(false);
		setInlinePanMode(false);
	}

	async function setInkColor(this: HandwritingPlugin, tool: InkTool, hex: string, name: string): Promise<void> {
		this.settings.inkColors[tool] = setInkColorHex(tool, hex);
		refreshAllStrips();
		await this.persistSettings();
		if (routineNoticesVisible()) new Notice(`Handwriting: ${tool} ${name}`);
	}

	async function setInkSize(this: HandwritingPlugin, mult: number, name: string): Promise<void> {
		const tool = getInlineTool();
		setInkSizeMult(tool, mult);
		this.settings.inkSizes[tool] = clampInkSize(mult, tool);
		await this.persistSettings();
		if (routineNoticesVisible()) new Notice(`Handwriting: ${tool} size ${name}`);
	}

	async function setEraserSize(this: HandwritingPlugin, radiusPx: number, name: string): Promise<void> {
		setEraserRadiusPx(radiusPx);
		this.settings.eraserRadiusPx = clampEraserRadius(radiusPx);
		await this.persistSettings();
		if (routineNoticesVisible()) new Notice(`Handwriting: eraser ${name}`);
	}


	function enterTipMode(this: HandwritingPlugin, on: boolean): void {
		if (on) this.armTipModeInput();
		markPenSeen();
		refreshPenToolsAll();
	}

	function applyStripFoldOrder(this: HandwritingPlugin, order: readonly string[]): void {
		const next = normalizeFoldOrder(order);
		this.settings.stripFoldOrder = next;
		setStripFoldOrder(next);
		runDetached(this.persistSettings(), "save the toolbar fold order");
	}

	function applyToolbarBlocks(this: HandwritingPlugin, blocks: ToolbarBlocks | null): void {
		const next = normalizeToolbarBlocks(blocks);
		this.settings.toolbarBlocks = next;
		setToolbarBlocks(next);
		runDetached(this.persistSettings(), "save the toolbar buttons");
	}

	function applyMouseInkUiFanout(this: HandwritingPlugin, on: boolean): void {
		if (on) {
			markPenSeen();
			refreshPenToolsAll();
		} else {
			clearPenHardwareSeen();
		}
		refreshAllStrips();
		if (!on) hidePenCursorsEverywhere();
	}

	function tipModeOffNotice(this: HandwritingPlugin): string {
		return consumeMousePutDown() ? "Handwriting: cursor" : `Handwriting: ${getInlineTool()}`;
	}

	function armTipModeInput(this: HandwritingPlugin): boolean {
		if (mouseInkEnabled() || penSeenThisSession()) return false;
		armMouseInkQuietly();
		markPenSeen();
		refreshPenToolsAll();
		return true;
	}

	function applySlidesInk(this: HandwritingPlugin, on: boolean): void {
		if (on) this.startSlidesInk();
		else {
			setSlidesInk(false);
			if (this.slidesWriter) this.store.retireWriter(this.slidesWriter);
			this.slidesWriter = null;
		}
	}

	function applyPaper(this: HandwritingPlugin, style: PaperStyle, guidesOff = this.settings?.pageGuides === false): void {
		const docs = new Set<Document>([document]);
		this.app.workspace.iterateAllLeaves((leaf) => {
			docs.add(leaf.view.containerEl.ownerDocument);
		});
		for (const doc of docs) this.applyPaperTo(doc, style, guidesOff);
		this.notePaper?.refresh();
	}

	function applyPaperTo(this: HandwritingPlugin, doc: Document, style: PaperStyle, guidesOff = this.settings?.pageGuides === false): void {
		doc.body.classList.remove(
			"handwriting-paper-lines",
			"handwriting-paper-grid",
			"handwriting-paper-dots"
		);
		const cls = paperClass(style);
		if (cls) doc.body.classList.add(cls);
		if (guidesOff) doc.body.classList.add(PAGE_GUIDES_OFF_CLASS);
		else doc.body.classList.remove(PAGE_GUIDES_OFF_CLASS);
	}

	function reloadPanesHidden(this: HandwritingPlugin, mainDoc: { hidden: boolean }): boolean {
		const docs = new Set<{ hidden: boolean }>([mainDoc]);
		for (const binding of inlineReloadBindings()) {
			const doc = (binding.attachment as { ownerDocument?: Document }).ownerDocument;
			if (doc) docs.add(doc);
		}
		for (const root of this.pdfInk.keys()) if (root.ownerDocument) docs.add(root.ownerDocument);
		for (const doc of docs) if (!doc.hidden) return false;
		return true;
	}

	function applyStatusBarVisibility(this: HandwritingPlugin): void {
		if (!this.settings.hideStatusBarOnInkedNotes) {
			document.body.classList.remove("handwriting-active-page");
			return;
		}
		const ws = this.app.workspace;
		const mainLeaf = ws.rootSplit ? ws.getMostRecentLeaf(ws.rootSplit) : null;
		const file = ws.rootSplit ? (mainLeaf?.view as { file?: TFile | null } | undefined)?.file ?? null : ws.getActiveFile();
		const path = file && file.extension === "md" ? file.path : null;
		const presence = path ? inlineInk.inkPresence(path) : "none";
		if (presence !== "unknown") document.body.classList.toggle("handwriting-active-page", presence === "ink");
		if (path && presence === "unknown" && this.statusBarReadFor !== path) {
			this.statusBarReadFor = path;
			void inlineInk
				.ensureLoaded(path)
				.then(() => {
					if (!this.unloaded && this.app.workspace.getActiveFile()?.path === path) this.applyStatusBarVisibility();
				})
				.finally(() => {
					if (this.statusBarReadFor === path) this.statusBarReadFor = null;
				});
		}
	}

	function registeredGatedCommandIds(this: HandwritingPlugin): string[] {
		const mirrored = new Set(gatedCommandActionIds());
		return [...this.gatedCommandDefs.keys()].filter((id) => !mirrored.has(id));
	}

	function appCommandRegistry(this: HandwritingPlugin): { removeCommand?(id: string): void } | undefined {
		return (this.app as unknown as { commands?: { removeCommand?(id: string): void } }).commands;
	}

	function gatedCommandRemovalAvailable(this: HandwritingPlugin): boolean {
		if (typeof this.removeCommand === "function") return true;
		return typeof this.appCommandRegistry()?.removeCommand === "function";
	}

	function removeGatedCommand(this: HandwritingPlugin, id: string): void {
		if (typeof this.removeCommand === "function") this.removeCommand(id);
		const registry = this.appCommandRegistry();
		if (typeof registry?.removeCommand === "function") {
			registry.removeCommand(`${this.manifest.id}:${id}`);
		}
	}

	function applyGatedCommandRegistration(this: HandwritingPlugin): void {
		const plan = planGatedCommands({
			registered: this.registeredGatedCommandIds(),
			mirrored: gatedCommandActionIds(),
			want: this.settings.colorSizeCommands,
			canRemove: this.gatedCommandRemovalAvailable(),
			ids: this.gatedCommandDefs.keys(),
		});
		for (const id of plan.toRegister) {
			const cmd = this.gatedCommandDefs.get(id);
			if (!cmd) continue;
			const fresh: Command = { ...cmd };
			this.addCommand(fresh);
		}
		for (const id of plan.toMirror) {
			const run = this.gatedCommandDefs.get(id)?.callback;
			if (run) setGatedCommandAction(id, run);
		}
		for (const id of plan.toUnmirror) clearGatedCommandAction(id);
		for (const id of plan.toRemove) this.removeGatedCommand(id);
	}

	function showScribbleHintIfDue(this: HandwritingPlugin): void {
		if (!Platform.isIosApp || !Platform.isTablet || this.settings.scribbleHintOffered) {
			return;
		}
		blockNotice(
			tl("IPAD USERS ONLY\n\nif you are seeing black ink 'lift' up off the page and ink is disappearing\n\nturn off scribble > iPad settings > Apple pencil > scribble toggle off\n\n- alan :)"),
			0
		);
		this.settings.scribbleHintOffered = true;
		this.saveSettingsNow();
	}

	function checkEinkHint(this: HandwritingPlugin): void {
		if (this.settings.booxMode) {
			discardHintSamples();
			resetEinkHintProgress();
			return;
		}
		if (this.settings.einkHintOffered) {
			discardHintSamples();
			return;
		}
		if (!noteLag(consumeHintLagMs())) return;
		new Notice(
			createFragment((f) => {
				f.createDiv({ text: tl("IF YOU ARE ON BOOX") });
				f.createDiv({ text: tl("try the boox toggle in handwriting settings") });
				f.createDiv({ text: tl("-alan :)") });
			}),
			0
		);
		this.settings.einkHintOffered = true;
		this.saveSettingsNow();
	}

export function installPluginApply(proto: HandwritingPlugin): void {
	installMethods(proto, {
		pickUpNib,
		setInkColor,
		setInkSize,
		setEraserSize,
		enterTipMode,
		applyStripFoldOrder,
		applyToolbarBlocks,
		applyMouseInkUiFanout,
		tipModeOffNotice,
		armTipModeInput,
		applySlidesInk,
		applyPaper,
		applyPaperTo,
		reloadPanesHidden,
		applyStatusBarVisibility,
		registeredGatedCommandIds,
		appCommandRegistry,
		gatedCommandRemovalAvailable,
		removeGatedCommand,
		applyGatedCommandRegistration,
		showScribbleHintIfDue,
		checkEinkHint,
	});
}
