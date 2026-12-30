import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Painted = { disabled: boolean; value: unknown };
const rec = vi.hoisted(() => ({ rows: new Map<string, Painted>() }));

vi.mock("obsidian", async () => {
	const actual = (await vi.importActual("obsidian")) as Record<string, unknown>;
	class RecordingSetting {
		private name = "";
		setName(n: string): this { this.name = n; rec.rows.set(n, { disabled: false, value: undefined }); return this; }
		setDesc(): this { return this; }
		private control(): Record<string, unknown> {
			const row = rec.rows.get(this.name)!;
			const c: Record<string, unknown> = {};
			Object.assign(c, {
				addOption: () => c,
				setValue: (v: unknown) => ((row.value = v), c),
				onChange: () => c,
				setDisabled: (v: boolean) => ((row.disabled = v), c),
			});
			return c;
		}
		addToggle(cb: (t: unknown) => void): this { cb(this.control()); return this; }
		addDropdown(cb: (d: unknown) => void): this { cb(this.control()); return this; }
		addButton(): this { return this; }
		setHeading(): this { return this; }
	}
	return { ...actual, Setting: RecordingSetting };
});

import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import * as zoomBar from "../inline/NoteZoomControlsMode";

const ROW1 = "Zoom bar appearance on Infinite canvas notes";
const ROW2 = "Zoom on regular notes";
const ROW3 = "Zoom bar appearance on regular notes";

type Settings = Record<string, unknown>;
type Row = {
	name?: string;
	desc?: string;
	aliases?: string[];
	heading?: string;
	items?: Row[];
	control?: { type: string; key: string; options?: Record<string, string>; disabled?: boolean | (() => boolean) };
};
interface Tab {
	plugin: { settings: Settings };
	setControlValue(key: string, value: unknown): void;
	getControlValue(key: string): unknown;
	getSettingDefinitions(): Row[];
	update(): void;
}

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= { body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } } };
}

async function loaded(raw: Settings): Promise<Tab & { updates: number }> {
	ensureDocument();
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	Object.assign(plugin, {
		loadData: (): Promise<unknown> => Promise.resolve(raw),
		saveData: (): Promise<void> => Promise.resolve(),
		settingsTimer: null, settingsDirty: false, settingsWriting: null, settingsWriteAgain: false,
		store: { useInkFolder: () => {}, load: () => null, schedule: () => {} },
		pdfStore: { attachHost: () => {} },
		app: { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } }, commands: { removeCommand: () => {} } },
		applyPaperTo: (): void => {},
		applyBooxMode: (): void => {},
		manifest: { version: "1.6.0" },
		saveSettingsNow: (): void => {},
	});
	await (HandwritingPlugin.prototype as unknown as { loadSettings(this: unknown): Promise<void> }).loadSettings.call(plugin);
	const tab = Object.create(HandwritingSettingTab.prototype) as Tab & { updates: number };
	tab.plugin = plugin as unknown as Tab["plugin"];
	tab.updates = 0;
	tab.update = (): void => { tab.updates++; };
	return tab;
}

function section(tab: Tab, heading: string): Row[] {
	const group = tab.getSettingDefinitions().find((d) => d.heading === heading);
	expect(group, `the ${heading} section`).toBeDefined();
	return group!.items ?? [];
}

const zoom = (tab: Tab): Row[] => section(tab, "Zoom");

function row(tab: Tab, name: string): Row {
	const found = zoom(tab).find((r) => r.name === name);
	expect(found, `the ${name} row`).toBeDefined();
	return found!;
}

const greyed = (r: Row): boolean => {
	const d = r.control?.disabled;
	return typeof d === "function" ? d() : d === true;
};

function painted(tab: Tab): Map<string, Painted> {
	rec.rows.clear();
	const paint = (tab as unknown as { paint(el: unknown, items: readonly Row[]): void }).paint.bind(tab);
	paint({ empty: () => {} }, zoom(tab).filter((r) => r.control));
	return new Map(rec.rows);
}

function search(tab: Tab, query: string): string[] {
	const q = query.toLowerCase();
	const flat = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flat(r.items) : [r]));
	return flat(tab.getSettingDefinitions())
		.filter((r) => [r.name ?? "", r.desc ?? "", ...(r.aliases ?? [])].some((s) => s.toLowerCase().includes(q)))
		.map((r) => r.name ?? "");
}

beforeEach(() => zoomBar.resetNoteZoomControlsForTest());
afterEach(() => zoomBar.resetNoteZoomControlsForTest());

describe("the three zoom rows in the Zoom section", () => {
	it("puts a Zoom big label right after Toolbar and before Colors", async () => {
		const tab = await loaded({});
		const groups = tab.getSettingDefinitions().filter((d) => (d as { type?: string }).type === "group") as (Row & { cls?: string })[];
		const headings = groups.map((g) => g.heading);
		expect(headings.slice(0, 3)).toEqual(["Toolbar", "Zoom", "Colors"]);
		expect(headings.filter((h) => h === "Zoom"), "one Zoom section").toHaveLength(1);
		expect(groups[1]!.cls, "Zoom is a big label, as Toolbar is").toBe(groups[0]!.cls);
	});

	it("keeps Toolbar to appearance, placement and buttons, and holds the zoom rows in Zoom: regular notes switch, its bar, then Infinite canvas notes", async () => {
		const tab = await loaded({});
		expect(section(tab, "Toolbar").map((r) => r.name)).toEqual(["Toolbar appearance", "Toolbar placement", "Toolbar buttons"]);
		expect(zoom(tab).map((r) => r.name)).toEqual([ROW2, ROW3, ROW1]);
	});

	it("moves the three rows with their names, words, controls, keys and defaults unchanged", async () => {
		const tab = await loaded({});
		const facts = zoom(tab).map((r) => [r.name, r.desc, r.aliases ?? null, r.control?.type, r.control?.key, r.control?.options ?? null, tab.getControlValue(r.control!.key)]);
		expect(facts).toEqual([
			[ROW2, "Zoom in and out on regular notes. Notes with Infinite canvas always have zoom enabled. Default off.", null, "toggle", "zoomRegularNotes", null, false],
			[ROW3, "Zoom button behavior on regular notes. Auto hides the bar while you write. Off hides the bar. Default off.", null, "dropdown", "noteZoomControlsRegular", { hide: "Off", show: "On", auto: "Auto" }, "hide"],
			[ROW1, "Zoom button behavior on Infinite canvas notes. Auto hides the bar while you write. Off hides the bar. Default auto.", ["Zoom bar", "Zoom bar visibility"], "dropdown", "noteZoomControls", { hide: "Off", show: "On", auto: "Auto" }, "auto"],
		]);
	});

	it("row 1 is named Zoom bar appearance on Infinite canvas notes; its key, words and choices are as they were", async () => {
		const tab = await loaded({});
		const r = row(tab, ROW1);
		expect([r.control?.type, r.control?.key, r.control?.options]).toEqual(["dropdown", "noteZoomControls", { hide: "Off", show: "On", auto: "Auto" }]);
		expect(r.desc).toBe("Zoom button behavior on Infinite canvas notes. Auto hides the bar while you write. Off hides the bar. Default auto.");
	});

	it("a settings search for the old name Zoom bar visibility, or Zoom bar, still finds row 1", async () => {
		const tab = await loaded({});
		expect(row(tab, ROW1).aliases).toEqual(["Zoom bar", "Zoom bar visibility"]);
		expect(search(tab, "Zoom bar visibility"), "the old name").toEqual([ROW1]);
		expect(search(tab, "Zoom bar"), "the name before that").toContain(ROW1);
	});

	it("row 2's words: the override sentence is cut, the rest as it was", async () => {
		const tab = await loaded({});
		expect(row(tab, ROW2).desc).toBe("Zoom in and out on regular notes. Notes with Infinite canvas always have zoom enabled. Default off.");
	});

	it("row 3 is greyed while Zoom on regular notes is off, in the definitions and on the painted page; rows 1 and 2 stay live", async () => {
		for (const raw of [{ zoomRegularNotes: false }, {}]) {
			const tab = await loaded(raw);
			expect(greyed(row(tab, ROW3)), "row 3 in the definitions").toBe(true);
			const page = painted(tab);
			expect(page.get(ROW3)?.disabled, "row 3 as painted").toBe(true);
			expect([greyed(row(tab, ROW1)), page.get(ROW1)?.disabled], "row 1").toEqual([false, false]);
			expect([greyed(row(tab, ROW2)), page.get(ROW2)?.disabled], "row 2, the switch itself").toEqual([false, false]);
		}
	});

	it("row 3 is live while Zoom on regular notes is on, and the switch is what greys it", async () => {
		const tab = await loaded({ zoomRegularNotes: true });
		expect(typeof row(tab, ROW3).control?.disabled, "row 3 greys by a rule that reads the switch").toBe("function");
		expect(greyed(row(tab, ROW3)), "row 3 in the definitions").toBe(false);
		expect(painted(tab).get(ROW3)?.disabled, "row 3 as painted").toBe(false);
	});

	it("row 3 follows the switch at once under an open tab, off and back on", async () => {
		const tab = await loaded({ zoomRegularNotes: true });
		const steps: [string, boolean][] = [["off", false], ["on", true], ["off again", false], ["on again", true]];
		const seen = steps.map(([name, on]) => {
			tab.setControlValue("zoomRegularNotes", on);
			const page = painted(tab);
			return [name, tab.updates, greyed(row(tab, ROW3)), page.get(ROW3)?.disabled, page.get(ROW1)?.disabled, page.get(ROW2)?.disabled];
		});
		expect(seen).toEqual([
			["off", 1, true, true, false, false],
			["on", 2, false, false, false, false],
			["off again", 3, true, true, false, false],
			["on again", 4, false, false, false, false],
		]);
	});

	it("row 3 keeps its stored choice while greyed, and shows it again when the switch is back on", async () => {
		const tab = await loaded({ zoomRegularNotes: true, noteZoomControlsRegular: "auto" });
		const kept = (when: string): unknown[] => [
			when,
			greyed(row(tab, ROW3)),
			tab.plugin.settings.noteZoomControlsRegular,
			tab.getControlValue("noteZoomControlsRegular"),
			painted(tab).get(ROW3)?.value,
			zoomBar.getRegularNoteZoomBarMode(),
		];
		const seen = [kept("at load")];
		tab.setControlValue("zoomRegularNotes", false);
		seen.push(kept("switch off"));
		tab.setControlValue("zoomRegularNotes", true);
		seen.push(kept("switch back on"));
		expect(seen).toEqual([
			["at load", false, "auto", "auto", "auto", "auto"],
			["switch off", true, "auto", "auto", "auto", "auto"],
			["switch back on", false, "auto", "auto", "auto", "auto"],
		]);
	});
});
