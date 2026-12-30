import { afterEach, describe, expect, it } from "vitest";
import HandwritingPlugin from "../main";
import { DEFAULT_SETTINGS } from "./SettingsModel";
import { DEFAULT_FOLD_ORDER, setStripFoldOrder, setToolbarBlocks } from "../inline/MobileTools";
import { type ToolbarBlocks } from "../inline/MobileToolsButtons";

type Settings = Record<string, unknown>;
interface Plugin {
	settings: Settings;
	saved: Settings | null;
	applyToolbarBlocks(blocks: ToolbarBlocks | null): void;
	applyStripFoldOrder(order: readonly string[]): void;
}

const proto = HandwritingPlugin.prototype as unknown as {
	loadSettings(this: unknown): Promise<void>;
	persistSettings(this: unknown): Promise<void>;
};

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= { body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } } };
}

async function opened(file: Settings): Promise<Plugin> {
	ensureDocument();
	let disk = JSON.parse(JSON.stringify(file)) as Settings;
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	Object.assign(plugin, {
		loadData: (): Promise<unknown> => Promise.resolve(JSON.parse(JSON.stringify(disk)) as unknown),
		saved: null,
		saveData: (data: unknown): Promise<void> => {
			disk = JSON.parse(JSON.stringify(data)) as Settings;
			plugin.saved = JSON.parse(JSON.stringify(data)) as Settings;
			return Promise.resolve();
		},
		settingsTimer: null, settingsDirty: false, settingsWriting: null, settingsWriteAgain: false,
		store: { useInkFolder: () => {}, load: () => null, schedule: () => {} },
		pdfStore: { attachHost: () => {} },
		app: { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } }, commands: { removeCommand: () => {} } },
		applyPaperTo: (): void => {},
		applyBooxMode: (): void => {},
		manifest: { version: "1.6.0" },
	});
	await proto.loadSettings.call(plugin);
	return plugin as unknown as Plugin;
}

async function fileNow(plugin: Plugin): Promise<Settings> {
	await proto.persistSettings.call(plugin);
	await proto.persistSettings.call(plugin);
	expect(plugin.saved, "the save wrote the file").not.toBeNull();
	return plugin.saved as Settings;
}

afterEach(() => {
	setStripFoldOrder(DEFAULT_FOLD_ORDER);
	setToolbarBlocks(null);
});

describe("the settings file after the Toolbar buttons box wrote to it, opened by an older build", () => {
	it("after a move and after Reset: every older setting is there with its value, the fold order as it was after a move and the default after Reset, and the one new key is plain lists, or nothing after Reset", async () => {
		const file = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Settings;
		delete file.toolbarBlocks;
		const foldOrder = [...DEFAULT_FOLD_ORDER].reverse();
		Object.assign(file, { stripFoldOrder: foldOrder, penTools: "hide", toolbarCorner: "bottom-left", fromAnotherBuild: { kept: [1, 2] } });

		const plugin = await opened(file);
		expect(plugin.settings.toolbarBlocks, "an update starts unset").toBeNull();
		expect(plugin.settings.stripFoldOrder, "the fold order as saved").toEqual(foldOrder);

		const moved: ToolbarBlocks = { middle: ["editor:redo", "handwriting:inline-tool-space"], end: ["editor:undo"] };
		const written: [string, ToolbarBlocks | null, readonly string[]][] = [["a move", moved, foldOrder], ["Reset", null, DEFAULT_FOLD_ORDER]];
		for (const [what, blocks, order] of written) {
			if (what === "Reset") plugin.applyStripFoldOrder(order);
			plugin.applyToolbarBlocks(blocks);
			const saved = await fileNow(plugin);
			expect(Object.keys(file).filter((k) => !(k in saved)), `${what}: settings the file lost`).toEqual([]);
			for (const [key, value] of Object.entries({ ...file, stripFoldOrder: order })) expect(saved[key], `${what}: ${key}`).toEqual(value);
			expect(Object.keys(saved).filter((k) => !(k in file)), `${what}: keys the file gained`).toEqual(["toolbarBlocks"]);
			expect(saved.toolbarBlocks, `${what}: the arrangement`).toEqual(blocks);
			expect(JSON.parse(JSON.stringify(saved)), `${what}: the file is plain data`).toEqual(saved);
		}
	});
});
