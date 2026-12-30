import { describe, expect, it, vi } from "vitest";

const rec = vi.hoisted(() => ({ calls: [] as { setting: unknown; opts: unknown }[] }));

vi.mock("./SettingsPictures", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return { ...actual, renderPicture: (setting: unknown, opts: unknown) => void rec.calls.push({ setting, opts }) };
});

import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import { TOOLBAR_CORNER_LABELS } from "../inline/ToolbarCorner";
import { moveTo, type PictureOptions } from "./SettingsPictures";

type Row = { type?: string; name?: string; items?: Row[]; render?: (setting: unknown) => void };
type Tab = { getSettingDefinitions(): Row[]; getControlValue(key: string): unknown; setControlValue: (key: string, value: unknown) => void };

function tab(stored: Record<string, unknown>): Tab {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.manifest = { version: "1.5.5" };
	plugin.settings = { booxMode: false, extendCanvasWhileScrolling: false, ...stored };
	plugin.removeCommand = undefined;
	plugin.app = { commands: { removeCommand: () => {} } };
	const t = Object.create(HandwritingSettingTab.prototype) as Tab & { plugin: unknown };
	t.plugin = plugin;
	return t;
}

const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flatten(r.items) : r.type ? [] : [r]));

function pictureOf(t: Tab, name: string): PictureOptions {
	const row = flatten(t.getSettingDefinitions()).find((r) => r.name === name);
	expect(row?.render, `${name} draws a picture`).toBeTypeOf("function");
	rec.calls.length = 0;
	row!.render!({});
	expect(rec.calls, "one picture drawn").toHaveLength(1);
	return rec.calls[0]!.opts as PictureOptions;
}

const word = (value: string): string => TOOLBAR_CORNER_LABELS.find((l) => l.value === value)!.label;

const CASES = [
	{
		name: "Paper background", key: "paperStyle", kind: "paper", columns: 4, stored: "grid", next: "dots",
		order: [["none", "None"], ["lines", "Lines"], ["grid", "Grid"], ["dots", "Dots"]],
	},
	{
		name: "Toolbar placement", key: "toolbarCorner", kind: "placement", columns: 3, stored: "bottom-left", next: "middle-center",
		order: ["top-left", "top-center", "top-right", "middle-left", "middle-center", "middle-right", "bottom-left", "bottom-center", "bottom-right"].map((v) => [v, word(v)]),
	},
] as const;

describe.each(CASES)("the $name picture", (c) => {
	it("shows the menu's options as buttons named by the option words, in reading order", () => {
		const p = pictureOf(tab({ [c.key]: c.stored }), c.name);
		expect(p.kind).toBe(c.kind);
		expect(p.columns).toBe(c.columns);
		const expected = c.kind === "placement" ? [...c.order, ["left-edge", "Left vertical"], ["right-edge", "Right vertical"]] : c.order;
		expect(new Set(p.choices.map((ch) => ch.value)).size).toBe(expected.length);
		expect(p.choices.map((ch) => [ch.value, ch.label])).toEqual(expected);
	});

	it("shows the stored value through the menu's own read", () => {
		const t = tab({ [c.key]: c.stored });
		expect(pictureOf(t, c.name).read()).toBe(c.stored);
		expect(t.getControlValue(c.key)).toBe(c.stored);
	});

	it("saves through the menu's own road, under the menu's key", () => {
		const t = tab({ [c.key]: c.stored });
		const save = vi.fn();
		t.setControlValue = save;
		pictureOf(t, c.name).save(c.next);
		expect(save.mock.calls).toEqual([[c.key, c.next]]);
	});
});

describe("keys on a picture, as a radio group answers them", () => {
	it("four tiles on one line: left and up go back, right and down go on, stopping at the ends; Home and End jump", () => {
		const keys = (key: string, from: number): number | null => moveTo(key, from, 4, 4);
		expect([keys("ArrowRight", 1), keys("ArrowDown", 1), keys("ArrowLeft", 1), keys("ArrowUp", 1)]).toEqual([2, 2, 0, 0]);
		expect([keys("ArrowLeft", 0), keys("ArrowUp", 0), keys("ArrowRight", 3), keys("ArrowDown", 3)]).toEqual([0, 0, 3, 3]);
		expect([keys("Home", 2), keys("End", 1), keys("a", 1), keys("Tab", 1)]).toEqual([0, 3, null, null]);
	});

	it("nine spots in three lines: arrows move one spot and stop at the picture's edges; Home and End jump", () => {
		const keys = (key: string, from: number): number | null => moveTo(key, from, 9, 3);
		expect([keys("ArrowRight", 4), keys("ArrowLeft", 4), keys("ArrowUp", 4), keys("ArrowDown", 4)]).toEqual([5, 3, 1, 7]);
		expect([keys("ArrowRight", 2), keys("ArrowLeft", 3), keys("ArrowUp", 1), keys("ArrowDown", 7)]).toEqual([2, 3, 1, 7]);
		expect([keys("Home", 5), keys("End", 0), keys("Enter", 4)]).toEqual([0, 8, null]);
	});
});

describe("B edge selection in Settings", () => {
	for (const [edge, label] of [["left-edge", "Left vertical"], ["right-edge", "Right vertical"]] as const) {
		it(edge + " is available by its exact spoken name and saved under the existing key", async () => {
			const t = tab({ toolbarCorner: edge, paperStyle: "grid" });
			const p = pictureOf(t, "Toolbar placement");
			expect(p.read()).toBe(edge);
			expect(p.choices.filter(c => c.value === edge)).toEqual([{ value: edge, label }]);
			const { EN } = await import("../i18n/en");
			const { tl } = await import("../i18n/tl");
			expect(EN.filter(key => String(key) === label)).toHaveLength(1);
			expect((tl as (key: string) => string)(label)).toBe(label);
			const save = vi.fn();
			t.setControlValue = save;
			p.save(edge);
			expect(save.mock.calls).toEqual([["toolbarCorner", edge]]);
			expect(pictureOf(t, "Paper background").read()).toBe("grid");
		});
	}

	it("retains the nine grid choices in order and their save key", () => {
		const t = tab({ toolbarCorner: "top-right" });
		const p = pictureOf(t, "Toolbar placement");
		const grid = p.choices.filter(c => !c.value.endsWith("-edge"));
		expect(grid.map(c => [c.value, c.label])).toEqual(CASES[1]!.order);
		const save = vi.fn();
		t.setControlValue = save;
		for (const c of grid) p.save(c.value);
		expect(save.mock.calls).toEqual(grid.map(c => ["toolbarCorner", c.value]));
	});
});
