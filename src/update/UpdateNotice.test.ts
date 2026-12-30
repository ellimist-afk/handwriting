import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HandwritingPlugin from "../main";
import { DEFAULT_SETTINGS } from "../settings/SettingsModel";
import { HandwritingSettingTab } from "../settings/HandwritingSettingTab";

const fake = vi.hoisted(() => ({
	version: "1.15.1",
	request: vi.fn(),
	notices: [] as { text: string; hidden: boolean }[],
	platform: { isMobileApp: false, isPhone: false, isTablet: false },
}));
vi.mock("obsidian", async importOriginal => {
	const original = await importOriginal<typeof import("obsidian")>();
	return {
		...original,
		Platform: Object.assign(original.Platform, fake.platform),
		get apiVersion() { return fake.version; },
		requestUrl: fake.request,
		Notice: class {
			private shown: { text: string; hidden: boolean };
			constructor(text: string) { fake.notices.push(this.shown = { text, hidden: false }); }
			hide() { this.shown.hidden = true; }
		},
	};
});
import { Platform } from "obsidian";

const WEEK = 7 * 86_400_000;
const WORDS = "Update available for Handwriting. -alan";
const ROW = ".handwriting-update-row";
const repo = "https://raw.githubusercontent.com/ellimist-afk/handwriting/master/";
const manifest = repo + "manifest.json", versions = repo + "versions.json";
const offered = { id: "handwriting", version: "1.10.0", minAppVersion: "1.14.0" };
const reveal = vi.fn(), open = vi.fn(), save = vi.fn(), install = vi.fn();
const openTabById = vi.fn((_id: string) => ({
	containerEl: { querySelector: (what: string) => (what === ROW ? { scrollIntoView: reveal, ownerDocument: { defaultView: null } } : null) },
}));
const device = new Map<string, unknown>();
const rawWrite = vi.fn();
const cleanups: (() => void)[] = [];
const close = () => { for (const dispose of cleanups.splice(0)) dispose(); };
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const answer = (value: unknown) => ({ status: 200, json: value, text: JSON.stringify(value) });
const asked = () => fake.request.mock.calls.map(args => args.slice());
const view = () => vi.importActual<typeof import("./UpdateNotice")>("./UpdateNotice");

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
	vi.clearAllMocks();
	fake.notices.length = 0;
	fake.version = "1.15.1";
	fake.request.mockReset().mockResolvedValue(answer(offered));
	device.clear();
	vi.stubGlobal("document", new EventTarget());
	const storage = { getItem: () => null, setItem: rawWrite };
	vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout, localStorage: storage }));
	vi.stubGlobal("localStorage", storage);
	vi.stubGlobal("fetch", vi.fn(() => { throw Error("unexpected fetch"); }));
});
afterEach(() => {
	close();
	Object.assign(Platform, fake.platform);
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function launch(options: { checkForUpdates?: boolean } = {}, version = "1.9.9", store = device) {
	close();
	let ready = () => {};
	const plugin = Object.create(HandwritingPlugin.prototype) as HandwritingPlugin;
	Object.assign(plugin, {
		settings: { ...DEFAULT_SETTINGS, ...options }, manifest: { id: "handwriting", version },
		app: {
			loadLocalStorage: (key: string) => structuredClone(store.get(key)),
			saveLocalStorage: (key: string, value: unknown) => store.set(key, structuredClone(value)),
			workspace: { onLayoutReady: (fn: () => void) => { ready = fn; }, on: vi.fn() },
			setting: { open, openTabById },
			plugins: { installPlugin: install, updatePlugin: install },
			vault: { create: save, modify: save, adapter: { write: save } },
		},
		register: (fn: () => void) => cleanups.push(fn),
		registerDomEvent: vi.fn(), registerEvent: vi.fn(), saveData: save, saveSettingsNow: vi.fn(),
		showWhatsNewIfDue: vi.fn(), showScribbleHintIfDue: vi.fn(), notePdfPathsListed: vi.fn(),
	});
	plugin.onloadFlushAndForeground();
	return { ready: () => ready(), plugin };
}

describe("the check", () => {
	it("offers a newer version this app can run, compared part by part as numbers, and stays quiet about anything else", async () => {
		launch().ready(); await tick();
		const ui = await view();
		expect(ui.currentUpdate()).toBe("1.10.0");
		for (const data of [{ ...offered, version: "1.8.12" }, { ...offered, version: "1.9.9" }, {}, { ...offered, version: "1..20" }, { ...offered, id: "other" }]) {
			device.clear();
			fake.request.mockResolvedValueOnce(answer(data));
			launch().ready(); await tick();
			expect(ui.currentUpdate(), JSON.stringify(data)).toBeNull();
		}
		device.clear();
		fake.request.mockRejectedValueOnce(Error("offline"));
		launch().ready(); await tick();
		expect(ui.currentUpdate()).toBeNull();
		expect(fake.notices).toEqual([]);
	});

	it("offers an older app the newest version it can run", async () => {
		fake.version = "1.13.0";
		fake.request.mockResolvedValueOnce(answer(offered)).mockResolvedValueOnce(answer({
			"1.9.12": "1.12.0", "1.10.0": "1.14.0", "1.9.10": "1.11.0",
		}));
		launch().ready(); await tick();
		const ui = await view();
		expect(ui.currentUpdate()).toBe("1.9.12");
		launch({}, "1.9.12").ready(); await tick();
		expect(ui.currentUpdate()).toBeNull();
	});

	it("starts after the layout, asks once a week, and asks for the second file only when the app is too old for the first", async () => {
		for (const mode of ["current", "old", "second file fails"]) {
			close(); device.clear(); fake.request.mockReset();
			fake.version = mode === "current" ? "1.14.0" : "1.13.0";
			fake.request.mockResolvedValueOnce(answer(offered));
			if (mode === "old") fake.request.mockResolvedValueOnce(answer({ "1.9.12": "1.12.0" }));
			if (mode === "second file fails") fake.request.mockRejectedValueOnce(Error("offline"));
			const { ready } = launch();
			await tick();
			expect(asked()).toEqual([]);
			ready();
			expect(asked(), "nothing inside the layout callback").toEqual([]);
			await tick();
			const first = mode === "current" ? [[manifest]] : [[manifest], [versions]];
			expect(asked(), mode).toEqual(first);
			launch().ready(); await tick(WEEK - 1);
			expect(asked(), mode).toEqual(first);
			fake.request.mockResolvedValueOnce(answer({ ...offered, minAppVersion: "1.12.0" }));
			await tick(1);
			expect(asked(), mode).toEqual([...first, [manifest]]);
		}
	});

	it("keeps the offer across a reload, drops it when the next check fails, and never shows a notice by itself", async () => {
		device.set("handwriting.update-notice.v1", { checked: Date.now() - WEEK, popped: 0, version: "1.10.0" });
		launch().ready(); await tick();
		const ui = await view();
		await tick(WEEK);
		launch().ready(); await tick(3 * WEEK);
		expect(ui.currentUpdate()).toBe("1.10.0");
		fake.request.mockRejectedValueOnce(Error("offline"));
		await tick(WEEK);
		expect(ui.currentUpdate()).toBeNull();
		expect(fake.notices).toEqual([]);
	});

	it("asks with the bare address: no query, no body, no header, nothing of the person, the device or the vault", async () => {
		fake.version = "1.13.0";
		fake.request.mockResolvedValueOnce(answer(offered)).mockResolvedValueOnce(answer({ "1.9.12": "1.12.0" }));
		launch().ready(); await tick();
		expect(asked()).toHaveLength(2);
		for (const args of asked()) {
			expect(args).toHaveLength(1);
			expect(args[0]).toMatch(/^https:\/\/raw\.githubusercontent\.com\/ellimist-afk\/handwriting\/master\/(manifest|versions)\.json$/);
		}
	});

	it("an answer later than 20 s shows nothing and is not asked for again that week", async () => {
		fake.request.mockReset().mockImplementation(() => new Promise((done) => { setTimeout(() => done(answer(offered)), 21_000); }));
		launch().ready(); await tick();
		await tick(60_000);
		expect((await view()).currentUpdate()).toBeNull();
		await tick(WEEK - 120_000);
		expect((await view()).currentUpdate()).toBeNull();
		expect(asked()).toEqual([[manifest]]);
	});

	it("gives up on an answer that never comes, and asks again the next week", async () => {
		device.set("handwriting.update-notice.v1", { checked: Date.now() - WEEK + 1000, version: "1.10.0" });
		fake.request.mockReset().mockReturnValue(new Promise(() => {}));
		launch().ready(); await tick();
		const ui = await view();
		expect(ui.currentUpdate(), "last week's answer still stands").toBe("1.10.0");
		await tick(1000);
		expect(asked()).toEqual([[manifest]]);
		await tick(30_000);
		expect(ui.currentUpdate()).toBeNull();
		await tick(WEEK - 60_000);
		expect(asked()).toEqual([[manifest]]);
		await tick(60_000);
		expect(asked()).toEqual([[manifest], [manifest]]);
	});

	it("says nothing after the plugin is gone, with an answer still out", async () => {
		let answered = (_: unknown): void => {};
		fake.request.mockReset().mockReturnValue(new Promise((done) => { answered = done; }));
		launch().ready(); await tick();
		close();
		answered(answer(offered)); await tick(3 * WEEK);
		expect((await view()).currentUpdate()).toBeNull();
		expect(asked()).toEqual([[manifest]]);
	});

	it("starts no timer once the plugin is off, even before its cleanup has run", async () => {
		let answered = (_: unknown): void => {};
		fake.request.mockReset().mockReturnValue(new Promise((done) => { answered = done; }));
		const { ready, plugin } = launch();
		ready(); await tick();
		plugin.unloaded = true;
		answered(answer(offered)); await tick();
		expect(vi.getTimerCount()).toBe(0);
		await tick(3 * WEEK);
		expect(asked()).toEqual([[manifest]]);
		expect((await view()).currentUpdate()).toBeNull();
	});

	it("asks again when the kept time is later than now", async () => {
		device.set("handwriting.update-notice.v1", { checked: Date.now() + 40 * WEEK });
		launch().ready(); await tick();
		expect(asked()).toEqual([[manifest]]);
	});

	it("keeps its time on this device for this vault, and writes nothing to the vault or the settings file", async () => {
		const second = new Map<string, unknown>();
		launch({}, "1.9.9", second).ready(); await tick();
		const kept = structuredClone(second);
		await tick(WEEK / 2);
		launch().ready(); await tick();
		expect(asked()).toEqual([[manifest], [manifest]]);
		expect(second).toEqual(kept);
		launch({}, "1.9.9", second).ready(); await tick();
		expect(asked()).toHaveLength(2);
		expect(rawWrite).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
	});

	it("is the same on a phone, a tablet and a computer", async () => {
		for (const kind of ["phone", "tablet", "computer"]) {
			close(); device.clear();
			Object.assign(Platform, { isMobileApp: kind !== "computer", isPhone: kind === "phone", isTablet: kind === "tablet" });
			launch().ready(); await tick();
			expect((await view()).currentUpdate(), kind).toBe("1.10.0");
		}
	});
});

type Row = { name?: string; desc?: string; searchable?: unknown; type?: string; render?: (setting: unknown) => unknown };

function drawRow(plugin: HandwritingPlugin) {
	const tab = Object.create(HandwritingSettingTab.prototype) as HandwritingSettingTab;
	Object.assign(tab, { plugin });
	const rows = tab.getSettingDefinitions() as Row[];
	const at = rows.findIndex(row => String(row.render).includes("renderUpdateRow"));
	const drawn = { row: rows[at], cls: [] as string[], on: undefined as boolean | undefined, press: (_on: boolean) => {}, below: rows.length - 1 - at, found: at >= 0 };
	const toggle = {
		setValue: (on: boolean) => { drawn.on = on; return toggle; },
		onChange: (fn: (on: boolean) => void) => { drawn.press = fn; return toggle; },
	};
	const returned = rows[at]?.render?.({ settingEl: { addClass: (cls: string) => drawn.cls.push(cls) }, addToggle: (fn: (t: unknown) => void) => fn(toggle) });
	expect(returned, "Obsidian calls whatever a row's drawing returns").toBeUndefined();
	return drawn;
}

describe("the switch", () => {
	it("is one row low on the page, on at first", () => {
		expect(DEFAULT_SETTINGS).toMatchObject({ checkForUpdates: true });
		const row = drawRow(launch().plugin);
		expect(row.found).toBe(true);
		expect(row.below, "only the support line is under it").toBe(1);
		expect(row.row).toMatchObject({ name: "Update dot", desc: "Shows a blue dot on the toolbar when a new version of Handwriting is out. Checks GitHub periodically." });
		expect(row.row).not.toHaveProperty("searchable");
		expect(row.cls).toContain(ROW.slice(1));
		expect(row.on).toBe(true);
	});

	it("off: a check already waiting on its timer never asks, the first one and the next week's", async () => {
		const early = launch();
		early.ready();
		drawRow(early.plugin).press(false);
		await tick(3 * WEEK);
		expect(asked()).toEqual([]);
		device.clear();
		const live = launch();
		live.ready(); await tick();
		expect(asked()).toEqual([[manifest]]);
		await tick(WEEK - 1);
		drawRow(live.plugin).press(false);
		await tick(3 * WEEK);
		expect(asked()).toEqual([[manifest]]);
	});

	it("off with the first answer still out: no second file is asked for, and no dot", async () => {
		fake.version = "1.13.0";
		let answered = (_: unknown): void => {};
		fake.request.mockReset().mockReturnValue(new Promise((done) => { answered = done; }));
		const live = launch();
		live.ready(); await tick();
		drawRow(live.plugin).press(false);
		answered(answer(offered)); await tick(WEEK);
		expect(asked()).toEqual([[manifest]]);
		expect((await view()).currentUpdate()).toBeNull();
	});

	it("a value another device saved takes effect here, as if the row were pressed", async () => {
		const live = launch();
		live.ready(); await tick();
		const ui = await view();
		expect(ui.currentUpdate()).toBe("1.10.0");
		for (const name of ["refreshHeaderActions", "applyStatusBarVisibility", "applyGatedCommandRegistration"]) Object.assign(live.plugin, { [name]: () => {} });
		live.plugin.settings.checkForUpdates = false;
		live.plugin.refreshSettingSurfaces();
		expect(ui.currentUpdate()).toBeNull();
	});

	it("reads as on when the file has no value or an unknown one, off only when it says so", () => {
		const from = (raw: unknown) => (HandwritingPlugin.prototype as unknown as { settingsFrom(raw: unknown): { checkForUpdates: boolean } }).settingsFrom.call(launch().plugin, raw).checkForUpdates;
		expect([from(null), from({}), from({ checkForUpdates: "maybe" }), from({ checkForUpdates: true }), from({ checkForUpdates: false })]).toEqual([true, true, true, true, false]);
	});

	it("off: no request and no dot, from the start and when pressed; on again brings the kept offer back without asking", async () => {
		launch({ checkForUpdates: false }).ready(); await tick(WEEK);
		expect(asked()).toEqual([]);
		const live = launch();
		live.ready(); await tick();
		const ui = await view();
		expect(ui.currentUpdate()).toBe("1.10.0");
		drawRow(live.plugin).press(false);
		expect(ui.currentUpdate()).toBeNull();
		expect(live.plugin.settings.checkForUpdates).toBe(false);
		await tick(WEEK / 2);
		drawRow(live.plugin).press(true);
		await tick();
		expect(ui.currentUpdate()).toBe("1.10.0");
		expect(asked()).toEqual([[manifest]]);
	});
});

class Control extends EventTarget {
	dataset: Record<string, string> = {};
	classes = new Set<string>();
	words = "";
	name: Control | null = null;
	classList = { contains: (key: string) => this.classes.has(key), add: (key: string) => this.classes.add(key), remove: (key: string) => this.classes.delete(key) };
	toggleClass(key: string, on: boolean) { if (on) this.classes.add(key); else this.classes.delete(key); }
	createEl() { return new Control(); }
	createSpan() { return new Control(); }
	createDiv() { return new Control(); }
	querySelector(what: string) { return what === ".handwriting-sr-only" ? this.name : null; }
	setText(text: string) { this.words = text; }
	insertBefore() {}
}

async function toolbar(options: { checkForUpdates?: boolean } = {}, preview = false) {
	const start = launch(options);
	const { MobileTools } = await import("../inline/MobileTools");
	const exec = vi.fn();
	const host = { exec, recordingOn: () => strip.recordingShown };
	const strip = Object.create(MobileTools.prototype) as InstanceType<typeof MobileTools>;
	Object.assign(strip, {
		host, recordingShown: false, recordingHoldTimer: null, inking: false,
		armDrag: vi.fn(), watchWindowMoves: vi.fn(), listenOn: vi.fn(), buildButtons: vi.fn(),
		attachTip: (el: Control) => { el.dataset.tipLabel = "recording words"; el.name = new Control(); el.name.words = "recording words"; },
	});
	strip.buildChrome(new Control() as unknown as HTMLElement, host as unknown as import("../inline/MobileTools").MobileToolsHost, { preview });
	cleanups.push(() => { strip.cancelRecordingHold(); strip.stopUpdateWatch?.(); });
	start.ready();
	await tick();
	const dot = strip.recordingDot as unknown as Control;
	const record = (on: boolean) => { strip.recordingShown = on; strip.layoutOverflow(); };
	return { plugin: start.plugin, strip, exec, dot, record, send: (type: string) => dot.dispatchEvent(new Event(type)) };
}

describe("the dot", () => {
	it("shows in the recording dot's place, gives way to a recording and comes back after it", async () => {
		const { strip, dot, record } = await toolbar();
		expect(dot.classes.has("is-update")).toBe(true);
		expect((strip.pill as unknown as Control).classes.has("is-update"), "not on the folded pill").toBe(false);
		expect((strip.collapseBtn as unknown as Control).classes.has("is-update")).toBe(false);
		record(true);
		expect(dot.classes.has("is-update")).toBe(false);
		record(false);
		expect(dot.classes.has("is-update")).toBe(true);
	});

	it("is read out and tipped with the notice's words; the recording dot keeps its own words", async () => {
		const { dot, record } = await toolbar();
		expect(dot.name!.words).toBe(WORDS);
		expect(dot.dataset.tipLabel).toBe(WORDS);
		record(true);
		expect(dot.name!.words).toBe("recording words");
		expect(dot.dataset.tipLabel).toBe("recording words");
	});

	it("does not show with the switch off, and never on the strip in the options box", async () => {
		expect((await toolbar({ checkForUpdates: false })).dot.classes.has("is-update")).toBe(false);
		const { strip, dot } = await toolbar({}, true);
		expect((await view()).currentUpdate()).toBe("1.10.0");
		strip.layoutOverflow();
		expect(dot.classes.has("is-update")).toBe(false);
	});

	it("waits for the pen to come up: no layout pass in the middle of a stroke", async () => {
		fake.request.mockReset().mockImplementation(() => new Promise((done) => { setTimeout(() => done(answer(offered)), 5000); }));
		const { strip, dot } = await toolbar();
		const layout = vi.spyOn(strip, "layoutOverflow");
		strip.inking = true;
		await tick(5000);
		expect((await view()).currentUpdate()).toBe("1.10.0");
		await tick(10_000);
		expect(layout).not.toHaveBeenCalled();
		expect(dot.classes.has("is-update")).toBe(false);
		strip.inking = false;
		await tick(1000);
		expect(dot.classes.has("is-update")).toBe(true);
	});

	it("a strip that is gone is not laid out again", async () => {
		const live = await toolbar();
		const layout = vi.spyOn(live.strip, "layoutOverflow");
		live.strip.stopUpdateWatch?.();
		Object.assign(live.plugin.settings, { checkForUpdates: false });
		(await view()).updatePreferencesChanged();
		expect(layout).not.toHaveBeenCalled();
	});

	it("a tap says the words once and opens nothing; a second tap replaces the first notice", async () => {
		const { send, exec } = await toolbar();
		send("pointerdown"); await tick(80); send("pointerup"); send("pointerleave"); send("click");
		await tick(2000);
		expect(fake.notices).toEqual([{ text: WORDS, hidden: false }]);
		send("pointerdown"); send("pointerup");
		expect(fake.notices).toEqual([{ text: WORDS, hidden: true }, { text: WORDS, hidden: false }]);
		expect(open).not.toHaveBeenCalled();
		expect(openTabById).not.toHaveBeenCalled();
		expect(exec).not.toHaveBeenCalled();
	});

	it("a hold opens the Handwriting settings once at the row, with no notice and no update call", async () => {
		const { send, exec } = await toolbar();
		send("pointerdown"); await tick(599);
		expect(open).not.toHaveBeenCalled();
		await tick(1);
		expect(open).toHaveBeenCalledTimes(1);
		expect(openTabById.mock.calls).toEqual([["handwriting"]]);
		expect(reveal).toHaveBeenCalledTimes(1);
		await tick(1200); send("pointerup"); send("click");
		expect(open).toHaveBeenCalledTimes(1);
		expect(fake.notices).toEqual([]);
		expect(install).not.toHaveBeenCalled();
		expect(exec).not.toHaveBeenCalled();
	});

	it("a press that leaves or is cancelled does nothing", async () => {
		const { send } = await toolbar();
		for (const end of ["pointerleave", "pointercancel"]) {
			send("pointerdown"); await tick(300); send(end); send("pointerup"); await tick(1200);
		}
		expect(fake.notices).toEqual([]);
		expect(open).not.toHaveBeenCalled();
	});

	it("while recording: a tap says nothing, a hold stops the recording, and a press a recording starts under does nothing", async () => {
		const { record, exec, send } = await toolbar();
		send("pointerdown"); await tick(300);
		record(true);
		await tick(300); send("pointerup");
		expect(exec).not.toHaveBeenCalled();
		send("pointerdown"); await tick(100); send("pointerup"); await tick(1200);
		expect(exec).not.toHaveBeenCalled();
		send("pointerdown"); await tick(600);
		expect(exec.mock.calls).toEqual([["handwriting:toggle-diagnostics"]]);
		expect(fake.notices).toEqual([]);
		expect(open).not.toHaveBeenCalled();
	});
});
