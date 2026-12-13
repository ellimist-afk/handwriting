// Automatic ink attaching: the settings row, or a value synced in from another device, turns it on and off live and asks every overlay to repaint, so the link icons hide or show at once.
// It does not ship in this release: each flip still repaints, and the feature stays off (AUTO_ATTACH_SHIPS).
import { afterEach, expect, it, vi } from "vitest";
import { AUTO_ATTACH_SHIPS } from "./HandwritingSettingTab";

vi.mock("../inline/InkOverlay", async (importOriginal) => {
	const real = await importOriginal<typeof import("../inline/InkOverlay")>();
	return { ...real, repaintAllInkOverlays: vi.fn() };
});

import HandwritingPlugin, { HandwritingSettingTab } from "../main";
import { autoAttachOn, setAutoAttach } from "../inline/AutoAttach";
import { repaintAllInkOverlays } from "../inline/InkOverlay";
import { PageIdIndex } from "../model/PageIdIndex";

const KEY = "autoAttach";
const proto = HandwritingPlugin.prototype as unknown as {
	loadSettings(this: unknown): Promise<void>;
	onExternalSettingsChange(this: unknown): Promise<void>;
};

// The same stand-in plugin as InkReadableOnScreenSetting.test.ts.
async function loaded(): Promise<Record<string, unknown>> {
	const g = globalThis as unknown as { document?: unknown; window?: unknown };
	g.document ??= { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: (c: string) => c === "theme-dark" } } };
	g.window ??= {
		setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
		clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
	};
	const p = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	p.gatedCommandDefs = new Map();
	p.loadData = (): Promise<unknown> => Promise.resolve({});
	p.saved = null;
	p.saveData = (data: Record<string, unknown>): Promise<void> => {
		p.saved = JSON.parse(JSON.stringify(data));
		return Promise.resolve();
	};
	p.saveSettingsNow = (): void => {
		p.saved = JSON.parse(JSON.stringify(p.settings));
	};
	p.settingsTimer = null;
	p.settingsDirty = false;
	p.settingsWriting = null;
	p.settingsWriteAgain = false;
	p.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	p.pdfStore = { attachHost: () => {} };
	p.app = { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } } };
	p.manifest = { version: "1.6.0", dir: ".obsidian/plugins/handwriting" };
	p.applyPaperTo = (): void => {};
	p.applyBooxMode = (): void => {};
	await proto.loadSettings.call(p);
	return p;
}

afterEach(() => {
	setAutoAttach(false);
	vi.mocked(repaintAllInkOverlays).mockClear();
});

it("the settings row turns automatic attaching on and off live, and each flip asks every overlay to repaint", async () => {
	const p = await loaded();
	const tab = Object.create(HandwritingSettingTab.prototype);
	tab.plugin = p;
	expect(autoAttachOn(), "precondition: off as loaded").toBe(false);
	vi.mocked(repaintAllInkOverlays).mockClear();
	tab.setControlValue(KEY, true);
	expect(autoAttachOn(), "on at the toggle, held off while it does not ship").toBe(AUTO_ATTACH_SHIPS);
	expect(vi.mocked(repaintAllInkOverlays).mock.calls.length, "turning it on repaints the overlays").toBeGreaterThan(0);
	vi.mocked(repaintAllInkOverlays).mockClear();
	tab.setControlValue(KEY, false);
	expect(autoAttachOn(), "off at the toggle").toBe(false);
	expect(vi.mocked(repaintAllInkOverlays).mock.calls.length, "turning it off repaints the overlays").toBeGreaterThan(0);
});

// The same stand-in as SettingsSyncRepaint.test.ts: data.json on a fake disk that another device rewrites.
function synced(disk: Record<string, unknown>): Record<string, unknown> {
	const g = globalThis as unknown as { document?: unknown; window?: unknown };
	g.document ??= { body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } } };
	g.window ??= {
		setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
		clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
	};
	const p = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	p.gatedCommandDefs = new Map();
	p.disk = { ...disk };
	p.loadData = (): Promise<unknown> => Promise.resolve(JSON.parse(JSON.stringify(p.disk)));
	p.saveData = (data: Record<string, unknown>): Promise<void> => {
		p.disk = JSON.parse(JSON.stringify(data));
		return Promise.resolve();
	};
	p.settingsTimer = null;
	p.settingsDirty = false;
	p.settingsWriting = null;
	p.settingsWriteAgain = false;
	p.store = { useInkFolder: () => {}, holdWrites: () => {}, releaseWrites: () => {}, flushDispatch: () => {} };
	p.pdfStore = { attachHost: () => {} };
	p.pageIds = new PageIdIndex();
	p.app = {
		workspace: { onLayoutReady: () => {}, iterateAllLeaves: () => {} },
		vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } },
	};
	p.manifest = { version: "1.6.0", dir: ".obsidian/plugins/handwriting" };
	p.applyPaperTo = (): void => {};
	p.applyBooxMode = (): void => {};
	return p;
}

// Another device's flip arrives through onExternalSettingsChange; the control for a synced key that asks no repaint is
// SettingsSyncRepaint.test.ts, "a synced change that does not shape ink (the toolbar corner) redraws nothing".
it("a flip synced in from another device turns automatic attaching on and off live, and each flip asks every overlay to repaint", async () => {
	vi.useFakeTimers();
	try {
		const p = synced({ [KEY]: false, toolbarCorner: "top-right" });
		await proto.loadSettings.call(p);
		expect(autoAttachOn(), "precondition: off as loaded").toBe(false);
		for (const on of [true, false]) {
			vi.mocked(repaintAllInkOverlays).mockClear();
			p.disk = { ...(p.disk as Record<string, unknown>), [KEY]: on };
			await proto.onExternalSettingsChange.call(p);
			expect((p.settings as Record<string, unknown>)[KEY], "the synced value was not taken, so this cell proves nothing").toBe(on);
			expect(autoAttachOn(), "the synced value reached the feature, held off while it does not ship").toBe(AUTO_ATTACH_SHIPS && on);
			expect(vi.mocked(repaintAllInkOverlays).mock.calls.length, `the synced flip ${on ? "on" : "off"} asked no overlay to repaint`).toBeGreaterThan(0);
		}
	} finally {
		vi.useRealTimers();
	}
});
