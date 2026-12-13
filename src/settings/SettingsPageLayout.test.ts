/** The settings page: ten big labels and no Advanced page, both painters, every row byte-equal to SettingsPageLayout.base.json. */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

type Link = { text: string; href: string };
type Drawn = { kind: "heading" | "row"; text: string; links: Link[]; cls: string[] };
type Fragment = { texts: string[]; links: Link[] };

const rec = vi.hoisted(() => ({ drawn: [] as { kind: "heading" | "row"; text: string; links: { text: string; href: string }[]; cls: string[] }[] }));

// The stub's Setting does no work, so the 1.12 painter gets one that records each heading and row it draws.
vi.mock("obsidian", async () => {
	const actual = (await vi.importActual("obsidian")) as Record<string, unknown>;
	class RecordingSetting {
		private entry: Drawn = { kind: "row", text: "", links: [], cls: [] };
		settingEl = { addClass: (...cls: string[]): void => void this.entry.cls.push(...cls) };
		constructor() {
			rec.drawn.push(this.entry);
		}
		setName(name: unknown): this {
			if (typeof name === "string") this.entry.text = name;
			else {
				const f = name as Fragment;
				this.entry.text = f.texts.join("");
				this.entry.links = f.links;
			}
			return this;
		}
		setDesc(): this { return this; }
		setHeading(): this {
			this.entry.kind = "heading";
			return this;
		}
		addToggle(cb: (t: unknown) => void): this {
			const t = { setValue: () => t, onChange: () => t, setDisabled: () => t };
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
import { AUTO_ATTACH_SHIPS, AUTO_SVG_COPY_SHIPS, SCRIBBLE_ERASE_SHIPS } from "./HandwritingSettingTab";

type Row = {
	type?: string;
	heading?: string;
	cls?: string;
	name?: string;
	desc?: unknown;
	displayValue?: unknown;
	status?: unknown;
	aliases?: string[];
	searchable?: boolean;
	items?: Row[];
	control?: { type: string; key: string; options?: Record<string, string>; disabled?: unknown };
	render?: (setting: unknown) => void;
};

const COFFEE: Link = { text: "buy me a coffee :)", href: "https://ko-fi.com/ellimistafk" };
const SUPPORT_TEXT = "Handwriting is free. i still work on it almost every night. if you want, ";
const LABEL = "handwriting-settings-label";
const LABELS = ["Toolbar", "Colors", "Page", "Files", "Storage", "Modes", "Ink", "Pen", "Commands", "Developer"];

/** The rows that are on the page only while their feature ships. */
const HELD: [row: string, ships: boolean][] = [
	["Auto-save ink as SVG (handwriting only)", AUTO_SVG_COPY_SHIPS],
	["Automatic ink attaching mode", AUTO_ATTACH_SHIPS],
	["Scribble to erase", SCRIBBLE_ERASE_SHIPS],
];
const ships = (row: string): boolean => HELD.find(([name]) => name === row)?.[1] ?? true;

/** The first screen top to bottom: each big label's one box and its rows. */
const BOXES: [label: string, rows: string[]][] = [
	["Toolbar", ["Toolbar visibility", "Zoom bar visibility", "Toolbar placement", "Toolbar buttons"]],
	["Colors", ["Pen colors", "Highlighter colors", "Ink color in notes and PDFs", "Ink color in flattened PDFs"]],
	["Page", ["Infinite canvas", "Paper background", "Page guides", "Hide status bar"]],
	["Files", ["Ink color in exports", "Color of page background in exports"]],
	["Storage", ["Compatibility with Obsidian Sync, iCloud and Dropbox"]],
	["Modes", ["Auto-save ink as SVG (handwriting only)", "Automatic ink attaching mode", "Pen only mode (touch off)"].filter(ships)],
	["Ink", ["Shape snap", "Ink prediction", "Ink smoothing", "Pen reticle"]],
	["Pen", ["Pen side button", "Scribble to erase", "Pressure sensitivity", "Recalibrate pen pressure", "Boox mode"].filter(ships)],
	["Commands", ["Extra commands for hotkeys", "The commands it adds"]],
	["Developer", ["Developer diagnostics"]],
];

/** What the 1.12 painter draws, top to bottom: big labels and rows, the support row last. */
const PAINTED: [kind: "label" | "heading" | "row", text: string][] = [
	["row", "Version 1.5.4"],
	...BOXES.flatMap(([label, rows]): [kind: "label" | "row", text: string][] => [["label", label], ...rows.map((r): ["row", string] => ["row", r])]),
	["row", SUPPORT_TEXT],
];

(globalThis as unknown as { createFragment: unknown }).createFragment = (build: (f: unknown) => void): Fragment => {
	const f: Fragment = { texts: [], links: [] };
	build({
		appendText: (t: string) => void f.texts.push(t),
		createEl: (_tag: string, o: { text: string; href: string }) => (f.links.push({ text: o.text, href: o.href }), {}),
	});
	return f;
};

function tab(): { getSettingDefinitions(): Row[]; paint(el: unknown, items: readonly Row[]): void } {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.manifest = { version: "1.5.4" };
	plugin.settings = { booxMode: false, extendCanvasWhileScrolling: false };
	plugin.removeCommand = undefined;
	plugin.app = { commands: { removeCommand: () => {} } };
	const t = Object.create(HandwritingSettingTab.prototype) as ReturnType<typeof tab> & { plugin: unknown };
	t.plugin = plugin;
	return t;
}

const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flatten(r.items) : r.type ? [] : [r]));
const groups = (defs: Row[]): Row[] => defs.filter((d) => d.type === "group");
const kindOf = (cls: string | readonly string[] | undefined): "label" | "heading" =>
	(typeof cls === "string" ? cls.split(" ") : cls ?? []).some((c) => c === LABEL) ? "label" : "heading";

/** One row's name, words, control, stored key and drawing code, as one line. */
function rowFacts(row: Row): string {
	const c = row.control;
	return JSON.stringify({
		name: row.name ?? null,
		desc: row.desc ?? null,
		aliases: row.aliases ?? null,
		searchable: row.searchable ?? null,
		control: c ? { type: c.type, key: c.key, options: c.options ?? null, disabled: c.disabled === undefined ? null : String(c.disabled) } : null,
		render: row.render ? untab(String(row.render).replace(/__vite_ssr_import_\d+__/g, "__import__")) : null,
	});
}

/** A row's drawing code without its line indents: the printed indent follows the row's depth, not its code. */
const untab = (code: string): string => code.replace(/\n\t+/g, "\n");

const isSupport = (r: Row): boolean => r.render !== undefined && String(r.render).includes("renderSupport");

/** The 1.12 painter over the whole page, every row's own drawing swapped for nothing but the support row's. */
function painted(): Drawn[] {
	const t = tab();
	const keep = (rows: Row[]): Row[] =>
		rows.map((r) =>
			r.items ? { ...r, items: keep(r.items) }
			: r.render && !isSupport(r) ? { ...r, render: () => {} }
			: r);
	rec.drawn.length = 0;
	t.paint(host(), keep(t.getSettingDefinitions()));
	return [...rec.drawn];
}

/** A container the 1.12 painter can draw into and open boxes in; the recording Setting ignores it. */
function host(): unknown {
	return { empty: () => {}, createDiv: () => host() };
}

/** The one drawn row that carries a link. */
function supportRow(): Drawn {
	const linked = painted().filter((d) => d.links.length > 0);
	expect(linked, "one row draws a link").toHaveLength(1);
	return linked[0]!;
}

describe("the settings page layout", () => {
	it("has ten big labels, one box each, in the page's order: Toolbar, Colors, Page, Files, Storage, Modes, Ink, Pen, Commands, Developer", () => {
		const defs = tab().getSettingDefinitions();
		expect(defs.map((d) => d.type ?? "row")).toEqual(["row", ...LABELS.map(() => "group"), "row"]);
		const boxes = groups(defs);
		expect(boxes.map((g) => kindOf(g.cls))).toEqual(LABELS.map(() => "label"));
		expect(boxes.map((g) => g.heading ?? g.items?.[0]?.name)).toEqual(LABELS);
	});

	it("holds each box's rows in the page's order, under the version row", () => {
		const defs = tab().getSettingDefinitions();
		expect(defs[0]!.type).toBeUndefined();
		expect(defs[0]!.name).toBe("Version 1.5.4");
		const boxes = groups(defs);
		expect(boxes.map((g) => [g.heading, (g.items ?? []).map((r) => r.type ?? r.name)])).toEqual(BOXES);
	});

	it("has no Advanced page: no page entry anywhere, and the 11 rows that were in it sit on the main page after Modes", () => {
		const defs = tab().getSettingDefinitions();
		const every = (rows: Row[]): Row[] => rows.flatMap((r) => [r, ...every(r.items ?? [])]);
		expect(every(defs).filter((r) => r.type === "page" || r.name === "Advanced" || r.heading === "Advanced")).toEqual([]);
		const below = groups(defs).slice(LABELS.indexOf("Modes") + 1);
		expect(below.map((g) => g.heading)).toEqual(["Ink", "Pen", "Commands", "Developer"]);
		expect(below.flatMap((g) => g.items ?? []).filter((r) => r.name !== "Scribble to erase")).toHaveLength(11);
	});

	it("draws the whole page on the 1.12 painter, every box under its big label, every row once", () => {
		const drawn = painted().map((d) => [d.kind === "heading" ? kindOf(d.cls) : "row", d.text]);
		expect(drawn).toEqual(PAINTED);
	});

	it("paints a page item on the 1.12 painter: its name as a big label, then everything it holds", () => {
		const t = tab();
		rec.drawn.length = 0;
		t.paint({}, [{ type: "page", name: "P", items: [{ type: "group", heading: "H", items: [{ name: "a" }] }, { name: "b" }] }]);
		expect(rec.drawn.map((d) => [d.kind === "heading" ? kindOf(d.cls) : "row", d.text])).toEqual([["label", "P"], ["heading", "H"], ["row", "a"], ["row", "b"]]);
	});

	it("makes a big label no settings row: no name, control, stored key or render, and not in the settings search", () => {
		const defs = tab().getSettingDefinitions();
		const boxes = groups(defs);
		for (const g of boxes) {
			expect(g.name, g.heading).toBeUndefined();
			expect(g.control, g.heading).toBeUndefined();
			expect(g.render, g.heading).toBeUndefined();
		}
		for (const g of boxes) for (const item of g.items ?? []) expect(item.type, `${g.heading} holds rows only`).toBeUndefined();
		// What 1.13 indexes for its search: every row's name, words and aliases.
		const indexed = flatten(defs).flatMap((r) => [r.name, ...(r.aliases ?? [])]);
		for (const word of LABELS) expect(indexed, word).not.toContain(word);
	});

	it("finds the pictures' option words and the old box headings in the settings search, as search words only", () => {
		const rows = flatten(tab().getSettingDefinitions());
		const finds: [word: string, row: string][] = [
			["lines", "Paper background"], ["dots", "Paper background"], ["grid", "Paper background"],
			["bottom", "Toolbar placement"], ["left", "Toolbar placement"], ["center", "Toolbar placement"],
			["storage", "Compatibility with Obsidian Sync, iCloud and Dropbox"], ["latency", "Ink prediction"], ["cursor", "Pen reticle"],
			["command palette", "Extra commands for hotkeys"], ["calibration", "Recalibrate pen pressure"],
			...(AUTO_ATTACH_SHIPS ? [["auto attach", "Automatic ink attaching mode"] as [string, string]] : []),
		];
		for (const [word, name] of finds) {
			const row = rows.filter((r) => r.name === name);
			expect(row, `one ${name} row`).toHaveLength(1);
			expect(row[0]!.aliases ?? [], `"${word}" finds ${name}`).toContain(word);
		}
	});

	it("names the status bar row \"Hide status bar\", its old name the row's one alias, same key", () => {
		const row = flatten(tab().getSettingDefinitions()).filter((r) => r.control?.key === "hideStatusBarOnInkedNotes");
		expect(row).toHaveLength(1);
		expect(row[0]!.name).toBe("Hide status bar");
		expect(row[0]!.aliases).toEqual(["Hide status bar on handwriting notes"]);
		expect(row[0]!.control!.type).toBe("toggle");
	});

	it("finds each of the five renamed rows by its old name in the settings search, same key", () => {
		const renamed: [now: string, was: string, key: string][] = [
			["Zoom bar visibility", "Zoom bar", "noteZoomControls"],
			["Ink color in notes and PDFs", "Ink color on screen", "inkReadableOnScreen"],
			["Ink color in flattened PDFs", "Ink color when flattening PDFs", "inkPdfColorMode"],
			["Ink color in exports", "Ink color when exporting", "inkReadableInExports"],
			["Color of page background in exports", "Page color when exporting", "exportPage"],
		];
		const rows = flatten(tab().getSettingDefinitions());
		for (const [now, was, key] of renamed) {
			const row = rows.filter((r) => r.name === now);
			expect(row, `one ${now} row`).toHaveLength(1);
			expect(row[0]!.aliases ?? [], `"${was}" finds ${now}`).toContain(was);
			expect(row[0]!.control?.key, `${now} key`).toBe(key);
		}
	});

	it("says \"This device only.\" on the four rows saved on this device, and no row says \"Remembered on this device.\"", () => {
		const rows = flatten(tab().getSettingDefinitions());
		for (const name of ["Pen only mode (touch off)", "Pen side button", "Recalibrate pen pressure"]) {
			expect(String(rows.find((r) => r.name === name)?.desc), name).toContain("This device only.");
		}
		// Pen side button has a second set of words on Android; both are in the source.
		const src = readFileSync("src/settings/HandwritingSettingTab.ts", "utf8");
		expect(src).not.toContain("Remembered on this device.");
		expect(src.match(/hovers\. This device only\./g), "the Android Pen side button words").toHaveLength(1);
	});

	it("draws both pictures in the row's control spot, where their menus were, not under the row's name", async () => {
		const { renderPicture } = await import("./SettingsPictures");
		const made: string[] = [];
		const el = (where: string): Record<string, unknown> => {
			const node: Record<string, unknown> = {
				addClass: () => {}, setAttribute: () => {}, addEventListener: () => {}, toggleClass: () => {}, setText: () => {}, focus: () => {},
				querySelector: () => null,
				createDiv: () => (made.push(where), el(`${where} > div`)),
				createEl: () => el(`${where} > button`),
				createSpan: () => el(`${where} > span`),
			};
			return node;
		};
		for (const [kind, value] of [["paper", "grid"], ["placement", "top-left"]] as const) {
			made.length = 0;
			const setting = { settingEl: el("row"), controlEl: el("control") };
			renderPicture(setting as never, { kind, choices: [{ value, label: value }], columns: 1, read: () => value, save: () => {} });
			expect(made[0], `${kind}: the picture's box`).toBe("control");
			expect(made.filter((m) => m === "row"), `${kind}: nothing drawn straight into the row`).toEqual([]);
		}
	});

	it("keeps Scribble to erase in Pen, next to Pen side button", () => {
		const src = readFileSync("src/settings/HandwritingSettingTab.ts", "utf8");
		const pen = src.indexOf('heading: tl("Pen")');
		const side = src.lastIndexOf('name: tl("Pen side button")');
		const scribble = src.indexOf('name: tl("Scribble to erase")');
		const pressure = src.indexOf('name: tl("Pressure sensitivity")');
		expect(pen).toBeGreaterThan(-1);
		expect(side).toBeGreaterThan(pen);
		expect(scribble).toBeGreaterThan(side);
		expect(scribble).toBeLessThan(pressure);
	});

	it("keeps the Pressure sensitivity switch in the group headed Pen, where the wide-ink notice sends people", () => {
		// The notice says "Settings, pen, pressure sensitivity, off." A move out of Pen would break it unseen.
		expect(readFileSync("src/PluginLifecycle.ts", "utf8")).toContain('tl("Handwriting: ink too wide? Settings, pen, pressure sensitivity, off.")');
		const found: [heading: string | undefined, row: Row][] = [];
		const walk = (rows: Row[], heading: string | undefined): void => {
			for (const r of rows) {
				if (r.items) walk(r.items, r.type === "group" ? r.heading : heading);
				else if (r.control?.key === "pressureSensitivity") found.push([heading, r]);
			}
		};
		walk(tab().getSettingDefinitions(), undefined);
		expect(found.map(([heading, r]) => [heading, r.name, r.control!.type])).toEqual([["Pen", "Pressure sensitivity", "toggle"]]);
	});

	it("draws the support line byte for byte, \"if you want, \" as text", () => {
		expect(supportRow().text).toBe(SUPPORT_TEXT);
	});

	it("draws the coffee link with its text and target, the one link on the row", () => {
		expect(supportRow().links).toEqual([COFFEE]);
		const row = supportRow();
		expect(row.text + row.links[0]!.text).toBe("Handwriting is free. i still work on it almost every night. if you want, buy me a coffee :)");
	});

	it("draws the support row last on the first screen, right after Developer", () => {
		const defs = tab().getSettingDefinitions();
		expect(isSupport(defs.at(-1)!), "the support row ends the first screen").toBe(true);
		expect(defs.at(-2)!.heading, "right after Developer").toBe("Developer");
		expect(flatten(defs).filter(isSupport), "one support row").toHaveLength(1);
		expect(painted().at(-1)!.links.length, "the last drawn row carries the link").toBe(1);
	});

	it("keeps every other row byte-equal to the base list", () => {
		// The two picture rows are pinned against this list in SettingsPictureRows.test.ts.
		const pictures = ["Paper background", "Toolbar placement"];
		const rows = JSON.parse(readFileSync("src/settings/SettingsPageLayout.base.json", "utf8")) as { name: string; render: string | null }[];
		const base = rows
			.filter((r) => !pictures.includes(r.name) && ships(r.name))
			.map((r) => JSON.stringify({ ...r, render: r.render === null ? null : untab(r.render) }));
		const now = flatten(tab().getSettingDefinitions())
			.filter((r) => !isSupport(r) && !pictures.includes(r.name ?? ""))
			.map(rowFacts);
		expect(rows.length).toBe(30);
		expect([...now].sort()).toEqual([...base].sort());
	});
});
