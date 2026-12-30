import { installMethods } from "../inline/InstallMethods";
import { Notice, Platform } from "obsidian";
import { inlineInk, refreshPenToolsAll, refreshAllStrips, repaintAllInkOverlays, setEraserRadiusPx, setEraserWholeStrokes, setInkSizeMult, setPenReticle, setPersistEraserMode, setPersistEraserRadius, setPersistInkSize, setPersistToolbarCorner, setScribbleErase, setShapeSnap, setToolbarCorner, setRegularNoteZoomEnabled, setScrollExpansionEnabled } from "../inline/InkOverlay";
import { setAutoAttach } from "../inline/AutoAttach";
import { clampInkSize } from "../ink/InkSize";
import { DEFAULT_ERASER_RADIUS_PX, clampEraserRadius } from "../ink/EraserSize";
import { setLegacyInkPressure, setPressureSensitivity } from "../ink/PenStyle";
import { refreshInkTheme, setInkExportReadability, setInkReadableOnScreen, setInkThemeAdaptation } from "../ink/InkTheme";
import { setInkShaping } from "../ink/InkShape";
import { normalizeInkPresets, setInkPresets } from "../ink/InkPresets";
import { installInkPresetActions } from "../ink/InkPresetHost";
import { discardHintSamples } from "../ink/LatencyEstimate";
import { resetEinkHintProgress } from "../ink/EinkHint";
import { normalizeInkColor, normalizeInkPalette, setInkColorHex, setInkPalette, setPersistInkColor } from "../ink/InkColor";
import { setRoutineNoticesVisible } from "../diag/RoutineNotices";
import { setMouseInk } from "../inline/MouseInk";
import { setPrediction, setPredictionEink } from "../inline/StrokePrediction";
import { normalizePaperStyle } from "../inline/Paper";
import { normalizePdfPageAssumption } from "../ink/InkPdf";
import { embedInkRepaintAll } from "../inline/EmbedInk";
import { normalizePenToolsMode, persistPenHardwareSeenToStore, restorePenHardwareEverSeenFromStore, setPenToolsMode, setPersistPenHardwareSeen } from "../inline/PenToolsMode";
import {
	normalizeNoteZoomControlsMode,
	normalizeRegularNoteZoomBarMode,
	setNoteZoomControlsMode,
	setRegularNoteZoomBarMode,
	setZoomBarCanvasEnabled,
} from "../inline/NoteZoomControlsMode";
import { normalizeBarsRestore } from "../inline/BarsToggle";
import { normalizeFoldOrder, refreshNoteZoomControlsAll, setStripFoldOrder, setToolbarBlocks } from "../inline/MobileTools";
import { normalizeToolbarBlocks } from "../inline/MobileToolsButtons";
import { LINK_RENAME_CAP, recordLinkRename } from "../inline/LassoLink";
import { runDetached } from "../util/Detached";
import { isSafePageId } from "../model/PageData";
import { isBoardInkId, isBoardPath } from "../board/BoardId";
import type { BoardDeleted, PartDoneFollow } from "./SettingsModel";
import { adoptInkFolder, changeFolder, DEFAULT_INK_FOLDER, inkFolderSyncs, migrateInkFolder, normalizeInkFolder, SYNCED_INK_FOLDER } from "../persistence/InkFolder";
import { normalizeToolbarCorner } from "../inline/ToolbarCorner";
import { AUTO_ATTACH_SHIPS, AUTO_SVG_COPY_SHIPS, SCRIBBLE_ERASE_SHIPS, SYNC_ALL_TYPES_HINT } from "./HandwritingSettingTab";
import { isPlainObject, paletteSlots, pressureChoiceFrom, type HandwritingSettings } from "./SettingsModel";
import { lockOnSwitch, NO_FILE, takeLegacyPressureLock } from "./LegacyPressureLock";
import { updatePreferencesChanged } from "../update/UpdateNotice";
import { blockNotice } from "../view/Notices";
import type { HandwritingPlugin } from "../main";
import { tl } from "../i18n/tl";

declare module "../main" {
	interface HandwritingPlugin {
		inkFolderMoving(): boolean;
		changeInkFolder(raw: string): Promise<void>;
		loadSettings(): Promise<void>;
		settingsFrom(raw: Partial<HandwritingSettings> | null | undefined): HandwritingSettings;
		settingsFileIsBlank(): Promise<boolean>;
		settingsSnapshot(settings: HandwritingSettings): Record<string, unknown>;
		applyRuntimeSettings(): void;
		onExternalSettingsChange(): Promise<void>;
		inkShapingKey(): string;
		legacyInkPressure?: boolean | null;
		legacyPressureNoticeDue?: boolean;
		setPressureSwitch(on: boolean): void;
		takeMergedSettings(merged: HandwritingSettings): void;
		refreshSettingSurfaces(): void;
		mergeSettings(fresh: Partial<HandwritingSettings> | null | undefined, omitRenames?: boolean): SettingsMerge;
		applyBooxMode(): void;
		saveSettingsNow(): void;
		persistSettings(onHide?: boolean): Promise<void>;
		flushSettings(onHide?: boolean): Promise<void>;
	}
}

interface StartupRenames {
	prefix: string | undefined;
	events: [string, string][];
	clock?: number;
	refresh?: object;
	timer?: number;
	registered?: boolean;
	running?: Promise<void>;
	held?: boolean;
	attempt?: StartupAttempt;
}

interface StartupAttempt {
	readonly base: string;
	readonly sent: string;
	readonly count: number;
	readonly values: Record<string, unknown>;
	live: Record<string, unknown>;
	readonly resets: Set<string>;
	resetsSettled?: boolean;
	failedRefresh?: object;
	overlap: boolean;
	observed?: string;
	acknowledged?: boolean;
}
const startupRenames = new WeakMap<HandwritingPlugin, StartupRenames>();

const settingsFileState = new WeakMap<HandwritingPlugin, "blank" | "seen">();
const deferredSettings = new WeakSet<HandwritingPlugin>();
const retrySettingsAtSend = new WeakMap<HandwritingPlugin, string>();

interface SettingsOrder {
	started: number;
	taken: number;
	saved: number;
	refreshed: number;
}
const settingsOrders = new WeakMap<HandwritingPlugin, SettingsOrder>();
function settingsOrder(plugin: HandwritingPlugin): SettingsOrder {
	let order = settingsOrders.get(plugin);
	if (!order) {
		order = { started: 0, taken: 0, saved: 0, refreshed: 0 };
		settingsOrders.set(plugin, order);
	}
	return order;
}

type Rename = [string, string];

interface PendingRenames {
	base: Rename[];
	events: Rename[];
	attempt?: { history: Rename[]; count: number };
	hidden?: { before: Rename[]; written: Rename[] };
}

interface SettingsMerge {
	merged: HandwritingSettings;
	localChanges: boolean;
	renameHeld?: Rename[];
	confirmed?: PendingRenames["attempt"];
}

const pendingRenames = new WeakMap<HandwritingPlugin, PendingRenames>();

function renameOverlap(base: Rename[], disk: Rename[]): number | undefined | null {
	if (!base.length) return 0;
	let match: number | undefined;
	const last = disk.length === LINK_RENAME_CAP ? base.length - 1 : 0;
	for (let start = 0; start <= last; start++) {
		const length = base.length - start;
		if (length > disk.length) continue;
		if (base[start]![0] !== disk[0]![0]) continue;
		if (!base.slice(start).every(([a, b], i) => disk[i]![0] === a && disk[i]![1] === b)) continue;
		if (start === 0 && length === disk.length) return length;
		if (match !== undefined) return null;
		match = length;
	}
	return match;
}

function mergedRenames(pending: PendingRenames, disk: Rename[]): { history: Rename[]; confirmed?: PendingRenames["attempt"]; held?: Rename[] } | undefined {
	const { attempt, events, base } = pending;
	const original = renameOverlap(base, disk);
	const sent = attempt && renameOverlap(attempt.history, disk);
	const unchanged = original === disk.length && base.length === disk.length;
	const landed = attempt && sent === disk.length && attempt.history.length === disk.length;
	if (!unchanged && !landed) {
		if (original === null || sent === null) return undefined;
		if (attempt && sent !== undefined && original !== undefined && sent < original + attempt.count) return undefined;
	}
	const delivered = landed || (!unchanged && sent !== undefined);
	const overlap = delivered ? sent : original;
	if (overlap == null) return undefined;
	const additions = attempt && delivered ? events.slice(attempt.count) : events;
	const peer = disk.slice(overlap);
	for (const [from, to] of additions) {
		let path = from;
		for (const [a, b] of peer) if (a === path) path = b;
		if (path !== from && path !== to && peer.some(([a, b]) => a === from && b !== to)) {
			const unrelated = peer.filter(([a]) => !additions.some(([key]) => key === a));
			const held = [...disk.slice(0, overlap), ...unrelated, ...additions].slice(-LINK_RENAME_CAP);
			return { history: disk, held };
		}
	}
	const history = additions.slice(-LINK_RENAME_CAP).reduce((list, [from, to]) => recordLinkRename(list, from, to), disk);
	return { history, confirmed: attempt && delivered ? { history: disk, count: attempt.count } : undefined };
}

function keepStartupResets(plugin: HandwritingPlugin, attempt: StartupAttempt, merged: HandwritingSettings): void {
	if (attempt.resetsSettled || startupRenames.get(plugin)?.attempt !== attempt) return;
	const live = plugin.settingsSnapshot(plugin.settings);
	const target = merged as unknown as Record<string, unknown>;
	const reset = (path: string, prior: unknown, sent: unknown, current: unknown, next: unknown): boolean => {
		const written = JSON.stringify(sent), value = JSON.stringify(current), incoming = JSON.stringify(next);
		if (value === written || (incoming !== written && incoming !== value)) {
			attempt.resets.delete(path);
			return false;
		}
		if (value !== JSON.stringify(prior)) attempt.resets.add(path);
		return incoming === written && attempt.resets.has(path);
	};
	for (const key of Object.keys(live)) {
		if (key === "linkRenames") continue;
		const prior = attempt.live[key], sent = attempt.values[key], current = live[key], next = target[key];
		if (isPlainObject(prior) && isPlainObject(sent) && isPlainObject(current) && isPlainObject(next)) {
			let entries: Record<string, unknown> | undefined;
			for (const name of new Set([...Object.keys(prior), ...Object.keys(current), ...Object.keys(sent)])) {
				if (!reset(JSON.stringify([key, name]), prior[name], sent[name], current[name], next[name])) continue;
				entries ??= { ...next };
				if (name in current) entries[name] = current[name];
				else delete entries[name];
			}
			if (entries) target[key] = entries;
		} else if (reset(JSON.stringify([key]), prior, sent, current, next)) target[key] = current;
	}
	attempt.live = plugin.settingsSnapshot(merged);
}

function renamePrefix(raw: unknown): string | undefined {
	if (!isPlainObject(raw)) return;
	const pairs = raw.linkRenames;
	if (pairs === undefined) return "[]";
	if (!Array.isArray(pairs) || pairs.length > LINK_RENAME_CAP) return;
	const valid = linkRenamesFrom(pairs);
	if (valid.length === pairs.length) return JSON.stringify(valid);
}

function stopStartupTimer(batch: StartupRenames): void {
	if (batch.timer !== undefined) window.clearTimeout(batch.timer);
	batch.timer = undefined;
}

function holdStartup(batch: StartupRenames): void {
	stopStartupTimer(batch);
	batch.held = true;
}

function heldAttempt(batch: StartupRenames | undefined): StartupAttempt | undefined {
	return batch?.held && !batch.attempt?.acknowledged ? batch.attempt : undefined;
}

function matchesStartup(batch: StartupRenames, fresh: unknown): boolean {
	if (batch.held || fresh === null || fresh === undefined || batch.prefix === undefined) return false;
	if (renamePrefix(fresh) === batch.prefix) return true;
	holdStartup(batch);
	return false;
}

function observeStartup(batch: StartupRenames, attempt: StartupAttempt, fresh: unknown): void {
	const prefix = renamePrefix(fresh);
	if (prefix === attempt.base && !attempt.observed && !attempt.acknowledged) return;
	const prior = attempt.observed ?? attempt.sent;
	if (prefix === prior) {
		attempt.observed = prefix;
		return;
	}
	if (!prefix || batch.events.length !== attempt.count || !prefix.startsWith(prior.slice(0, -1) + ",")) {
		holdStartup(batch);
		return;
	}
	const history = JSON.parse(prefix) as [string, string][];
	const start = (JSON.parse(prior) as [string, string][]).length;
	const used = new Set(history.slice(0, start).flat());
	for (const [from, to] of history.slice(start)) {
		if (used.has(from) || used.has(to) || from === to) {
			holdStartup(batch);
			return;
		}
		used.add(from);
		used.add(to);
	}
	attempt.observed = prefix;
}

function drainStartup(plugin: HandwritingPlugin, batch: StartupRenames): Promise<void> {
	stopStartupTimer(batch);
	if (batch.running) return batch.running;
	const drain = async (): Promise<void> => {
		while (startupRenames.get(plugin) === batch && batch.events.length && !batch.held) {
			if (plugin.settingsWriting) {
				await plugin.settingsWriting;
				continue;
			}
			if (plugin.settingsReadFailed || batch.prefix === undefined) return;
			const before = batch.prefix;
			await persistSettings.call(plugin, false, batch);
			if (batch.prefix === before) return;
		}
	};
	batch.running = drain().finally(() => { batch.running = undefined; });
	return batch.running;
}

function debounceLinkSave(plugin: HandwritingPlugin, batch?: StartupRenames): void {
	if (!batch) {
		if (plugin.settingsTimer !== null) window.clearTimeout(plugin.settingsTimer);
		plugin.settingsTimer = window.setTimeout(() => runDetached(plugin.flushSettings(), "save settings"), 2000);
		return;
	}
	if (plugin.unloaded || batch.held || batch.running || batch.prefix === undefined) return;
	if (!batch.registered) {
		plugin.register(() => stopStartupTimer(batch));
		batch.registered = true;
	}
	stopStartupTimer(batch);
	batch.timer = window.setTimeout(() => {
		batch.timer = undefined;
		if (plugin.unloaded || plugin.settingsReadFailed || startupRenames.get(plugin) !== batch) return;
		runDetached(drainStartup(plugin, batch), "save settings");
	}, 2000);
}

export function rememberLinkRename(plugin: HandwritingPlugin, from: string, to: string): void {
	let batch = startupRenames.get(plugin);
	if (plugin.settingsReadFailed || batch?.events.length) {
		if (!batch) {
			batch = { prefix: undefined, events: [] };
			startupRenames.set(plugin, batch);
		}
		batch.events.push([from, to]);
		if (!plugin.settingsReadFailed) debounceLinkSave(plugin, batch);
		return;
	}
	const pending: PendingRenames = pendingRenames.get(plugin) ?? { base: plugin.settings.linkRenames ?? [], events: [] };
	pending.events.push([from, to]);
	pendingRenames.set(plugin, pending);
	plugin.settings.linkRenames = recordLinkRename(plugin.settings.linkRenames ?? [], from, to);
	plugin.settingsDirty = true;
	debounceLinkSave(plugin);
}

	function inkFolderMoving(this: HandwritingPlugin): boolean {
		return this.inkFolderMoveInFlight || this.store.movingFolder;
	}

	async function changeInkFolder(this: HandwritingPlugin, raw: string): Promise<void> {
		const next = normalizeInkFolder(raw);
		if (this.settingsReadFailed) {
			new Notice(
				tl("Handwriting: the ink folder was not changed. The plugin settings could not be read at startup; restart Obsidian and try again.")
			);
			return;
		}
		const previous = this.store.inkFolder();
		let saveFailed = false;
		this.inkFolderMoveInFlight = true;
		let outcome: Awaited<ReturnType<typeof changeFolder>>;
		try {
			outcome = await changeFolder(
				{
					settle: async () => {
						if (!(await inlineInk.settle())) return false;
						await this.store.flush();
						return !this.store.busy;
					},
					holdWrites: () => this.store.holdWrites(),
					releaseWrites: () => this.store.releaseWrites(),
					migrate: async (from, to) => { await this.keptAtHideLanded(); return migrateInkFolder(this.app.vault.adapter, from, to); },
					repoint: (to) => this.store.useInkFolder(to),
					persist: async (to) => {
						this.settings.inkFolder = to;
						try {
							await this.persistSettings();
						} catch (err) {
							console.error("[handwriting] ink folder setting not saved", err);
							saveFailed = true;
						}
					},
				},
				this.store.inkFolder(),
				next
			);
		} finally {
			this.inkFolderMoveInFlight = false;
		}
		if (outcome.kind === "unchanged") return;
		if (outcome.kind === "busy") {
			new Notice(tl("Handwriting: ink is still saving, so the folder was not changed. Try again."));
			return;
		}
		if (outcome.kind === "unsupported") {
			new Notice(tl("Handwriting: this vault cannot list files, so the ink was not moved."));
			return;
		}
		if (saveFailed) {
			new Notice(
				tl("Handwriting: ink moved to {next}, but the setting could not be saved. Change any Handwriting setting to save it, or the ink folder goes back to {previous} at the next start.", { next, previous })
			);
			return;
		}
		const { moved, skipped } = outcome.result;
		const left = skipped > 0 ? tl(", {skipped} left behind (name already taken)", { skipped }) : "";
		new Notice(
			tl("Handwriting: ink folder is now \"{next}\". Moved {moved} file(s){left}.{value}", { next, moved, left, value: inkFolderSyncs(next) ? ` ${SYNC_ALL_TYPES_HINT}` : tl(" This folder is hidden and will not sync.") })
		);
	}

	async function loadSettings(this: HandwritingPlugin): Promise<void> {
		let raw = (await this.loadData()) as Partial<HandwritingSettings> | null | undefined;
		for (let attempt = 0; raw === undefined && attempt < 3; attempt++) {
			await new Promise<void>((resolve) => window.setTimeout(resolve, 200));
			raw = (await this.loadData()) as Partial<HandwritingSettings> | null | undefined;
		}
		const blank = raw === undefined && (await this.settingsFileIsBlank());
		if (blank) raw = {};
		this.settingsReadFailed = raw === undefined;
		if (this.settingsReadFailed) {
			new Notice(
				tl("Handwriting could not read its settings file, so it is using default settings for now and is not writing the file. Changes made now are saved once the file can be read again. Restart the app to try again."),
				15000
			);
		}
		this.freshInstall = raw === null;
		if (blank && !settingsFileState.has(this)) settingsFileState.set(this, "blank");
		else if (raw !== null) settingsFileState.set(this, "seen");
		this.settings = this.settingsFrom(raw);
		this.settingsBaseline = this.settingsSnapshot(this.settings);
		const { restoreSideButtonErases } = await import("../inline/TipMode");
		restoreSideButtonErases();
		if (Platform.isAndroidApp) document.body.classList.add("handwriting-android");
		const folderName: unknown = isPlainObject(raw) ? (raw as Record<string, unknown>).inkFolder : undefined;
		const namesFolder = typeof folderName === "string" && folderName.trim() !== "";
		if (this.freshInstall || this.settingsReadFailed || blank || !namesFolder) {
			this.settings.inkFolder = await adoptInkFolder(this.app.vault.adapter);
		}
		if (this.settingsReadFailed) this.settingsBaseline = this.settingsSnapshot(this.settings);
		const readFile = !this.freshInstall && !this.settingsReadFailed && !blank && isPlainObject(raw);
		const noFile = this.freshInstall || blank;
		this.legacyInkPressure = takeLegacyPressureLock(readFile ? (raw as Partial<HandwritingSettings>) : noFile ? NO_FILE : null, () => {
			this.legacyPressureNoticeDue = true;
		});
		restorePenHardwareEverSeenFromStore();
		setMouseInk(this.settings.mouseInk);
		this.applyRuntimeSettings();
		if (!this.freshInstall && this.settings.inkFolder === SYNCED_INK_FOLDER) {
			this.store.holdWrites();
			try {
				const result = await migrateInkFolder(this.app.vault.adapter, DEFAULT_INK_FOLDER, SYNCED_INK_FOLDER, { preserveCollisions: true });
				if (result.preserved) {
					new Notice(tl("Handwriting: conflicting ink was kept in recovery files in the sync folder."));
				}
				if (result.unsupported || result.skipped > 0) {
					new Notice(tl("Handwriting: some existing ink could not be moved to the sync folder. The original files were kept."));
				}
			} catch (err) {
				console.error("[handwriting] existing ink could not be moved to the sync folder", err);
				new Notice(tl("Handwriting: existing ink could not be moved to the sync folder. The original files were kept. Reload Handwriting to retry."));
			} finally {
				this.store.useInkFolder(this.settings.inkFolder);
				this.store.releaseWrites();
			}
		} else {
			this.store.useInkFolder(this.settings.inkFolder);
		}
		setPersistEraserRadius((px) => {
			this.settings.eraserRadiusPx = px;
			runDetached(this.persistSettings(), "save the eraser size");
		});
		setPersistEraserMode((on) => {
			this.settings.eraserMode = on ? "stroke" : "reticle";
			runDetached(this.persistSettings(), "save the eraser mode");
		});
		setPersistToolbarCorner((corner) => {
			this.settings.toolbarCorner = corner;
			runDetached(this.persistSettings(), "save the toolbar placement");
		});
		setPersistInkColor((tool, hex) => {
			this.settings.inkColors[tool] = hex;
			runDetached(this.persistSettings(), "save the ink color");
		});
		setPersistInkSize((tool, mult) => {
			this.settings.inkSizes[tool] = clampInkSize(mult, tool);
			runDetached(this.persistSettings(), "save the ink size");
		});
		setPersistPenHardwareSeen(persistPenHardwareSeenToStore);
		this.pdfStore.attachHost({
			load: (id, options) => this.store.load(id, options),
			schedule: (id, data) => this.store.schedule(id, data),
			notice: (message) => void blockNotice(message),
			prepareExternalAdoption: (id, outgoing) =>
				this.store.prepareExternalAdoption(id, outgoing, "pdf"),
			acceptExternalAdoption: (prepared) => this.store.acceptExternalAdoption(prepared),
			penDown: () => (this.store.watchPens(), (this.store.pensDown?.size ?? 0) > 0),
			inkFileThere: (id) => this.store.app.vault.adapter.exists(this.store.pinnedPath(id)),
		});
		this.app.workspace.onLayoutReady(() => {
			if (this.unloaded) return;
			this.applyPaper(this.settings.paperStyle);
		});
		installInkPresetActions({
			list: () => this.settings.penPresets,
			save: (next) => {
				this.settings.penPresets = [...next];
				runDetached(this.persistSettings(), "save the ink presets");
			},
		});
		setRoutineNoticesVisible(this.settings.devDiagnostics);
	}

	function linkRenamesFrom(raw: unknown): [string, string][] {
		const pairs: [string, string][] = [];
		if (!Array.isArray(raw)) return pairs;
		for (let i = raw.length - 1; i >= 0 && pairs.length < LINK_RENAME_CAP; i--) {
			const pair: unknown = raw[i];
			if (!Array.isArray(pair) || pair.length !== 2) continue;
			const [from, to] = pair as unknown[];
			if (typeof from === "string" && from && typeof to === "string" && to) pairs.push([from, to]);
		}
		return pairs.reverse();
	}

	function settingsFrom(this: HandwritingPlugin, raw: Partial<HandwritingSettings> | null | undefined): HandwritingSettings {
		const carried = raw !== null && raw !== undefined && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
		return {
			...carried,
			savedViews: Array.isArray(raw?.savedViews) ? raw.savedViews : [],
			linkRenames: linkRenamesFrom(raw?.linkRenames),
			cameras: raw?.cameras && typeof raw.cameras === "object" ? raw.cameras : {},
			inkSizes: {
				pen: clampInkSize(raw?.inkSizes?.pen ?? 1, "pen"),
				highlighter: clampInkSize(raw?.inkSizes?.highlighter ?? 1, "highlighter"),
			},
			inkColors: {
				pen: normalizeInkColor("pen", raw?.inkColors?.pen),
				highlighter: normalizeInkColor("highlighter", raw?.inkColors?.highlighter),
			},
			penPalette: paletteSlots(normalizeInkPalette("pen", raw?.penPalette)),
			highlighterPalette: paletteSlots(normalizeInkPalette("highlighter", raw?.highlighterPalette)),
			pressureSensitivity: pressureChoiceFrom(raw),
			pressureChoice: pressureChoiceFrom(raw),
			inkSmoothing: raw?.inkSmoothing !== false,
			inkAdaptsToTheme: raw?.inkAdaptsToTheme === true,
			inkReadableOnScreen: raw?.inkReadableOnScreen === true,
			inkReadableInExports: raw?.inkReadableInExports !== false,
			autoSvgCopy: raw?.autoSvgCopy === true,
			inkPdfColorMode: normalizePdfPageAssumption(raw?.inkPdfColorMode),
			pageOwners:
				raw?.pageOwners && typeof raw.pageOwners === "object" ? raw.pageOwners : {},
			boardOwners: boardOwnersFrom(raw?.boardOwners),
			boardReleased: boardReleasedFrom(raw?.boardReleased),
			boardDeleted: boardDeletedFrom(raw?.boardDeleted),
			partDoneFollows: partDoneFollowsFrom(raw?.partDoneFollows),
			eraserRadiusPx: clampEraserRadius(raw?.eraserRadiusPx ?? DEFAULT_ERASER_RADIUS_PX),
			mouseInk: raw?.mouseInk === true,
			strokePrediction: raw?.strokePrediction !== false,
			booxMode: raw?.booxMode === true,
			einkHintOffered: raw?.einkHintOffered === true,
			scribbleHintOffered: raw?.scribbleHintOffered === true,
			paperStyle: normalizePaperStyle(raw?.paperStyle),
			pageGuides: raw?.pageGuides === true,
			extendCanvasWhileScrolling: raw?.extendCanvasWhileScrolling === true,
			hideStatusBarOnInkedNotes: raw?.hideStatusBarOnInkedNotes === true,
			penTools: normalizePenToolsMode(raw?.penTools),
			noteZoomControls: normalizeNoteZoomControlsMode(raw?.noteZoomControls),
			zoomRegularNotes: raw?.zoomRegularNotes === true,
			noteZoomControlsRegular: normalizeRegularNoteZoomBarMode(raw?.noteZoomControlsRegular),
			barsRestore: normalizeBarsRestore(raw?.barsRestore),
			eraserMode: raw?.eraserMode === "reticle" ? "reticle" : "stroke",
			penReticle: raw?.penReticle !== false,
			shapeSnap: raw?.shapeSnap !== false,
			scribbleErase: raw?.scribbleErase === true,
			autoAttach: raw?.autoAttach === true,
			checkForUpdates: raw?.checkForUpdates !== false,
			devDiagnostics: raw?.devDiagnostics === true,
			slidesInk: raw?.slidesInk !== false,
			colorSizeCommands: raw?.colorSizeCommands === true,
			penPresets: normalizeInkPresets(raw?.penPresets),
			toolbarCorner: normalizeToolbarCorner(raw?.toolbarCorner),
			stripFoldOrder: normalizeFoldOrder(raw?.stripFoldOrder),
			toolbarBlocks: normalizeToolbarBlocks(raw?.toolbarBlocks),
			inkFolder: normalizeInkFolder(raw?.inkFolder),
			lastSeenVersion: typeof raw?.lastSeenVersion === "string" ? raw.lastSeenVersion : null,
		};
	}

	async function settingsFileIsBlank(this: HandwritingPlugin, startup = true): Promise<boolean> {
		const dir = this.manifest.dir;
		if (!dir) return false;
		try {
			const text = (await this.app.vault.adapter.read(`${dir}/data.json`)).trim();
			if (!text) return true;
			if (!startup) return false;
			const prefix = renamePrefix(JSON.parse(text));
			startupRenames.set(this, { prefix, events: [] });
			return false;
		} catch {
			return false;
		}
	}

	function settingsSnapshot(this: HandwritingPlugin, settings: HandwritingSettings): Record<string, unknown> {
		return JSON.parse(JSON.stringify(settings)) as Record<string, unknown>;
	}

	function applyRuntimeSettings(this: HandwritingPlugin): void {
		setPenToolsMode(this.settings.penTools);
		setNoteZoomControlsMode(this.settings.noteZoomControls);
		setRegularNoteZoomBarMode(this.settings.noteZoomControlsRegular);
		setRegularNoteZoomEnabled(this.settings.zoomRegularNotes);
		setToolbarCorner(this.settings.toolbarCorner);
		setStripFoldOrder(this.settings.stripFoldOrder);
		setToolbarBlocks(this.settings.toolbarBlocks);
		this.applyPaperTo(document, this.settings.paperStyle);
		setScrollExpansionEnabled(this.settings.extendCanvasWhileScrolling);
		setZoomBarCanvasEnabled(this.settings.extendCanvasWhileScrolling);
		setInkSizeMult("pen", this.settings.inkSizes.pen);
		setInkSizeMult("highlighter", this.settings.inkSizes.highlighter);
		setInkPresets(this.settings.penPresets);
		setPressureSensitivity(this.settings.pressureSensitivity);
		setLegacyInkPressure(this.legacyInkPressure ?? null);
		setInkThemeAdaptation(this.settings.inkAdaptsToTheme);
		setInkReadableOnScreen(this.settings.inkReadableOnScreen);
		setInkExportReadability(this.settings.inkReadableInExports);
		refreshInkTheme(document);
		this.applyBooxMode();
		setInkPalette("pen", this.settings.penPalette);
		setInkPalette("highlighter", this.settings.highlighterPalette);
		setInkColorHex("pen", this.settings.inkColors.pen);
		setInkColorHex("highlighter", this.settings.inkColors.highlighter);
		setEraserRadiusPx(this.settings.eraserRadiusPx);
		setEraserWholeStrokes(this.settings.eraserMode === "stroke");
		setShapeSnap(this.settings.shapeSnap);
		setScribbleErase(SCRIBBLE_ERASE_SHIPS && this.settings.scribbleErase);
		setAutoAttach(AUTO_ATTACH_SHIPS && this.settings.autoAttach);
	}

	async function onExternalSettingsChange(this: HandwritingPlugin): Promise<void> {
		const batch = startupRenames.get(this);
		const order = settingsOrder(this);
		const number = ++order.started, saved = order.saved;
		const ticket = {};
		if (batch) {
			batch.refresh = ticket;
			if (batch.attempt) batch.attempt.overlap = true;
		}
		let fresh: Partial<HandwritingSettings> | null | undefined;
		try {
			fresh = (await this.loadData()) as Partial<HandwritingSettings> | null | undefined;
			if (batch && batch.refresh !== ticket) return;
		} finally {
			if (batch?.refresh === ticket) {
				batch.refresh = undefined;
				const held = heldAttempt(batch);
				if (held) held.failedRefresh = fresh === null || fresh === undefined ? ticket : undefined;
			}
		}
		if (!batch) {
			if (saved !== order.saved) {
				if (order.refreshed === order.saved) return;
				order.refreshed = order.saved;
				return this.onExternalSettingsChange();
			}
			if (number < order.taken) return;
			if (fresh != null) order.taken = number;
		}
		if (fresh === undefined || fresh === null) return;
		if (batch) {
			batch.clock = (batch.clock ?? 0) + 1;
			if (batch.attempt) observeStartup(batch, batch.attempt, fresh);
		}
		this.settingsReadFailed = false;
		settingsFileState.set(this, "seen");
		const { merged, localChanges, renameHeld } = this.mergeSettings(fresh);
		if (renameHeld) {
			merged.linkRenames = renameHeld;
			this.settingsDirty = true;
		}
		if (batch?.attempt) keepStartupResets(this, batch.attempt, merged);
		this.takeMergedSettings(merged);
		this.settingsBaseline = this.settingsSnapshot(this.settingsFrom(fresh));
		this.applyRuntimeSettings();
		this.applyPaper(this.settings.paperStyle);
		if (localChanges) this.saveSettingsNow();
		if (batch && !batch.events.length) startupRenames.delete(this);
		else if (batch && (batch.attempt ? batch.attempt.acknowledged : matchesStartup(batch, fresh))) debounceLinkSave(this, batch);
	}

	function inkShapingKey(this: HandwritingPlugin): string {
		const s = this.settings;
		const unmarked = this.legacyInkPressure ?? `switch ${s.pressureSensitivity}`;
		return `${unmarked}|${s.inkSmoothing}|${s.booxMode}|${s.inkAdaptsToTheme}|${s.inkReadableOnScreen}`;
	}

	function setPressureSwitch(this: HandwritingPlugin, on: boolean): void {
		const before = this.inkShapingKey();
		this.settings.pressureSensitivity = on;
		this.settings.pressureChoice = on;
		this.legacyInkPressure = lockOnSwitch(on);
		setPressureSensitivity(on);
		setLegacyInkPressure(this.legacyInkPressure);
		if (this.inkShapingKey() !== before) {
			repaintAllInkOverlays();
			embedInkRepaintAll();
		}
	}

	function takeMergedSettings(this: HandwritingPlugin, merged: HandwritingSettings): void {
		const folderBefore = this.settings.inkFolder;
		const mouseBefore = this.settings.mouseInk;
		const slidesBefore = this.settings.slidesInk;
		const svgCopyBefore = this.settings.autoSvgCopy;
		const shapedBefore = this.inkShapingKey();
		const autoAttachBefore = this.settings.autoAttach;
		const before = JSON.stringify(this.settingsSnapshot(this.settings));
		Object.assign(this.settings, merged);
		if (this.settings.inkFolder !== folderBefore) this.store.useInkFolder(this.settings.inkFolder);
		if (this.settings.mouseInk !== mouseBefore) setMouseInk(this.settings.mouseInk);
		if (JSON.stringify(this.settingsSnapshot(this.settings)) !== before) {
			try {
				this.applyRuntimeSettings();
				this.refreshSettingSurfaces();
				if (this.inkShapingKey() !== shapedBefore) {
					repaintAllInkOverlays();
					embedInkRepaintAll();
				} else if (this.settings.autoAttach !== autoAttachBefore) {
					repaintAllInkOverlays();
				}
				if (this.settings.slidesInk !== slidesBefore) this.applySlidesInk(this.settings.slidesInk);
				if (this.settings.autoSvgCopy !== svgCopyBefore) this.svgCopy?.turnedOff();
			} catch (err) {
				console.error("[handwriting] refreshing the screens after a synced setting failed", err);
			}
		}
	}

	function refreshSettingSurfaces(this: HandwritingPlugin): void {
		refreshNoteZoomControlsAll();
		this.refreshHeaderActions();
		refreshPenToolsAll();
		this.applyStatusBarVisibility();
		this.applyGatedCommandRegistration();
		updatePreferencesChanged();
	}

	function mergeSettings(this: HandwritingPlugin, fresh: Partial<HandwritingSettings> | null | undefined, omitRenames?: boolean): SettingsMerge {
		const current = this.settingsFrom(fresh);
		const disk = current as unknown as Record<string, unknown>;
		const pending = pendingRenames.get(this);
		const base = this.settingsBaseline;
		const mine = this.settings as unknown as Record<string, unknown>;
		const out: Record<string, unknown> = { ...disk };
		let localChanges = false;
		const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
		for (const key of Object.keys(mine)) {
			if (key === "linkRenames" && pending) continue;
			if (same(mine[key], base[key])) continue;
			localChanges = true;
			const ours = mine[key];
			const theirs = disk[key];
			if (key !== "toolbarBlocks" && isPlainObject(ours) && isPlainObject(theirs)) {
				const was = isPlainObject(base[key]) ? base[key] : {};
				const entries: Record<string, unknown> = { ...theirs };
				for (const inner of new Set([...Object.keys(was), ...Object.keys(ours)])) {
					if (same(ours[inner], was[inner])) continue;
					if (inner in ours) entries[inner] = ours[inner];
					else delete entries[inner];
				}
				out[key] = entries;
			} else {
				out[key] = ours;
			}
		}
		const merged = out as unknown as HandwritingSettings;
		if (pending && !omitRenames) {
			const hidden = pending.hidden;
			if (hidden && same(current.linkRenames, hidden.written) && !same(hidden.before, hidden.written)) {
				merged.linkRenames = hidden.before;
				localChanges = true;
			}
			const result = mergedRenames(pending, merged.linkRenames);
			if (!result || result.held) return { merged, localChanges, renameHeld: result?.held ?? this.settings.linkRenames };
			merged.linkRenames = result.history;
			return { merged, localChanges: true, confirmed: result.confirmed };
		}
		return { merged, localChanges };
	}

	function applyBooxMode(this: HandwritingPlugin): void {
		const on = this.settings.booxMode;
		if (this.booxModeApplied !== on) {
			this.booxModeApplied = on;
			discardHintSamples();
			resetEinkHintProgress();
		}
		document.body.classList.toggle("handwriting-boox", on);
		setPredictionEink(on);
		setPrediction(on || this.settings.strokePrediction);
		setInkShaping(this.settings.inkSmoothing && !on);
		setPenReticle(this.settings.penReticle && !on);
		refreshAllStrips();
	}

	function saveSettingsNow(this: HandwritingPlugin): void {
		runDetached(this.persistSettings(), "save settings");
	}

	function persistSettings(this: HandwritingPlugin, onHide = false, startup?: StartupRenames): Promise<void> {
		const owed = this.settingsDirty;
		if (this.settingsTimer !== null) {
			window.clearTimeout(this.settingsTimer);
			this.settingsTimer = null;
		}
		this.settingsDirty = false;
		if (this.settingsReadFailed) return Promise.resolve();
		if (onHide && !owed && this.settingsWriting && deferredSettings.has(this) && settingsFileState.get(this) === "seen") {
			if (this.settingsReading || retrySettingsAtSend.get(this) === JSON.stringify(this.settings)) {
				return this.settingsWriting;
			}
		}
		if (onHide && deferredSettings.has(this) && (!this.settingsWriting || this.settingsReading)) {
			this.settingsDirty = true;
			return Promise.resolve();
		}
		const hidePending = onHide && (!this.freshInstall || settingsFileState.has(this)) ? pendingRenames.get(this) : undefined;
		const hide = onHide ? this.mergeSettings(this.settingsBaseline, !!hidePending) : undefined;
		if (hide && !hide.localChanges && !hidePending) return Promise.resolve();
		const send = (data: HandwritingSettings, accepted?: (sent: Record<string, unknown>) => Promise<void>): Promise<void> => {
			const sent = this.settingsSnapshot(data);
			if (deferredSettings.has(this)) retrySettingsAtSend.set(this, JSON.stringify(this.settings));
			return this.saveData(data).then(() => {
				settingsOrder(this).saved++;
				settingsFileState.set(this, "seen");
				deferredSettings.delete(this);
				retrySettingsAtSend.delete(this);
				if (accepted) return accepted(sent);
				this.settingsBaseline = sent;
			});
		};
		const hideSend = (data: HandwritingSettings, snapshot?: Promise<void>): Promise<void> => {
			const write = send(data);
			const sent = snapshot ? Promise.allSettled([write, snapshot]).then(results => {
				for (const result of results) if (result.status === "rejected") throw result.reason;
			}) : write;
			this.settingsHideWrite = sent;
			this.settingsHideSent = (this.settingsHideSent ?? 0) + 1;
			const done = (): void => {
				if (this.settingsHideWrite === sent) this.settingsHideWrite = null;
			};
			sent.then(done, done);
			return sent;
		};
		const saveMerged = (fresh: Partial<HandwritingSettings> | null | undefined, hiding = false): Promise<void> => {
			const { merged, localChanges, renameHeld, confirmed } = this.mergeSettings(fresh ?? this.settingsBaseline);
			if (renameHeld) {
				this.settingsDirty = true;
				this.takeMergedSettings({ ...merged, linkRenames: renameHeld });
				if (localChanges) return send(merged);
				this.settingsBaseline = this.settingsSnapshot(merged);
				return Promise.resolve();
			}
			this.takeMergedSettings(merged);
			const write = hiding ? hideSend : send;
			const pending = pendingRenames.get(this);
			if (!pending) return write(merged);
			if (confirmed) {
				pending.base = confirmed.history;
				pending.events.splice(0, confirmed.count);
			}
			const count = pending.events.length;
			pending.attempt = { history: merged.linkRenames, count };
			return write(merged).then(() => {
				pending.base = merged.linkRenames;
				pending.events.splice(0, count);
				pending.attempt = undefined;
				pending.hidden = undefined;
				if (!pending.events.length) pendingRenames.delete(this);
			});
		};
		const dispatchHide = (): Promise<void> => {
			if (!hidePending || !hide) return saveMerged(undefined, true);
			if (!hide.localChanges) {
				if (this.settingsReading) this.settingsHideSent = (this.settingsHideSent ?? 0) + 1;
				return this.settingsWriting ?? Promise.resolve();
			}
			const written = hide.merged.linkRenames;
			const snapshot = this.loadData().then((raw) => {
				if (isPlainObject(raw)) hidePending.hidden = { before: linkRenamesFrom(raw.linkRenames), written };
			}).catch(() => {});
			return hideSend(hide.merged, snapshot);
		};
		let deferred = false;
		const defer = (): void => {
			deferred = true;
			settingsFileState.set(this, "seen");
			deferredSettings.add(this);
		};
		const confirm = (batch: StartupRenames, attempt: StartupAttempt, current: unknown): void => {
			if (batch.attempt !== attempt || !attempt.acknowledged || batch.held) return;
			if (current === null || current === undefined) return defer();
			observeStartup(batch, attempt, current);
			if (batch.held || !attempt.observed) return;
			batch.prefix = attempt.observed;
			batch.events.splice(0, attempt.count);
			batch.attempt = undefined;
			if (!batch.events.length) startupRenames.delete(this);
		};
		const reconcile = (batch: StartupRenames, attempt: StartupAttempt, raw: unknown): void => {
			if (raw === null || raw === undefined) return defer();
			const fresh = raw as Partial<HandwritingSettings>;
			const { merged } = this.mergeSettings(fresh);
			keepStartupResets(this, attempt, merged);
			this.takeMergedSettings(merged);
			this.settingsBaseline = this.settingsSnapshot(this.settingsFrom(fresh));
			confirm(batch, attempt, fresh);
			if (!batch.attempt) deferredSettings.delete(this);
		};
		const retry = async (batch: StartupRenames, raw: unknown): Promise<void> => {
			if (raw === null || raw === undefined) return defer();
			if (batch.attempt) {
				if (batch.attempt.acknowledged) reconcile(batch, batch.attempt, raw);
				return;
			}
			if (!matchesStartup(batch, raw) || !matchesStartup(batch, this.settings)) {
				if (owed) this.settingsDirty = true;
				return;
			}
			const data = this.mergeSettings(raw).merged;
			const count = batch.events.length;
			if (data.linkRenames.length + count > LINK_RENAME_CAP) {
				holdStartup(batch);
				if (owed) this.settingsDirty = true;
				return;
			}
			const history = [...data.linkRenames, ...batch.events].map(([from, to]): [string, string] => [from, to]);
			const outgoing = { ...data, linkRenames: history };
			const attempt: StartupAttempt = {
				base: batch.prefix!, sent: JSON.stringify(history), count, overlap: !!batch.refresh,
				values: this.settingsSnapshot(outgoing), live: this.settingsSnapshot(this.settings),
				resets: new Set<string>(),
			};
			batch.attempt = attempt;
			batch.refresh = undefined;
			try {
				await send(outgoing, async sent => {
					if (batch.attempt !== attempt) return;
					attempt.acknowledged = true;
					if (!attempt.overlap) {
						const { merged } = this.mergeSettings(raw);
						keepStartupResets(this, attempt, merged);
						this.takeMergedSettings(merged);
						this.settingsBaseline = sent;
						this.settings.linkRenames = history;
						confirm(batch, attempt, sent);
						return;
					}
					batch.refresh = undefined;
					const clock = batch.clock;
					const current: unknown = await this.loadData();
					if (clock !== batch.clock || batch.refresh) return defer();
					reconcile(batch, attempt, current);
				});
			} catch (error) {
				if (!attempt.acknowledged) holdStartup(batch);
				throw error;
			}
		};
		let rereadHeld = false;
		const readThenSend = (): Promise<void> => {
			const order = settingsOrder(this);
			const number = ++order.started, saved = order.saved;
			this.settingsReading = true;
			const seen = this.settingsHideSent ?? 0;
			const heldBatch = startupRenames.get(this);
			const held = heldAttempt(heldBatch);
			const failedRefresh = held?.failedRefresh;
			const version = (startup ?? heldBatch)?.clock;
			return this.loadData().then(
				(fresh) => {
					this.settingsReading = false;
					const hide = this.settingsHideWrite;
					if (hide) return hide.then(readThenSend, readThenSend);
					if ((this.settingsHideSent ?? 0) !== seen) return readThenSend();
					if (!startup && !heldBatch) {
						if (saved !== order.saved || number < order.taken) return readThenSend();
						if (fresh != null) order.taken = number;
					}
					if (fresh !== null && fresh !== undefined) settingsFileState.set(this, "seen");
					if (startup) {
						if (version !== startup.clock) return readThenSend();
						const batch = startup;
						startup = undefined;
						return retry(batch, fresh);
					}
					const current = startupRenames.get(this);
					if (held !== heldAttempt(current)) return defer();
					if (held && heldBatch) {
						if (current !== heldBatch || heldBatch.refresh || (held.failedRefresh && held.failedRefresh !== failedRefresh)) return defer();
						if (version !== heldBatch.clock) {
							if (rereadHeld) return defer();
							rereadHeld = true;
							return readThenSend();
						}
					}
					if (fresh === null && (!this.freshInstall || settingsFileState.has(this))) return defer();
					if (fresh === undefined) {
						if (settingsFileState.get(this) !== "blank") return defer();
						deferredSettings.add(this);
						this.settingsReading = true;
						return settingsFileIsBlank.call(this, false).then((blank) => {
							this.settingsReading = false;
							const pending = this.settingsHideWrite;
							if (pending) return pending.then(readThenSend, readThenSend);
							if ((this.settingsHideSent ?? 0) !== seen) return readThenSend();
							if (!blank || settingsFileState.get(this) !== "blank") return defer();
							return saveMerged(undefined);
						});
					}
					if (held && !held.resetsSettled && fresh !== null) {
						const { merged } = this.mergeSettings(fresh as Partial<HandwritingSettings>);
						keepStartupResets(this, held, merged);
						this.takeMergedSettings(merged);
						return send(merged).then(() => {
							if (startupRenames.get(this)?.attempt === held) held.resetsSettled = true;
						});
					}
					return saveMerged(fresh as Partial<HandwritingSettings> | null | undefined);
				},
				(err: unknown) => {
					this.settingsReading = false;
					throw err;
				}
			);
		};
		if (onHide && this.settingsHideWrite) {
			this.settingsDirty = owed;
			return this.settingsHideWrite;
		}
		if (this.settingsWriting) {
			if (onHide && this.settingsReading) return dispatchHide();
			this.settingsWriteAgain = true;
			return this.settingsWriting;
		}
		const writeOnce = (): Promise<void> => {
			if (!onHide) return readThenSend();
			const dispatched = dispatchHide();
			onHide = false;
			if (!hidePending) return dispatched;
			return dispatched.then(readThenSend);
		};
		const write = (): Promise<void> =>
			writeOnce().then(
				() => {
					if (deferred) {
						this.settingsDirty = true;
						this.settingsWriteAgain = false;
						this.settingsWriting = null;
						return;
					}
					if (!this.settingsWriteAgain) {
						this.settingsWriting = null;
						return;
					}
					this.settingsWriteAgain = false;
					this.settingsWriting = write();
					return this.settingsWriting;
				},
				(err: unknown) => {
					retrySettingsAtSend.delete(this);
					this.settingsWriting = null;
					this.settingsWriteAgain = false;
					this.settingsDirty = true;
					throw err;
				}
			);
		this.settingsWriting = write();
		return this.settingsWriting;
	}

	async function flushSettings(this: HandwritingPlugin, onHide = false): Promise<void> {
		const batch = startupRenames.get(this);
		if (!onHide && batch?.events.length && !this.settingsReadFailed && !batch.held && batch.prefix !== undefined) {
			return drainStartup(this, batch);
		}
		if (this.settingsTimer !== null) {
			window.clearTimeout(this.settingsTimer);
			this.settingsTimer = null;
		}
		if (!this.settingsDirty && !(onHide && this.settingsWriting)) return;
		return this.persistSettings(onHide);
	}

export function boardOwnersFrom(raw: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	for (const [id, path] of Object.entries(raw as Record<string, unknown>)) {
		if (!isSafePageId(id) || !isBoardInkId(id)) continue;
		if (typeof path !== "string" || !isBoardPath(path)) continue;
		out[id] = path;
	}
	return out;
}

export function boardReleasedFrom(raw: unknown): Record<string, true> {
	const out: Record<string, true> = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	for (const [id, mark] of Object.entries(raw as Record<string, unknown>)) {
		if (!isSafePageId(id) || !isBoardInkId(id) || mark !== true) continue;
		out[id] = true;
	}
	return out;
}

export function boardDeletedFrom(raw: unknown): Record<string, BoardDeleted> {
	const out: Record<string, BoardDeleted> = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	const sound = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
	for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!isSafePageId(id) || !isBoardInkId(id) || !value || typeof value !== "object" || Array.isArray(value)) continue;
		const { path, deletedAt, mtime, size, ink, reused } = value as Record<string, unknown>;
		if (typeof path !== "string" || !isBoardPath(path)) continue;
		if (typeof deletedAt !== "number" || !Number.isFinite(deletedAt) || deletedAt <= 0) continue;
		out[id] = {
			path,
			deletedAt,
			...(sound(mtime) && sound(size) ? { mtime, size } : {}),
			...(typeof ink === "string" && ink !== "" && ink.length <= 64 ? { ink } : {}),
			...(reused === true ? { reused } : {}),
		};
	}
	return out;
}

function partDoneFollowsFrom(raw: unknown): Record<string, PartDoneFollow> {
	const out: Record<string, PartDoneFollow> = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	for (const [path, value] of Object.entries(raw as Record<string, unknown>)) {
		if (path === "" || !value || typeof value !== "object" || Array.isArray(value)) continue;
		const e = value as Record<string, unknown>;
		if (!isSafePageId(e.held) || !isSafePageId(e.id) || e.held === e.id) continue;
		if (typeof e.rounds !== "number" || !Number.isFinite(e.rounds) || e.rounds < 0) continue;
		if (typeof e.keptLive !== "boolean") continue;
		if (e.wrote !== undefined && typeof e.wrote !== "string") continue;
		const kind = e.kind === "move" || e.kind === "copy" ? ({ kind: e.kind } as const) : {};
		const copied = copiedFrom(e.copied);
		out[path] = { held: e.held, id: e.id, rounds: e.rounds, keptLive: e.keptLive, ...(typeof e.wrote === "string" ? { wrote: e.wrote } : {}), ...kind, ...(copied ? { copied } : {}) };
	}
	return out;
}

function copiedFrom(raw: unknown): Record<string, string> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const entries = Object.entries(raw as Record<string, unknown>);
	if (entries.length === 0 || !entries.every(([id, stamp]) => isSafePageId(id) && typeof stamp === "string")) return undefined;
	return Object.fromEntries(entries) as Record<string, string>;
}

function svgCopyOn(this: HandwritingPlugin): boolean {
	return AUTO_SVG_COPY_SHIPS && this.settings?.autoSvgCopy === true;
}

export function installPluginSettings(proto: HandwritingPlugin): void {
	installMethods(proto, {
		svgCopyOn,
		inkFolderMoving,
		changeInkFolder,
		loadSettings,
		settingsFrom,
		settingsFileIsBlank,
		settingsSnapshot,
		applyRuntimeSettings,
		onExternalSettingsChange,
		inkShapingKey,
		setPressureSwitch,
		takeMergedSettings,
		refreshSettingSurfaces,
		mergeSettings,
		applyBooxMode,
		saveSettingsNow,
		persistSettings,
		flushSettings,
	});
}
