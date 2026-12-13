// The readable-ink switch as a setting: loads off unless stored true, the old theme key never turns it on, the tab row flips it live.
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../inline/InkOverlay", async (importOriginal) => {
	const real = await importOriginal<typeof import("../inline/InkOverlay")>();
	return { ...real, repaintAllInkOverlays: vi.fn() };
});
vi.mock("../inline/EmbedInk", async (importOriginal) => {
	const real = await importOriginal<typeof import("../inline/EmbedInk")>();
	return { ...real, embedInkRepaintAll: vi.fn() };
});

import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import * as InkTheme from "../ink/InkTheme";
import { inkColorFor, resetInkTheme } from "../ink/InkTheme";
import { repaintAllInkOverlays } from "../inline/InkOverlay";
import { embedInkRepaintAll } from "../inline/EmbedInk";
import { DEFAULT_SETTINGS } from "./SettingsModel";

const KEY = "inkReadableOnScreen";
const theme = InkTheme as unknown as { inkReadableOnScreenEnabled?: () => boolean };
const proto = HandwritingPlugin.prototype as unknown as { loadSettings(this: unknown): Promise<void> };

function plugin(disk: Record<string, unknown>): Record<string, unknown> {
	const g = globalThis as unknown as { document?: unknown; window?: unknown };
	g.document ??= { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: (c: string) => c === "theme-dark" } } };
	g.window ??= {
		setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
		clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
	};
	const p = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	p.gatedCommandDefs = new Map();
	p.loadData = (): Promise<unknown> => Promise.resolve(JSON.parse(JSON.stringify(disk)));
	p.saved = null;
	p.saveData = (data: Record<string, unknown>): Promise<void> => {
		p.saved = JSON.parse(JSON.stringify(data));
		return Promise.resolve();
	};
	p.saveSettingsNow = (): void => {
		p.saved = JSON.parse(JSON.stringify(p.settings));
	};
	p.settingsTimer = null;
	p.settingsDirty = false;
	p.settingsWriting = null;
	p.settingsWriteAgain = false;
	p.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	p.pdfStore = { attachHost: () => {} };
	p.app = { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } } };
	p.manifest = { version: "1.5.4", dir: ".obsidian/plugins/handwriting" };
	p.applyPaperTo = (): void => {};
	p.applyBooxMode = (): void => {};
	return p;
}

async function loaded(disk: Record<string, unknown>): Promise<Record<string, unknown>> {
	resetInkTheme();
	const p = plugin(disk);
	await proto.loadSettings.call(p);
	return p;
}

function settingsOf(p: Record<string, unknown>): Record<string, unknown> {
	return p.settings as Record<string, unknown>;
}

afterEach(() => {
	vi.mocked(repaintAllInkOverlays).mockClear();
	vi.mocked(embedInkRepaintAll).mockClear();
	resetInkTheme();
});

it("a vault that never stored the switch loads it off, and the black pen paints as saved on the dark theme", async () => {
	expect(DEFAULT_SETTINGS.inkReadableOnScreen, "the default").toBe(false);
	const p = await loaded({});
	expect(settingsOf(p)[KEY]).toBe(false);
	expect(theme.inkReadableOnScreenEnabled?.()).toBe(false);
	expect(inkColorFor({ color: "#000000", tool: "pen" })).toBe("#000000");
});

it("a vault that kept the old theme key on loads the switch off and keeps the old key as stored", async () => {
	const p = await loaded({ inkAdaptsToTheme: true });
	expect(settingsOf(p).inkAdaptsToTheme).toBe(true);
	expect(settingsOf(p)[KEY]).toBe(false);
	expect(theme.inkReadableOnScreenEnabled?.()).toBe(false);
	expect(inkColorFor({ color: "#000000", tool: "pen" })).toBe("#000000");
});

it("only a stored true turns it on", async () => {
	const on = await loaded({ [KEY]: true });
	expect(settingsOf(on)[KEY]).toBe(true);
	expect(theme.inkReadableOnScreenEnabled?.()).toBe(true);
	expect(inkColorFor({ color: "#000000", tool: "pen" })).toBe("#E6E6E6");
	for (const v of ["true", 1, "yes", null, false]) {
		const p = await loaded({ [KEY]: v });
		expect(settingsOf(p)[KEY], JSON.stringify(v)).toBe(false);
		expect(theme.inkReadableOnScreenEnabled?.(), JSON.stringify(v)).toBe(false);
	}
});

it("the settings tab lists it once, as a list of Automatic and Keep original colors", async () => {
	const p = await loaded({});
	const tab = Object.create(HandwritingSettingTab.prototype);
	tab.plugin = p;
	type Row = { name?: string; desc?: string; items?: Row[]; control?: { type: string; key: string; options?: Record<string, string> } };
	const flatten = (items: Row[]): Row[] => items.flatMap((item) => (item.items ? flatten(item.items) : [item]));
	const rows = flatten(tab.getSettingDefinitions()).filter((row) => row.control?.key === KEY);
	expect(rows.length).toBe(1);
	expect(rows[0]!.control!.type).toBe("dropdown");
	expect(rows[0]!.control!.options).toEqual({ auto: "Automatic", keep: "Keep original colors" });
	expect(typeof rows[0]!.name === "string" && rows[0]!.name.length > 0).toBe(true);
	expect(typeof rows[0]!.desc === "string" && rows[0]!.desc.length > 0).toBe(true);
	expect(tab.getControlValue(KEY)).toBe("keep");
	expect(settingsOf(p)[KEY], "showing the list stores nothing new").toBe(false);
});

it("the tab's list turns it on and off live, redraws every overlay and embed, and saves", async () => {
	const p = await loaded({});
	const tab = Object.create(HandwritingSettingTab.prototype);
	tab.plugin = p;
	vi.mocked(repaintAllInkOverlays).mockClear();
	vi.mocked(embedInkRepaintAll).mockClear();
	tab.setControlValue(KEY, "auto");
	expect(settingsOf(p)[KEY]).toBe(true);
	expect(tab.getControlValue(KEY)).toBe("auto");
	expect(theme.inkReadableOnScreenEnabled?.()).toBe(true);
	expect(inkColorFor({ color: "#000000", tool: "pen" })).toBe("#E6E6E6");
	expect(vi.mocked(repaintAllInkOverlays).mock.calls.length).toBeGreaterThan(0);
	expect(vi.mocked(embedInkRepaintAll).mock.calls.length).toBeGreaterThan(0);
	expect((p.saved as Record<string, unknown> | null)?.[KEY]).toBe(true);
	tab.setControlValue(KEY, "keep");
	expect(settingsOf(p)[KEY]).toBe(false);
	expect(tab.getControlValue(KEY)).toBe("keep");
	expect(theme.inkReadableOnScreenEnabled?.()).toBe(false);
	expect(inkColorFor({ color: "#000000", tool: "pen" })).toBe("#000000");
	expect((p.saved as Record<string, unknown> | null)?.[KEY]).toBe(false);
});
