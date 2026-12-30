import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		Notice: class {
			constructor(message: string) {
				notices.messages.push(message);
			}
		},
	};
});

import { installFakeWindow } from "../test/routerHarness";
installFakeWindow();

import { Notice } from "obsidian";
import { PageStore } from "./persistence/PageStore";
import { FakeAdapter, gate } from "./persistence/FakeAdapter";
import { emptyPage, serializePage } from "./model/PageData";
import { bindRecoveryNotices } from "./main";
import { inlineInk } from "./inline/InkOverlay";
import type { InkStroke } from "./ink/Stroke";

const PAGE_ID = "recovered-trash-restore";
const HOME = ".handwriting";
const NOTE_LABEL = "My Note";

class ListingAdapter extends FakeAdapter {
	failRename = false;
	private heldTrashRestore: {
		claimed: boolean;
		reached: ReturnType<typeof gate>;
		release: ReturnType<typeof gate>;
	} | null = null;

	holdFirstTrashRestoreRename(): { reached: Promise<void>; release: () => void } {
		const held = { claimed: false, reached: gate(), release: gate() };
		this.heldTrashRestore = held;
		return { reached: held.reached.promise, release: held.release.release };
	}

	async list(dir: string): Promise<{ files: string[]; folders: string[] }> {
		const prefix = dir.endsWith("/") ? dir : dir + "/";
		const files = [...this.files.keys()].filter((p) => p.startsWith(prefix));
		if (files.length === 0 && !this.dirs.has(dir)) throw new Error("no such folder: " + dir);
		return { files, folders: [] };
	}

	async rename(from: string, to: string): Promise<void> {
		if (this.failRename) throw new Error("rename refused (fixture)");
		const held = this.heldTrashRestore;
		if (
			held &&
			!held.claimed &&
			from.startsWith(`${HOME}/trash/${PAGE_ID}-`) &&
			to === `${HOME}/${PAGE_ID}.json`
		) {
			held.claimed = true;
			held.reached.release();
			await held.release.promise;
		}
		return super.rename(from, to);
	}

	paths(): string[] {
		return [...this.files.keys()].sort();
	}
}

function stroke(id: string): InkStroke {
	return {
		id,
		tool: "pen",
		color: "#4b7bec",
		width: 2,
		createdAt: 1,
		points: [
			{ x: 10, y: 20, pressure: 0.5, t: 0 },
			{ x: 30, y: 40, pressure: 0.5, t: 8 },
		],
		bbox: { x: 10, y: 20, width: 20, height: 20 },
	};
}

function sidecarText(): string {
	const page = { ...emptyPage(PAGE_ID), surface: "inline" as const };
	page.strokes.push(stroke("s0"));
	return serializePage(page);
}

let opens = 0;
const freshPath = () => `Recovered-${++opens}.md`;

function rig(seed: (adapter: ListingAdapter) => void) {
	const adapter = new ListingAdapter();
	seed(adapter);
	const store = new PageStore({ vault: { adapter } });
	bindRecoveryNotices(store, (pageId) => (pageId === PAGE_ID ? NOTE_LABEL : `other:${pageId}`));

	inlineInk.attachHost({
		readPageId: () => PAGE_ID,
		claimId: async () => ({ pageId: PAGE_ID }),
		loadSidecar: (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		notify: (message) => {
			new Notice(message);
		},
	});

	return {
		adapter,
		store,
		open: async () => {
			const path = freshPath();
			await inlineInk.ensureLoaded(path);
			return path;
		},
		strokeIds: (path: string) => inlineInk.strokes(path).map((s) => s.id),
	};
}

const seedTrash = (a: ListingAdapter) =>
	a.externalWrite(`${HOME}/trash/${PAGE_ID}-1.json`, sidecarText());
const seedCorrupt = (a: ListingAdapter) => {
	a.externalWrite(`${HOME}/${PAGE_ID}.json`, "{ this is not json");
	a.externalWrite(`${HOME}/${PAGE_ID}.json.tmp`, sidecarText());
};
const seedBareInterrupted = (a: ListingAdapter) =>
	a.externalWrite(`${HOME}/${PAGE_ID}.json.tmp`, sidecarText());
const seedClean = (a: ListingAdapter) => a.externalWrite(`${HOME}/${PAGE_ID}.json`, sidecarText());

const TRASH_SENTENCE = `Handwriting restored the ink on “${NOTE_LABEL}” from trash. the file is at ${HOME}/${PAGE_ID}.json`;

const isTrashNotice = (m: string) => m.includes("from trash");
const isCorruptPromotion = (m: string) => m.includes("The unreadable file is kept as");

beforeEach(() => {
	notices.messages.length = 0;
});
afterEach(() => {
	notices.messages.length = 0;
});

describe("a trash restore, driven through the real caller", () => {
	it("the harness holds: the real loadPage runs, the ink comes back, nothing throws", async () => {
		const { open, adapter } = rig(seedTrash);
		await expect(open()).resolves.toBeTruthy();

		const live = await adapter.read(`${HOME}/${PAGE_ID}.json`);
		expect(JSON.parse(live).strokes.map((s: { id: string }) => s.id)).toEqual(["s0"]);
		expect(notices.messages.length).toBeGreaterThan(0);
	});

	it("says Alan's approved sentence, with the real note label and the real restored path", async () => {
		const { open } = rig(seedTrash);
		await open();

		expect(notices.messages).toContain(TRASH_SENTENCE);
		expect(TRASH_SENTENCE).toContain(NOTE_LABEL);
	});

	it("ONE notice per restoration, and no corrupt-promotion notice", async () => {
		const { open } = rig(seedTrash);
		await open();

		expect(notices.messages).toHaveLength(1);
		expect(notices.messages.filter(isCorruptPromotion)).toEqual([]);
	});

	it("adds no copy of the ink: the trash generation is consumed, not duplicated", async () => {
		const { open, adapter } = rig(seedTrash);
		await open();

		expect(adapter.paths()).toEqual([`${HOME}/${PAGE_ID}.json`]);
	});
});

describe("the events that must NOT be swept up with it", () => {
	it("CONTROL: a bare interrupted-save recovery claims no trash restore", async () => {
		const { open } = rig(seedBareInterrupted);
		await open();

		expect(notices.messages.filter(isTrashNotice)).toEqual([]);
	});

	it("CONTROL: a corrupt-file promotion keeps its own quarantine notice", async () => {
		const { open } = rig(seedCorrupt);
		await open();

		expect(notices.messages.filter(isCorruptPromotion)).toHaveLength(1);
		expect(notices.messages.filter(isTrashNotice)).toEqual([]);
	});

	it("CONTROL: an ordinary clean load announces nothing at all", async () => {
		const { open } = rig(seedClean);
		await open();

		expect(notices.messages).toEqual([]);
	});
});

describe("repeat behaviour: once per restoration, and never a permanent silence", () => {
	it("an ordinary reload of the restored file adds no further notice", async () => {
		const { open } = rig(seedTrash);
		await open();
		const afterRestore = notices.messages.length;

		await open();
		expect(notices.messages).toHaveLength(afterRestore);
	});

	it("a LATER genuine restoration of the same page to the same path announces AGAIN", async () => {
		const { open, adapter } = rig(seedTrash);
		await open();
		const first = notices.messages.filter(isTrashNotice).length;
		expect(first).toBe(1);

		await adapter.rename(`${HOME}/${PAGE_ID}.json`, `${HOME}/trash/${PAGE_ID}-2.json`);
		await open();

		expect(notices.messages.filter(isTrashNotice)).toHaveLength(2);
	});

	it("overlapping opens complete one trash restore without losing the live ink", async () => {
		const { open, adapter, strokeIds } = rig(seedTrash);
		const held = adapter.holdFirstTrashRestoreRename();
		const firstOpen = open();
		await held.reached;

		const secondOpen = open();
		try {
			await expect(secondOpen).resolves.toBeTruthy();
		} finally {
			held.release();
		}
		const paths = await Promise.all([firstOpen, secondOpen]);

		expect(
			adapter.log.filter(
				(entry) =>
					entry ===
					`rename ${HOME}/trash/${PAGE_ID}-1.json -> ${HOME}/${PAGE_ID}.json`
			)
		).toHaveLength(1);
		expect(notices.messages).toEqual([TRASH_SENTENCE]);
		expect(notices.messages.filter(isCorruptPromotion)).toEqual([]);

		const live = await adapter.read(`${HOME}/${PAGE_ID}.json`);
		expect(JSON.parse(live).strokes.map((s: { id: string }) => s.id)).toEqual(["s0"]);
		expect(paths).toHaveLength(2);
		expect(strokeIds(await open())).toEqual(["s0"]);
	});
});

describe("a FAILED restoration claims nothing", () => {
	it("no restore notice, no interrupted-save notice, and the ink stays in the trash", async () => {
		const { open, adapter } = rig((a) => {
			seedTrash(a);
			a.failRename = true;
		});
		await open();

		expect(notices.messages.filter(isTrashNotice)).toEqual([]);
		expect(notices.messages.filter(isCorruptPromotion)).toEqual([]);

		expect(adapter.paths()).toEqual([`${HOME}/trash/${PAGE_ID}-1.json`]);
	});

	it("and the result still reports the trash as its provenance", async () => {
		const adapter = new ListingAdapter();
		seedTrash(adapter);
		adapter.failRename = true;
		const store = new PageStore({ vault: { adapter } });
		const result = await store.load(PAGE_ID);

		expect(result!.fromInkTrash).toBe(true);
		expect(result!.recovered).toBe(true);
	});
});

describe("the trash-restore line is ruled bare, unlike the six", () => {
	it("the approved sentence has no trailing period, and ends in the path", () => {
		expect(TRASH_SENTENCE.endsWith(".")).toBe(false);
		expect(TRASH_SENTENCE.endsWith(`${HOME}/${PAGE_ID}.json`)).toBe(true);
	});

	it("the INTERNAL period stays: it separates the two sentences", () => {
		expect(TRASH_SENTENCE).toContain("from trash. the file is at");
	});

	it("DRIVEN: the notice the plugin actually emits ends bare", async () => {
		const { open } = rig(seedTrash);
		await open();

		const line = notices.messages.find(isTrashNotice);
		expect(line, "no trash-restore notice was emitted at all").toBeDefined();
		expect(line!.endsWith(".")).toBe(false);
		expect(line).toBe(TRASH_SENTENCE);
	});
});
