import { afterEach, beforeEach, describe, expect, it } from "vitest";
import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import { DEFAULT_SETTINGS } from "./SettingsModel";
import * as zoomBar from "../inline/NoteZoomControlsMode";
import { NoteZoomControls } from "../inline/NoteZoomControls";
import { setCanvasNoteOverrideForTest } from "../inline/CanvasNoteOverride";

type Choice = "auto" | "show" | "hide";
type Settings = Record<string, unknown>;

function setRegularRow(choice: Choice): void {
	const set = (zoomBar as Record<string, unknown>).setRegularNoteZoomBarMode;
	expect(typeof set, "this build has a zoom bar row for regular notes").toBe("function");
	(set as (m: Choice) => void)(choice);
}

class El {
	readonly classes = new Set<string>();
	disabled = false;
	textContent = "";
	readonly ownerDocument = { defaultView: null };
	createDiv(o?: { cls?: string }): El {
		const el = new El();
		for (const c of (o?.cls ?? "").split(" ").filter(Boolean)) el.classes.add(c);
		return el;
	}
	createEl(_tag: string, o?: { text?: string }): El {
		const el = new El();
		el.textContent = o?.text ?? "";
		return el;
	}
	addEventListener(): void {}
	toggleClass(c: string, on: boolean): void {
		if (on) this.classes.add(c);
		else this.classes.delete(c);
	}
	remove(): void {}
}

function openBar(path: string): { bar: NoteZoomControls; el: El } {
	const viewport = {
		getNoteViewportState: () => ({ zoom: 1, busy: false, fitAvailable: true }),
		zoomNoteBy: () => {},
		resetNoteZoom: () => {},
		fitHandwriting: () => {},
	};
	const bar = new NoteZoomControls(new El() as unknown as HTMLElement, { noteViewport: viewport, notePath: () => path } as never);
	return { bar, el: bar.element as unknown as El };
}

const shown = (el: El): boolean => !el.classes.has("is-hidden");
const seen = (el: El): boolean => shown(el) && !el.classes.has("is-inking");

const other = (choice: Choice): Choice => (choice === "hide" ? "auto" : "hide");

beforeEach(() => {
	zoomBar.resetNoteZoomControlsForTest();
	setCanvasNoteOverrideForTest(null);
});
afterEach(() => {
	zoomBar.resetNoteZoomControlsForTest();
});

const kinds = ["canvas", "regular"] as const;
const choices: Choice[] = ["auto", "show", "hide"];
const bars = kinds.flatMap((kind) => [true, false].flatMap((on) => choices.map((choice) => {
	const atRest = kind === "canvas" ? choice !== "hide" : on && choice !== "hide";
	return { kind, choice, on, atRest, writing: atRest && choice !== "auto" };
})));

describe("the zoom bar on each kind of note follows that note's own row", () => {
	for (const { kind, choice, on, atRest, writing } of bars) {
		it(`${kind} note, its row ${choice}, zoom on regular notes ${on ? "on" : "off"}: ${atRest ? "shown" : "hidden"}, ${writing ? "seen" : "out of view"} while writing`, () => {
			zoomBar.setZoomBarCanvasEnabled(kind === "canvas");
			zoomBar.setRegularNoteZoomOn(on);
			if (kind === "canvas") {
				zoomBar.setNoteZoomControlsMode(choice);
				setRegularRow(other(choice));
			} else {
				setRegularRow(choice);
				zoomBar.setNoteZoomControlsMode(other(choice));
			}
			const { bar, el } = openBar(`${kind}.md`);
			try {
				expect(shown(el), "at rest").toBe(atRest);
				bar.setInking(true);
				expect(seen(el), "while the pen writes").toBe(writing);
				bar.penUp();
				expect(seen(el), "after the pen lifts").toBe(atRest);
			} finally {
				bar.destroy();
			}
		});
	}

	it("an open regular note's bar follows its row live, and the canvas row moves nothing there", () => {
		zoomBar.setZoomBarCanvasEnabled(false);
		zoomBar.setRegularNoteZoomOn(true);
		setRegularRow("hide");
		const { bar, el } = openBar("regular.md");
		try {
			const steps: [string, () => void][] = [
				["regular row auto", () => setRegularRow("auto")],
				["canvas row hide", () => zoomBar.setNoteZoomControlsMode("hide")],
				["regular row show", () => setRegularRow("show")],
				["canvas row auto", () => zoomBar.setNoteZoomControlsMode("auto")],
				["regular row hide", () => setRegularRow("hide")],
				["canvas row show", () => zoomBar.setNoteZoomControlsMode("show")],
			];
			const seenAfter = [["at open", shown(el)], ...steps.map(([name, step]) => (step(), [name, shown(el)]))];
			expect(seenAfter).toEqual([
				["at open", false],
				["regular row auto", true],
				["canvas row hide", true],
				["regular row show", true],
				["canvas row auto", true],
				["regular row hide", false],
				["canvas row show", false],
			]);
		} finally {
			bar.destroy();
		}
	});
});

function settingsFrom(raw: unknown): Settings {
	const plugin = Object.create(HandwritingPlugin.prototype) as { settingsFrom: (r: unknown) => Settings };
	return plugin.settingsFrom(raw);
}

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= { body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } } };
}

type Row = { name?: string; desc?: string; aliases?: string[]; items?: Row[]; control?: { type: string; key: string; options?: Record<string, string> } };
interface Tab {
	plugin: { settings: Settings; applyRuntimeSettings(): void };
	setControlValue(key: string, value: unknown): void;
	getSettingDefinitions(): Row[];
}

async function loaded(raw: unknown): Promise<Tab> {
	ensureDocument();
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	Object.assign(plugin, {
		loadData: (): Promise<unknown> => Promise.resolve(JSON.parse(JSON.stringify(raw)) as unknown),
		saved: null,
		saveData: (data: unknown): Promise<void> => {
			plugin.saved = JSON.parse(JSON.stringify(data)) as unknown;
			return Promise.resolve();
		},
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
	const tab = Object.create(HandwritingSettingTab.prototype) as Tab & Record<string, unknown>;
	tab.plugin = plugin as unknown as Tab["plugin"];
	tab.update = (): void => {};
	return tab;
}

const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flatten(r.items) : [r]));

describe("the Zoom bar appearance on regular notes row and its stored key", () => {
	it("sits in the Zoom section directly under Zoom on regular notes, a dropdown with the zoom bar row's three choices", async () => {
		const tab = await loaded({});
		const group = tab.getSettingDefinitions().find((d) => (d as { heading?: string }).heading === "Zoom");
		const names = (group?.items ?? []).map((r) => r.name);
		expect(names).toEqual(["Zoom on regular notes", "Zoom bar appearance on regular notes", "Zoom bar appearance on Infinite canvas notes"]);
		const rows = flatten(tab.getSettingDefinitions());
		const row = rows.find((r) => r.name === "Zoom bar appearance on regular notes")!;
		const canvasRow = rows.find((r) => r.name === "Zoom bar appearance on Infinite canvas notes")!;
		expect([row.control?.type, row.control?.key, row.control?.options]).toEqual(["dropdown", "noteZoomControlsRegular", { hide: "Off", show: "On", auto: "Auto" }]);
		expect(row.control?.options).toEqual(canvasRow.control?.options);
	});

	it("says what each of the three rows covers, word for word", async () => {
		const rows = flatten((await loaded({})).getSettingDefinitions());
		const words = Object.fromEntries(["Zoom bar appearance on Infinite canvas notes", "Zoom on regular notes", "Zoom bar appearance on regular notes"].map((n) => [n, rows.find((r) => r.name === n)?.desc]));
		expect(words).toEqual({
			"Zoom bar appearance on Infinite canvas notes": "Zoom button behavior on Infinite canvas notes. Auto hides the bar while you write. Off hides the bar. Default auto.",
			"Zoom on regular notes": "Zoom in and out on regular notes. Notes with Infinite canvas always have zoom enabled. Default off.",
			"Zoom bar appearance on regular notes": "Zoom button behavior on regular notes. Auto hides the bar while you write. Off hides the bar. Default off.",
		});
	});

	const stored: [string, Settings, Choice][] = [
		["no stored key", {}, "hide"],
		["no stored key, the canvas row On", { noteZoomControls: "show" }, "hide"],
		["no stored key, the canvas row Auto", { noteZoomControls: "auto" }, "hide"],
		["stored auto", { noteZoomControlsRegular: "auto" }, "auto"],
		["stored show", { noteZoomControlsRegular: "show" }, "show"],
		["stored hide", { noteZoomControlsRegular: "hide" }, "hide"],
		["stored the old fourth choice", { noteZoomControlsRegular: "canvas" }, "hide"],
		["stored a boolean", { noteZoomControlsRegular: true }, "hide"],
	];
	for (const [name, raw, expected] of stored) {
		it(`${name}: the settings and the running bar read ${expected}`, async () => {
			expect(settingsFrom(raw).noteZoomControlsRegular, "settingsFrom").toBe(expected);
			const tab = await loaded(raw);
			expect(tab.plugin.settings.noteZoomControlsRegular, "after the load").toBe(expected);
			const read = (zoomBar as Record<string, unknown>).getRegularNoteZoomBarMode;
			expect(typeof read === "function" ? (read as () => Choice)() : null, "the running bar's row").toBe(expected);
		});
	}

	it("a settings file without the key, loaded and saved, gains it as Off and nothing else in the file changes", async () => {
		const file = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Settings;
		delete file.noteZoomControlsRegular;
		Object.assign(file, { noteZoomControls: "show", zoomRegularNotes: false, penTools: "hide", extendCanvasWhileScrolling: true });
		const plugin = (await loaded(file)).plugin as unknown as { saved: Settings | null };
		await (HandwritingPlugin.prototype as unknown as { persistSettings(this: unknown): Promise<void> }).persistSettings.call(plugin);
		const saved = plugin.saved;
		expect(saved, "the save wrote the file").not.toBeNull();
		expect(Object.keys(saved!).filter((k) => !(k in file)), "keys the file gained").toEqual(["noteZoomControlsRegular"]);
		expect(saved!.noteZoomControlsRegular).toBe("hide");
		expect(Object.keys(file).filter((k) => !(k in saved!)), "keys the file lost").toEqual([]);
		for (const [key, value] of Object.entries(file)) expect(saved![key], key).toEqual(value);
	});

	it("is Off by default", () => {
		expect((DEFAULT_SETTINGS as unknown as Settings).noteZoomControlsRegular).toBe("hide");
	});

	it("the row's change is stored and live on an open regular note; the canvas row's change leaves it alone, and the other way round", async () => {
		const tab = await loaded({ noteZoomControls: "show", zoomRegularNotes: true });
		zoomBar.setZoomBarCanvasEnabled(false);
		const { bar, el } = openBar("regular.md");
		try {
			expect(shown(el), "default Off on a regular note").toBe(false);
			tab.setControlValue("noteZoomControlsRegular", "auto");
			expect([tab.plugin.settings.noteZoomControlsRegular, tab.plugin.settings.noteZoomControls], "stored").toEqual(["auto", "show"]);
			expect(shown(el), "Auto on a regular note shows the bar").toBe(true);
			bar.setInking(true);
			expect(seen(el), "Auto steps aside while writing").toBe(false);
			bar.penUp();
			tab.setControlValue("noteZoomControls", "hide");
			expect([tab.plugin.settings.noteZoomControlsRegular, tab.plugin.settings.noteZoomControls], "the canvas row's change").toEqual(["auto", "hide"]);
			expect(shown(el), "the canvas row moved the regular note's bar").toBe(true);
			tab.setControlValue("noteZoomControlsRegular", "hide");
			expect(shown(el), "Off on a regular note hides the bar").toBe(false);
			expect(tab.plugin.settings.noteZoomControls, "the regular row moved the canvas row").toBe("hide");
		} finally {
			bar.destroy();
		}
	});

	it("a settings file from another device: an open regular note's bar follows the stored row", async () => {
		const tab = await loaded({ zoomRegularNotes: true });
		zoomBar.setZoomBarCanvasEnabled(false);
		const { bar, el } = openBar("regular.md");
		try {
			expect(shown(el), "default Off").toBe(false);
			tab.plugin.settings.noteZoomControlsRegular = "auto";
			tab.plugin.applyRuntimeSettings();
			expect(shown(el), "the synced Auto").toBe(true);
			tab.plugin.settings.noteZoomControlsRegular = "hide";
			tab.plugin.applyRuntimeSettings();
			expect(shown(el), "the synced Off").toBe(false);
		} finally {
			bar.destroy();
		}
	});
});
