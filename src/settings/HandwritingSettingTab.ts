import { App, ButtonComponent, ColorComponent, ExtraButtonComponent, Notice, Platform, PluginSettingTab, Setting, SettingDefinitionItem, type SettingGroup } from "obsidian";
import { gatedCommands, type PaletteCommand } from "../CommandPaletteSplit";
import { applyToolbarPlacement, refreshPenToolsAll, refreshAllStrips, repaintAllInkOverlays, setScribbleErase, setShapeSnap } from "../inline/InkOverlay";
import { setAutoAttach } from "../inline/AutoAttach";
import { refreshInkTheme, setInkExportReadability, setInkReadableOnScreen, setInkThemeAdaptation } from "../ink/InkTheme";
import { colorsFor, defaultColorsFor, getInkColorHex, setInkColorHex, setInkPalette, setInkPaletteSlot } from "../ink/InkColor";
import { paletteSlots } from "./SettingsModel";
import { diagnosticsEnabled } from "../diag/DiagSwitch";
import { normalizePaperStyle } from "../inline/Paper";
import { setRegularNoteZoomEnabled, setScrollExpansionEnabled } from "../inline/InkOverlay";
import { InkTool } from "../ink/Stroke";
import { normalizeExportPage, normalizePdfPageAssumption } from "../ink/InkPdf";
import { embedInkRepaintAll } from "../inline/EmbedInk";
import { normalizePenToolsMode, setPenToolsMode } from "../inline/PenToolsMode";
import {
	normalizeNoteZoomControlsMode,
	normalizeRegularNoteZoomBarMode,
	setNoteZoomControlsMode,
	setRegularNoteZoomBarMode,
	setZoomBarCanvasEnabled,
} from "../inline/NoteZoomControlsMode";
import { refreshNoteZoomControlsAll } from "../inline/MobileTools";
import { FoldOrderControl, previewStripHost } from "../inline/FoldOrderControl";
import { runDetached } from "../util/Detached";
import { DEFAULT_INK_FOLDER, inkFolderSyncs, SYNCED_INK_FOLDER } from "../persistence/InkFolder";
import { TOOLBAR_CORNER_LABELS, normalizeToolbarCorner, previewCornerFor } from "../inline/ToolbarCorner";
import { choicesOf, inReadingOrder, renderPicture } from "./SettingsPictures";
import { resetPressureCalibration } from "../ink/PressureGain";
import { airSwitchEnabled, saveAirSwitch, saveSideButtonErases, sideButtonErasesEnabled } from "../inline/TipMode";
import { penOnlyEnabled, setPenOnly } from "../inline/PenOnlyTouch";
import type HandwritingPlugin from "../main";
import type { HandwritingSettings } from "../main";
import { tl } from "../i18n/tl";
import { askAutoSvgCopy } from "./AutoSvgCopyAsk";
import { UPDATE_ROW_CLS, updatePreferencesChanged } from "../update/UpdateNotice";

export const SCRIBBLE_ERASE_SHIPS = false;

export const AUTO_ATTACH_SHIPS = true;

export const AUTO_SVG_COPY_SHIPS = false;

export const SYNC_ALL_TYPES_HINT =
	tl("Obsidian Sync users: you must also turn on \"Sync all other types\" in Obsidian Sync's settings.");

export const EXPORT_PAGE_NAME = tl("Color of page background in exports");
export const EXPORT_PAGE_DESC = tl("Use a white or dark background for the handwriting-only PDF export and note snips. Default automatic.");
export const EXPORT_PAGE_WHITE = tl("White");
export const EXPORT_PAGE_DARK_LABEL = tl("Dark");
export const EXPORT_PAGE_THEME = tl("Automatic");

type SettingKey = keyof HandwritingSettings;

type LegacySettingControl =
	| { type: "toggle"; key: SettingKey; disabled?: boolean | (() => boolean) }
	| { type: "dropdown"; key: SettingKey; options: Readonly<Record<string, string>>; disabled?: boolean | (() => boolean) }
	| { type: "text" | "textarea" | "number" | "file" | "folder" | "slider" | "color" };

type LegacySettingItem =
	| { type: "page"; name: string; items?: readonly LegacySettingItem[] }
	| { type: "group" | "list"; heading?: string; cls?: string; items?: readonly LegacySettingItem[] }
	| {
		name: string;
		desc?: string | DocumentFragment;
		render?: (setting: Setting, group: SettingGroup) => void | (() => void);
		control?: LegacySettingControl;
	};

const SUPPORT_LINE = tl("Handwriting is free. i still work on it almost every night. if you want,");

const SETTINGS_DIVISIONS = ["toolbar", "zoom", "colors", "page", "files", "storage", "modes", "ink", "pen", "commands", "developer"] as const;

export const SETTINGS_LABEL_CLS = "handwriting-settings-label";

export interface GatedCommandGroup {
	readonly label: string;
	readonly ids: readonly string[];
	readonly names: readonly string[];
}

const GATED_GROUPS: ReadonlyArray<{ label: string; holds: (id: string) => boolean }> = [
	{ label: tl("Tool toggles"), holds: (id) => id.startsWith("inline-tool-") },
	{ label: tl("Cycles"), holds: (id) => id.endsWith("-cycle") },
	{ label: tl("Ink size"), holds: (id) => id.startsWith("ink-size-") },
	{ label: tl("Ink color"), holds: (id) => id.startsWith("ink-color-") },
	{ label: tl("Highlighter color"), holds: (id) => id.startsWith("highlighter-color-") },
	{ label: tl("Pen preset"), holds: (id) => id.startsWith("ink-preset-pen-") },
	{ label: tl("Save current pen as preset"), holds: (id) => id.startsWith("ink-preset-save-pen-") },
	{ label: tl("Highlighter preset"), holds: (id) => id.startsWith("ink-preset-highlighter-") },
	{
		label: tl("Save current highlighter as preset"),
		holds: (id) => id.startsWith("ink-preset-save-highlighter-"),
	},
];

const GATED_OTHER = tl("Other");

function sharedHead(names: readonly string[]): number {
	if (names.length < 2) return 0;
	const first = names[0] ?? "";
	let n = first.length;
	for (const name of names) {
		let i = 0;
		while (i < n && i < name.length && name[i] === first[i]) i++;
		n = i;
	}
	while (n > 0 && /[A-Za-z0-9]/.test(first[n - 1] ?? "")) n--;
	return n;
}

function sharedTail(names: readonly string[]): number {
	if (names.length < 2) return 0;
	const first = names[0] ?? "";
	let n = first.length;
	for (const name of names) {
		let i = 0;
		while (i < n && i < name.length && name[name.length - 1 - i] === first[first.length - 1 - i]) i++;
		n = i;
	}
	while (n > 0 && /[A-Za-z0-9]/.test(first[first.length - n] ?? "")) n--;
	return n;
}

function trimmedNames(names: readonly string[]): string[] {
	const head = sharedHead(names);
	const tail = sharedTail(names);
	if (head + tail === 0) return [...names];
	const short = names.map((name) => name.slice(head, name.length - tail).trim());
	return short.every((name) => name.length > 0) ? short : [...names];
}

export function gatedCommandGroups(commands: readonly PaletteCommand[] = gatedCommands()): GatedCommandGroup[] {
	const buckets = new Map<string, PaletteCommand[]>();
	for (const command of commands) {
		const rule = GATED_GROUPS.find((g) => g.holds(command.id));
		const label = rule?.label ?? GATED_OTHER;
		const bucket = buckets.get(label);
		if (bucket) bucket.push(command);
		else buckets.set(label, [command]);
	}
	const labels = [...GATED_GROUPS.map((g) => g.label), GATED_OTHER];
	const out: GatedCommandGroup[] = [];
	for (const label of labels) {
		const bucket = buckets.get(label);
		if (!bucket || bucket.length === 0) continue;
		out.push({
			label,
			ids: bucket.map((c) => c.id),
			names: trimmedNames(bucket.map((c) => c.name)),
		});
	}
	return out;
}

export class HandwritingSettingTab extends PluginSettingTab {
	private foldOrder: FoldOrderControl | null = null;

	constructor(
		app: App,
		private plugin: HandwritingPlugin
	) {
		super(app, plugin);
	}

	hide(): void {
		this.foldOrder?.destroy();
		this.foldOrder = null;
	}

	getSettingDefinitions(): SettingDefinitionItem<SettingKey>[] {
		const toolbar: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Toolbar"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					{
						name: tl("Toolbar appearance"),
						desc: tl("Show or hide the toolbar while you write. Default auto."),
						aliases: ["Toolbar visibility"],
						control: {
							type: "dropdown",
							key: "penTools",
							options: { hide: tl("Off"), show: tl("On"), auto: tl("Auto") },
						},
					},
					{
						name: tl("Toolbar placement"),
						desc: tl("Choose where the toolbar sits. Default top right."),
						aliases: ["toolbar corner", "corner", "middle", "anchor", "position", "bottom", "left", "center"],
						render: (setting) =>
							this.drawPicture(setting, "toolbarCorner", Object.fromEntries(TOOLBAR_CORNER_LABELS.map(({ value, label }) => [value, label]))),
					},
					{
						name: tl("Toolbar buttons"),
						render: (setting) => this.renderFoldOrder(setting),
					},
				],
			},
		];
		const zoom: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Zoom"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					{
						name: tl("Zoom on regular notes"),
						desc: tl("Zoom in and out on regular notes. Notes with Infinite canvas always have zoom enabled. Default off."),
						control: { type: "toggle", key: "zoomRegularNotes" },
					},
					{
						name: tl("Zoom bar appearance on regular notes"),
						desc: tl("Zoom button behavior on regular notes. Auto hides the bar while you write. Off hides the bar. Default off."),
						control: {
							type: "dropdown",
							key: "noteZoomControlsRegular",
							options: { hide: tl("Off"), show: tl("On"), auto: tl("Auto") },
							disabled: () => !this.plugin.settings.zoomRegularNotes,
						},
					},
					{
						name: tl("Zoom bar appearance on Infinite canvas notes"),
						desc: tl("Zoom button behavior on Infinite canvas notes. Auto hides the bar while you write. Off hides the bar. Default auto."),
						aliases: ["Zoom bar", "Zoom bar visibility"],
						control: {
							type: "dropdown",
							key: "noteZoomControls",
							options: { hide: tl("Off"), show: tl("On"), auto: tl("Auto") },
						},
					},
				],
			},
		];
		const colors: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Colors"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					{
						name: tl("Pen colors"),
						desc: tl("Customize any of your eight pen colors."),
						aliases: ["pen", "palette", "custom color"],
						render: (setting) => this.renderPalette(setting, "pen"),
					},
					{
						name: tl("Highlighter colors"),
						desc: tl("Customize any of your five highlighter colors."),
						aliases: ["pen", "palette", "custom color"],
						render: (setting) => this.renderPalette(setting, "highlighter"),
					},
					{
						name: tl("Ink color in notes and PDFs"),
						desc: tl("In notes and PDFs, show all black ink as white on dark backgrounds, and all white ink as black on light backgrounds. Default keep original colors."),
						aliases: ["Readable ink on any theme", "Ink color on screen"],
						control: {
							type: "dropdown", key: "inkReadableOnScreen",
							options: { auto: tl("Automatic"), keep: tl("Keep original colors") },
						},
					},
				],
			},
		];
		const page: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Page"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					{
						name: tl("Infinite canvas"),
						desc: tl("The note turns into an infinite canvas. Scroll forever. Global setting. Default off."),
						control: { type: "toggle", key: "extendCanvasWhileScrolling" },
					},
					{
						name: tl("Paper background"),
						desc: tl("Choose lined, grid, or dotted paper. Global setting. Default none."),
						aliases: ["lines", "dots", "grid"],
						render: (setting) =>
							this.drawPicture(setting, "paperStyle", { none: tl("None"), lines: tl("Lines"), grid: tl("Grid"), dots: tl("Dots") }),
					},
					{
						name: tl("Page guides"),
						desc: tl("Show faint lines where each page ends on Infinite canvas notes. Doesn't appear in exports. Default off."),
						control: { type: "toggle", key: "pageGuides" },
					},
					{
						name: tl("Hide status bar"),
						desc: tl("Hide Obsidian's status bar on notes with handwriting. Default off."),
						aliases: ["Hide status bar on handwriting notes"],
						control: { type: "toggle", key: "hideStatusBarOnInkedNotes" },
					},
				],
			},
		];
		const files: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Files"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					{
						name: tl("Ink color in flattened PDFs"),
						desc: tl("In flattened PDFs, show all white ink as black on light pages, and all black ink as white on dark pages. Default automatic."),
						aliases: ["Ink color when flattening PDFs", "flatten", "Ink color on PDFs"],
						control: {
							type: "dropdown",
							key: "inkPdfColorMode",
							options: {
								auto: tl("Automatic"),
								keep: tl("Keep original colors"),
							},
						},
					},
					{
						name: tl("Ink color in exports"),
						desc: tl("In exports, prints, and snips, show all white ink as black on light pages, and all black ink as white on dark pages. Default automatic."),
						aliases: ["print", "snip", "highlighter", "Ink color when exporting"],
						control: {
							type: "dropdown", key: "inkReadableInExports",
							options: { auto: tl("Automatic"), keep: tl("Keep original colors") },
						},
					},
					{
						name: EXPORT_PAGE_NAME,
						desc: EXPORT_PAGE_DESC,
						aliases: ["Page color when exporting"],
						control: {
							type: "dropdown", key: "exportPage",
							options: { white: EXPORT_PAGE_WHITE, dark: EXPORT_PAGE_DARK_LABEL, theme: EXPORT_PAGE_THEME },
						},
					},
				],
			},
		];
		const storage: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Storage"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					{
						name: tl("Compatibility with Obsidian Sync, iCloud and Dropbox"),
						desc: SYNC_ALL_TYPES_HINT,
						aliases: ["ink folder", "hidden folder", "sync", "obsidian sync", "icloud", "dropbox", "storage"],
						render: (setting) => this.renderSyncButton(setting),
					},
				],
			},
		];
		const modes: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Modes"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					...(AUTO_SVG_COPY_SHIPS ? [{
						name: tl("Auto-save ink as SVG (handwriting only)"),
						desc: tl("Save each note's ink as an SVG file next to the note. Default off."),
						control: { type: "toggle" as const, key: "autoSvgCopy" as const },
					}] : []),
					...(AUTO_ATTACH_SHIPS ? [{
						name: tl("Automatic ink attach mode"),
						desc: tl("Automatically attach ink to nearest text as you write so that ink will move with that text. Won't attach ink already on page. Default off."),
						aliases: ["auto attach"],
						control: { type: "toggle" as const, key: "autoAttach" as const },
					}] : []),
					{
						name: tl("Pen only mode (touch off)"),
						desc: tl("Touch input blocked in notes. Use pen or finger in margin or edge strip with Infinite canvas on, to scroll. This device only. Default off."),
						render: (setting) => {
							setting.addToggle((toggle) => {
								toggle.setValue(penOnlyEnabled()).onChange((value) => setPenOnly(value));
							});
						},
					},
				],
			},
		];
		const ink: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Ink"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					{
						name: tl("Shape snap"),
						desc: tl("Hold at the end of a stroke to snap it into a shape. Default on."),
						control: { type: "toggle", key: "shapeSnap" },
					},
					{
						name: tl("Ink prediction"),
						desc: tl("Reduce visible pen lag. Default on."),
						aliases: ["latency", "nib", "sharp corners"],
						control: {
							type: "toggle",
							key: "strokePrediction",
							disabled: () => this.plugin.settings.booxMode,
						},
					},
					{
						name: tl("Ink smoothing"),
						desc: tl("Smooth and taper strokes. Default on."),
						aliases: ["shaping", "speed"],
						control: {
							type: "toggle",
							key: "inkSmoothing",
							disabled: () => this.plugin.settings.booxMode,
						},
					},
					{
						name: tl("Pen reticle"),
						desc: tl("Show a dot at the pen tip. Default on."),
						aliases: ["cursor"],
						control: {
							type: "toggle",
							key: "penReticle",
							disabled: () => this.plugin.settings.booxMode,
						},
					},
				],
			},
		];
		const pen: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Pen"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					Platform.isAndroidApp ? {
						name: tl("Pen side button"),
						desc:
							tl("Quickly toggle pen and eraser with a side button click while the pen hovers. This device only."),
						render: (setting) => {
							setting.addToggle((toggle) => {
								toggle.setValue(airSwitchEnabled())
									.setTooltip(tl("Click while hovering over the screen switches pen and eraser"))
									.onChange((value) => saveAirSwitch(value));
							});
						},
					} : {
						name: tl("Pen side button"),
						desc: tl("Choose what a held pen side button does on screen contact. This device only."),
						render: (setting) => {
							setting.addDropdown((dropdown) => {
								dropdown.addOption("lasso", tl("Lasso select")).addOption("erase", tl("Hold to erase"))
									.setValue(sideButtonErasesEnabled() ? "erase" : "lasso")
									.onChange((value) => saveSideButtonErases(value === "erase"));
							});
						},
					},
					...(SCRIBBLE_ERASE_SHIPS ? [{
						name: tl("Scribble to erase"),
						desc: tl("Scribble back and forth over ink to erase it. Default off."),
						control: { type: "toggle" as const, key: "scribbleErase" as const },
					}] : []),
					{
						name: tl("Pressure sensitivity"),
						desc: tl("On applies pressure sensitivity for strokes if your pen has pressure levels. Off draws every stroke at a constant width. Default on."),
						control: { type: "toggle", key: "pressureSensitivity" },
					},
					{
						name: tl("Recalibrate pen pressure"),
						desc: tl("Reset pressure range if strokes feel off. This device only."),
						aliases: ["pressure sensitivity", "recalibrate", "calibration"],
						render: (setting) => this.renderPressureRecalibrate(setting),
					},
					{
						name: tl("Boox mode"),
						desc: tl("Tune pen input and animations for e-ink screens like Boox. Default off."),
						control: { type: "toggle", key: "booxMode" },
					},
				],
			},
		];
		const commands: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Commands"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					{
						name: tl("Extra commands for hotkeys"),
						aliases: [
							"A command per color and size",
							"command per color",
							"per color command",
							"Hotkeys for colors and sizes",
							"command palette",
						],
						desc:
							tl("Add tool, color, size, and quick pen commands for hotkeys. Default off.{value}", { value: this.plugin.gatedCommandRemovalAvailable()
								? ""
								: tl(" Turning it off takes effect after the plugin reloads.") }),
						control: { type: "toggle", key: "colorSizeCommands" },
					},
					{
						name: tl("The commands it adds"),
						searchable: false,
						render: (setting) => this.renderGatedCommands(setting),
					},
				],
			},
		];
		const developer: SettingDefinitionItem<SettingKey>[] = [
			{
				type: "group",
				heading: tl("Developer"),
				cls: SETTINGS_LABEL_CLS,
				items: [
					{
						name: tl("Developer diagnostics"),
						desc:
							tl("Show diagnostic commands. Reload after toggling on to see commands. Default off."),
						control: { type: "toggle", key: "devDiagnostics" },
					},
				],
			},
		];
		const divisions = { toolbar, zoom, colors, page, files, storage, modes, ink, pen, commands, developer };
		return [
			{
				name: tl("Version {version}", { version: this.plugin.manifest.version }),
			},
			...SETTINGS_DIVISIONS.flatMap((division) => divisions[division]),
			{
				name: tl("Update dot"),
				desc: tl("Shows a blue dot on the toolbar when a new version of Handwriting is out. Checks GitHub periodically."),
				render: (setting) => this.renderUpdateRow(setting),
			},
			{
				name: SUPPORT_LINE,
				searchable: false,
				render: (setting) => this.renderSupport(setting),
			},
		];
	}

	private readonly BOOX_OVERRIDES: Readonly<Partial<Record<SettingKey, boolean>>> = {
		inkSmoothing: false,
		penReticle: false,
		strokePrediction: true,
	};

	private overriddenByBoox(key: string): boolean {
		return this.plugin.settings.booxMode && key in this.BOOX_OVERRIDES;
	}

	getControlValue(key: string): unknown {
		if (key === "inkReadableOnScreen") return this.plugin.settings.inkReadableOnScreen ? "auto" : "keep";
		if (key === "inkReadableInExports") return this.plugin.settings.inkReadableInExports ? "auto" : "keep";
		if (key === "exportPage") return normalizeExportPage(this.plugin.settings.exportPage);
		if (this.overriddenByBoox(key)) return this.BOOX_OVERRIDES[key as SettingKey];
		return key in this.plugin.settings ? this.plugin.settings[key as SettingKey] : undefined;
	}

	private rerender(): void {
		const self = this as unknown as { update?: () => void };
		if (typeof self.update === "function") self.update();
		else this.renderLegacySettings();
	}

	setControlValue(key: string, value: unknown): void {
		const s = this.plugin.settings;
		const on = value === true;
		const str = typeof value === "string" ? value : "";
		switch (key) {
			case "extendCanvasWhileScrolling":
				s.extendCanvasWhileScrolling = on;
				setScrollExpansionEnabled(on);
				setZoomBarCanvasEnabled(on);
				refreshNoteZoomControlsAll();
				this.plugin.refreshHeaderActions();
				this.rerender();
				break;
			case "pressureSensitivity":
				this.plugin.setPressureSwitch(on);
				break;
			case "hideStatusBarOnInkedNotes":
				s.hideStatusBarOnInkedNotes = on;
				this.plugin.applyStatusBarVisibility();
				break;
			case "strokePrediction":
				s.strokePrediction = on;
				this.plugin.applyBooxMode();
				break;
			case "inkSmoothing":
				s.inkSmoothing = on;
				this.plugin.applyBooxMode();
				repaintAllInkOverlays();
				embedInkRepaintAll();
				break;
			case "booxMode":
				s.booxMode = on;
				this.plugin.applyBooxMode();
				repaintAllInkOverlays();
				embedInkRepaintAll();
				this.rerender();
				break;
			case "inkAdaptsToTheme":
				s.inkAdaptsToTheme = on;
				setInkThemeAdaptation(on);
				refreshInkTheme(document);
				repaintAllInkOverlays();
				refreshAllStrips();
				break;
			case "inkReadableOnScreen":
				s.inkReadableOnScreen = on || str === "auto";
				setInkReadableOnScreen(s.inkReadableOnScreen);
				refreshInkTheme(document);
				repaintAllInkOverlays();
				embedInkRepaintAll();
				refreshAllStrips();
				break;
			case "inkPdfColorMode":
				s.inkPdfColorMode = normalizePdfPageAssumption(str);
				for (const controller of this.plugin.pdfInk.values()) controller.refresh();
				break;
			case "inkReadableInExports":
				s.inkReadableInExports = value === true || str === "auto";
				setInkExportReadability(s.inkReadableInExports);
				break;
			case "exportPage":
				s.exportPage = normalizeExportPage(str);
				break;
			case "shapeSnap":
				s.shapeSnap = on;
				setShapeSnap(on);
				break;
			case "scribbleErase":
				s.scribbleErase = on;
				setScribbleErase(on);
				break;
			case "autoAttach":
				s.autoAttach = on;
				setAutoAttach(AUTO_ATTACH_SHIPS && on);
				repaintAllInkOverlays();
				break;
			case "checkForUpdates":
				s.checkForUpdates = on;
				updatePreferencesChanged();
				break;
			case "colorSizeCommands":
				s.colorSizeCommands = on;
				this.plugin.applyGatedCommandRegistration();
				break;
			case "devDiagnostics":
				s.devDiagnostics = on;
				break;
			case "paperStyle": {
				const style = normalizePaperStyle(str);
				s.paperStyle = style;
				this.plugin.applyPaper(style);
				break;
			}
			case "pageGuides":
				s.pageGuides = on;
				this.plugin.applyPaper(s.paperStyle);
				break;
			case "autoSvgCopy":
				if (on && !s.autoSvgCopy) {
					askAutoSvgCopy(this.plugin.app, (yes) => {
						if (!yes) {
							this.rerender();
							return;
						}
						this.plugin.settings.autoSvgCopy = true;
						this.plugin.svgCopy?.turnedOff();
						this.plugin.saveSettingsNow();
						this.rerender();
					});
					return;
				}
				s.autoSvgCopy = on;
				this.plugin.svgCopy?.turnedOff();
				break;
			case "penTools": {
				const m = normalizePenToolsMode(str);
				s.penTools = m;
				setPenToolsMode(m);
				refreshPenToolsAll();
				break;
			}
			case "noteZoomControls": {
				const m = normalizeNoteZoomControlsMode(str);
				s.noteZoomControls = m;
				setNoteZoomControlsMode(m);
				break;
			}
			case "noteZoomControlsRegular": {
				const m = normalizeRegularNoteZoomBarMode(str);
				s.noteZoomControlsRegular = m;
				setRegularNoteZoomBarMode(m);
				break;
			}
			case "zoomRegularNotes":
				s.zoomRegularNotes = on;
				setRegularNoteZoomEnabled(on);
				this.rerender();
				break;
			case "toolbarCorner": {
				applyToolbarPlacement(normalizeToolbarCorner(str));
				return;
			}
			case "penReticle":
				s.penReticle = on;
				this.plugin.applyBooxMode();
				break;
			default:
				return;
		}
		this.plugin.saveSettingsNow();
	}

	display(): void {
		this.renderLegacySettings();
	}

	private renderLegacySettings(): void {
		const { containerEl } = this;
		containerEl.empty();
		this.paint(containerEl, this.getSettingDefinitions());
	}

	private paint(el: HTMLElement, items: readonly LegacySettingItem[], nested = false): void {
		let boxed = false;
		for (const item of items) {
			if ("type" in item) {
				boxed = true;
				if (item.type === "page") {
					new Setting(el).setName(item.name).setHeading().settingEl.addClass(SETTINGS_LABEL_CLS);
					this.paint(el, item.items ?? [], true);
					continue;
				}
				if (item.heading !== undefined) {
					const head = new Setting(el).setName(item.heading).setHeading();
					if (item.cls) head.settingEl.addClass(...item.cls.split(" ").filter(Boolean));
				}
				this.paint(el, item.items ?? [], true);
				continue;
			}
			const host =
				!nested && boxed ? el.createDiv({ cls: "setting-group handwriting-loose-box" }).createDiv("setting-items") : el;
			const setting = new Setting(host).setName(item.name);
			if (item.desc !== undefined) setting.setDesc(item.desc);
			if (item.render) {
				(item.render as (setting: Setting) => void)(setting);
			} else if (item.control?.type === "toggle") {
				const { key, disabled } = item.control;
				const off = typeof disabled === "function" ? disabled() : disabled === true;
				setting.addToggle((t) => {
					t.setValue(this.getControlValue(key) === true).onChange((v) => {
						this.setControlValue(key, v);
					});
					if (off) t.setDisabled(true);
				});
			} else if (item.control?.type === "dropdown") {
				const { key, options, disabled } = item.control;
				const off = typeof disabled === "function" ? disabled() : disabled === true;
				setting.addDropdown((d) => {
					for (const [value, label] of Object.entries(options)) d.addOption(value, label);
					const current = this.getControlValue(key);
					d.setValue(typeof current === "string" ? current : "").onChange((v) => {
						this.setControlValue(key, v);
					});
					if (off) d.setDisabled(true);
				});
			}
		}
	}

	private renderUpdateRow(setting: Setting): void {
		setting.settingEl.addClass(UPDATE_ROW_CLS);
		setting.addToggle((toggle) => {
			toggle.setValue(this.plugin.settings.checkForUpdates).onChange((on) => this.setControlValue("checkForUpdates", on));
		});
	}

	private drawPicture(setting: Setting, key: "paperStyle" | "toolbarCorner", options: Readonly<Record<string, string>>): void {
		const placement = key === "toolbarCorner";
		renderPicture(setting, {
			kind: placement ? "placement" : "paper",
			choices: placement ? [
				...inReadingOrder(choicesOf(options)),
				{ value: "left-edge", label: tl("Left vertical") },
				{ value: "right-edge", label: tl("Right vertical") },
			] : choicesOf(options),
			columns: placement ? 3 : 4,
			read: () => this.getControlValue(key),
			save: (value) => this.setControlValue(key, value),
		});
	}

	private renderPressureRecalibrate(setting: Setting): void {
		setting.addButton((btn) =>
			btn.setButtonText(tl("Recalibrate")).onClick(() => {
				resetPressureCalibration();
				new Notice(tl("Handwriting: pressure relearns from your next strokes"));
			})
		);
	}

	private renderSyncButton(setting: Setting): void {
		const label = (): string => (inkFolderSyncs(this.plugin.settings.inkFolder) ? tl("Turn off") : tl("Turn on"));
		let button: { setButtonText(text: string): unknown; setDisabled(off: boolean): unknown } | null = null;
		setting.setName(tl("Compatibility with Obsidian Sync, iCloud and Dropbox")).addButton((btn) =>
			(button = btn)
				.setButtonText(label())
				.setCta()
				.setDisabled(this.plugin.inkFolderMoving())
				.onClick(() => {
					if (this.plugin.inkFolderMoving()) return;
					btn.setDisabled(true);
					const target = inkFolderSyncs(this.plugin.settings.inkFolder) ? DEFAULT_INK_FOLDER : SYNCED_INK_FOLDER;
					runDetached(
						this.plugin.changeInkFolder(target).then(() => {
							btn.setButtonText(label()).setDisabled(false);
						}),
						"move the ink folder",
						() => {
							btn.setDisabled(false);
							new Notice(tl("Handwriting: the ink folder could not be changed"));
						}
					);
				})
		);
		if (this.plugin.inkFolderMoving()) {
			const timer = window.setInterval(() => {
				if (this.plugin.inkFolderMoving() && setting.settingEl.isConnected) return;
				window.clearInterval(timer);
				button?.setButtonText(label());
				button?.setDisabled(false);
			}, 500);
			this.plugin.registerInterval(timer);
		}
	}

	private renderPalette(setting: Setting, tool: InkTool): void {
		const { controlEl } = setting;
		controlEl.empty();
		controlEl.addClass("handwriting-palette-control");
		const grid = controlEl.createDiv({ cls: `handwriting-palette-grid is-${tool}` });
		colorsFor(tool).forEach((slot, i) => {
			const cell = grid.createDiv({ cls: "handwriting-palette-cell" });
			new ColorComponent(cell).setValue(slot.hex).onChange((hex) => this.setPaletteSlot(tool, i, hex));
			new ExtraButtonComponent(cell)
				.setIcon("rotate-ccw")
				.setTooltip(tl("Reset {name}", { name: defaultColorsFor(tool)[i]!.name }))
				.onClick(() => {
					this.setPaletteSlot(tool, i, null);
					this.rerender();
				});
		});
		new ButtonComponent(controlEl).setButtonText(tl("Reset all")).onClick(() => {
			this.resetPalette(tool);
			this.rerender();
		});
	}

	setPaletteSlot(tool: InkTool, index: number, hex: string | null): void {
		const fallback = defaultColorsFor(tool)[index]?.hex;
		if (fallback === undefined) return;
		const selected = setInkPaletteSlot(tool, index, hex ?? fallback);
		this.storePalette(tool, selected);
	}

	resetPalette(tool: InkTool): void {
		const defaults = defaultColorsFor(tool);
		const held = colorsFor(tool).findIndex((c) => c.hex === getInkColorHex(tool));
		setInkPalette(tool, defaults.map((d) => d.hex));
		const selected = held >= 0 ? setInkColorHex(tool, defaults[held]!.hex) : getInkColorHex(tool);
		this.storePalette(tool, selected);
	}

	private storePalette(tool: InkTool, selected: string): void {
		const s = this.plugin.settings;
		const slots = paletteSlots(colorsFor(tool).map((c) => c.hex));
		if (tool === "pen") s.penPalette = slots;
		else s.highlighterPalette = slots;
		s.inkColors = { ...s.inkColors, [tool]: selected };
		this.plugin.refreshColourCommandNames();
		this.plugin.refreshSettingSurfaces();
		this.plugin.saveSettingsNow();
	}

	private renderFoldOrder(setting: Setting): void {
		setting.settingEl.addClass("handwriting-fold-order-row");
		this.foldOrder?.destroy();
		this.foldOrder = new FoldOrderControl(setting.settingEl, {
			order: () => this.plugin.settings.stripFoldOrder,
			blocks: () => this.plugin.settings.toolbarBlocks,
			apply: (blocks, order) => {
				if (order) this.plugin.applyStripFoldOrder(order);
				this.plugin.applyToolbarBlocks(blocks);
			},
			resetHost: setting.controlEl,
			corner: () => previewCornerFor(this.plugin.settings.toolbarCorner),
			previewHost: previewStripHost({
				toolColor: (tool) => getInkColorHex(tool as InkTool),
				paletteFor: (tool) => colorsFor(tool as InkTool),
				recordingOn: () => diagnosticsEnabled(),
			}),
		});
	}

	private renderGatedCommands(setting: Setting): void {
		setting.settingEl.addClass("handwriting-gated-row");
		setting.settingEl.querySelector(".handwriting-gated-list")?.remove();
		const list = setting.settingEl.createDiv({ cls: "handwriting-gated-list" });
		for (const group of gatedCommandGroups()) {
			const line = list.createDiv({ cls: "handwriting-gated-group" });
			line.createSpan({ cls: "handwriting-gated-label", text: `${group.label}: ` });
			line.createSpan({ cls: "handwriting-gated-names", text: group.names.join(", ") });
		}
	}

	private renderSupport(setting: Setting): void {
		setting.settingEl.addClass("handwriting-support");
		setting.setName(
			createFragment((f) => {
				f.appendText(`${SUPPORT_LINE} `);
				f.createEl("a", {
					text: tl("buy me a coffee :)"),
					href: "https://ko-fi.com/ellimistafk",
				});
			})
		);
	}
}
