import { afterEach, describe, expect, it, vi } from "vitest";
import { Platform } from "obsidian";
import HandwritingPlugin, { HandwritingSettingTab } from "./main";
import { resetTipModeForTest } from "./inline/TipMode";

type Row = { name?: string; items?: Row[]; render?: (setting: unknown) => unknown };

function sideButtonRow(): Row {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.manifest = { version: "1.5.4" };
	plugin.settings = { booxMode: false, extendCanvasWhileScrolling: false };
	plugin.app = { commands: { removeCommand: () => {} } };
	plugin.saveData = vi.fn();
	plugin.persistSettings = vi.fn();
	const tab = Object.create(HandwritingSettingTab.prototype) as { plugin: unknown; getSettingDefinitions(): Row[] };
	tab.plugin = plugin;
	const flatten = (rows: Row[]): Row[] => rows.flatMap((row) => (row.items ? flatten(row.items) : [row]));
	const rows = flatten(tab.getSettingDefinitions()).filter((row) => row.name === "Pen side button");
	expect(rows).toHaveLength(1);
	return rows[0]!;
}

function fakeSetting(): unknown {
	const control: Record<string, unknown> = {};
	for (const name of ["setValue", "setTooltip", "onChange", "addOption"]) control[name] = () => control;
	return {
		addToggle: (build: (c: unknown) => void) => build(control),
		addDropdown: (build: (c: unknown) => void) => build(control),
	};
}

async function openThenClose(row: Row): Promise<unknown[]> {
	const logged: unknown[] = [];
	const kept = row.render!(fakeSetting());
	const cleanup = kept ? kept : undefined;
	await Promise.resolve(kept);
	if (cleanup) {
		try {
			(cleanup as () => void)();
		} catch (e) {
			logged.push(e);
		}
	}
	return logged;
}

describe("Settings closes with the Pen side button row shown", () => {
	const wasAndroid = Platform.isAndroidApp;
	afterEach(() => {
		Platform.isAndroidApp = wasAndroid;
		resetTipModeForTest();
	});

	it.each([false, true])("no console error when Settings closes, Android=%s", async (android) => {
		Platform.isAndroidApp = android;
		const row = sideButtonRow();
		expect(row.render).toBeTypeOf("function");
		const logged = await openThenClose(row);
		expect(logged.map((e) => String(e)), "Obsidian logs whatever the row's kept return throws on close").toEqual([]);
	});
});
