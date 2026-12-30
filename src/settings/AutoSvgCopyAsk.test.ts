import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeWindow } from "../../test/routerHarness";

const ui = vi.hoisted(() => {
	const focused: { el: unknown } = { el: null };
	class El {
		text = "";
		cls = "";
		kids: El[] = [];
		private onClick: (() => void) | null = null;
		constructor(readonly tag: string, opts?: { text?: string; cls?: string }) {
			this.text = opts?.text ?? "";
			this.cls = opts?.cls ?? "";
		}
		createEl(tag: string, opts?: { text?: string; cls?: string }): El {
			const el = new El(tag, opts);
			this.kids.push(el);
			return el;
		}
		createDiv(opts?: { text?: string; cls?: string }): El {
			return this.createEl("div", opts);
		}
		setText(text: string): void {
			this.text = text;
		}
		empty(): void {
			this.kids = [];
			this.text = "";
		}
		addEventListener(type: string, fn: () => void): void {
			if (type === "click") this.onClick = fn;
		}
		focus(): void {
			focused.el = this;
		}
		click(): void {
			this.onClick?.();
		}
		all(tag: string): El[] {
			return this.kids.flatMap((k) => [...(k.tag === tag ? [k] : []), ...k.all(tag)]);
		}
	}
	const opened: Modal[] = [];
	const how = { open: (m: { onOpen(): void }): void => m.onOpen() };
	class Modal {
		titleEl = new El("div");
		contentEl = new El("div");
		shown = false;
		constructor(readonly app: unknown) {}
		open(): void {
			this.shown = true;
			opened.push(this);
			how.open(this);
		}
		close(): void {
			if (!this.shown) return;
			this.shown = false;
			this.onClose();
		}
		onOpen(): void {}
		onClose(): void {}
	}
	const toggles: { name: string; value: unknown }[] = [];
	const anything = (): unknown =>
		new Proxy(function () {}, {
			get: (_t, k) => (k === "then" ? undefined : k === Symbol.toPrimitive ? () => "" : anything()),
			apply: () => anything(),
			construct: () => anything() as object,
		});
	class Setting {
		name = "";
		constructor(_el: unknown) {
			return new Proxy(this, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : k === "then" ? undefined : anything()) });
		}
		setName(name: string): this {
			this.name = name;
			return this;
		}
		addToggle(cb: (t: unknown) => void): this {
			const row = { name: this.name, value: undefined as unknown };
			toggles.push(row);
			const t: Record<string, (v?: unknown) => unknown> = {};
			t.setValue = (v) => ((row.value = v), t);
			t.onChange = () => t;
			t.setDisabled = () => t;
			cb(t);
			return this;
		}
	}
	class Part {
		constructor(_el: unknown) {
			return anything() as Part;
		}
	}
	return { El, Modal, Setting, Part, anything, opened, toggles, focused, how };
});

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Modal: ui.Modal,
	Setting: ui.Setting,
	ButtonComponent: ui.Part,
	ColorComponent: ui.Part,
	ExtraButtonComponent: ui.Part,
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
for (const name of ["createFragment", "createDiv", "createEl", "createSpan"]) {
	(globalThis as Record<string, unknown>)[name] = (...args: unknown[]) => {
		const el = ui.anything();
		const build = args.find((a) => typeof a === "function") as ((e: unknown) => void) | undefined;
		build?.(el);
		return el;
	};
}Object.assign(window, {
	setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
	clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
	addEventListener: () => {},
	removeEventListener: () => {},
	document: mainDoc,
	matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
	getComputedStyle: () => ({ getPropertyValue: () => "" }),
});

import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import { SVG_COPY_OWED_KEY } from "../export/AutoSvgCopy";
import { AUTO_SVG_COPY_SHIPS } from "./HandwritingSettingTab";
import { openAsObsidianDoes } from "../testUtils/obsidianModalOpen";

const KEY = "autoSvgCopy";
const ROW = "Auto-save ink as SVG (handwriting only)";
const ID = "page-lecture";
const WORDS = {
	title: "Turn on auto-save ink as SVG?",
	body: "Warning: this setting creates an SVG file next to any note you write ink on. Turning this off later does not remove files already created.",
	yes: "Turn on",
	no: "Cancel",
};

const noop = () => {};
const emptyEventRef = {};

type Popup = InstanceType<typeof ui.Modal>;
type Plugin = Record<string, any> & { onload(): Promise<void>; onunload(): void; settings: Record<string, unknown> };
type Rig = {
	plugin: Plugin;
	saves: Record<string, unknown>[];
	setDisk(raw: unknown): void;
};

let live: Plugin | null = null;

async function loadPlugin(raw: unknown, owedBefore?: string[]): Promise<Rig> {
	let disk: unknown = raw;
	const saves: Record<string, unknown>[] = [];
	const local = new Map<string, unknown>();
	if (owedBefore) local.set(SVG_COPY_OWED_KEY, JSON.stringify(owedBefore));
	const app = {
		loadLocalStorage: (k: string) => (local.has(k) ? local.get(k) : null),
		saveLocalStorage: (k: string, v: unknown) => void local.set(k, v),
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
			create: async () => ({}),
			modify: async () => {},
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
			saves.push(JSON.parse(JSON.stringify(data)));
		},
	});
	await plugin.onload();
	live = plugin;
	vi.useFakeTimers();
	return {
		plugin,
		saves,
		setDisk: (r) => {
			disk = r;
		},
	};
}

beforeEach(() => {
	ui.opened.length = 0;
	ui.toggles.length = 0;
});

afterEach(() => {
	for (const m of ui.opened) m.close();
	live?.svgCopy?.dispose();
	live?.onunload();
	live = null;
	vi.useRealTimers();
	vi.restoreAllMocks();
});

type Tab = {
	plugin: unknown;
	containerEl: unknown;
	update?: () => void;
	getControlValue(key: string): unknown;
	setControlValue(key: string, value: unknown): void;
};
type Renderer = "1.13" | "1.12";
const RENDERERS: Renderer[] = ["1.13", "1.12"];

function tabFor(plugin: Plugin, renderer: Renderer = "1.13") {
	const tab = Object.create(HandwritingSettingTab.prototype) as Tab;
	tab.plugin = plugin;
	tab.containerEl = new ui.El("div");
	const drawn13: unknown[] = [];
	if (renderer === "1.13") tab.update = () => void drawn13.push(tab.getControlValue(KEY));
	return {
		tab,
		forget: () => {
			drawn13.length = 0;
			ui.toggles.length = 0;
		},
		drawn: () => (renderer === "1.13" ? drawn13.at(-1) : ui.toggles.filter((t) => t.name === ROW).at(-1)?.value),
	};
}

const shown = (r: Renderer, value: boolean): boolean | undefined => (r === "1.12" && !AUTO_SVG_COPY_SHIPS ? undefined : value);

async function flushSaves(): Promise<void> {
	for (let i = 0; i < 400; i++) await Promise.resolve();
}

const open = (): Popup[] => ui.opened.filter((m) => m.shown);
function only(): Popup {
	expect(open(), "one popup open").toHaveLength(1);
	return open()[0]!;
}
const buttons = (m: Popup) => m.contentEl.all("button");
function button(m: Popup, words: string) {
	const b = buttons(m).find((x) => x.text === words);
	expect(b, `a button saying ${words}`).toBeDefined();
	return b!;
}
const owedNow = (rig: Rig): boolean => rig.plugin.svgCopy.isOwed(ID);

const ROADS: [string, (m: Popup) => void][] = [
	["its cancel button", (m) => button(m, WORDS.no).click()],
	["Escape", (m) => m.close()],
	["a click outside", (m) => m.close()],
	["its close button", (m) => m.close()],
];

describe("cell 1: ON pressed, not answered", () => {
	it("changes nothing: the setting stays off, nothing is saved, the copy's owed list is kept, one popup asks", async () => {
		const rig = await loadPlugin({ autoSvgCopy: false }, [ID]);
		const { tab } = tabFor(rig.plugin);
		expect(owedNow(rig), "premise: the owed list was read at launch").toBe(true);
		const before = rig.saves.length;
		tab.setControlValue(KEY, true);
		await flushSaves();
		expect(rig.plugin.settings.autoSvgCopy, "the setting").toBe(false);
		expect(tab.getControlValue(KEY), "the row reads off").toBe(false);
		expect(rig.saves.slice(before), "nothing saved").toEqual([]);
		expect(owedNow(rig), "the owed list untouched").toBe(true);
		only();
	});
});

describe("cell 2: the yes button", () => {
	it.each(RENDERERS)("%s renderer: turns it on, saves once, and the toggle is drawn on", async (r) => {
		const rig = await loadPlugin({ autoSvgCopy: false });
		const view = tabFor(rig.plugin, r);
		const before = rig.saves.length;
		view.tab.setControlValue(KEY, true);
		await flushSaves();
		view.forget();
		button(only(), WORDS.yes).click();
		await flushSaves();
		expect(rig.plugin.settings.autoSvgCopy, "the setting").toBe(true);
		expect(rig.saves.slice(before).map((s) => s.autoSvgCopy), "saved once, on").toEqual([true]);
		expect(view.tab.getControlValue(KEY), "the row reads on").toBe(true);
		expect(view.drawn(), "drawn on").toBe(shown(r, true));
		expect(open(), "the popup closed").toEqual([]);
	});
});

describe("cell 3: each refusal road", () => {
	const cases = ROADS.flatMap(([road, act]) => RENDERERS.map((r) => [road, r, act] as const));
	it.each(cases)("%s, %s renderer: off, nothing saved, owed list kept, the toggle drawn off", async (_road, r, act) => {
		const rig = await loadPlugin({ autoSvgCopy: false }, [ID]);
		const view = tabFor(rig.plugin, r);
		const before = rig.saves.length;
		view.tab.setControlValue(KEY, true);
		await flushSaves();
		view.forget();
		act(only());
		await flushSaves();
		expect(rig.plugin.settings.autoSvgCopy, "the setting").toBe(false);
		expect(rig.saves.slice(before), "nothing saved").toEqual([]);
		expect(owedNow(rig), "the owed list untouched").toBe(true);
		expect(view.drawn(), "the toggle drawn off").toBe(shown(r, false));
		expect(open(), "the popup closed").toEqual([]);
	});
});

describe("cell 4: OFF asks nothing", () => {
	it("on by yes, then OFF pressed: no popup, off saved", async () => {
		const rig = await loadPlugin({ autoSvgCopy: false });
		const { tab } = tabFor(rig.plugin);
		tab.setControlValue(KEY, true);
		button(only(), WORDS.yes).click();
		await flushSaves();
		expect(rig.plugin.settings.autoSvgCopy, "premise: on after yes").toBe(true);
		const asked = ui.opened.length;
		tab.setControlValue(KEY, false);
		await flushSaves();
		expect(ui.opened.length - asked, "OFF asks nothing").toBe(0);
		expect(rig.plugin.settings.autoSvgCopy, "the setting").toBe(false);
		expect(rig.saves.at(-1)?.autoSvgCopy, "off saved").toBe(false);
	});
});

describe("cell 5: a loaded or synced on asks nothing", () => {
	it("loaded on: no popup at launch or for ON pressed while on; OFF then ON asks", async () => {
		const rig = await loadPlugin({ autoSvgCopy: true });
		expect(ui.opened, "none at launch").toEqual([]);
		const { tab } = tabFor(rig.plugin);
		tab.setControlValue(KEY, true);
		await flushSaves();
		expect(ui.opened, "ON while on: none").toEqual([]);
		expect(rig.plugin.settings.autoSvgCopy, "still on").toBe(true);
		tab.setControlValue(KEY, false);
		tab.setControlValue(KEY, true);
		expect(ui.opened, "premise: OFF then ON asks").toHaveLength(1);
	});

	it("synced on from another device: no popup, the synced value taken; ON pressed after OFF asks", async () => {
		const rig = await loadPlugin({ autoSvgCopy: false });
		rig.setDisk({ autoSvgCopy: true });
		await rig.plugin.onExternalSettingsChange();
		expect(ui.opened, "synced on: none").toEqual([]);
		expect(rig.plugin.settings.autoSvgCopy, "the synced value is taken").toBe(true);
		const { tab } = tabFor(rig.plugin);
		tab.setControlValue(KEY, false);
		tab.setControlValue(KEY, true);
		expect(ui.opened, "premise: OFF then ON asks").toHaveLength(1);
	});
});

describe("cell 6: two presses, one popup", () => {
	it("ON pressed twice before an answer: one popup, and yes saves once", async () => {
		const rig = await loadPlugin({ autoSvgCopy: false });
		const { tab } = tabFor(rig.plugin);
		const before = rig.saves.length;
		tab.setControlValue(KEY, true);
		tab.setControlValue(KEY, true);
		expect(ui.opened, "one popup").toHaveLength(1);
		button(only(), WORDS.yes).click();
		await flushSaves();
		expect(rig.saves.slice(before).map((s) => s.autoSvgCopy), "saved once, on").toEqual([true]);
	});

	it("refused, then ON pressed again: a new popup asks", async () => {
		const rig = await loadPlugin({ autoSvgCopy: false });
		const { tab } = tabFor(rig.plugin);
		tab.setControlValue(KEY, true);
		button(only(), WORDS.no).click();
		tab.setControlValue(KEY, true);
		expect(ui.opened, "a popup each time").toHaveLength(2);
		only();
	});
});

describe("cell 7: the popup's words", () => {
	it("title, body and the two buttons, word for word", async () => {
		const rig = await loadPlugin({ autoSvgCopy: false });
		tabFor(rig.plugin).tab.setControlValue(KEY, true);
		const m = only();
		expect(m.titleEl.text, "title").toBe(WORDS.title);
		expect(m.contentEl.all("p").map((p) => p.text), "body").toEqual([WORDS.body]);
		expect(buttons(m).map((b) => b.text), "buttons, yes first").toEqual([WORDS.yes, WORDS.no]);
	});
});

describe("cell 8: the popup opens on Cancel", () => {
	it("focus is on the Cancel button once the popup is open, as the other confirm popups do", async () => {
		const rig = await loadPlugin({ autoSvgCopy: false });
		ui.focused.el = null;
		tabFor(rig.plugin).tab.setControlValue(KEY, true);
		const m = only();
		expect(ui.focused.el, "focused: Cancel").toBe(button(m, WORDS.no));
	});
});

describe("cell 9: opened as Obsidian opens a box, the first button takes the keyboard when onOpen returns", () => {
	const plainOpen = ui.how.open;
	afterEach(() => {
		ui.how.open = plainOpen;
		vi.useRealTimers();
	});

	it("Cancel holds the keyboard once open() has returned, when its task ends and 300 ms on; Enter or Space there leaves it off", async () => {
		const moved: unknown[] = [];
		ui.how.open = (m) =>
			openAsObsidianDoes(m, () => {
				const first = (m as Popup).contentEl.all("button")[0];
				moved.push(first);
				return first;
			});
		const rig = await loadPlugin({ autoSvgCopy: false });
		vi.useFakeTimers();
		ui.focused.el = null;
		tabFor(rig.plugin).tab.setControlValue(KEY, true);
		const m = only();
		expect(buttons(m).map((b) => b.text), "precondition: the two buttons, Turn on first").toEqual([WORDS.yes, WORDS.no]);
		expect(moved, "precondition: Obsidian's open put the keyboard on Turn on").toEqual([button(m, WORDS.yes)]);
		expect(ui.focused.el, "once open() has returned").toBe(button(m, WORDS.no));
		vi.advanceTimersByTime(0);
		expect(ui.focused.el, "when open()'s task has ended").toBe(button(m, WORDS.no));
		vi.advanceTimersByTime(300);
		expect(ui.focused.el, "300 ms on").toBe(button(m, WORDS.no));
		vi.useRealTimers();
		(ui.focused.el as InstanceType<typeof ui.El>).click();
		await flushSaves();
		expect(rig.plugin.settings.autoSvgCopy, "the setting after Enter or Space").toBe(false);
		expect(open(), "the popup closed").toEqual([]);
	});
});
