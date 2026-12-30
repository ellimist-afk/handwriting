import { describe, expect, it } from "vitest";
import HandwritingPlugin, { HandwritingSettingTab } from "./main";
import { SETTINGS_LABEL_CLS } from "./settings/HandwritingSettingTab";
import mainSource from "./main.ts?raw";
import commandsSource from "./commands/RegisterCommands.ts?raw";
import pluginSettingsSource from "./settings/PluginSettings.ts?raw";
import tabSource from "./settings/HandwritingSettingTab.ts?raw";
import { applyToolbarPlacement } from "./inline/InkOverlay";
import { pressureSensitivityEnabled, setPressureSensitivity } from "./ink/PenStyle";
import { resetPressureGainForTest, setPressureStore, strokeGain } from "./ink/PressureGain";

const MAIN = [mainSource, commandsSource].join("\n").replace(/\r\n/g, "\n");
const SETTINGS = pluginSettingsSource.replace(/\r\n/g, "\n");
const TAB = tabSource.replace(/\r\n/g, "\n");

const proto = HandwritingPlugin.prototype as unknown as {
	loadSettings(this: unknown): Promise<void>;
	persistSettings(this: unknown): Promise<void>;
};

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= {
		body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } },
	};
}

type Plugin = { settings: Record<string, unknown>; saved: Record<string, unknown> | null };

function fakePlugin(raw: unknown): Plugin {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.loadData = (): Promise<unknown> => Promise.resolve(raw === undefined ? null : raw);
	plugin.saved = null;
	plugin.saveData = (data: Record<string, unknown>): Promise<void> => {
		plugin.saved = { ...data };
		return Promise.resolve();
	};
	plugin.settingsTimer = null;
	plugin.settingsDirty = false;
	plugin.settingsWriting = null;
	plugin.settingsWriteAgain = false;
	plugin.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	plugin.pdfStore = { attachHost: () => {} };
	plugin.app = {
		workspace: { onLayoutReady: () => {} },
		vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } },
	};
	plugin.applyPaperTo = (): void => {};
	plugin.applyBooxMode = (): void => {};
	plugin.manifest = { version: "1.4.20" };
	return plugin as unknown as Plugin;
}

async function loaded(raw: unknown): Promise<Plugin> {
	ensureDocument();
	const plugin = fakePlugin(raw);
	await proto.loadSettings.call(plugin);
	return plugin;
}

type Row = {
	type?: string;
	heading?: string;
	cls?: string;
	name?: string;
	desc?: string;
	aliases?: string[];
	items?: Row[];
	control?: { type: string; key: string };
	render?: (setting: unknown) => void;
};

interface Tab {
	plugin: Plugin;
	getSettingDefinitions(): Row[];
	setControlValue(key: string, value: unknown): void;
}

function tabFor(plugin: Plugin): Tab {
	const tab = Object.create(HandwritingSettingTab.prototype) as Tab;
	tab.plugin = plugin;
	(plugin as unknown as Record<string, unknown>).saveSettingsNow = (): void => {};
	return tab;
}

const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flatten(r.items) : [r]));

function onMainPage(defs: Row[], heading: string): Row {
	expect(defs.filter((g) => g.items?.some((r) => r.type === "page")), "no page entry").toEqual([]);
	const box = defs.filter((g) => g.type === "group" && g.heading === heading);
	expect(box, `one ${heading} big label on the main page`).toHaveLength(1);
	expect(box[0]!.cls, `${heading} is a big label`).toBe(SETTINGS_LABEL_CLS);
	return box[0]!;
}

function recordingSetting(): { setting: unknown; buttons: { text: string; click: () => void }[]; toggles: number } {
	const rec = { buttons: [] as { text: string; click: () => void }[], toggles: 0, setting: null as unknown };
	const setting = {
		setName: () => setting,
		setDesc: () => setting,
		addButton: (cb: (b: unknown) => void) => {
			const entry = { text: "", click: () => {} };
			const btn = {
				setButtonText: (t: string) => ((entry.text = t), btn),
				setCta: () => btn,
				setDisabled: () => btn,
				onClick: (fn: () => void) => ((entry.click = fn), btn),
			};
			cb(btn);
			rec.buttons.push(entry);
			return setting;
		},
		addToggle: () => {
			rec.toggles++;
			return setting;
		},
	};
	rec.setting = setting;
	return rec;
}

describe("the removed rows are gone from the settings tab", () => {
	it("has no Mouse ink row, by name or by key", async () => {
		const rows = flatten(tabFor(await loaded({})).getSettingDefinitions());
		const names = rows.map((r) => r.name);
		const keys = rows.map((r) => r.control?.key);
		expect(rows.length, "the definitions flattened to something").toBeGreaterThan(10);
		for (const name of ["Mouse ink"]) expect(names, name).not.toContain(name);
		for (const key of ["mouseInk"]) expect(keys, key).not.toContain(key);
	});

	it("keeps the Toolbar placement picture, the keyboard route to placement, in the Toolbar group", async () => {
		const tab = tabFor(await loaded({}));
		const keys: unknown[] = [];
		(tab as unknown as { drawPicture: (setting: unknown, key: unknown) => void }).drawPicture = (_setting, key) => void keys.push(key);
		const groups = tab.getSettingDefinitions();
		const toolbar = groups.filter((g) => g.heading === "Toolbar");
		expect(toolbar, "one Toolbar group").toHaveLength(1);
		const rows = flatten(groups).filter((r) => r.name === "Toolbar placement");
		expect(rows, "one placement row").toHaveLength(1);
		expect(flatten(toolbar[0]!.items ?? [])).toContain(rows[0]);
		rows[0]!.render?.({});
		expect(keys, "the row draws the placement picture, which arrow keys work").toEqual(["toolbarCorner"]);
	});

	it("leaves no empty group behind", async () => {
		const groups = tabFor(await loaded({})).getSettingDefinitions();
		for (const group of groups) {
			if (group.items) expect(group.items.length, `group "${group.heading}"`).toBeGreaterThan(0);
		}
		expect(groups.map((g) => g.heading)).not.toContain("Mouse");
	});
});

describe("Boox mode and Recalibrate live in Pen, on the main page", () => {
	it("holds each exactly once, and nowhere else", async () => {
		const groups = tabFor(await loaded({})).getSettingDefinitions();
		const all = flatten(groups);
		const boox = all.filter((r) => r.control?.key === "booxMode");
		expect(boox, "one Boox mode row").toHaveLength(1);
		expect(onMainPage(groups, "Pen").items ?? []).toContain(boox[0]);
		expect(boox[0]!.name).toBe("Boox mode");
		const recal = all.filter((r) => r.name === "Recalibrate pen pressure");
		expect(recal, "one Recalibrate row").toHaveLength(1);
		expect(onMainPage(groups, "Pen").items ?? []).toContain(recal[0]);
		expect(flatten(onMainPage(groups, "Developer").items ?? []).map((r) => r.control?.key)).toContain("devDiagnostics");
	});

	it("keeps the old pressure row findable by settings search", async () => {
		const recal = flatten(tabFor(await loaded({})).getSettingDefinitions()).find((r) => r.name === "Recalibrate pen pressure");
		expect(recal?.aliases ?? []).toContain("pressure sensitivity");
	});

	it("draws a Recalibrate button and no toggle, and the button forgets the learned pressure max", async () => {
		const recal = flatten(tabFor(await loaded({})).getSettingDefinitions()).find((r) => r.name === "Recalibrate pen pressure");
		expect(recal?.render, "the row renders its own button").toBeTypeOf("function");
		expect(recal?.control).toBeUndefined();
		const rec = recordingSetting();
		recal!.render!(rec.setting);
		expect(rec.toggles, "no switch rides along").toBe(0);
		expect(rec.buttons.map((b) => b.text)).toEqual(["Recalibrate"]);

		const saves: [string, string][] = [];
		setPressureStore({ load: () => null, save: (k, v) => void saves.push([k, v]) });
		try {
			resetPressureGainForTest(0.9, 0.25);
			expect(strokeGain()).toBe(1);
			rec.buttons[0]!.click();
			expect(strokeGain()).toBeCloseTo(0.55 / 0.25, 10);
			expect(saves.map(([, v]) => v), "the stored device max is emptied").toEqual([""]);
		} finally {
			setPressureStore(null);
			resetPressureGainForTest();
		}
	});
});

describe("pressure sensitivity is stored, not pinned", () => {
	it.each([
		["no file", undefined, true],
		["a stored true", { pressureSensitivity: true }, true],
		["a stored false", { pressureSensitivity: false }, false],
		["the pre-rename inkShaping false", { inkShaping: false }, false],
	])("loads %s as %s, and saves what it loaded", async (_label, raw, expected) => {
		const plugin = await loaded(raw);
		expect(plugin.settings.pressureSensitivity).toBe(expected);
		await proto.persistSettings.call(plugin);
		expect(plugin.saved?.pressureSensitivity).toBe(expected);
	});

	it("gives the settings tab a road to pressure off, all the way to PenStyle", async () => {
		const plugin = await loaded({});
		setPressureSensitivity(true);
		try {
			tabFor(plugin).setControlValue("pressureSensitivity", false);
			expect(plugin.settings.pressureSensitivity).toBe(false);
			expect(pressureSensitivityEnabled()).toBe(false);
			tabFor(plugin).setControlValue("pressureSensitivity", true);
			expect(plugin.settings.pressureSensitivity).toBe(true);
			expect(pressureSensitivityEnabled()).toBe(true);
		} finally {
			setPressureSensitivity(true);
		}
	});

	it("keeps the row in Pen on the main page, as a toggle and nothing else", async () => {
		const groups = tabFor(await loaded({})).getSettingDefinitions();
		const rows = flatten(groups).filter((r) => r.control?.key === "pressureSensitivity");
		expect(rows, "one pressure row").toHaveLength(1);
		expect(onMainPage(groups, "Pen").items ?? []).toContain(rows[0]);
		expect(rows[0]!.name).toBe("Pressure sensitivity");
		expect(rows[0]!.control?.type).toBe("toggle");
		expect(rows[0]!.render, "no render hook on the pressure row").toBeUndefined();
	});

	it("applies the loaded value at startup", () => {
		expect(SETTINGS).toContain("setPressureSensitivity(this.settings.pressureSensitivity);");
		expect((MAIN + SETTINGS).match(/setPressureSensitivity\(/g), "startup and setPressureSwitch, main.ts and PluginSettings.ts").toHaveLength(2);
		expect(SETTINGS).toContain("function setPressureSwitch(");
		expect(TAB.match(/setPressureSensitivity\(/g), "the settings tab sets no switch itself").toBeNull();
		expect(TAB).toContain("this.plugin.setPressureSwitch(on);");
	});
});

describe("placement keeps both writers; mouse ink keeps its command", () => {
	it("loads a stored toolbar placement as stored, and both the drag and the dropdown write it", async () => {
		const plugin = await loaded({ toolbarCorner: "bottom-left" });
		expect(plugin.settings.toolbarCorner).toBe("bottom-left");
		applyToolbarPlacement("middle-right");
		expect(plugin.settings.toolbarCorner, "the drag's road").toBe("middle-right");
		tabFor(plugin).setControlValue("toolbarCorner", "top-left");
		expect(plugin.settings.toolbarCorner, "the dropdown's road").toBe("top-left");
	});

	it("loads a stored mouse ink choice, and the tab no longer writes it", async () => {
		const plugin = await loaded({ mouseInk: true });
		expect(plugin.settings.mouseInk).toBe(true);
		tabFor(plugin).setControlValue("mouseInk", false);
		expect(plugin.settings.mouseInk).toBe(true);
	});

	it("keeps the mouse-ink-toggle command, which still writes the choice down", () => {
		const from = MAIN.indexOf('id: "mouse-ink-toggle",');
		expect(from, "the command is still registered").toBeGreaterThan(-1);
		const to = MAIN.indexOf("this.addCommand(", from);
		expect(to, "anchor: the next addCommand after mouse-ink-toggle").toBeGreaterThan(from);
		const block = MAIN.slice(from, to);
		expect(block.length).toBeLessThan(12000);
		expect(block).toContain('name: tl("Mouse on / off")');
		expect(block).toContain("this.settings.mouseInk = on;");
		expect(block).toContain('runDetached(this.persistSettings(), "save the mouse ink setting");');
	});
});
