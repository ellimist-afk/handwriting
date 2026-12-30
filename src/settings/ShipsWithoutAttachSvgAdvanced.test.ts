import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Drawn = { kind: "heading" | "row"; text: string; cls: string[] };
const rec = vi.hoisted(() => ({ drawn: [] as { kind: "heading" | "row"; text: string; cls: string[] }[] }));

vi.mock("obsidian", async () => {
	const actual = (await vi.importActual("obsidian")) as Record<string, unknown>;
	class RecordingSetting {
		private entry: Drawn = { kind: "row", text: "", cls: [] };
		settingEl = { addClass: (...cls: string[]): void => void this.entry.cls.push(...cls) };
		constructor() {
			rec.drawn.push(this.entry);
		}
		setName(name: unknown): this {
			if (typeof name === "string") this.entry.text = name;
			return this;
		}
		setDesc(): this { return this; }
		setHeading(): this {
			this.entry.kind = "heading";
			return this;
		}
		addToggle(cb: (t: unknown) => void): this {
			const t = { setValue: () => t, onChange: () => t, setDisabled: () => t, setTooltip: () => t };
			cb(t);
			return this;
		}
		addDropdown(cb: (d: unknown) => void): this {
			const d = { addOption: () => d, setValue: () => d, onChange: () => d, setDisabled: () => d };
			cb(d);
			return this;
		}
		addButton(): this { return this; }
	}
	return { ...actual, Setting: RecordingSetting };
});

import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import { autoAttachLifted, autoAttachOn, setAutoAttach } from "../inline/AutoAttach";
import { AUTO_ATTACH_SHIPS } from "./HandwritingSettingTab";
import { AutoSvgCopy, type AutoSvgCopyHost } from "../export/AutoSvgCopy";
import { computeBBox, type InkStroke } from "../ink/Stroke";

type Row = { type?: string; heading?: string; cls?: string; name?: string; items?: Row[]; control?: { key: string } };

const LABEL = "handwriting-settings-label";
const ATTACH_ROW = "Automatic ink attach mode";
const SVG_ROW = "Auto-save ink as SVG (handwriting only)";
const BELOW_MODES: [heading: string, rows: string[]][] = [
	["Ink", ["Shape snap", "Ink prediction", "Ink smoothing", "Pen reticle"]],
	["Pen", ["Pen side button", "Pressure sensitivity", "Recalibrate pen pressure", "Boox mode"]],
	["Commands", ["Extra commands for hotkeys", "The commands it adds"]],
	["Developer", ["Developer diagnostics"]],
];

const proto = HandwritingPlugin.prototype as unknown as { loadSettings(this: unknown): Promise<void>; svgCopyOn(this: unknown): boolean };

function stroke(id: string): InkStroke {
	const points = [{ x: 10, y: 20, pressure: 0.5, t: 0 }, { x: 20, y: 30, pressure: 0.6, t: 4 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 7, points, bbox: computeBBox(points, 4) };
}

async function loaded(stored: Record<string, unknown>): Promise<Record<string, unknown>> {
	const p = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	p.gatedCommandDefs = new Map();
	p.loadData = (): Promise<unknown> => Promise.resolve({ ...stored });
	p.saveData = (): Promise<void> => Promise.resolve();
	p.saveSettingsNow = (): void => {};
	p.settingsTimer = null;
	p.settingsDirty = false;
	p.settingsWriting = null;
	p.settingsWriteAgain = false;
	p.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	p.pdfStore = { attachHost: () => {} };
	p.app = { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } } };
	p.manifest = { version: "1.5.5", dir: ".obsidian/plugins/handwriting" };
	p.applyPaperTo = (): void => {};
	p.applyBooxMode = (): void => {};
	await proto.loadSettings.call(p);
	return p;
}

function liftReads(): PropertyKey[] {
	const read: PropertyKey[] = [];
	const overlay = new Proxy({}, { get: (_t, key) => void read.push(key) }) as unknown as Parameters<typeof autoAttachLifted>[0];
	try {
		autoAttachLifted(overlay, "Note.md", [stroke("lifted")]);
	} catch {
	}
	return read;
}

function tab(): { plugin: unknown; getSettingDefinitions(): Row[]; paint(el: unknown, items: readonly Row[]): void; setControlValue(key: string, value: unknown): void } {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.manifest = { version: "1.5.5" };
	plugin.settings = { booxMode: false, extendCanvasWhileScrolling: false };
	plugin.removeCommand = undefined;
	plugin.app = { commands: { removeCommand: () => {} } };
	const t = Object.create(HandwritingSettingTab.prototype) as ReturnType<typeof tab>;
	t.plugin = plugin;
	return t;
}

const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flatten(r.items) : r.type ? [] : [r]));
const everyItem = (rows: Row[]): Row[] => rows.flatMap((r) => [r, ...everyItem(r.items ?? [])]);

function painted(): [kind: string, text: string][] {
	const t = tab();
	const bare = (rows: Row[]): Row[] => rows.map((r) => (r.items ? { ...r, items: bare(r.items) } : { name: r.name, ...(r.type ? { type: r.type } : {}) }));
	(globalThis as unknown as { createFragment: unknown }).createFragment = () => ({});
	rec.drawn.length = 0;
	const host = (): unknown => ({ empty: () => {}, createDiv: () => host() });
	t.paint(host(), bare(t.getSettingDefinitions()));
	return rec.drawn.map((d) => [d.kind === "heading" ? (d.cls.includes(LABEL) ? "label" : "heading") : "row", d.text]);
}

beforeEach(() => {
	const g = globalThis as unknown as { document?: unknown; window?: unknown };
	g.document ??= { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } } };
	g.window ??= { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) };
});
afterEach(() => {
	setAutoAttach(false);
	vi.useRealTimers();
});

describe("automatic ink attaching: on the page and in the build only while it ships", () => {
	it("a vault that stored it on keeps the stored value; the build is on and a pen lift attaches only while it ships", async () => {
		const p = await loaded({ autoAttach: true });
		expect((p.settings as Record<string, unknown>).autoAttach, "the stored value is kept").toBe(true);
		expect(autoAttachOn(), "the build is on only while it ships").toBe(AUTO_ATTACH_SHIPS);
		expect(liftReads().length > 0, "a pen lift does attaching work only while it ships").toBe(AUTO_ATTACH_SHIPS);
	});

	it("the row's toggle, reached from code, keeps the stored value and turns the build on only while it ships", async () => {
		const p = await loaded({});
		const t = tab();
		t.plugin = p;
		t.setControlValue("autoAttach", true);
		expect((p.settings as Record<string, unknown>).autoAttach, "the stored value is taken").toBe(true);
		expect(autoAttachOn(), "the toggle turns the build on only while it ships").toBe(AUTO_ATTACH_SHIPS);
		expect(liftReads().length > 0, "a pen lift does attaching work only while it ships").toBe(AUTO_ATTACH_SHIPS);
	});

	it("its row is on both painters' pages while it ships, and on neither when it does not", () => {
		const rows = flatten(tab().getSettingDefinitions());
		const want = AUTO_ATTACH_SHIPS ? [ATTACH_ROW] : [];
		expect(rows.filter((r) => r.control?.key === "autoAttach").map((r) => r.name), "1.13's definitions").toEqual(want);
		expect(painted().filter(([, text]) => text === ATTACH_ROW).map(([, text]) => text), "the 1.12 painter").toEqual(want);
	});
});

describe("the automatic svg copy does not ship", () => {
	it("a vault that stored it on keeps the stored value, and a save of a note writes no svg", async () => {
		vi.useFakeTimers();
		const p = await loaded({ autoSvgCopy: true });
		expect((p.settings as Record<string, unknown>).autoSvgCopy, "the stored value is kept").toBe(true);
		expect(proto.svgCopyOn.call(p), "the copy's switch reads on").toBe(false);
		const files = new Map<string, string>();
		const host: AutoSvgCopyHost = {
			enabled: () => proto.svgCopyOn.call(p) === true,
			pathForPageId: (id) => (id === "page-a" ? "A.md" : null),
			pageIdForPath: (path) => (path === "A.md" ? "page-a" : null),
			noteExists: (path) => path === "A.md",
			strokes: () => [stroke("s1")],
			noteInk: () => [stroke("s1")],
			landedStamp: () => "stamp-1",
			hasQueuedWrite: () => false,
			watchPens: () => {},
			pensDown: () => false,
			untilPensUp: async () => {},
			exists: async (path) => files.has(path),
			read: async (path) => files.get(path)!,
			stat: async (path) => (files.has(path) ? { mtime: 1, size: files.get(path)!.length } : null),
			create: async (path, text) => void files.set(path, text),
			modify: async (path, text) => void files.set(path, text),
			loadOwed: () => null,
			saveOwed: () => {},
		};
		const copier = new AutoSvgCopy(host);
		copier.markOwed("page-a");
		const quit = copier.quit();
		for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(100);
		await quit;
		expect([...files.keys()], "files written by a save and the quit").toEqual([]);
		expect(copier.hasOwed(), "the save left a copy owed").toBe(false);
	});

	it("its row is on neither painter's page", () => {
		const rows = flatten(tab().getSettingDefinitions());
		expect(rows.filter((r) => r.control?.key === "autoSvgCopy").map((r) => r.name), "1.13's definitions").toEqual([]);
		expect(painted().filter(([, text]) => text === SVG_ROW), "the 1.12 painter").toEqual([]);
	});
});

describe("no Advanced page", () => {
	it("holds no page entry and no Advanced anywhere", () => {
		const items = everyItem(tab().getSettingDefinitions());
		expect(items.filter((r) => r.type === "page").map((r) => r.name), "page entries").toEqual([]);
		expect(items.filter((r) => r.name === "Advanced" || r.heading === "Advanced").length, "Advanced").toBe(0);
		expect(painted().filter(([, text]) => text === "Advanced"), "the 1.12 painter").toEqual([]);
	});

	it("puts its four groups on the main page right after Modes, each a big label, with its 11 rows", () => {
		const defs = tab().getSettingDefinitions();
		const groups = defs.filter((d) => d.type === "group");
		const modes = groups.findIndex((g) => g.heading === "Modes");
		expect(modes, "Modes is on the main page").toBeGreaterThan(-1);
		const below = groups.slice(modes + 1);
		expect(below.map((g) => [g.heading, g.cls, (g.items ?? []).map((r) => r.type ?? r.name)]))
			.toEqual(BELOW_MODES.map(([heading, rows]) => [heading, LABEL, rows]));
		expect(below.flatMap((g) => g.items ?? []).length, "rows after Modes").toBe(11);
	});

	it("draws them on the 1.12 painter as big labels after Modes, each row once", () => {
		const drawn = painted();
		const modes = drawn.findIndex(([kind, text]) => kind === "label" && text === "Modes");
		expect(modes, "Modes is drawn as a big label").toBeGreaterThan(-1);
		const after = drawn.slice(modes + 1, -2);
		const ink = after.findIndex(([, text]) => text === "Ink");
		expect(after.slice(ink)).toEqual(BELOW_MODES.flatMap(([heading, rows]) => [["label", heading], ...rows.map((r) => ["row", r])]));
	});
});
