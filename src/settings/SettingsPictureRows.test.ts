/** Paper background and Toolbar placement drawn as pictures: same name, words, search terms, stored key and options as the menu rows in SettingsPageLayout.base.json, on both painters. */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const rec = vi.hoisted(() => ({ settings: [] as unknown[] }));

// The stub's Setting does no work, so the 1.12 painter gets one that keeps each row it draws.
vi.mock("obsidian", async () => {
	const actual = (await vi.importActual("obsidian")) as Record<string, unknown>;
	class KeptSetting {
		settingEl = { addClass: (): void => {} };
		constructor() {
			rec.settings.push(this);
		}
		setName(): this { return this; }
		setDesc(): this { return this; }
		setHeading(): this { return this; }
	}
	return { ...actual, Setting: KeptSetting };
});

import HandwritingPlugin, { HandwritingSettingTab } from "../main";

type Row = { type?: string; name?: string; desc?: unknown; aliases?: string[]; searchable?: boolean; items?: Row[]; control?: unknown; render?: (setting: unknown) => void };
type BaseRow = { name: string; desc: string | null; aliases: string[] | null; searchable: boolean | null; control: { key: string; options: Record<string, string> } | null };
type Drawn = { setting: unknown; key: string; options: Record<string, string> };
type Tab = { getSettingDefinitions(): Row[]; paint(el: unknown, items: readonly Row[]): void; drawPicture: (...args: unknown[]) => void };

const PICTURES = ["Paper background", "Toolbar placement"] as const;

function tab(): { t: Tab; drawn: Drawn[] } {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.manifest = { version: "1.5.5" };
	plugin.settings = { booxMode: false, extendCanvasWhileScrolling: false };
	plugin.removeCommand = undefined;
	plugin.app = { commands: { removeCommand: () => {} } };
	const t = Object.create(HandwritingSettingTab.prototype) as Tab & { plugin: unknown };
	t.plugin = plugin;
	const drawn: Drawn[] = [];
	t.drawPicture = (setting: unknown, key: unknown, options: unknown) => void drawn.push({ setting, key: key as string, options: options as Record<string, string> });
	return { t, drawn };
}

const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flatten(r.items) : r.type ? [] : [r]));

function rowNamed(t: Tab, name: string): Row {
	const rows = flatten(t.getSettingDefinitions()).filter((r) => r.name === name);
	expect(rows, `one ${name} row`).toHaveLength(1);
	return rows[0]!;
}

const base = (name: string): BaseRow => {
	const row = (JSON.parse(readFileSync("src/settings/SettingsPageLayout.base.json", "utf8")) as BaseRow[]).find((r) => r.name === name);
	expect(row, `${name} in the base list`).toBeDefined();
	return row!;
};

describe.each(PICTURES)("the %s row", (name) => {
	it("is a picture, not a menu, with the base list's name, words and search terms", () => {
		const { t } = tab();
		const row = rowNamed(t, name);
		const was = base(name);
		expect(row.control, "no menu on the row").toBeUndefined();
		expect(row.render, "the row draws its picture").toBeTypeOf("function");
		expect({ name: row.name, desc: row.desc ?? null, aliases: row.aliases ?? null, searchable: row.searchable ?? null })
			.toEqual({ name: was.name, desc: was.desc, aliases: was.aliases, searchable: was.searchable });
	});

	it("hands its picture the menu's stored key and options, in the menu's order", () => {
		const { t, drawn } = tab();
		const row = rowNamed(t, name);
		const was = base(name).control!;
		const setting = { from: "renderer" };
		row.render!(setting);
		expect(drawn, "one picture drawn").toHaveLength(1);
		expect(drawn[0]!.setting, "drawn on the row's own setting").toBe(setting);
		expect(drawn[0]!.key).toBe(was.key);
		expect(Object.entries(drawn[0]!.options)).toEqual(Object.entries(was.options));
	});

	it("is drawn by the 1.12 painter too, on the setting it made for the row", () => {
		const { t, drawn } = tab();
		const row = rowNamed(t, name);
		rec.settings.length = 0;
		t.paint({ empty: () => {} }, [row]);
		expect(rec.settings, "the painter made one setting").toHaveLength(1);
		expect(drawn, "one picture drawn").toHaveLength(1);
		expect(drawn[0]!.setting).toBe(rec.settings[0]);
		expect(drawn[0]!.key).toBe(base(name).control!.key);
	});
});
