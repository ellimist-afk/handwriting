import { afterEach, describe, expect, it } from "vitest";
import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import { DEFAULT_SETTINGS } from "./SettingsModel";
import { normalizeBarsRestore } from "../inline/BarsToggle";
import {
	getRegularNoteZoomOn,
	noteZoomBarStepsAside,
	noteZoomBarVisible,
	resetNoteZoomControlsForTest,
} from "../inline/NoteZoomControlsMode";

type Settings = Record<string, unknown>;
type Choice = "auto" | "show" | "hide";

function settingsFrom(raw: unknown): Settings {
	const plugin = Object.create(HandwritingPlugin.prototype) as { settingsFrom: (r: unknown) => Settings };
	return plugin.settingsFrom(raw);
}

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= { body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } } };
}

interface Tab {
	plugin: { settings: Settings };
	setControlValue(key: string, value: unknown): void;
}

async function loaded(raw: unknown): Promise<Tab> {
	ensureDocument();
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	Object.assign(plugin, {
		loadData: (): Promise<unknown> => Promise.resolve(raw),
		saveData: (): Promise<void> => Promise.resolve(),
		settingsTimer: null, settingsDirty: false, settingsWriting: null, settingsWriteAgain: false,
		store: { useInkFolder: () => {}, load: () => null, schedule: () => {} },
		pdfStore: { attachHost: () => {} },
		app: { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } } },
		applyPaperTo: (): void => {},
		applyBooxMode: (): void => {},
		manifest: { version: "1.4.20" },
		saveSettingsNow: (): void => {},
	});
	await (HandwritingPlugin.prototype as unknown as { loadSettings(this: unknown): Promise<void> }).loadSettings.call(plugin);
	const tab = Object.create(HandwritingSettingTab.prototype) as Tab & Record<string, unknown>;
	tab.plugin = plugin as unknown as Tab["plugin"];
	tab.update = (): void => {};
	return tab;
}

afterEach(resetNoteZoomControlsForTest);

const twelve: [Choice, boolean, "regular" | "canvas", boolean][] = [
	["auto", true, "regular", false],
	["show", true, "regular", false],
	["hide", true, "regular", false],
	["auto", false, "regular", false],
	["show", false, "regular", false],
	["hide", false, "regular", false],
	["auto", true, "canvas", true],
	["show", true, "canvas", true],
	["hide", true, "canvas", false],
	["auto", false, "canvas", true],
	["show", false, "canvas", true],
	["hide", false, "canvas", false],
];

describe("zoom bar row and the regular-notes switch", () => {
	const cases = twelve.map(([choice, on, kind, bar]) =>
		({ choice, on, kind, bar, title: `row ${choice}, switch ${on ? "on" : "off"}, ${kind} note: bar ${bar ? "shows" : "hidden"}` }));
	it.each(cases)("$title", async ({ choice, on, kind, bar }) => {
		const check = (how: string) => {
			expect(noteZoomBarVisible(kind === "canvas"), how + ": bar").toBe(bar);
			expect(noteZoomBarStepsAside(kind === "canvas"), how + ": steps aside while writing").toBe(kind === "canvas" && choice === "auto");
			expect(getRegularNoteZoomOn(), how + ": regular notes zoom").toBe(on);
		};
		const tab = await loaded({ noteZoomControls: choice, zoomRegularNotes: on });
		check("load");
		resetNoteZoomControlsForTest();
		const fresh = await loaded({ zoomRegularNotes: !on });
		fresh.setControlValue("noteZoomControls", choice);
		fresh.setControlValue("zoomRegularNotes", on);
		check("tab");
		expect([fresh.plugin.settings.noteZoomControls, fresh.plugin.settings.zoomRegularNotes], "tab: stored").toEqual([choice, on]);
		fresh.setControlValue("noteZoomControls", choice === "hide" ? "show" : "hide");
		expect(getRegularNoteZoomOn(), "the row's change moved the switch").toBe(on);
		expect(tab.plugin.settings.zoomRegularNotes).toBe(on);
	});

	it("regular notes zoom only when the settings file says true: a 1.5.5 file, or any other value, is off", async () => {
		const old = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Settings;
		delete old.zoomRegularNotes;
		delete old.noteZoomControlsRegular;
		const seen: unknown[] = [];
		for (const [name, stored] of [["missing", {}], ["no", { zoomRegularNotes: "no" }], ["true", { zoomRegularNotes: true }], ["false", { zoomRegularNotes: false }]] as [string, Settings][]) {
			resetNoteZoomControlsForTest();
			const { plugin } = await loaded({ ...old, ...stored });
			seen.push([name, plugin.settings.zoomRegularNotes, getRegularNoteZoomOn(), noteZoomBarVisible(true)]);
		}
		expect(seen).toEqual([["missing", false, false, true], ["no", false, false, true], ["true", true, true, true], ["false", false, false, true]]);
	});

	it("a file from a published build reads the switch as off, and every other key as it was", () => {
		const published = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Settings;
		delete published.zoomRegularNotes;
		Object.assign(published, { noteZoomControls: "hide", extendCanvasWhileScrolling: true, penTools: "show" });
		const s = settingsFrom(published);
		expect(s.zoomRegularNotes, "absent did not read as off").toBe(false);
		for (const [key, value] of Object.entries(published)) expect(s[key], key).toEqual(value);
		expect(Object.keys(s).filter((k) => !(k in published)), "keys the load added").toEqual(["zoomRegularNotes"]);
	});

	it.each([
		["switch off", false, { zoomRegularNotes: false }],
		["switch on", true, { zoomRegularNotes: true }],
		["not a boolean", false, { zoomRegularNotes: "no" }],
		["the old test-build key on, no new key", false, { regularNoteZoom: true }],
	] as [string, boolean, Settings][])("%s: the switch reads %s", (_name, on, raw) => {
		const s = settingsFrom(raw);
		expect(s.zoomRegularNotes).toBe(on);
		if ("regularNoteZoom" in raw) expect(s.regularNoteZoom, "the old key was not kept as it was").toBe(true);
	});

	it("the switch's change writes its own key and no other", async () => {
		const tab = await loaded({ noteZoomControls: "show", extendCanvasWhileScrolling: true, penTools: "hide" });
		const before = JSON.parse(JSON.stringify(tab.plugin.settings)) as Settings;
		tab.setControlValue("zoomRegularNotes", true);
		const after = JSON.parse(JSON.stringify(tab.plugin.settings)) as Settings;
		expect([before.zoomRegularNotes, after.zoomRegularNotes]).toEqual([false, true]);
		delete before.zoomRegularNotes;
		delete after.zoomRegularNotes;
		expect(after).toEqual(before);
	});

	it("the default is off", () => {
		expect((DEFAULT_SETTINGS as unknown as Settings).zoomRegularNotes).toBe(false);
	});

	it("a file holding the old fourth row choice reads as Auto, and leaves the switch on", () => {
		const s = settingsFrom({ noteZoomControls: "canvas", zoomRegularNotes: true });
		expect([s.noteZoomControls, s.zoomRegularNotes]).toEqual(["auto", true]);
	});

	it("toolbar off then on drops a restore that holds the old fourth row choice, like any value the row does not have", () => {
		expect(normalizeBarsRestore({ penTools: "auto", noteZoomControls: "canvas" })).toBeNull();
		expect(normalizeBarsRestore({ penTools: "auto", noteZoomControls: "hide" })).toEqual({ penTools: "auto", noteZoomControls: "hide" });
	});
});
