import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";
import settingsSource from "./settings/PluginSettings.ts?raw";
import { SYNC_ALL_TYPES_HINT } from "./main";
import { inkFolderSyncs, normalizeInkFolder } from "./persistence/InkFolder";
import { tl } from "./i18n/tl";

const source = settingsSource.replace(/\r\n/g, "\n");
const START = "\tasync function changeInkFolder(this: HandwritingPlugin, raw: string): Promise<void> {";
const END = "\n\tasync function loadSettings(";
expect(source.split(START), "changeInkFolder's declaration line moved").toHaveLength(2);
expect(source.split(END), "the method after changeInkFolder was renamed").toHaveLength(2);
const bodyStart = source.indexOf(START) + START.length;
const bodyEnd = source.indexOf(END, bodyStart);
expect(bodyEnd).toBeGreaterThan(bodyStart);
const closed = source.slice(bodyStart, bodyEnd).trimEnd();
expect(closed.endsWith("}"), "the slice did not end on the method's closing brace").toBe(true);
const BODY = closed.slice(0, -1);

for (const slot of ["settle:", "holdWrites:", "releaseWrites:", "migrate:", "repoint:", "persist:"]) {
	expect(BODY, `the ${slot} wire is gone from changeInkFolder`).toContain(slot);
}

const compiled = transformSync(`async function run(raw: string): Promise<void> {${BODY}}`, {
	loader: "ts",
	target: "es2022",
}).code;

interface Outcome {
	kind: string;
	result?: { moved: number; skipped: number; unsupported?: boolean };
}
interface Steps {
	settle: () => Promise<boolean>;
	holdWrites?: () => void;
	releaseWrites?: () => void;
	migrate: (from: string, to: string) => Promise<unknown>;
	repoint: (to: string) => void;
	persist: (to: string) => Promise<void>;
}

interface Harness {
	steps: Steps;
	from: string;
	to: string;
	order: string[];
	notices: string[];
	settings: { inkFolder?: string };
	migrateArgs: unknown[][];
	adapter: object;
	saved: { n: number };
}

async function run(
	raw: string,
	opts: {
		current?: string;
		outcome?: Outcome;
		inlineSettles?: boolean;
		storeBusyAfterFlush?: boolean;
	} = {}
): Promise<Harness> {
	const order: string[] = [];
	const notices: string[] = [];
	const migrateArgs: unknown[][] = [];
	const settings: { inkFolder?: string } = { inkFolder: "before" };
	const adapter = { name: "the vault adapter" };
	const saved = { n: 0 };
	let captured: { steps: Steps; from: string; to: string } | null = null;

	const store = {
		inkFolder: () => opts.current ?? "old",
		flush: async () => {
			order.push("store.flush");
		},
		get busy(): boolean {
			return opts.storeBusyAfterFlush ?? false;
		},
		holdWrites: () => void order.push("store.holdWrites"),
		releaseWrites: () => void order.push("store.releaseWrites"),
		useInkFolder: (to: string) => void order.push(`store.useInkFolder(${to})`),
	};
	const inlineInk = {
		settle: async () => {
			order.push("inlineInk.settle");
			return opts.inlineSettles ?? true;
		},
	};
	const changeFolder = async (steps: Steps, from: string, to: string): Promise<Outcome> => {
		captured = { steps, from, to };
		return opts.outcome ?? { kind: "moved", result: { moved: 3, skipped: 0 } };
	};
	const migrateInkFolder = async (...args: unknown[]): Promise<unknown> => {
		migrateArgs.push(args);
		order.push("migrateInkFolder");
		return { moved: 3, skipped: 0 };
	};
	class Notice {
		constructor(message: string) {
			notices.push(message);
		}
	}

	const make = new Function(
		"inlineInk",
		"changeFolder",
		"migrateInkFolder",
		"normalizeInkFolder",
		"inkFolderSyncs",
		"Notice",
		"SYNC_ALL_TYPES_HINT",
		"tl",
		`${compiled}; return run;`
	) as (...deps: unknown[]) => (raw: string) => Promise<void>;

	const fn = make(inlineInk, changeFolder, migrateInkFolder, normalizeInkFolder, inkFolderSyncs, Notice, SYNC_ALL_TYPES_HINT, tl);
	const self = {
		store,
		app: { vault: { adapter } },
		settings,
		settingsReadFailed: false,
		persistSettings: async () => {
			saved.n++;
			order.push("persistSettings");
		},
		keptAtHideLanded: async () => {
			order.push("keptAtHideLanded");
		},
	};
	await fn.call(self, raw);

	expect(captured, "changeFolder was never called").not.toBeNull();
	const c = captured as unknown as { steps: Steps; from: string; to: string };
	return { steps: c.steps, from: c.from, to: c.to, order, notices, settings, migrateArgs, adapter, saved };
}

describe("changeInkFolder hands changeFolder the right from and to", () => {
	it("normalises the raw input and reads the current folder from the store", async () => {
		const h = await run("  Ink/Pages/  ", { current: "old-folder" });

		expect(h.from).toBe("old-folder");
		expect(h.to).toBe(normalizeInkFolder("  Ink/Pages/  "));
		expect(h.to).not.toBe("  Ink/Pages/  ");
	});
});

describe("each callback is wired to the thing it is supposed to reach", () => {
	it("settle drains the inline store AND the sidecar queue, in that order", async () => {
		const h = await run("next");

		expect(await h.steps.settle()).toBe(true);
		expect(h.order).toEqual(["inlineInk.settle", "store.flush"]);
	});

	it("settle refuses when the inline store cannot settle, without flushing", async () => {
		const h = await run("next", { inlineSettles: false });

		expect(await h.steps.settle()).toBe(false);
		expect(h.order).toEqual(["inlineInk.settle"]);
	});

	it("settle refuses when the store is still busy after the flush", async () => {
		const h = await run("next", { storeBusyAfterFlush: true });

		expect(await h.steps.settle()).toBe(false);
		expect(h.order).toEqual(["inlineInk.settle", "store.flush"]);
	});

	it("holdWrites reaches the store's own hold", async () => {
		const h = await run("next");

		h.steps.holdWrites?.();

		expect(h.order).toEqual(["store.holdWrites"]);
	});

	it("releaseWrites reaches the store's own release", async () => {
		const h = await run("next");

		h.steps.releaseWrites?.();

		expect(h.order).toEqual(["store.releaseWrites"]);
	});

	it("migrate is handed the VAULT ADAPTER and the folders changeFolder chose", async () => {
		const h = await run("next");

		await h.steps.migrate("from-here", "to-there");

		expect(h.migrateArgs).toHaveLength(1);
		expect(h.migrateArgs[0]).toEqual([h.adapter, "from-here", "to-there"]);
		expect(h.order).toEqual(["keptAtHideLanded", "migrateInkFolder"]);
	});

	it("repoint moves the store, and only the store", async () => {
		const h = await run("next");

		h.steps.repoint("the-destination");

		expect(h.order).toEqual(["store.useInkFolder(the-destination)"]);
	});

	it("persist writes the setting AND saves it", async () => {
		const h = await run("next");

		await h.steps.persist("the-destination");

		expect(h.settings.inkFolder).toBe("the-destination");
		expect(h.saved.n).toBe(1);
		expect(h.order).toEqual(["persistSettings"]);
	});
});

describe("every outcome branch says the right thing and stops where it should", () => {
	it("unchanged says nothing at all", async () => {
		const h = await run("same", { outcome: { kind: "unchanged" } });

		expect(h.notices).toEqual([]);
	});

	it("busy tells the user to try again, and does not claim the folder moved", async () => {
		const h = await run("next", { outcome: { kind: "busy" } });

		expect(h.notices).toHaveLength(1);
		expect(h.notices[0]).toContain("still saving");
		expect(h.notices[0]).not.toContain("is now");
	});

	it("unsupported names the vault, not the ink", async () => {
		const h = await run("next", { outcome: { kind: "unsupported" } });

		expect(h.notices).toHaveLength(1);
		expect(h.notices[0]).toContain("cannot list files");
		expect(h.notices[0]).not.toContain("is now");
	});

	it("moved reports the count and stays quiet about skips when there are none", async () => {
		const h = await run("Ink", { outcome: { kind: "moved", result: { moved: 4, skipped: 0 } } });

		expect(h.notices).toHaveLength(1);
		expect(h.notices[0]).toContain("Moved 4 file(s)");
		expect(h.notices[0]).not.toContain("left behind");
	});

	it("moved names the files it could not move", async () => {
		const h = await run("Ink", { outcome: { kind: "moved", result: { moved: 4, skipped: 2 } } });

		expect(h.notices[0]).toContain("2 left behind (name already taken)");
	});

	it("warns when the destination is a dot-folder that will not sync", async () => {
		const hidden = await run(".ink", { outcome: { kind: "moved", result: { moved: 1, skipped: 0 } } });
		const plain = await run("ink", { outcome: { kind: "moved", result: { moved: 1, skipped: 0 } } });

		expect(hidden.notices[0]).toContain("will not sync");
		expect(plain.notices[0]).not.toContain("will not sync");
	});
});
