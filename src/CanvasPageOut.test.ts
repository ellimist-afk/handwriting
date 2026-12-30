import { describe, expect, it, vi } from "vitest";
import { installFakeWindow } from "../test/routerHarness";
import { PageStore } from "./persistence/PageStore";

installFakeWindow();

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

import HandwritingPlugin from "./main";

const RETIRED_COMMAND_IDS = [
	"new-page",
	"open-as-canvas",
	"open-as-markdown",
	"canvas-saved-views",
	"export-canvas-svg",
	"export-canvas-pdf",
];

const RETIRED_VIEW_TYPE = "handwriting-page";

interface Registered {
	commandIds: string[];
	viewTypes: string[];
}

const noop = () => {};
const emptyEventRef = {};

function stubApp() {
	return {
		loadLocalStorage: () => null,
		saveLocalStorage: noop,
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
		metadataCache: {
			on: () => emptyEventRef,
			getFileCache: () => null,
			getCache: () => null,
		},
		keymap: { pushScope: noop, popScope: noop },
		scope: {},
		fileManager: { processFrontMatter: async () => {} },
	};
}

async function loadPlugin(data: unknown = {}): Promise<Registered> {
	const commandIds: string[] = [];
	const viewTypes: string[] = [];
	const app = stubApp();

	const plugin = new (HandwritingPlugin as unknown as new (
		app: unknown,
		manifest: unknown
	) => Record<string, unknown> & { onload(): Promise<void> })(app, {});
	Object.assign(plugin, {
		app,
		manifest: { id: "handwriting", version: "0.0.0-test", dir: ".obsidian/plugins/handwriting" },
		addCommand: (command: { id: string }) => {
			commandIds.push(command.id);
			return command;
		},
		registerView: (type: string) => {
			viewTypes.push(type);
		},
		addSettingTab: noop,
		addRibbonIcon: () => ({ addClass: noop }),
		registerEvent: noop,
		registerDomEvent: noop,
		registerInterval: noop,
		registerEditorExtension: noop,
		registerMarkdownPostProcessor: noop,
		registerObsidianProtocolHandler: noop,
		register: noop,
		loadData: async () => data,
		saveData: async () => {},
	});

	await plugin.onload();
	return { commandIds, viewTypes };
}

describe("the retired canvas page registers nothing", () => {
	it("the harness holds: a real load registers commands and views", async () => {
		const { commandIds, viewTypes } = await loadPlugin();

		expect(commandIds.length).toBeGreaterThan(10);
		expect(viewTypes.length).toBeGreaterThan(0);
	});

	it("registers none of the six canvas page command ids", async () => {
		const { commandIds } = await loadPlugin();

		expect(commandIds.filter((id) => RETIRED_COMMAND_IDS.includes(id))).toEqual([]);
	});

	it("registers no handwriting-page view type", async () => {
		const { viewTypes } = await loadPlugin();

		expect(viewTypes).not.toContain(RETIRED_VIEW_TYPE);
	});
});

describe("the canvas page's settings keys are carried, not interpreted", () => {
	function settingsRig(data: unknown) {
		const saved: unknown[] = [];
		const plugin = new (HandwritingPlugin as unknown as new (
			app: unknown,
			manifest: unknown
		) => Record<string, unknown> & {
			loadSettings(): Promise<void>;
			persistSettings(): Promise<void>;
			settings: { savedViews: unknown[]; cameras: Record<string, unknown> };
		})({}, {});
		const adapter = {
			exists: async () => false,
			read: async () => "",
			write: async () => {},
			mkdir: async () => {},
			list: async () => ({ files: [], folders: [] }),
			stat: async () => null,
			remove: async () => {},
			rename: async () => {},
		};
		Object.assign(plugin, {
			app: stubApp(),
			store: new PageStore({ vault: { adapter } } as never),
			loadData: async () => data,
			saveData: vi.fn(async (written: unknown) => {
				saved.push(written);
			}),
		});
		return { plugin, saved };
	}

	it("a non-empty savedViews array and cameras map survive a load and a save", async () => {
		const savedViews = [
			{ id: "v1", name: "Top left", camera: { x: -120.5, y: 40, zoom: 0.75 } },
			{ id: "v2", name: "The long one", camera: { x: 98765.43, y: -2500.25, zoom: 3 } },
		];
		const cameras = {
			"page-a": { x: 0, y: 0, zoom: 1 },
			"page-b": { x: -61.5, y: 123456.78, zoom: 0.1 },
		};
		const { plugin, saved } = settingsRig({ savedViews, cameras });

		await plugin.loadSettings();
		await plugin.persistSettings();

		expect(plugin.settings.savedViews).toEqual(savedViews);
		expect(plugin.settings.cameras).toEqual(cameras);
		expect(saved).toHaveLength(1);
		const written = saved[0] as { savedViews: unknown; cameras: unknown };
		expect(written.savedViews).toEqual(savedViews);
		expect(written.cameras).toEqual(cameras);
	});

	it("a vault that never had them still loads, with both empty", async () => {
		const { plugin, saved } = settingsRig({});

		await plugin.loadSettings();
		await plugin.persistSettings();

		expect(plugin.settings.savedViews).toEqual([]);
		expect(plugin.settings.cameras).toEqual({});
		const written = saved[0] as { savedViews: unknown; cameras: unknown };
		expect(written.savedViews).toEqual([]);
		expect(written.cameras).toEqual({});
	});
});
