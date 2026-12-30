import { beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ blocks: [] as string[][], durations: [] as number[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: unknown, duration?: number) {
				const frag = message as { blocks?: string[] };
				notices.blocks.push(
					typeof message === "string" ? [message] : [...(frag.blocks ?? [])]
				);
				notices.durations.push(duration ?? -1);
			}
		},
	};
});

import HandwritingPlugin from "./main";
import mainSource from "./main.ts?raw";
import onloadSource from "./PluginOnload.ts?raw";
import { recordPresentAge, resetLatencyEstimate } from "./ink/LatencyEstimate";
import { resetEinkHint } from "./ink/EinkHint";

const proto = HandwritingPlugin.prototype as unknown as {
	loadSettings(this: unknown): Promise<void>;
	persistSettings(this: unknown): Promise<void>;
	saveSettingsNow(this: unknown): void;
	checkEinkHint(this: unknown): void;
	applyBooxMode(this: unknown): void;
};

const HINT = [
	"IF YOU ARE ON BOOX",
	"try the boox toggle in handwriting settings",
	"-alan :)",
];

const STICKY = 0;

interface FakeFragment {
	blocks: string[];
	createDiv(opts?: { text?: string }): FakeFragment;
}

function installFragment(): void {
	(globalThis as unknown as { createFragment: unknown }).createFragment = (
		build?: (f: FakeFragment) => void
	): FakeFragment => {
		const frag: FakeFragment = {
			blocks: [],
			createDiv(opts: { text?: string } = {}) {
				frag.blocks.push(opts.text ?? "");
				return frag;
			},
		};
		build?.(frag);
		return frag;
	};
}

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= {
		body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } },
	};
}

interface Harness {
	settings: Record<string, unknown>;
	saved: Record<string, unknown> | null;
	writes: number;
	writeFailures: number;
	settingsWriting: Promise<void> | null;
}

function fakePlugin(raw: unknown, failWrite = false): Harness {
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.loadData = (): Promise<unknown> => Promise.resolve(raw);
	plugin.saved = null;
	plugin.writes = 0;
	plugin.writeFailures = 0;
	plugin.saveData = (data: Record<string, unknown>): Promise<void> => {
		plugin.writes = (plugin.writes as number) + 1;
		if (failWrite) {
			plugin.writeFailures = (plugin.writeFailures as number) + 1;
			return Promise.reject(new Error("data.json write refused"));
		}
		plugin.saved = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
		return Promise.resolve();
	};
	plugin.settingsTimer = null;
	plugin.settingsDirty = false;
	plugin.settingsWriting = null;
	plugin.settingsWriteAgain = false;
	plugin.store = { useInkFolder: () => {}, load: () => null, schedule: () => {} };
	plugin.pdfStore = { attachHost: () => {} };
	plugin.app = { workspace: { onLayoutReady: () => {} }, vault: { adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) } } };
	plugin.applyPaperTo = (): void => {};
	return plugin as unknown as Harness;
}

async function loaded(raw: unknown, failWrite = false): Promise<Harness> {
	ensureDocument();
	const plugin = fakePlugin(raw, failWrite);
	await proto.loadSettings.call(plugin);
	return plugin;
}

function interval(plugin: Harness, ms: number, count: number): void {
	for (let i = 0; i < count; i++) recordPresentAge(ms);
	proto.checkEinkHint.call(plugin);
}

function qualify(plugin: Harness): void {
	interval(plugin, 50, 24);
	interval(plugin, 50, 24);
	interval(plugin, 50, 24);
}

async function settled(plugin: Harness): Promise<void> {
	for (let i = 0; i < 10; i++) {
		await Promise.resolve();
		if (plugin.settingsWriting) await plugin.settingsWriting.catch(() => {});
		await Promise.resolve();
	}
}

describe("the e-ink hint's lifecycle", () => {
	beforeEach(() => {
		installFragment();
		notices.blocks.length = 0;
		notices.durations.length = 0;
		resetLatencyEstimate();
		resetEinkHint();
	});

	it("writes the latch through the real save path and a restart stays quiet", async () => {
		const plugin = await loaded({});
		qualify(plugin);

		expect(notices.blocks).toEqual([HINT]);
		expect(notices.durations).toEqual([STICKY]);
		expect(plugin.settings.einkHintOffered).toBe(true);
		await settled(plugin);
		expect(plugin.saved?.einkHintOffered).toBe(true);

		resetLatencyEstimate();
		resetEinkHint();
		const restarted = await loaded(plugin.saved);
		expect(restarted.settings.einkHintOffered).toBe(true);
		qualify(restarted);
		qualify(restarted);
		expect(notices.blocks).toEqual([HINT]);
	});

	it("leaves unrelated settings intact through that same round trip", async () => {
		const plugin = await loaded({ mouseInk: true, futureKey: 7 });
		qualify(plugin);
		await settled(plugin);

		expect(plugin.saved?.mouseInk).toBe(true);
		expect(plugin.saved?.futureKey).toBe(7);
	});

	it("only a boolean true silences the hint; junk in data.json does not", async () => {
		for (const bad of [undefined, null, "true", 1, 0, "yes", {}]) {
			resetLatencyEstimate();
			resetEinkHint();
			notices.blocks.length = 0;
			const plugin = await loaded({ einkHintOffered: bad });
			expect(plugin.settings.einkHintOffered, `raw ${JSON.stringify(bad)}`).toBe(false);
			qualify(plugin);
			expect(notices.blocks, `raw ${JSON.stringify(bad)}`).toEqual([HINT]);
		}

		resetLatencyEstimate();
		resetEinkHint();
		notices.blocks.length = 0;
		const quiet = await loaded({ einkHintOffered: true });
		expect(quiet.settings.einkHintOffered).toBe(true);
		qualify(quiet);
		expect(notices.blocks).toEqual([]);
	});

	it("a failed write is not treated as a durable one", async () => {
		const plugin = await loaded({}, true);
		qualify(plugin);
		await settled(plugin);

		expect(notices.blocks).toEqual([HINT]);
		expect(plugin.settings.einkHintOffered).toBe(true);
		expect(plugin.writeFailures).toBeGreaterThan(0);
		expect(plugin.saved).toBeNull();

		resetLatencyEstimate();
		resetEinkHint();
		notices.blocks.length = 0;
		const next = await loaded(plugin.saved ?? {});
		expect(next.settings.einkHintOffered).toBe(false);
	});

	it("dismissing the notice does not reopen the latch", async () => {
		const plugin = await loaded({});
		qualify(plugin);
		expect(notices.blocks).toEqual([HINT]);

		notices.blocks.length = 0;
		qualify(plugin);
		qualify(plugin);
		expect(notices.blocks).toEqual([]);
	});

	it("stays quiet on a loaded latch with Boox mode both off and on", async () => {
		const off = await loaded({ einkHintOffered: true, booxMode: false });
		qualify(off);
		expect(notices.blocks).toEqual([]);

		resetLatencyEstimate();
		resetEinkHint();
		const on = await loaded({ einkHintOffered: true, booxMode: true });
		qualify(on);
		expect(notices.blocks).toEqual([]);
	});

	it("a real Boox toggle between ticks throws away progress AND pending samples", async () => {
		const plugin = await loaded({});
		interval(plugin, 50, 24);
		interval(plugin, 50, 24);
		plugin.settings.booxMode = true;
		proto.applyBooxMode.call(plugin);
		plugin.settings.booxMode = false;
		proto.applyBooxMode.call(plugin);

		interval(plugin, 50, 24);
		expect(notices.blocks).toEqual([]);
		interval(plugin, 50, 24);
		expect(notices.blocks).toEqual([]);
		interval(plugin, 50, 24);
		expect(notices.blocks).toEqual([HINT]);
	});

	it("samples collected across a toggle are discarded, not carried", async () => {
		const plugin = await loaded({});
		for (let i = 0; i < 23; i++) recordPresentAge(50);
		plugin.settings.booxMode = true;
		proto.applyBooxMode.call(plugin);
		plugin.settings.booxMode = false;
		proto.applyBooxMode.call(plugin);

		interval(plugin, 50, 1);
		interval(plugin, 50, 24);
		interval(plugin, 50, 24);
		expect(notices.blocks).toEqual([]);
	});

	it("reapplying the same disabled mode does not erase a valid partial run", async () => {
		const plugin = await loaded({});
		interval(plugin, 50, 24);
		interval(plugin, 50, 24);
		proto.applyBooxMode.call(plugin);
		proto.applyBooxMode.call(plugin);
		interval(plugin, 50, 24);
		expect(notices.blocks).toEqual([HINT]);
	});

	it("control 1: a fresh LOW third batch stops the run, though the rolling median is still high", async () => {
		const plugin = await loaded({});
		interval(plugin, 50, 24);
		interval(plugin, 50, 24);
		interval(plugin, 10, 24);
		expect(notices.blocks).toEqual([]);

		interval(plugin, 50, 24);
		expect(notices.blocks).toEqual([]);
		interval(plugin, 50, 24);
		expect(notices.blocks).toEqual([]);
		interval(plugin, 50, 24);
		expect(notices.blocks).toEqual([HINT]);
	});

	it("control 2: insufficient intervals are spent, not banked", async () => {
		const plugin = await loaded({});
		interval(plugin, 50, 23);
		interval(plugin, 50, 1);
		interval(plugin, 50, 24);
		interval(plugin, 50, 24);
		expect(notices.blocks).toEqual([]);

		interval(plugin, 50, 24);
		expect(notices.blocks).toEqual([HINT]);
	});

	it("polls through the real registration and stops when the host unloads", async () => {
		const REGISTRATION =
			"this.registerInterval(window.setInterval(() => this.checkEinkHint(), 10_000));";
		expect(
			[mainSource, onloadSource].join("\n").replace(/\r\n/g, "\n").split(REGISTRATION),
			"the registration this case executes is no longer in main.ts"
		).toHaveLength(2);

		const plugin = await loaded({});
		const timers = new Map<number, () => void>();
		let nextHandle = 1;
		const registered: number[] = [];
		const fakeWindow = {
			setInterval(fn: () => void): number {
				const id = nextHandle++;
				timers.set(id, fn);
				return id;
			},
			clearInterval(id: number): void {
				timers.delete(id);
			},
		};
		const host = plugin as unknown as Record<string, unknown>;
		host.registerInterval = (id: number): number => {
			registered.push(id);
			return id;
		};
		const unload = (): void => {
			for (const id of registered) fakeWindow.clearInterval(id);
			registered.length = 0;
		};

		const run = new Function("window", `return function () { ${REGISTRATION} };`)(
			fakeWindow
		) as (this: unknown) => void;
		run.call(plugin);
		expect(registered).toHaveLength(1);
		expect(timers.size).toBe(1);

		const tick = (): void => {
			for (const fn of [...timers.values()]) fn();
		};

		for (let i = 0; i < 24 * 3; i++) recordPresentAge(50);
		tick();
		for (let i = 0; i < 24; i++) recordPresentAge(50);
		tick();
		for (let i = 0; i < 24; i++) recordPresentAge(50);
		tick();
		expect(notices.blocks).toEqual([HINT]);

		unload();
		expect(timers.size).toBe(0);
		notices.blocks.length = 0;
		resetEinkHint();
		const writesBefore = plugin.writes;
		for (let i = 0; i < 24 * 4; i++) recordPresentAge(50);
		tick();
		tick();
		tick();
		tick();
		expect(notices.blocks).toEqual([]);
		expect(plugin.writes).toBe(writesBefore);
	});
});
