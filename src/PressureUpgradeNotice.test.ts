import { beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ messages: [] as unknown[], durations: [] as number[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: unknown, duration?: number) {
				notices.messages.push(message);
				notices.durations.push(duration ?? -1);
			}
		},
	};
});

const override = vi.hoisted(() => ({ notes: null as Record<string, string[]> | null }));
vi.mock("./update/WhatsNew", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	const real = actual.decideWhatsNew as (...args: unknown[]) => unknown;
	return {
		...actual,
		decideWhatsNew: (current: unknown, seen: unknown, fresh: unknown, notes?: unknown) =>
			real(current, seen, fresh, notes ?? override.notes ?? undefined),
	};
});

import HandwritingPlugin from "./main";
import { RELEASE_NOTES } from "./update/WhatsNew";

function withNotes(notes: Record<string, string[]>, run: () => void): void {
	override.notes = notes;
	try {
		run();
	} finally {
		override.notes = null;
	}
}

class FakeEl {
	children: FakeEl[] = [];
	constructor(
		public tag: string,
		public cls?: string,
		public text?: string
	) {}
	createDiv(opts: { cls?: string; text?: string } = {}): FakeEl {
		const el = new FakeEl("div", opts.cls, opts.text);
		this.children.push(el);
		return el;
	}
	createEl(tag: string, opts: { cls?: string; text?: string } = {}): FakeEl {
		const el = new FakeEl(tag, opts.cls, opts.text);
		this.children.push(el);
		return el;
	}
}
(globalThis as unknown as { createFragment: () => FakeEl }).createFragment = () =>
	new FakeEl("fragment");

const LANDING = "1.4.21";
const NOTES_WITH_LANDING: Record<string, string[]> = {
	...RELEASE_NOTES,
	[LANDING]: ["Ink hotfix"],
};

const PRESSURE_NOTICE = "Handwriting: ink too wide? Settings, pen, pressure sensitivity, off.";

const proto = HandwritingPlugin.prototype as unknown as {
	loadSettings(this: unknown): Promise<void>;
	showWhatsNewIfDue(this: unknown): void;
};

type Plugin = {
	settings: Record<string, unknown>;
	saved: Record<string, unknown> | null;
	saveCount: number;
};

function ensureDocument(): void {
	const g = globalThis as unknown as { document?: unknown };
	g.document ??= {
		body: { classList: { add: () => {}, toggle: () => {}, contains: () => false } },
	};
}

async function launched(
	raw: unknown,
	version = "1.4.21",
	notes?: Record<string, string[]>
): Promise<Plugin> {
	ensureDocument();
	const plugin = Object.create(HandwritingPlugin.prototype) as Record<string, unknown>;
	plugin.loadData = (): Promise<unknown> => Promise.resolve(raw);
	plugin.saved = null;
	plugin.saveCount = 0;
	plugin.saveData = (data: Record<string, unknown>): Promise<void> => {
		plugin.saved = { ...data };
		plugin.saveCount = (plugin.saveCount as number) + 1;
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
	plugin.applyBooxMode = (): void => {};
	plugin.manifest = { version };
	plugin.freshInstall = false;
	await proto.loadSettings.call(plugin);
	if (notes) {
		withNotes(notes, () => proto.showWhatsNewIfDue.call(plugin));
	} else {
		proto.showWhatsNewIfDue.call(plugin);
	}
	return plugin as unknown as Plugin;
}

const pressureNotices = (): unknown[] => notices.messages.filter((m) => m === PRESSURE_NOTICE);

describe("the one-time notice for vaults arriving from 1.4.20", () => {
	beforeEach(() => {
		notices.messages.length = 0;
		notices.durations.length = 0;
	});

	it("shows once, for 20 seconds, when the vault comes from 1.4.20 with pressure on", async () => {
		await launched({ lastSeenVersion: "1.4.20", pressureSensitivity: true });
		expect(pressureNotices()).toHaveLength(1);
		const at = notices.messages.indexOf(PRESSURE_NOTICE);
		expect(notices.durations[at]).toBe(20000);
	});

	it("says nothing to a vault arriving from any other version", async () => {
		for (const lastSeenVersion of ["1.4.19", "1.4.18", "1.3.20", "1.4.21"]) {
			notices.messages.length = 0;
			await launched({ lastSeenVersion, pressureSensitivity: true });
			expect(pressureNotices(), lastSeenVersion).toHaveLength(0);
		}
	});

	it("says nothing to a vault from 1.4.20 that is already drawing with pressure off", async () => {
		await launched({ lastSeenVersion: "1.4.20", pressureSensitivity: false });
		expect(pressureNotices()).toHaveLength(0);
	});

	it("changes nothing about the setting, and writes back the same value it read", async () => {
		const plugin = await launched({ lastSeenVersion: "1.4.20", pressureSensitivity: true });
		expect(plugin.settings.pressureSensitivity).toBe(true);
		expect(plugin.saved, "the launch path wrote data.json").not.toBeNull();
		expect(plugin.saved?.pressureSensitivity).toBe(true);
	});

	it("still shows when the what's-new toast is due as well", async () => {
		const plugin = await launched(
			{ lastSeenVersion: "1.4.20", pressureSensitivity: true },
			LANDING,
			NOTES_WITH_LANDING
		);
		const title = notices.messages.find(
			(m): m is FakeEl => m instanceof FakeEl
		);
		expect(title, "the what's-new toast was built").toBeDefined();
		expect(title?.children[0]?.text, "its title names the landing version").toBe(
			`Handwriting ${LANDING}`
		);
		expect(notices.messages.length, "two toasts on this launch").toBe(2);
		expect(pressureNotices()).toHaveLength(1);
		expect(plugin.saved?.lastSeenVersion, "the version still moved on").toBe(LANDING);
	});

	it("shows even when the what's-new toast fails to open", async () => {
		const good = (globalThis as unknown as { createFragment: unknown }).createFragment;
		(globalThis as unknown as { createFragment: unknown }).createFragment = (): never => {
			throw new Error("no fragments in this environment");
		};
		try {
			const plugin = await launched(
				{ lastSeenVersion: "1.4.20", pressureSensitivity: true },
				"1.4.21",
				NOTES_WITH_LANDING
			);
			expect(pressureNotices(), "the pressure notice survived").toHaveLength(1);
			expect(plugin.saved, "no record written on that path").toBeNull();
		} finally {
			(globalThis as unknown as { createFragment: unknown }).createFragment = good;
		}
	});

	it("is one launch only: the second launch reads the version the first recorded", async () => {
		const first = await launched({ lastSeenVersion: "1.4.20", pressureSensitivity: true });
		expect(pressureNotices()).toHaveLength(1);
		expect(first.saved, "the first launch wrote data.json").not.toBeNull();
		expect(first.saved?.lastSeenVersion, "the version moved on").toBe("1.4.21");
		notices.messages.length = 0;
		await launched({ ...(first.saved ?? {}) });
		expect(pressureNotices(), "second launch").toHaveLength(0);
	});
});
