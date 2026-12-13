/**
 * AUTO-SAVE INK AS SVG, the setting row: its words, default off, and what the row's toggle and a synced settings file
 * do to the automatic svg copy. The copier's own steps are src/export/AutoSvgCopy.test.ts.
 *
 * WHAT RUNS FOR REAL: the plugin's onload, loadSettings, the settings tab's definitions and its setControlValue,
 * onExternalSettingsChange, the page store's save, and the copier behind it. Faked: the vault, local storage, and the
 * open note's ink (one note, Lecture.md, holding one stroke). Cells:
 *   1. the row: last in Export, a toggle, the title and description word for word.
 *   2. default off: only a stored true reads on.
 *   3. off gives no copy: a note's save and the app hidden write no svg; on, the same steps write one.
 *   4. turning on makes no files: nothing is written until the ink changes, and nothing owed from before carries over.
 *   5. a settings file synced in does what the toggle does.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { installFakeWindow } from "../../test/routerHarness";

// Turning the row on asks first (AutoSvgCopyAsk.test.ts); here each ask keeps its answer and the cells answer yes.
const asks = vi.hoisted(() => [] as ((yes: boolean) => void)[]);
vi.mock("./AutoSvgCopyAsk", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	askAutoSvgCopy: (_app: unknown, done: (yes: boolean) => void) => void asks.push(done),
}));

vi.mock("../slides/SlidesInkSurface", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	settleSlidesInk: vi.fn(async () => true),
	slidesParkedInk: vi.fn(() => false),
}));

installFakeWindow();

function fakeDocument(): Record<string, unknown> {
	const sink = { add: () => {}, remove: () => {}, contains: () => false, toggle: () => false };
	return {
		body: { classList: sink, querySelector: () => null, querySelectorAll: () => [], appendChild: () => {} },
		documentElement: { classList: sink },
		head: { appendChild: () => {} },
		createElement: () => ({ classList: sink, style: {}, appendChild: () => {}, setAttribute: () => {} }),
		addEventListener: () => {},
		removeEventListener: () => {},
		querySelector: () => null,
		querySelectorAll: () => [],
	};
}

const mainDoc = fakeDocument();
(globalThis as Record<string, unknown>).document = mainDoc;
(globalThis as Record<string, unknown>).MutationObserver = class {
	observe() {}
	disconnect() {}
	takeRecords() { return []; }
};
Object.assign(window, {
	setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
	clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
	addEventListener: () => {},
	removeEventListener: () => {},
	document: mainDoc,
	matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
	getComputedStyle: () => ({ getPropertyValue: () => "" }),
});

import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import { AUTO_ATTACH_SHIPS, AUTO_SVG_COPY_SHIPS } from "./HandwritingSettingTab";
import { inlineInk } from "../inline/InkOverlayRegistry";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { emptyPage } from "../model/PageData";
import { SVG_COPY_OWED_KEY } from "../export/AutoSvgCopy";

const TITLE = "Auto-save ink as SVG (handwriting only)";
const DESC = "Save each note's ink as an SVG file next to the note. Default off.";
const ID = "page-lecture";
const NOTE = "Lecture.md";
const COPY = "Lecture.ink.svg";

const noop = () => {};
const emptyEventRef = {};

function stroke(id: string): InkStroke {
	const points = [{ x: 10, y: 20, pressure: 0.5, t: 0 }, { x: 20, y: 30, pressure: 0.6, t: 4 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 7, points, bbox: computeBBox(points, 4) };
}
const INK = [stroke("s1")];

type Plugin = Record<string, any> & { onload(): Promise<void>; onunload(): void; settings: Record<string, unknown> };
type Rig = {
	plugin: Plugin;
	/** Every .svg path the vault was asked to create or write, in order. */
	svgWrites: string[];
	/** What data.json holds: the last object saveData was handed. */
	saved(): Record<string, unknown> | null;
	/** The file as another device would have synced it in. */
	setDisk(raw: unknown): void;
	/** The copier's owed list as this device's local storage holds it, or null when never stored. */
	storedOwed(): unknown;
};

let live: Plugin | null = null;

async function loadPlugin(raw: unknown, owedBefore?: string[]): Promise<Rig> {
	let disk: unknown = raw;
	let saved: Record<string, unknown> | null = null;
	const files = new Map<string, string>();
	const local = new Map<string, unknown>();
	if (owedBefore) local.set(SVG_COPY_OWED_KEY, JSON.stringify(owedBefore));
	const svgWrites: string[] = [];
	const wrote = (path: string, text: string): void => {
		files.set(path, text);
		if (path.endsWith(".svg")) svgWrites.push(path);
	};
	const app = {
		loadLocalStorage: (k: string) => (local.has(k) ? local.get(k) : null),
		saveLocalStorage: (k: string, v: unknown) => void local.set(k, v),
		vault: {
			adapter: {
				exists: async (p: string) => files.has(p),
				read: async (p: string) => files.get(p) ?? "",
				write: async (p: string, t: string) => wrote(p, t),
				mkdir: async () => {},
				list: async () => ({ files: [], folders: [] }),
				stat: async (p: string) => (files.has(p) ? { type: "file", ctime: 1, mtime: 1, size: files.get(p)!.length } : null),
				remove: async () => {},
				rename: async () => {},
			},
			on: () => emptyEventRef,
			getFileByPath: () => null,
			getMarkdownFiles: () => [],
			getFiles: () => [],
			getAbstractFileByPath: (p: string) => (p === NOTE || files.has(p) ? Object.assign(new TFile(), { path: p }) : null),
			create: async (p: string, t: string) => {
				wrote(p, t);
				return Object.assign(new TFile(), { path: p });
			},
			modify: async (f: { path: string }, t: string) => wrote(f.path, t),
			cachedRead: async () => "",
			read: async () => "",
			configDir: ".obsidian",
		},
		workspace: {
			on: () => emptyEventRef,
			onLayoutReady: (fn: () => void) => fn(),
			getLeavesOfType: () => [],
			getActiveFile: () => null,
			getActiveViewOfType: () => null,
			activeLeaf: null,
			iterateAllLeaves: noop,
			trigger: noop,
		},
		metadataCache: { on: () => emptyEventRef, getFileCache: () => null, getCache: () => null },
		keymap: { pushScope: noop, popScope: noop },
		scope: {},
		fileManager: { processFrontMatter: async () => {} },
	};
	const plugin = new (HandwritingPlugin as unknown as new (a: unknown, m: unknown) => Plugin)(app, {});
	Object.assign(plugin, {
		// The copy does not ship in this release, so the plugin's own switch reads off whatever is stored
		// (ShipsWithoutAttachSvgAdvanced.test.ts). These cells turn the copy on directly: it reads the stored value.
		svgCopyOn(this: Plugin): boolean {
			return this.settings?.autoSvgCopy === true;
		},
		app,
		manifest: { id: "handwriting", version: "0.0.0-test", dir: ".obsidian/plugins/handwriting" },
		addCommand: (command: unknown) => command,
		registerView: noop,
		addSettingTab: noop,
		addRibbonIcon: () => ({ addClass: noop }),
		addStatusBarItem: () =>
			new Proxy({}, { get: (_t, k) => (k === "style" || k === "classList" || k === "dataset" ? new Proxy({}, { get: () => noop }) : noop) }),
		registerEvent: (ref: unknown) => ref,
		registerDomEvent: noop,
		registerInterval: (id: unknown) => id,
		registerEditorExtension: noop,
		registerMarkdownPostProcessor: noop,
		registerObsidianProtocolHandler: noop,
		register: noop,
		loadData: async () => (disk === undefined ? undefined : JSON.parse(JSON.stringify(disk))),
		saveData: async (data: Record<string, unknown>) => {
			saved = JSON.parse(JSON.stringify(data));
		},
	});
	await plugin.onload();
	live = plugin;
	vi.useFakeTimers();
	// The open note Lecture.md and its ink, as the copy's host reads them.
	vi.spyOn(inlineInk, "pathForPageId").mockImplementation((id: string) => (id === ID ? NOTE : null));
	vi.spyOn(inlineInk, "isLoaded").mockImplementation((p: string) => p === NOTE);
	vi.spyOn(inlineInk, "strokes").mockImplementation(((p: string) => (p === NOTE ? INK : null)) as never);
	vi.spyOn(inlineInk, "settle").mockResolvedValue(true);
	vi.spyOn(inlineInk, "parkedInk").mockReturnValue(false);
	plugin.exportedStrokes = (p: string) => (p === NOTE ? INK : null);
	return {
		plugin,
		svgWrites,
		saved: () => saved,
		setDisk: (r) => {
			disk = r;
		},
		storedOwed: () => (local.has(SVG_COPY_OWED_KEY) ? local.get(SVG_COPY_OWED_KEY) : null),
	};
}

afterEach(() => {
	live?.svgCopy?.dispose();
	live?.onunload();
	live = null;
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function tabFor(plugin: Plugin) {
	const tab = Object.create(HandwritingSettingTab.prototype) as {
		plugin: unknown;
		update?: () => void;
		getSettingDefinitions(): Row[];
		getControlValue(key: string): unknown;
		setControlValue(key: string, value: unknown): void;
	};
	tab.plugin = plugin;
	tab.update = () => {};
	return tab;
}

type Row = { type?: string; heading?: string; name?: string; desc?: string; aliases?: unknown; items?: Row[]; control?: { type: string; key: string } };
const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flatten(r.items) : [r]));

/** Lets the settings write a toggle schedules land in saveData: the save chain is promises only. */
async function flushSaves(): Promise<void> {
	for (let i = 0; i < 400; i++) await Promise.resolve();
}

/** Runs the copier's timers and the promises between them. */
async function run(): Promise<void> {
	for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(0);
}

/** A stroke on Lecture.md: its page handed to the store's save, as the pen does. */
function writeOnNote(rig: Rig): void {
	const page = emptyPage(ID);
	page.strokes = [...INK];
	rig.plugin.store.schedule(ID, page);
}

/** The app hidden: every owed copy starts now; then the copies run to their end. */
async function hideApp(rig: Rig): Promise<void> {
	rig.plugin.svgCopy.hidden();
	await run();
}

describe("cell 1: the row", () => {
	// The row is on the page only while the copy ships; ShipsWithoutAttachSvgAdvanced.test.ts holds it off the page now.
	it.skipIf(!AUTO_SVG_COPY_SHIPS)("sits first in Modes, the section right after Files and right before Ink, above Pen only mode: a toggle on autoSvgCopy with the title and description word for word", async () => {
		const { plugin } = await loadPlugin({});
		const defs = tabFor(plugin).getSettingDefinitions();
		const groups = defs.filter((d) => d.type === "group");
		const at = groups.findIndex((d) => d.heading === "Modes");
		expect(groups.map((d) => d.heading ?? d.items?.[0]?.name).slice(at - 1, at + 2), "Modes between Files and Ink").toEqual(["Files", "Modes", "Ink"]);
		const rows = flatten(groups[at]?.items ?? []);
		expect(rows.map((r) => r.name), "the Modes rows").toEqual([TITLE, ...(AUTO_ATTACH_SHIPS ? ["Automatic ink attaching mode"] : []), "Pen only mode (touch off)"]);
		const row = rows[0]!;
		expect(row.desc).toBe(DESC);
		expect(row.control).toEqual({ type: "toggle", key: "autoSvgCopy" });
		expect(row.aliases, "no other words for settings search").toBeUndefined();
		const page = flatten(defs);
		expect(page.filter((r) => r.name === TITLE), "one row on the page has the title").toHaveLength(1);
		expect(page.filter((r) => r.control?.key === "autoSvgCopy"), "one control on the page sets it").toHaveLength(1);
	});
});

describe("cell 2: default off", () => {
	it.each([
		["missing", {}, false],
		["no settings file", undefined, false],
		["true", { autoSvgCopy: true }, true],
		["a string", { autoSvgCopy: "on" }, false],
		["a number", { autoSvgCopy: 1 }, false],
		["null", { autoSvgCopy: null }, false],
		["false", { autoSvgCopy: false }, false],
	] as const)("%s reads %s", async (_label, raw, on) => {
		const { plugin } = await loadPlugin(raw);
		expect(plugin.settings.autoSvgCopy, `autoSvgCopy after loading ${JSON.stringify(raw)}`).toBe(on);
		expect(tabFor(plugin).getControlValue("autoSvgCopy"), "the row's toggle").toBe(on);
		expect(plugin.svgCopyOn?.(), "what the copy reads, turned on directly").toBe(on);
		expect(HandwritingPlugin.prototype.svgCopyOn?.call(plugin), "the plugin's own switch, held off while the copy does not ship").toBe(AUTO_SVG_COPY_SHIPS && on);
	});
});

describe("cell 3: off gives no copy", () => {
	it.each([
		["stored off", { autoSvgCopy: false }],
		["never stored", {}],
	] as const)("%s: a note's save and the app hidden write no svg and owe nothing", async (_label, raw) => {
		const rig = await loadPlugin(raw);
		writeOnNote(rig);
		expect(rig.plugin.svgCopy.isOwed(ID), "a save while off owes nothing").toBe(false);
		await hideApp(rig);
		expect(rig.svgWrites).toEqual([]);
		expect(rig.storedOwed(), "no owed list stored").toBeNull();
	});

	it("on: the same save and hide write the note's svg beside it", async () => {
		const rig = await loadPlugin({ autoSvgCopy: true });
		writeOnNote(rig);
		expect(rig.plugin.svgCopy.isOwed(ID), "a save while on owes a copy").toBe(true);
		await hideApp(rig);
		expect(rig.svgWrites).toEqual([COPY]);
		expect(rig.plugin.svgCopy.isOwed(ID), "written, so owed no more").toBe(false);
	});
});

describe("cell 4: turning on makes no files", () => {
	it("the row turned on is saved, writes nothing, and the next stroke's save is what writes the svg", async () => {
		const rig = await loadPlugin({});
		const tab = tabFor(rig.plugin);
		tab.setControlValue("autoSvgCopy", true);
		asks.shift()!(true);
		await flushSaves();
		expect(rig.plugin.settings.autoSvgCopy).toBe(true);
		expect(rig.saved()?.autoSvgCopy, "on is saved").toBe(true);
		expect(tab.getControlValue("autoSvgCopy"), "the toggle shows on").toBe(true);
		await hideApp(rig);
		expect(rig.svgWrites, "turned on and the app hidden: no file").toEqual([]);
		writeOnNote(rig);
		await hideApp(rig);
		expect(rig.svgWrites, "the ink changed: its svg").toEqual([COPY]);
	});

	it("a copy owed when it was turned off is dropped: turned on again, nothing is written", async () => {
		const rig = await loadPlugin({ autoSvgCopy: true });
		const tab = tabFor(rig.plugin);
		writeOnNote(rig);
		expect(rig.plugin.svgCopy.isOwed(ID), "premise: owed while on").toBe(true);
		tab.setControlValue("autoSvgCopy", false);
		await flushSaves();
		expect(rig.saved()?.autoSvgCopy, "off is saved").toBe(false);
		expect(rig.plugin.svgCopy.isOwed(ID), "turned off: nothing owed").toBe(false);
		expect(JSON.parse(rig.storedOwed() as string), "turned off: the stored list is empty").toEqual([]);
		tab.setControlValue("autoSvgCopy", true);
		asks.shift()!(true);
		await hideApp(rig);
		expect(rig.svgWrites).toEqual([]);
	});

	it("an owed list left from a session before, launched with it off: turned on, none of it is written", async () => {
		const rig = await loadPlugin({ autoSvgCopy: false }, [ID]);
		expect(rig.plugin.svgCopy.isOwed(ID), "premise: the list was read at launch").toBe(true);
		tabFor(rig.plugin).setControlValue("autoSvgCopy", true);
		asks.shift()!(true);
		expect(rig.plugin.svgCopy.isOwed(ID), "turned on: nothing owed").toBe(false);
		await hideApp(rig);
		expect(rig.svgWrites).toEqual([]);
	});
});

describe("cell 5: a settings file synced in", () => {
	it("synced off drops what was owed; synced on again writes nothing until the ink changes", async () => {
		const rig = await loadPlugin({ autoSvgCopy: true });
		writeOnNote(rig);
		expect(rig.plugin.svgCopy.isOwed(ID), "premise: owed while on").toBe(true);
		rig.setDisk({ autoSvgCopy: false });
		await rig.plugin.onExternalSettingsChange();
		expect(rig.plugin.settings.autoSvgCopy, "the synced value is taken").toBe(false);
		expect(rig.plugin.svgCopy.isOwed(ID), "synced off: nothing owed").toBe(false);
		rig.setDisk({ autoSvgCopy: true });
		await rig.plugin.onExternalSettingsChange();
		expect(rig.plugin.settings.autoSvgCopy).toBe(true);
		await hideApp(rig);
		expect(rig.svgWrites, "synced on: no file").toEqual([]);
		writeOnNote(rig);
		await hideApp(rig);
		expect(rig.svgWrites, "the ink changed: its svg").toEqual([COPY]);
	});

	it("an owed list left from a session before, launched with it off: synced on, none of it is written", async () => {
		const rig = await loadPlugin({ autoSvgCopy: false }, [ID]);
		expect(rig.plugin.svgCopy.isOwed(ID), "premise: the list was read at launch").toBe(true);
		rig.setDisk({ autoSvgCopy: true });
		await rig.plugin.onExternalSettingsChange();
		expect(rig.plugin.settings.autoSvgCopy, "the synced value is taken").toBe(true);
		expect(rig.plugin.svgCopy.isOwed(ID), "synced on: nothing owed").toBe(false);
		await hideApp(rig);
		expect(rig.svgWrites, "synced on: no file").toEqual([]);
	});
});
