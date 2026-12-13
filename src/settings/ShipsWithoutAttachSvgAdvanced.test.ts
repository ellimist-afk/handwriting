/**
 * This release ships without automatic ink attaching, without the automatic svg copy and without the Advanced page
 * (Alan, 2026-12-12: "pull auto attach, pull save svg", "i just dont think we need advanced"). A vault that stored
 * either switch on keeps the stored value, and the build stays off: a pen lift attaches nothing, a save writes no svg,
 * and neither row is on the page. Advanced's four groups sit on the main page after Modes, each a big label, holding
 * the same 11 rows. The features' own tests turn them on directly (AutoAttach.test.ts, AutoSvgCopy*.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Drawn = { kind: "heading" | "row"; text: string; cls: string[] };
const rec = vi.hoisted(() => ({ drawn: [] as { kind: "heading" | "row"; text: string; cls: string[] }[] }));

// The stub's Setting does no work, so the 1.12 painter gets one that records each heading and row it draws.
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
import { AutoSvgCopy, type AutoSvgCopyHost } from "../export/AutoSvgCopy";
import { computeBBox, type InkStroke } from "../ink/Stroke";

type Row = { type?: string; heading?: string; cls?: string; name?: string; items?: Row[]; control?: { key: string } };

const LABEL = "handwriting-settings-label";
const ATTACH_ROW = "Automatic ink attaching mode";
const SVG_ROW = "Auto-save ink as SVG (handwriting only)";
/** What sat inside Advanced, top to bottom; Scribble to erase does not ship either. */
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

/** A stand-in plugin loaded from a data.json that holds `stored` (AutoAttachSettingRepaint.test.ts's). */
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

/** A pen lift on an overlay that records every property the lift reads: an attaching lift reads the overlay. */
function liftReads(): PropertyKey[] {
	const read: PropertyKey[] = [];
	const overlay = new Proxy({}, { get: (_t, key) => void read.push(key) }) as unknown as Parameters<typeof autoAttachLifted>[0];
	try {
		autoAttachLifted(overlay, "Note.md", [stroke("lifted")]);
	} catch {
		// An attaching lift on this bare overlay throws after its first read; the reads are the evidence.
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

/** What the 1.12 painter draws, as [kind, text]; every row's own drawing is swapped for nothing. */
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

describe("automatic ink attaching does not ship", () => {
	it("a vault that stored it on loads with it off and keeps the stored value, and a pen lift attaches nothing", async () => {
		const p = await loaded({ autoAttach: true });
		expect((p.settings as Record<string, unknown>).autoAttach, "the stored value is kept").toBe(true);
		expect(autoAttachOn(), "the build stays off with the stored value on").toBe(false);
		expect(liftReads(), "a pen lift did attaching work").toEqual([]);
	});

	it("the row's toggle, reached from code, keeps the stored value and leaves the build off", async () => {
		const p = await loaded({});
		const t = tab();
		t.plugin = p;
		t.setControlValue("autoAttach", true);
		expect((p.settings as Record<string, unknown>).autoAttach, "the stored value is taken").toBe(true);
		expect(autoAttachOn(), "the toggle turned the build on").toBe(false);
		expect(liftReads(), "a pen lift did attaching work").toEqual([]);
	});

	it("its row is on neither painter's page", () => {
		const rows = flatten(tab().getSettingDefinitions());
		expect(rows.filter((r) => r.control?.key === "autoAttach").map((r) => r.name), "1.13's definitions").toEqual([]);
		expect(painted().filter(([, text]) => text === ATTACH_ROW), "the 1.12 painter").toEqual([]);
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
			// The plugin wires the copier to its switch this way (PluginOnload.ts).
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
		// Everything after Modes but the support row, which ends the page.
		const after = drawn.slice(modes + 1, -1);
		const ink = after.findIndex(([, text]) => text === "Ink");
		expect(after.slice(ink)).toEqual(BELOW_MODES.flatMap(([heading, rows]) => [["label", heading], ...rows.map((r) => ["row", r])]));
	});
});
