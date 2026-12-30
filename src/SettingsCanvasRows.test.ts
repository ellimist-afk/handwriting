import { describe, expect, it, vi } from "vitest";
const rec = vi.hoisted(() => ({ disabled: [] as string[] }));

vi.mock("obsidian", async () => {
	const actual = (await vi.importActual("obsidian")) as Record<string, unknown>;
	class RecordingSetting {
		private name = "";
		setName(n: string): this { this.name = n; return this; }
		setDesc(): this { return this; }
		addToggle(cb: (t: unknown) => void): this {
			const t = { setValue: () => t, onChange: () => t, setDisabled: (v: boolean) => (v && rec.disabled.push(this.name), t) };
			cb(t);
			return this;
		}
		addDropdown(cb: (d: unknown) => void): this {
			const d = { addOption: () => d, setValue: () => d, onChange: () => d, setDisabled: (v: boolean) => (v && rec.disabled.push(this.name), d) };
			cb(d);
			return this;
		}
		addButton(): this { return this; }
		setHeading(): this { return this; }
	}
	return { ...actual, Setting: RecordingSetting };
});

import HandwritingPlugin, { HandwritingSettingTab } from "./main";

const proto = HandwritingPlugin.prototype as unknown as { loadSettings(this: unknown): Promise<void> };

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= {
		body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } },
	};
}

type Plugin = { settings: Record<string, unknown> };

function fakePlugin(raw: unknown): Plugin {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.loadData = (): Promise<unknown> => Promise.resolve(raw);
	plugin.saveData = (): Promise<void> => Promise.resolve();
	plugin.settingsTimer = null;
	plugin.settingsDirty = false;
	plugin.settingsWriting = null;
	plugin.settingsWriteAgain = false;
	plugin.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	plugin.pdfStore = { attachHost: () => {} };
	plugin.app = { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } } };
	plugin.applyPaperTo = (): void => {};
	plugin.applyBooxMode = (): void => {};
	plugin.manifest = { version: "1.4.20" };
	return plugin as unknown as Plugin;
}

type Row = {
	type?: string;
	name?: string;
	desc?: string;
	items?: Row[];
	control?: { type: string; key: string; disabled?: boolean | (() => boolean); options?: Record<string, string> };
};

interface Tab {
	plugin: Plugin;
	getSettingDefinitions(): Row[];
	setControlValue(key: string, value: unknown): void;
}

async function tabFor(raw: unknown): Promise<Tab> {
	ensureDocument();
	const plugin = fakePlugin(raw);
	await proto.loadSettings.call(plugin);
	const tab = Object.create(HandwritingSettingTab.prototype) as Tab;
	tab.plugin = plugin;
	(plugin as unknown as Record<string, unknown>).saveSettingsNow = (): void => {};
	return tab;
}

const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => (r.items ? flatten(r.items) : [r]));

function row(tab: Tab, name: string): Row {
	const found = flatten(tab.getSettingDefinitions()).find((r) => r.name === name);
	expect(found, `the ${name} row exists`).toBeDefined();
	return found as Row;
}

const isOff = (r: Row): boolean => {
	const d = r.control?.disabled;
	return typeof d === "function" ? d() : d === true;
};

describe("the Infinite Canvas row's description", () => {
	it("carries the Infinite Canvas description, word for word", async () => {
		const tab = await tabFor({});
		expect(row(tab, "Infinite canvas").desc).toBe("The note turns into an infinite canvas. Scroll forever. Global setting. Default off.");
	});
});

describe("the Zoom bar row is live whether the canvas is on or off", () => {
	it("says where it shows", async () => {
		const tab = await tabFor({});
		expect(row(tab, "Zoom bar appearance on Infinite canvas notes").desc).toBe("Zoom button behavior on Infinite canvas notes. Auto hides the bar while you write. Off hides the bar. Default auto.");
	});

	it("has the regular-notes switch, live with the canvas off and on", async () => {
		for (const canvas of [false, true]) {
			const tab = await tabFor({ extendCanvasWhileScrolling: canvas });
			expect(row(tab, "Zoom on regular notes").control?.key).toBe("zoomRegularNotes");
			expect(isOff(row(tab, "Zoom on regular notes")), "canvas " + canvas).toBe(false);
		}
	});

	it("is live with the canvas off", async () => {
		const off = await tabFor({ extendCanvasWhileScrolling: false });
		expect(isOff(row(off, "Zoom bar appearance on Infinite canvas notes")), "canvas off: the row stays usable to hide the bar").toBe(false);
	});

	it("is live with the canvas on", async () => {
		const on = await tabFor({ extendCanvasWhileScrolling: true });
		expect(isOff(row(on, "Zoom bar appearance on Infinite canvas notes")), "canvas on: the row is live").toBe(false);
	});

	it("stays live on the tab that is already open after the canvas toggle flips either way", async () => {
		const tab = await tabFor({ extendCanvasWhileScrolling: false });
		(tab as unknown as Record<string, unknown>).update = (): void => {};
		expect(isOff(row(tab, "Zoom bar appearance on Infinite canvas notes"))).toBe(false);
		tab.setControlValue("extendCanvasWhileScrolling", true);
		expect(isOff(row(tab, "Zoom bar appearance on Infinite canvas notes")), "the canvas went on under the open tab").toBe(false);
		tab.setControlValue("extendCanvasWhileScrolling", false);
		expect(isOff(row(tab, "Zoom bar appearance on Infinite canvas notes")), "the canvas went off under the open tab").toBe(false);
	});

	it("asks the tab to draw itself again when the canvas moves", async () => {
		const tab = await tabFor({ extendCanvasWhileScrolling: false });
		let updates = 0;
		(tab as unknown as Record<string, unknown>).update = (): void => { updates++; };
		tab.setControlValue("extendCanvasWhileScrolling", true);
		expect(updates, "the tab was re-rendered for the rows the canvas decides").toBe(1);
	});
});

describe("the legacy painter honours a disabled dropdown", () => {
	const syntheticDisabled: Row = {
		name: "Synthetic disabled dropdown",
		control: { type: "dropdown", key: "syntheticKey", disabled: (): boolean => true, options: { a: "A" } },
	};
	const syntheticLive: Row = {
		name: "Synthetic live dropdown",
		control: { type: "dropdown", key: "syntheticKey", disabled: (): boolean => false, options: { a: "A" } },
	};

	it("disables the dropdown of a row whose predicate says so", async () => {
		const tab = await tabFor({});
		expect(isOff(syntheticDisabled), "the synthetic row is disabled").toBe(true);

		rec.disabled.length = 0;
		const paint = (tab as unknown as { paint(el: unknown, items: readonly Row[]): void }).paint.bind(tab);
		paint({ empty: () => {} }, [syntheticDisabled]);
		expect(rec.disabled, "the painter disabled the dropdown").toContain("Synthetic disabled dropdown");
	});

	it("leaves a live dropdown alone", async () => {
		const tab = await tabFor({});
		rec.disabled.length = 0;
		const paint = (tab as unknown as { paint(el: unknown, items: readonly Row[]): void }).paint.bind(tab);
		paint({ empty: () => {} }, [syntheticLive]);
		expect(rec.disabled).not.toContain("Synthetic live dropdown");
	});
});
