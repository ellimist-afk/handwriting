import { beforeEach, describe, expect, it } from "vitest";

import HandwritingPlugin, { HandwritingSettingTab } from "./main";
import { exportInkColor, inkExportReadabilityEnabled } from "./ink/InkTheme";
import { clampInkSize } from "./ink/InkSize";
import { clampEraserRadius } from "./ink/EraserSize";
import { normalizePenToolsMode, resetPenToolsForTest } from "./inline/PenToolsMode";
import { normalizeNoteZoomControlsMode, resetNoteZoomControlsForTest } from "./inline/NoteZoomControlsMode";
import { scribbleEraseOn, setScribbleErase } from "./inline/InkOverlayToolState";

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

interface Harness {
	settings: Record<string, unknown>;
	saved: Record<string, unknown> | null;
}

function fakePlugin(raw: unknown): Harness {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.loadData = (): Promise<unknown> => Promise.resolve(raw);
	plugin.saved = null;
	plugin.saveData = (data: Record<string, unknown>): Promise<void> => {
		plugin.saved = data;
		return Promise.resolve();
	};
	plugin.settingsTimer = null;
	plugin.settingsDirty = false;
	plugin.settingsWriting = null;
	plugin.settingsWriteAgain = false;
	plugin.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	plugin.pdfStore = { attachHost: () => {} };
	plugin.app = { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } } };
	plugin.applyPaperTo = (): void => {};
	plugin.applyBooxMode = (): void => {};
	return plugin as unknown as Harness;
}

async function loadThenSave(raw: unknown): Promise<Harness> {
	ensureDocument();
	const plugin = fakePlugin(raw);
	await proto.loadSettings.call(plugin);
	await proto.persistSettings.call(plugin);
	return plugin;
}

describe("settings control consistency preserves saved behavior", () => {
	it("presents both color controls as dropdowns and identifies global paper scope", async () => {
		const plugin = await loadThenSave({});
		(plugin as unknown as Record<string, unknown>).manifest = { version: "1.5.0" };
		const tab = Object.create(HandwritingSettingTab.prototype);
		tab.plugin = plugin;
		type Row = { name?: string; desc?: string; aliases?: string[]; items?: Row[]; control?: { type: string; key: string; options?: Record<string, string> } };
		const flatten = (items: Row[]): Row[] => items.flatMap(item => item.items ? flatten(item.items) : [item]);
		const rows = flatten(tab.getSettingDefinitions());
		const exported = rows.find(row => row.name === "Ink color in exports")!;
		expect(exported, 'no settings row named "Ink color in exports"').toBeDefined();
		const pdf = rows.find(row => row.name === "Ink color in flattened PDFs")!;
		expect(pdf, 'no settings row named "Ink color in flattened PDFs"').toBeDefined();
		expect(pdf.aliases ?? [], 'the "Ink color in flattened PDFs" row lost its old-title search alias').toContain("Ink color on PDFs");
		expect(exported.control).toEqual({ type: "dropdown", key: "inkReadableInExports", options: { auto: "Automatic", keep: "Keep original colors" } });
		const screen = rows.find(row => row.name === "Ink color in notes and PDFs")!;
		expect(screen, 'no settings row named "Ink color in notes and PDFs"').toBeDefined();
		expect(screen.control).toEqual({ type: "dropdown", key: "inkReadableOnScreen", options: { auto: "Automatic", keep: "Keep original colors" } });
		expect(screen.aliases ?? [], 'the "Ink color in notes and PDFs" row lost its old-title search alias').toContain("Readable ink on any theme");
		expect(pdf.control?.type).toBe("dropdown");
		expect(pdf.control?.options).toEqual({ auto: "Automatic", keep: "Keep original colors" });
		expect(rows.find(row => row.name === "Paper background")?.desc).toBe("Choose lined, grid, or dotted paper. Global setting. Default none.");
		const toolbarVisibility = rows.find(row => row.name === "Toolbar appearance")!;
		const zoomBar = rows.find(row => row.name === "Zoom bar appearance on Infinite canvas notes")!;
		expect(zoomBar.control?.type).toBe("dropdown");
		expect(zoomBar.control?.key).toBe("noteZoomControls");
		expect(zoomBar.control?.options).toEqual({ hide: "Off", show: "On", auto: "Auto" });
		expect(zoomBar.control?.options).toEqual(toolbarVisibility.control?.options);
		expect(zoomBar.aliases ?? []).toEqual(["Zoom bar", "Zoom bar visibility"]);
		const at = rows.indexOf(zoomBar), regular = rows[at - 2]!;
		expect(regular.name).toBe("Zoom on regular notes");
		expect(rows[at - 1]!.name).toBe("Zoom bar appearance on regular notes");
		expect(regular.control).toMatchObject({ type: "toggle", key: "zoomRegularNotes" });
	});
	it.each([undefined, true, false])("maps legacy export %s to dropdown without changing color policy", async value => {
		const plugin = await loadThenSave(value === undefined ? {} : { inkReadableInExports: value });
		const tab = Object.create(HandwritingSettingTab.prototype);
		tab.plugin = plugin;
		expect(tab.getControlValue("inkReadableInExports")).toBe(value === false ? "keep" : "auto");
		const before = [exportInkColor("#ffffff", "#ffffff", "pen"), exportInkColor("#000000", "#000000", "pen")];
		(plugin as unknown as Record<string, unknown>).saveSettingsNow = () => undefined;
		tab.setControlValue("inkReadableInExports", "keep");
		expect(plugin.settings.inkReadableInExports).toBe(false);
		expect(exportInkColor("#ffffff", "#ffffff", "pen")).toBe("#ffffff");
		tab.setControlValue("inkReadableInExports", "auto");
		expect(plugin.settings.inkReadableInExports).toBe(true);
		expect(inkExportReadabilityEnabled()).toBe(true);
		expect(exportInkColor("#ffffff", null, "pen")).toBe("#ffffff");
		expect(exportInkColor("#ffffff", "#ffffff", "highlighter")).toBe("#ffffff");
		if(value !== false) expect([exportInkColor("#ffffff", "#ffffff", "pen"), exportInkColor("#000000", "#000000", "pen")]).toEqual(before);
		await proto.persistSettings.call(plugin);
		expect(plugin.saved?.inkReadableInExports).toBe(true);
	});
	it.each([undefined, "auto", "show", "hide"])("preserves toolbar visibility %s", async mode => {
		const plugin = await loadThenSave(mode === undefined ? {} : { penTools: mode });
		expect(plugin.settings.penTools).toBe(mode ?? "auto");
		expect(plugin.saved?.penTools).toBe(mode ?? "auto");
	});
	it.each([undefined, "auto", "show", "hide"])("preserves zoom bar visibility %s", async mode => {
		const plugin = await loadThenSave(mode === undefined ? {} : { noteZoomControls: mode });
		expect(plugin.settings.noteZoomControls).toBe(mode ?? "auto");
		expect(plugin.saved?.noteZoomControls).toBe(mode ?? "auto");
	});
	it("agrees with itself on the default: normalizeNoteZoomControlsMode(undefined) and a fresh load", async () => {
		expect(normalizeNoteZoomControlsMode(undefined)).toBe("auto");
		const plugin = await loadThenSave({});
		expect(plugin.settings.noteZoomControls).toBe(normalizeNoteZoomControlsMode(undefined));
	});
});

describe("loadSettings carries keys this build does not know", () => {
	beforeEach(() => {
		resetPenToolsForTest();
		resetNoteZoomControlsForTest();
	});

	it("persists saved views and their opaque records through two plugin reopen cycles", async () => {
		const view = { schema: 1, id: "view-a", name: "A", pageId: "page-a", surface: "canvas",
			location: { kind: "canvas-world", x: -40000, y: 900000, zoom: .035, zoomPolicy: "fit-derived" } };
		const opaque = [{ schema: 99, id: "future", surface: "future", extension: [1, 2] },
			{ ...view, id: "policy", location: { ...view.location, zoomPolicy: "future-policy" } }];
		let plugin: any = await loadThenSave({ savedViews: [view, ...opaque], unrelatedSetting: { untouched: true } });
		for (let cycle = 0; cycle < 2; cycle++) {
			plugin = await loadThenSave(JSON.parse(JSON.stringify(plugin.saved)));
			expect(plugin.settings.savedViews).toEqual([view, ...opaque]);
			expect(plugin.saved.savedViews).toEqual(plugin.settings.savedViews);
			expect(plugin.settings.unrelatedSetting).toEqual({ untouched: true });
		}
	});


	it("round-trips an unknown key through the load and the write", async () => {
		const plugin = await loadThenSave({ futureKey: 1, mouseInk: true });

		expect(plugin.settings.futureKey, "the key was dropped rebuilding the object").toBe(1);
		expect(plugin.saved?.futureKey, "the key was held but not written back").toBe(1);
		expect(plugin.settings.mouseInk).toBe(true);
	});

	it("normalises a known key with a bad value, spread or not", async () => {
		const plugin = await loadThenSave({
			futureKey: 1,
			inkSizes: { pen: 999, highlighter: 999 },
			eraserRadiusPx: -40,
			penTools: "nonsense",
			noteZoomControls: "nonsense",
		});

		expect(plugin.settings.inkSizes).toEqual({
			pen: clampInkSize(999),
			highlighter: clampInkSize(999),
		});
		expect(plugin.settings.eraserRadiusPx).toBe(clampEraserRadius(-40));
		expect(plugin.settings.penTools).toBe(normalizePenToolsMode("nonsense"));
		expect(plugin.settings.noteZoomControls).toBe(normalizeNoteZoomControlsMode("nonsense"));
		expect(plugin.settings.inkSizes).not.toEqual({ pen: 999, highlighter: 999 });
		expect(plugin.saved?.penTools).toBe(normalizePenToolsMode("nonsense"));
		expect(plugin.saved?.noteZoomControls).toBe(normalizeNoteZoomControlsMode("nonsense"));
		expect(plugin.saved?.futureKey).toBe(1);
	});

	it("carries an old data.json's penHardwareEverSeen rather than deleting it", async () => {
		const plugin = await loadThenSave({ penHardwareEverSeen: true });

		expect(plugin.saved?.penHardwareEverSeen).toBe(true);
	});

	it("carries nothing forward when the file is not an object", async () => {
		const fromString = await loadThenSave("not a settings object");
		expect(fromString.settings[0], "a string was spread character by character").toBeUndefined();
		expect(Object.keys(fromString.settings)).not.toContain("0");

		const fromArray = await loadThenSave([{ mouseInk: true }]);
		expect(fromArray.settings[0], "an array was spread index by index").toBeUndefined();
		expect(fromArray.settings.mouseInk).toBe(false);
		expect(fromArray.settings.penTools).toBe(normalizePenToolsMode(undefined));
		expect(fromArray.settings.noteZoomControls).toBe(normalizeNoteZoomControlsMode(undefined));
	});
});

describe("scribble to erase is off unless a vault turned it on", () => {
	it("loads off for a vault that never stored the key, and the note overlay reads it off", async () => {
		ensureDocument();
		setScribbleErase(true);
		const plugin = fakePlugin({ shapeSnap: false });
		await proto.loadSettings.call(plugin);

		expect(plugin.settings.scribbleErase, "a vault with no stored choice gets the default").toBe(false);
		expect(scribbleEraseOn).toBe(false);
		setScribbleErase(false);
	});

	it("loads on for a vault that turned it on, and the note overlay reads it off", async () => {
		ensureDocument();
		setScribbleErase(false);
		const plugin = fakePlugin({ scribbleErase: true });
		await proto.loadSettings.call(plugin);

		expect(plugin.settings.scribbleErase, "a stored choice is never reset").toBe(true);
		expect(scribbleEraseOn).toBe(false);
		setScribbleErase(false);
	});

	it("loads off for a vault that turned it off, and the note overlay reads it off", async () => {
		ensureDocument();
		setScribbleErase(true);
		const plugin = fakePlugin({ scribbleErase: false });
		await proto.loadSettings.call(plugin);

		expect(plugin.settings.scribbleErase).toBe(false);
		expect(scribbleEraseOn).toBe(false);
		setScribbleErase(false);
	});
});

describe("scribble to erase is held off in this release, whatever a vault stored", () => {
	it("a vault that stored it on loads with the pen's scribble off and keeps its stored choice", async () => {
		ensureDocument();
		setScribbleErase(true);
		const plugin = await loadThenSave({ scribbleErase: true });

		expect(scribbleEraseOn, "the pen does not erase on a scribble").toBe(false);
		expect(plugin.saved?.scribbleErase, "the stored choice rides through the save untouched").toBe(true);
		setScribbleErase(false);
	});

	it("the settings tab builds no scribble row for a vault that stored it on", async () => {
		const plugin = await loadThenSave({ scribbleErase: true });
		(plugin as unknown as Record<string, unknown>).manifest = { version: "1.5.0" };
		const tab = Object.create(HandwritingSettingTab.prototype);
		tab.plugin = plugin;
		type Row = { name?: string; items?: Row[]; control?: { key: string } };
		const flatten = (items: Row[]): Row[] => items.flatMap(item => item.items ? flatten(item.items) : [item]);
		const rows = flatten(tab.getSettingDefinitions());
		expect(rows.length, "the tab built its rows").toBeGreaterThan(10);
		expect(rows.filter(row => row.control?.key === "scribbleErase" || /scribble/i.test(row.name ?? "")).map(row => row.name)).toEqual([]);
		setScribbleErase(false);
	});
});

describe("ink theme adaptation is off unless a vault asks for it", () => {
	it("defaults off for a vault that has never stored the key", async () => {
		ensureDocument();
		const plugin = fakePlugin({});
		await proto.loadSettings.call(plugin);

		expect(
			plugin.settings.inkAdaptsToTheme,
			"an existing vault must not have its ink redrawn by an update"
		).toBe(false);
	});

	it("defaults off for a vault with other settings but not this one", async () => {
		ensureDocument();
		const plugin = fakePlugin({ mouseInk: true, inkSmoothing: false });
		await proto.loadSettings.call(plugin);

		expect(plugin.settings.inkAdaptsToTheme).toBe(false);
		expect(plugin.settings.mouseInk, "the rest of the file still loads").toBe(true);
	});

	it("stays on for a vault that turned it on", async () => {
		ensureDocument();
		const plugin = fakePlugin({ inkAdaptsToTheme: true });
		await proto.loadSettings.call(plugin);

		expect(
			plugin.settings.inkAdaptsToTheme,
			"off by default must not mean unavailable"
		).toBe(true);
	});

	it("stays off for a vault that turned it off", async () => {
		ensureDocument();
		const plugin = fakePlugin({ inkAdaptsToTheme: false });
		await proto.loadSettings.call(plugin);

		expect(plugin.settings.inkAdaptsToTheme).toBe(false);
	});
});

describe("exported ink is kept readable unless a vault says otherwise", () => {
	it("defaults ON for a vault that has never stored the key", async () => {
		ensureDocument();
		const plugin = fakePlugin({});
		await proto.loadSettings.call(plugin);

		expect(
			plugin.settings.inkReadableInExports,
			"an existing vault must get the fix without having to find a toggle"
		).toBe(true);
	});

	it("defaults ON for a vault with other settings but not this one", async () => {
		ensureDocument();
		const plugin = fakePlugin({ mouseInk: true, inkAdaptsToTheme: true });
		await proto.loadSettings.call(plugin);

		expect(plugin.settings.inkReadableInExports).toBe(true);
		expect(plugin.settings.mouseInk, "the rest of the file still loads").toBe(true);
	});

	it("stays off for a vault that turned it off", async () => {
		ensureDocument();
		const plugin = fakePlugin({ inkReadableInExports: false });
		await proto.loadSettings.call(plugin);

		expect(
			plugin.settings.inkReadableInExports,
			"on by default must not mean compulsory"
		).toBe(false);
	});

	it("stays on for a vault that turned it on", async () => {
		ensureDocument();
		const plugin = fakePlugin({ inkReadableInExports: true });
		await proto.loadSettings.call(plugin);

		expect(plugin.settings.inkReadableInExports).toBe(true);
	});

	it("the two ink-colour toggles load with OPPOSITE defaults, on purpose", async () => {
		ensureDocument();
		const plugin = fakePlugin({});
		await proto.loadSettings.call(plugin);

		expect(plugin.settings.inkAdaptsToTheme).toBe(false);
		expect(plugin.settings.inkReadableInExports).toBe(true);
	});
});

describe("the pdf ink colour mode falls back to auto unless a vault says otherwise", () => {
	it("defaults to auto for a vault that has never stored the key", async () => {
		ensureDocument();
		const plugin = fakePlugin({});
		await proto.loadSettings.call(plugin);

		expect(
			plugin.settings.inkPdfColorMode,
			"an existing vault must get the guarantee without having to find a setting"
		).toBe("auto");
	});

	it("defaults to auto for a vault with other settings but not this one", async () => {
		ensureDocument();
		const plugin = fakePlugin({ mouseInk: true, inkReadableInExports: false });
		await proto.loadSettings.call(plugin);

		expect(plugin.settings.inkPdfColorMode).toBe("auto");
		expect(plugin.settings.mouseInk, "the rest of the file still loads").toBe(true);
		expect(
			plugin.settings.inkReadableInExports,
			"and the neighbouring toggle is still its own decision"
		).toBe(false);
	});

	it("keeps a vault's real choice, the non-default one", async () => {
		ensureDocument();
		const plugin = fakePlugin({ inkPdfColorMode: "keep" });
		await proto.loadSettings.call(plugin);
		expect(
			plugin.settings.inkPdfColorMode,
			"a default must not mean compulsory"
		).toBe("keep");
	});

	it("loads both of the recolor choices older builds saved as auto", async () => {
		ensureDocument();
		for (const old of ["darken", "lighten"]) {
			const plugin = fakePlugin({ inkPdfColorMode: old });
			await proto.loadSettings.call(plugin);
			expect(plugin.settings.inkPdfColorMode, `a saved ${old}`).toBe("auto");
		}
	});

	it("falls back to auto for a value it does not recognise", async () => {
		ensureDocument();
		for (const bad of ["invert", "DARKEN", "", true, 0, null]) {
			const plugin = fakePlugin({ inkPdfColorMode: bad });
			await proto.loadSettings.call(plugin);
			expect(
				plugin.settings.inkPdfColorMode,
				`an unrecognised ${JSON.stringify(bad)} must not become a mode`
			).toBe("auto");
		}
	});
});
