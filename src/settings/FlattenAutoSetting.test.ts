import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import { TFile } from "obsidian";
import { type InkStroke, computeBBox } from "../ink/Stroke";
import { document, streamObject } from "../../test/pdf-fixture";

const proto = HandwritingPlugin.prototype as unknown as {
	loadSettings(this: unknown): Promise<void>;
	persistSettings(this: unknown): Promise<void>;
};

type Plugin = Record<string, unknown> & { settings: Record<string, unknown>; saved: Record<string, unknown> | null };

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= { body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } } };
}

function fakePlugin(raw: unknown, files = new Map<string, Uint8Array>()): Plugin {
	const plugin = Object.create(HandwritingPlugin.prototype) as Plugin;
	plugin.loadData = (): Promise<unknown> => Promise.resolve(raw);
	plugin.saved = null;
	plugin.saveData = (data: Record<string, unknown>): Promise<void> => {
		plugin.saved = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
		return Promise.resolve();
	};
	plugin.settingsTimer = null;
	plugin.settingsDirty = false;
	plugin.settingsWriting = null;
	plugin.settingsWriteAgain = false;
	plugin.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	plugin.pdfStore = { attachHost: () => {}, strokes: () => [] };
	plugin.app = {
		workspace: { onLayoutReady: () => {} },
		commands: { removeCommand: () => {} },
		vault: {
			adapter: { exists: async (path: string) => files.has(path), list: async () => ({ files: [], folders: [] }) },
			readBinary: async () => files.get("Docs/pages.pdf")!.slice().buffer,
			createBinary: async (path: string, data: ArrayBuffer) => {
				files.set(path, new Uint8Array(data));
				return new TFile();
			},
		},
	};
	plugin.applyPaperTo = (): void => {};
	plugin.applyBooxMode = (): void => {};
	plugin.manifest = { version: "1.6.0" };
	return plugin;
}

async function loaded(raw: unknown, files?: Map<string, Uint8Array>): Promise<Plugin> {
	ensureDocument();
	const plugin = fakePlugin(raw, files);
	await proto.loadSettings.call(plugin);
	return plugin;
}

function tabOn(plugin: Plugin): HandwritingSettingTab {
	const tab = Object.create(HandwritingSettingTab.prototype) as HandwritingSettingTab;
	(tab as unknown as Record<string, unknown>).plugin = plugin;
	plugin.saveSettingsNow = (): void => {};
	plugin.pdfInk = new Map();
	return tab;
}

type Row = { name?: string; desc?: string; items?: Row[]; control?: { type: string; key: string; options?: Record<string, string> } };
const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flatten(r.items) : [r]));

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("Ink color in flattened PDFs: Automatic is the default", () => {
	it("is Automatic for a settings file with no choice for the row, with or without other settings", async () => {
		expect((await loaded({})).settings.inkPdfColorMode).toBe("auto");
		expect((await loaded(null)).settings.inkPdfColorMode).toBe("auto");
		const other = await loaded({ mouseInk: true, inkReadableInExports: false });
		expect([other.settings.inkPdfColorMode, other.settings.mouseInk, other.settings.inkReadableInExports]).toEqual(["auto", true, false]);
	});

	it("keeps a saved keep or auto, and saves it back as it was", async () => {
		for (const mode of ["keep", "auto"]) {
			const plugin = await loaded({ inkPdfColorMode: mode });
			expect(plugin.settings.inkPdfColorMode, mode).toBe(mode);
			await proto.persistSettings.call(plugin);
			expect(plugin.saved?.inkPdfColorMode, `${mode} saved back`).toBe(mode);
		}
	});

	it.each(["darken", "lighten"])("loads a saved %s, a choice the row no longer has, as Automatic, and saves auto back", async (old) => {
		const plugin = await loaded({ inkPdfColorMode: old, mouseInk: true });
		expect(plugin.settings.inkPdfColorMode).toBe("auto");
		expect(tabOn(plugin).getControlValue("inkPdfColorMode"), "what the dropdown shows").toBe("auto");
		expect(plugin.settings.mouseInk, "the rest of the file still loads").toBe(true);
		await proto.persistSettings.call(plugin);
		expect(plugin.saved?.inkPdfColorMode, "saved back").toBe("auto");
	});

	it("reads a value this build does not know as Automatic", async () => {
		for (const bad of ["invert", "DARKEN", "Automatic", "", true, 0, null]) {
			expect((await loaded({ inkPdfColorMode: bad })).settings.inkPdfColorMode, JSON.stringify(bad)).toBe("auto");
		}
	});

	it("loads an old settings file unchanged and saves every key it holds back as it was", async () => {
		const old = {
			inkPdfColorMode: "keep",
			inkReadableInExports: false,
			inkReadableOnScreen: true,
			exportPage: "dark",
			penTools: "show",
			noteZoomControls: "hide",
			zoomRegularNotes: false,
			paperStyle: "grid",
			pageGuides: true,
			mouseInk: true,
			aKeyFromANewerBuild: { kept: [1, 2] },
		};
		const plugin = await loaded(JSON.parse(JSON.stringify(old)));
		for (const [key, value] of Object.entries(old)) expect(plugin.settings[key], `${key} as loaded`).toEqual(value);
		await proto.persistSettings.call(plugin);
		for (const [key, value] of Object.entries(old)) expect(plugin.saved?.[key], `${key} as saved`).toEqual(value);
	});
});

describe("the Ink color in flattened PDFs row", () => {
	it("lists Automatic, then Keep original colors, and nothing else, under its words", async () => {
		const tab = tabOn(await loaded({}));
		const row = flatten(tab.getSettingDefinitions() as Row[]).filter((r) => r.control?.key === "inkPdfColorMode");
		expect(row).toHaveLength(1);
		expect(row[0]!.name).toBe("Ink color in flattened PDFs");
		expect(row[0]!.desc).toBe("In flattened PDFs, show all white ink as black on light pages, and all black ink as white on dark pages. Default automatic.");
		expect(Object.entries(row[0]!.control!.options!)).toEqual([
			["auto", "Automatic"],
			["keep", "Keep original colors"],
		]);
		expect(tab.getControlValue("inkPdfColorMode"), "what the dropdown shows for no saved choice").toBe("auto");
	});

	it("stores auto or keep when it is picked, and stores anything else as auto", async () => {
		const plugin = await loaded({ inkPdfColorMode: "keep" });
		const tab = tabOn(plugin);
		tab.setControlValue("inkPdfColorMode", "auto");
		expect(plugin.settings.inkPdfColorMode).toBe("auto");
		for (const other of ["darken", "lighten", "sideways"]) {
			tab.setControlValue("inkPdfColorMode", "keep");
			expect(plugin.settings.inkPdfColorMode).toBe("keep");
			tab.setControlValue("inkPdfColorMode", other);
			expect(plugin.settings.inkPdfColorMode, other).toBe("auto");
		}
	});
});

function stroke(page: number, color: string, x: number, y: number): InkStroke {
	const points = [[x - 20, y], [x, y + 2], [x + 20, y + 4]].map(([px, py], i) => ({ x: px!, y: py!, pressure: 0.5, t: i * 8 }));
	return { id: `${page}-${color}`, tool: "pen", color, width: 3, points, bbox: computeBBox(points, 3), createdAt: 0, page };
}

function bytesOf(src: string): Uint8Array {
	const out = new Uint8Array(src.length);
	for (let i = 0; i < src.length; i++) out[i] = src.charCodeAt(i) & 0xff;
	return out;
}

async function flattened(raw: unknown): Promise<string[][]> {
	const original = bytesOf(document(2, (i) => (i === 1 ? "/Contents 5 0 R " : ""), "", [streamObject("0 g 0 0 612 792 re f")]));
	const files = new Map<string, Uint8Array>([["Docs/pages.pdf", original]]);
	const plugin = await loaded(raw, files);
	const ink = [stroke(1, "#ffffff", 300, 300), stroke(2, "#000000", 300, 300)];
	(plugin.pdfStore as Record<string, unknown>).strokes = () => ink;
	const file = Object.assign(new TFile(), { path: "Docs/pages.pdf", extension: "pdf", name: "pages.pdf", basename: "pages" });
	await (plugin as unknown as { flattenPdf(file: TFile, id: string): Promise<void> }).flattenPdf(file, "id-1");
	const copy = files.get("Docs/pages.flattened.pdf");
	expect(copy, "the copy was written beside the PDF").toBeDefined();
	expect(files.get("Docs/pages.pdf"), "the PDF itself is not rewritten").toBe(original);
	let tail = "";
	for (const b of copy!.slice(original.length)) tail += String.fromCharCode(b);
	const out: string[][] = [];
	for (const m of tail.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
		const colours = [...m[1]!.matchAll(/(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) rg/g)].map((c) => `${c[1]} ${c[2]} ${c[3]}`);
		if (colours.length > 0) out.push(colours);
	}
	return out;
}

describe("Flatten reads the row", () => {
	it("under the default, for a settings file with no choice: white ink on a white page black, black ink on a black page light", async () => {
		expect(await flattened({})).toEqual([["0 0 0"], ["0.9 0.9 0.9"]]);
	});

	it.each(["darken", "lighten"])("under a saved %s: the same, each page read for itself", async (old) => {
		expect(await flattened({ inkPdfColorMode: old })).toEqual([["0 0 0"], ["0.9 0.9 0.9"]]);
	});

	it("under Keep original colors: both as drawn", async () => {
		expect(await flattened({ inkPdfColorMode: "keep" })).toEqual([["1 1 1"], ["0 0 0"]]);
	});
});
