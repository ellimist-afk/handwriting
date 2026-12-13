/** Pen only, the switches: the Settings row and the palette command flip one state, live, kept on this device only. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWindow } from "../test/routerHarness";

installFakeWindow();

/** The host DOM `onload` touches, as sinks. */
const classSink = { add: () => {}, remove: () => {}, contains: () => false, toggle: () => false };
(globalThis as Record<string, unknown>).document = {
	body: { classList: classSink, querySelector: () => null, querySelectorAll: () => [], appendChild: () => {} },
	documentElement: { classList: classSink },
	head: { appendChild: () => {} },
	createElement: () => ({ classList: classSink, style: {}, appendChild: () => {}, setAttribute: () => {} }),
	addEventListener: () => {},
	removeEventListener: () => {},
	querySelector: () => null,
	querySelectorAll: () => [],
};
(globalThis as Record<string, unknown>).MutationObserver = class {
	observe() {}
	disconnect() {}
	takeRecords() {
		return [];
	}
};
Object.assign(window, {
	setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
	clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
	document: (globalThis as Record<string, unknown>).document,
	matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
	getComputedStyle: () => ({ getPropertyValue: () => "" }),
});

import HandwritingPlugin, { HandwritingSettingTab } from "./main";

type Gate = typeof import("./inline/PenOnlyTouch");
/** A build without the module: a switch that does nothing. */
const ABSENT = { penOnlyEnabled: () => false, resetPenOnlyForTest: () => {} } as unknown as Gate;
const load = async (): Promise<Gate> => {
	try {
		return await import("./inline/PenOnlyTouch");
	} catch {
		return ABSENT;
	}
};

const KEY = "handwriting-device-pen-only";
const ROW = "Pen only mode (touch off)";
const noop = (): void => {};
const emptyEventRef = {};

interface Loaded {
	plugin: Record<string, unknown> & { settings: Record<string, unknown> };
	commands: Map<string, { callback?: () => unknown }>;
	local: Map<string, unknown>;
	saveData: ReturnType<typeof vi.fn>;
}

/** A real plugin load on an empty vault; `local` is this device's store. */
async function loadPlugin(local: Map<string, unknown>): Promise<Loaded> {
	const commands = new Map<string, { callback?: () => unknown }>();
	const app = {
		loadLocalStorage: (key: string) => local.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => void local.set(key, value),
		vault: {
			adapter: {
				exists: async () => false,
				read: async () => "",
				write: async () => {},
				mkdir: async () => {},
				list: async () => ({ files: [], folders: [] }),
				stat: async () => null,
				remove: async () => {},
				rename: async () => {},
			},
			on: () => emptyEventRef,
			getFileByPath: () => null,
			getMarkdownFiles: () => [],
			getFiles: () => [],
			getAbstractFileByPath: () => null,
			cachedRead: async () => "",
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
		commands: { removeCommand: noop },
	};
	const plugin = new (HandwritingPlugin as unknown as new (app: unknown, manifest: unknown) => Loaded["plugin"] & {
		onload(): Promise<void>;
	})(app, {});
	const saveData = vi.fn(async () => {});
	Object.assign(plugin, {
		app,
		manifest: { id: "handwriting", version: "0.0.0-test", dir: ".obsidian/plugins/handwriting" },
		addCommand: (command: { id: string; callback?: () => unknown }) => {
			commands.set(command.id, command);
			return command;
		},
		registerView: noop,
		addSettingTab: noop,
		addRibbonIcon: () => ({ addClass: noop }),
		registerEvent: noop,
		registerDomEvent: noop,
		registerInterval: noop,
		registerEditorExtension: noop,
		registerMarkdownPostProcessor: noop,
		registerObsidianProtocolHandler: noop,
		register: noop,
		loadData: async () => ({}),
		saveData,
	});
	await plugin.onload();
	return { plugin, commands, local, saveData };
}

type Row = { name?: string; items?: Row[]; render?: (setting: unknown) => void | Promise<void> };

/** The real Pen only row, painted: its toggle's shown value and its change handler. */
async function paintRow(plugin: unknown): Promise<{ value: boolean | undefined; change: (next: boolean) => void }> {
	const tab = Object.create(HandwritingSettingTab.prototype) as { plugin: unknown; getSettingDefinitions(): Row[] };
	tab.plugin = plugin;
	const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flatten(r.items) : [r]));
	const rows = flatten(tab.getSettingDefinitions()).filter((r) => r.name === ROW);
	expect(rows, "claim: no Pen only row in Settings").toHaveLength(1);
	let value: boolean | undefined;
	let change: ((next: boolean) => void) | undefined;
	const toggle = {
		setValue(next: boolean) {
			value = next;
			return this;
		},
		setTooltip() {
			return this;
		},
		onChange(cb: (next: boolean) => void) {
			change = cb;
			return this;
		},
	};
	await rows[0]!.render!({ addToggle: (build: (t: typeof toggle) => void) => build(toggle) });
	expect(change, "claim: the row draws no toggle").toBeTypeOf("function");
	return { value, change: (next) => change!(next) };
}

describe("pen only: the row and the command", () => {
	beforeEach(async () => {
		(await load()).resetPenOnlyForTest();
	});

	it("B7 the Settings row and the command flip the same state, live", async () => {
		const gate = await load();
		const { plugin, commands } = await loadPlugin(new Map());
		const command = commands.get("pen-only-toggle");
		expect(command?.callback, "claim: no pen-only-toggle command").toBeTypeOf("function");
		expect(gate.penOnlyEnabled(), "premise: off by default").toBe(false);
		const row = await paintRow(plugin);
		expect(row.value, "claim: the row shows on while off").toBe(false);
		row.change(true);
		expect(gate.penOnlyEnabled(), "claim: the row did not turn pen only on").toBe(true);
		command!.callback!();
		expect(gate.penOnlyEnabled(), "claim: the command did not turn off what the row turned on").toBe(false);
		command!.callback!();
		expect(gate.penOnlyEnabled()).toBe(true);
		expect((await paintRow(plugin)).value, "claim: the row does not show what the command set").toBe(true);
	});

	it("B8 kept in this device's store under its own key, read back at load, never through saveData", async () => {
		const gate = await load();
		const local = new Map<string, unknown>();
		const { plugin, commands, saveData } = await loadPlugin(local);
		saveData.mockClear();
		const persist = vi.spyOn(plugin as unknown as { persistSettings: () => Promise<void> }, "persistSettings");
		(await paintRow(plugin)).change(true);
		expect(local.get(KEY), "claim: the row's choice is not in this device's store").toBe("true");
		commands.get("pen-only-toggle")!.callback!();
		expect(local.get(KEY), "claim: the command's choice is not in this device's store").toBe("false");
		expect(saveData, "claim: pen only was written to data.json").not.toHaveBeenCalled();
		expect(persist, "claim: pen only went through the synced settings save").not.toHaveBeenCalled();
		expect(Object.keys(plugin.settings).filter((k) => /pen.?only/i.test(k)), "claim: a pen only key in settings").toEqual([]);
		gate.resetPenOnlyForTest();
		await loadPlugin(new Map([[KEY, "true"]]));
		expect(gate.penOnlyEnabled(), "claim: a load did not read this device's choice").toBe(true);
	});
});
