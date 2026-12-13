/**
 * "Color of page background in exports": Automatic wherever the row was never picked, new install or old; a stored
 * White or Dark kept and never rewritten; nothing written for the row but the user's pick. Run on the plugin's own
 * load and save, over a data.json that is missing, holds no value for the row, holds a pick, or holds an unknown value.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return { ...actual, Notice: class {} };
});

import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import { PageIdIndex } from "../model/PageIdIndex";
import { normalizeExportPage } from "../ink/InkPdf";

type Rec = Record<string, unknown>;
type Proto = {
	loadSettings(this: unknown): Promise<void>;
	persistSettings(this: unknown, onHide?: boolean): Promise<void>;
};
const proto = HandwritingPlugin.prototype as unknown as Proto;

const SETTINGS_FILE = ".obsidian/plugins/handwriting/data.json";

/** One vault's data.json: its text, or null when there is no file; every write the plugin made to it. */
type Disk = { text: string | null; writes: Rec[] };

/** The plugin's own settings methods over `disk`. `loadData` answers as Obsidian's does: null with no file, undefined for text that does not parse. */
function plugin(disk: Disk): Rec {
	const g = globalThis as unknown as { document?: unknown; window?: unknown };
	g.document ??= { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } } };
	g.window ??= { setTimeout, clearTimeout };
	const p = Object.create(HandwritingPlugin.prototype) as Rec;
	p.gatedCommandDefs = new Map();
	p.loadData = () => {
		if (disk.text === null) return Promise.resolve(null);
		try {
			return Promise.resolve(JSON.parse(disk.text) as unknown);
		} catch {
			return Promise.resolve(undefined);
		}
	};
	p.saveData = (d: unknown) => {
		const copy = JSON.parse(JSON.stringify(d)) as Rec;
		disk.writes.push(copy);
		disk.text = JSON.stringify(copy);
		return Promise.resolve();
	};
	p.settingsTimer = null;
	p.settingsDirty = false;
	p.settingsWriting = null;
	p.settingsWriteAgain = false;
	p.store = { useInkFolder: () => {}, inkFolder: () => ".handwriting", holdWrites: () => {}, releaseWrites: () => {}, flushDispatch: () => {} };
	p.pdfStore = { attachHost: () => {} };
	p.pageIds = new PageIdIndex();
	p.app = {
		workspace: { onLayoutReady: () => {}, iterateAllLeaves: () => {} },
		vault: {
			adapter: {
				exists: async (path: string) => path === SETTINGS_FILE && disk.text !== null,
				list: async () => ({ files: [], folders: [] }),
				read: async (path: string) => {
					if (path !== SETTINGS_FILE || disk.text === null) throw new Error(`no file ${path}`);
					return disk.text;
				},
			},
		},
	};
	p.manifest = { version: "1.5.5", dir: ".obsidian/plugins/handwriting" };
	p.applyPaperTo = () => {};
	p.applyBooxMode = () => {};
	return p;
}

/** What the row shows: the settings tab's own read of the stored value. */
function shown(p: Rec): unknown {
	const t = Object.create(HandwritingSettingTab.prototype) as { plugin: unknown; getControlValue(key: string): unknown };
	t.plugin = p;
	return t.getControlValue("exportPage");
}

/** A launch over `disk`, a change in another row saved, then a second launch over what that save left. */
async function launchSaveRelaunch(disk: Disk): Promise<{ first: unknown; second: unknown }> {
	const p = plugin(disk);
	await proto.loadSettings.call(p);
	const first = shown(p);
	(p.settings as Rec).toolbarCorner = "top-left";
	await proto.persistSettings.call(p);
	const again = plugin(disk);
	await proto.loadSettings.call(again);
	return { first, second: shown(again) };
}

describe("the page background in exports, by what the settings file holds", () => {
	it("no settings file (a new install): Automatic, at the row and at the export", async () => {
		const disk: Disk = { text: null, writes: [] };
		const p = plugin(disk);
		await proto.loadSettings.call(p);
		expect.soft(shown(p), "the row").toBe("theme");
		expect(normalizeExportPage((p.settings as Rec).exportPage), "the export's read").toBe("theme");
	});

	it("a settings file with no value for the row: Automatic, and a save and a reload leave the file without the value", async () => {
		const disk: Disk = { text: JSON.stringify({ toolbarCorner: "bottom-right" }), writes: [] };
		const { first, second } = await launchSaveRelaunch(disk);
		expect.soft(first, "the first launch").toBe("theme");
		expect.soft(disk.writes, "the save of the other row").toHaveLength(1);
		expect.soft("exportPage" in disk.writes[0]!, "the save wrote a value for the row").toBe(false);
		expect.soft("exportPage" in JSON.parse(disk.text!), "the file after the reload").toBe(false);
		expect(second, "after the reload").toBe("theme");
	});

	it.each(["white", "dark"])("%s stored: kept through load, save and reload, and the file keeps it", async (stored) => {
		const disk: Disk = { text: JSON.stringify({ exportPage: stored }), writes: [] };
		const { first, second } = await launchSaveRelaunch(disk);
		expect.soft(first, "the first launch").toBe(stored);
		expect.soft(disk.writes.at(-1)?.exportPage, "what the save wrote").toBe(stored);
		expect(second, "after the reload").toBe(stored);
	});

	it("a value this build does not know: Automatic at the row, and the file keeps the value", async () => {
		const disk: Disk = { text: JSON.stringify({ exportPage: "sepia" }), writes: [] };
		const { first, second } = await launchSaveRelaunch(disk);
		expect.soft(first, "the first launch").toBe("theme");
		expect.soft(disk.writes.at(-1)?.exportPage, "what the save wrote").toBe("sepia");
		expect(second, "after the reload").toBe("theme");
	});
});
