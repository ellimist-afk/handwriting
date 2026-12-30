import { afterEach, beforeEach, describe, expect, it } from "vitest";
import HandwritingPlugin from "../main";
import { PageIdIndex } from "../model/PageIdIndex";
import { DEFAULT_SETTINGS } from "./SettingsModel";
import { DEFAULT_FOLD_ORDER, onStripFoldOrderChange, setStripFoldOrder, setToolbarBlocks, toolbarBlocks } from "../inline/MobileTools";
import { type ToolbarBlocks } from "../inline/MobileToolsButtons";

type Rec = Record<string, unknown>;
const proto = HandwritingPlugin.prototype as unknown as {
	loadSettings(this: unknown): Promise<void>;
	persistSettings(this: unknown): Promise<void>;
	onExternalSettingsChange(this: unknown): Promise<void>;
};

const SETTINGS_FILE = ".obsidian/plugins/handwriting/data.json";
const OTHER: ToolbarBlocks = { middle: ["editor:redo", "handwriting:inline-tool-space"], end: ["editor:undo"] };

function olderBuildFile(): Rec {
	const file = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Rec;
	delete file.toolbarBlocks;
	file.toolbarCorner = "bottom-left";
	return file;
}

const otherDevicesFile = (): string => JSON.stringify({ ...olderBuildFile(), toolbarBlocks: OTHER });

function device(text: string | null) {
	const g = globalThis as unknown as { document?: unknown; window?: unknown };
	g.document ??= { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } } };
	g.window ??= { setTimeout, clearTimeout };
	const file = { text };
	const p = Object.create(HandwritingPlugin.prototype) as Rec;
	Object.assign(p, {
		gatedCommandDefs: new Map(),
		loadData: (): Promise<unknown> => {
			if (file.text === null) return Promise.resolve(null);
			try {
				return Promise.resolve(JSON.parse(file.text) as unknown);
			} catch {
				return Promise.resolve(undefined);
			}
		},
		saveData: (data: unknown): Promise<void> => {
			file.text = JSON.stringify(data);
			return Promise.resolve();
		},
		settingsTimer: null, settingsDirty: false, settingsWriting: null, settingsWriteAgain: false,
		store: { useInkFolder: () => {}, inkFolder: () => ".handwriting", holdWrites: () => {}, releaseWrites: () => {}, flushDispatch: () => {} },
		pdfStore: { attachHost: () => {} },
		pageIds: new PageIdIndex(),
		app: {
			workspace: { onLayoutReady: () => {}, iterateAllLeaves: () => {} },
			vault: {
				adapter: {
					exists: async (path: string) => path === SETTINGS_FILE && file.text !== null,
					list: async () => ({ files: [], folders: [] }),
					read: async (path: string) => {
						if (path !== SETTINGS_FILE || file.text === null) throw new Error(`no file ${path}`);
						return file.text;
					},
				},
			},
			commands: { removeCommand: () => {} },
		},
		manifest: { version: "1.6.0", dir: ".obsidian/plugins/handwriting" },
		applyPaperTo: (): void => {},
		applyPaper: (): void => {},
		applyBooxMode: (): void => {},
		refreshHeaderActions: (): void => {},
		applyStatusBarVisibility: (): void => {},
		applyGatedCommandRegistration: (): void => {},
	});
	const settings = (): Rec => p.settings as Rec;
	const onDisk = (): unknown => (file.text === null ? undefined : (JSON.parse(file.text) as Rec).toolbarBlocks);
	const save = async (): Promise<void> => {
		settings().toolbarCorner = settings().toolbarCorner === "top-left" ? "top-right" : "top-left";
		await proto.persistSettings.call(p);
		await proto.persistSettings.call(p);
	};
	return { p, file, settings, onDisk, save };
}

let rebuilds: unknown[] = [];

beforeEach(() => {
	rebuilds = [];
	onStripFoldOrderChange(() => rebuilds.push(toolbarBlocks === null ? null : JSON.parse(JSON.stringify(toolbarBlocks))));
});

afterEach(() => {
	onStripFoldOrderChange(null);
	setStripFoldOrder(DEFAULT_FOLD_ORDER);
	setToolbarBlocks(null);
});

describe("the toolbar arrangement the first save writes", () => {
	it.each([
		["no settings file (a first install)", null, true],
		["an empty settings file", "", false],
		["a settings file of only whitespace", " \r\n\t\n", false],
	])("%s: nothing is arranged, on disk after the first save, all session and at the next launch", async (_name, text, fresh) => {
		const d = device(text);
		await proto.loadSettings.call(d.p);
		expect(d.p.freshInstall, "a first install or not").toBe(fresh);
		expect(d.settings().toolbarBlocks, "starts with nothing arranged").toBeNull();
		const startRebuilds = rebuilds.length;

		await d.save();
		expect.soft(d.settings().toolbarBlocks, "the live setting after the first save").toBeNull();
		expect.soft(toolbarBlocks, "the arrangement the strips read after the first save").toBeNull();
		const other = rebuilds.slice(startRebuilds).filter((b) => b !== null);
		expect.soft(other, "strips rebuilt into another arrangement").toEqual([]);
		expect(d.onDisk(), "the arrangement on disk after the first save").toBeNull();

		await d.save();
		expect(d.onDisk(), "the arrangement on disk after a later save").toBeNull();

		const next = device(d.file.text);
		await proto.loadSettings.call(next.p);
		expect(next.settings().toolbarBlocks, "the next launch reads nothing arranged").toBeNull();
	});

	it("a file an older build wrote: the first save adds no arrangement, and the toolbar stays as it was", async () => {
		const d = device(JSON.stringify(olderBuildFile()));
		await proto.loadSettings.call(d.p);
		expect(d.p.freshInstall).toBe(false);
		expect(d.settings().toolbarBlocks, "an update starts unset").toBeNull();

		await d.save();
		expect.soft(d.settings().toolbarBlocks, "the live setting after the first save").toBeNull();
		expect.soft(toolbarBlocks, "the arrangement the strips read").toBeNull();
		expect(d.onDisk() ?? null, "the arrangement on disk after the first save").toBeNull();
	});
});

describe("a first install, then another device's file with an arrangement", () => {
	it("synced in before this device saved: that arrangement is taken and kept on disk", async () => {
		const d = device(null);
		await proto.loadSettings.call(d.p);
		expect(d.settings().toolbarBlocks).toBeNull();

		d.file.text = otherDevicesFile();
		await proto.onExternalSettingsChange.call(d.p);
		expect.soft(d.settings().toolbarBlocks, "the live setting after the sync").toEqual(OTHER);
		expect.soft(toolbarBlocks, "the arrangement the strips read after the sync").toEqual(OTHER);

		await d.save();
		expect(d.onDisk(), "the arrangement on disk after this device's save").toEqual(OTHER);
	});

	it("read first by this device's save: that arrangement is taken and kept on disk", async () => {
		const d = device(null);
		await proto.loadSettings.call(d.p);

		d.file.text = otherDevicesFile();
		await d.save();
		expect.soft(d.settings().toolbarBlocks, "the live setting after the save").toEqual(OTHER);
		expect(d.onDisk(), "the arrangement on disk after this device's save").toEqual(OTHER);
	});

	it("synced in after this device's first save wrote nothing arranged: that arrangement is taken and kept on disk", async () => {
		const d = device(null);
		await proto.loadSettings.call(d.p);
		await d.save();
		expect(d.onDisk()).toBeNull();

		d.file.text = otherDevicesFile();
		await proto.onExternalSettingsChange.call(d.p);
		expect.soft(d.settings().toolbarBlocks, "the live setting after the sync").toEqual(OTHER);

		await d.save();
		expect(d.onDisk(), "the arrangement on disk after this device's save").toEqual(OTHER);
	});
});

describe("an empty settings file, then another device's file with an arrangement", () => {
	it("synced in before this device's first save: that arrangement is kept on disk and live, at the first save and a later one", async () => {
		const d = device("");
		await proto.loadSettings.call(d.p);
		expect(d.p.freshInstall, "an empty file is not a first install").toBe(false);
		expect(d.settings().toolbarBlocks, "starts with nothing arranged").toBeNull();

		d.file.text = otherDevicesFile();
		await proto.onExternalSettingsChange.call(d.p);
		expect.soft(d.settings().toolbarBlocks, "the live setting after the sync").toEqual(OTHER);

		await d.save();
		expect.soft(d.settings().toolbarBlocks, "the live setting after the first save").toEqual(OTHER);
		expect.soft(toolbarBlocks, "the arrangement the strips read after the first save").toEqual(OTHER);
		expect(d.onDisk(), "the arrangement on disk after the first save").toEqual(OTHER);

		await d.save();
		expect.soft(d.settings().toolbarBlocks, "the live setting after a later save").toEqual(OTHER);
		expect.soft(toolbarBlocks, "the arrangement the strips read after a later save").toEqual(OTHER);
		expect(d.onDisk(), "the arrangement on disk after a later save").toEqual(OTHER);
	});
});
