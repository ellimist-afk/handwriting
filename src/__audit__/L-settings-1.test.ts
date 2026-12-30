import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HandwritingPlugin from "../main";
import { PageIdIndex } from "../model/PageIdIndex";

type Proto = {
	loadSettings(this: unknown): Promise<void>;
	checkPageIdentity(this: unknown, path: string): void;
};
const proto = HandwritingPlugin.prototype as unknown as Proto;

function ensureGlobals(): void {
	const g = globalThis as unknown as { document?: unknown; window?: unknown };
	g.document ??= {
		body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } },
	};
	g.window ??= {
		setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
		clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
	};
}

interface Harness {
	settings: Record<string, unknown>;
	disk: Record<string, unknown>;
	writes: Record<string, unknown>[];
	onExternalSettingsChange?: () => Promise<void> | void;
}

function fakePlugin(initialDisk: Record<string, unknown>, pageIdFor: Map<string, string>): Harness {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.gatedCommandDefs = new Map();
	plugin.disk = { ...initialDisk };
	plugin.writes = [];
	plugin.loadData = (): Promise<unknown> =>
		Promise.resolve(JSON.parse(JSON.stringify(plugin.disk)));
	plugin.saveData = (data: Record<string, unknown>): Promise<void> => {
		const copy = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
		(plugin.writes as Record<string, unknown>[]).push(copy);
		plugin.disk = copy;
		return Promise.resolve();
	};
	plugin.settingsTimer = null;
	plugin.settingsDirty = false;
	plugin.settingsWriting = null;
	plugin.settingsWriteAgain = false;
	plugin.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	plugin.pdfStore = { attachHost: () => {} };
	plugin.pageIds = new PageIdIndex();
	plugin.declaimTimers = new Map<string, number>();
	plugin.declaimedPaths = new Set<string>();
	plugin.ambiguousIds = new Map<string, string[]>();
	plugin.app = {
		workspace: { onLayoutReady: () => {}, iterateAllLeaves: () => {} },
		vault: {
			adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) },
			getFileByPath: (path: string) => (pageIdFor.has(path) ? { path } : null),
		},
		metadataCache: {
			getCache: (path: string) =>
				pageIdFor.has(path)
					? { frontmatter: { "handwriting-page-id": pageIdFor.get(path) } }
					: null,
		},
	};
	plugin.manifest = { version: "1.4.21", dir: ".obsidian/plugins/handwriting" };
	plugin.applyPaperTo = (): void => {};
	plugin.applyBooxMode = (): void => {};
	return plugin as unknown as Harness;
}

async function hostSeesConfigFileChange(plugin: Harness): Promise<void> {
	if (typeof plugin.onExternalSettingsChange === "function") {
		await plugin.onExternalSettingsChange();
	}
}

async function scenario(installFixForControl: boolean): Promise<Harness> {
	ensureGlobals();
	const pageIdFor = new Map<string, string>();
	const plugin = fakePlugin(
		{ pressureSensitivity: true, toolbarCorner: "top-right", lastSeenVersion: "1.4.21" },
		pageIdFor
	);
	if (installFixForControl) {
		plugin.onExternalSettingsChange = () => proto.loadSettings.call(plugin);
	}
	await proto.loadSettings.call(plugin);
	expect(plugin.settings.pressureSensitivity, "precondition: loaded ON").toBe(true);
	expect(plugin.settings.toolbarCorner, "precondition: loaded top-right").toBe("top-right");

	plugin.disk = {
		...plugin.disk,
		pressureSensitivity: false,
		toolbarCorner: "top-left",
	};
	await hostSeesConfigFileChange(plugin);
	expect(plugin.disk.pressureSensitivity, "precondition: disk now says OFF").toBe(false);

	pageIdFor.set("Synced from iPad.md", "ipadpage01");
	proto.checkPageIdentity.call(plugin, "Synced from iPad.md");
	expect(plugin.writes.length, "precondition: nothing written before the 2 s flush").toBe(0);
	await vi.advanceTimersByTimeAsync(2100);

	expect(plugin.writes.length, "precondition: persistOwners flushed once").toBe(1);
	expect(
		(plugin.writes[0]!.pageOwners as Record<string, string> | undefined) ?? {},
		"precondition: the write carries the synced page's ownership"
	).toMatchObject({ ipadpage01: "Synced from iPad.md" });
	return plugin;
}

describe("L-settings-1: a setting changed on another device survives this device's next save", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("production plugin: the ownership flush must not write back the stale pressure/toolbar values", async () => {
		const plugin = await scenario(false);
		const written = plugin.writes[0]!;
		expect(
			{ pressureSensitivity: written.pressureSensitivity, toolbarCorner: written.toolbarCorner },
			`data.json after the unrelated save (plugin defines onExternalSettingsChange: ${
				typeof (HandwritingPlugin.prototype as unknown as Harness).onExternalSettingsChange
			})`
		).toEqual({ pressureSensitivity: false, toolbarCorner: "top-left" });
	});

	it("control: the same sequence with a host-hook reload keeps the other device's values", async () => {
		const plugin = await scenario(true);
		const written = plugin.writes[0]!;
		expect({
			pressureSensitivity: written.pressureSensitivity,
			toolbarCorner: written.toolbarCorner,
		}).toEqual({ pressureSensitivity: false, toolbarCorner: "top-left" });
	});
});
