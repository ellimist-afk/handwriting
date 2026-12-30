import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\\/g, "/").replace(/\/+/g, "/"),
}));

import * as PageStoreModule from "./PageStore";
import { PageStore } from "./PageStore";
import { FakeAdapter, gate } from "./FakeAdapter";

const MAX_DIRTY_MS = (PageStoreModule as unknown as { MAX_DIRTY_MS?: number }).MAX_DIRTY_MS;
import { PageData, emptyPage } from "../model/PageData";

const FINAL = ".handwriting/p1.json";
const TMP = ".handwriting/p1.json.tmp";

function pageWith(id: string, label: string): PageData {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = [
		{
			id: label,
			tool: "pen",
			color: "#4b7bec",
			width: 2.2,
			points: [
				{ x: 0, y: 0, pressure: 0.5, t: 0 },
				{ x: 10, y: 0, pressure: 0.5, t: 8 },
			],
			bbox: { x: 0, y: 0, width: 10, height: 0 },
			createdAt: 0,
		},
	];
	return p;
}

function serialize(id: string, label: string, schemaVersion = 1): string {
	return JSON.stringify({
		schemaVersion,
		pageId: id,
		surface: "inline",
		textBoxes: [],
		images: [],
		strokes: pageWith(id, label).strokes,
	});
}

function labelOf(text: string | undefined): string | undefined {
	return text === undefined ? undefined : /"id":"([^"]+)"/.exec(text)?.[1];
}

let fake: FakeAdapter;
let store: PageStore;

beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as { window?: unknown }).window = globalThis;
	fake = new FakeAdapter();
	store = new PageStore({ vault: { adapter: fake } });
});

afterEach(() => {
	vi.useRealTimers();
});

async function settle(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}

describe("H6 — maximum dirty interval (MAX_DIRTY_MS on top of the quiet period)", () => {
	it("the bound is five seconds", () => {
		expect(MAX_DIRTY_MS).toBe(5000);
	});

	it("a single change still saves after the 700 ms quiet period", async () => {
		store.schedule("p1", pageWith("p1", "one"));
		await vi.advanceTimersByTimeAsync(699);
		expect(fake.writes()).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		await vi.advanceTimersByTimeAsync(0);
		expect(labelOf(fake.files.get(FINAL))).toBe("one");
	});

	it("repeated changes reset the quiet timer but never the five-second maximum", async () => {
		for (let i = 0; i < 9; i++) {
			store.schedule("p1", pageWith("p1", `s${i}`));
			await vi.advanceTimersByTimeAsync(500);
			expect(fake.writes()).toHaveLength(0);
		}
		store.schedule("p1", pageWith("p1", "s9"));
		await vi.advanceTimersByTimeAsync(499);
		expect(fake.writes()).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		await vi.advanceTimersByTimeAsync(0);
		expect(fake.writes()).toHaveLength(1);
		expect(labelOf(fake.files.get(FINAL))).toBe("s9");
	});

	it("continuous changes cannot defer the first write past five seconds (gated adapter)", async () => {
		const g = gate();
		fake.writeGate = g.promise;
		for (let i = 0; i < 12; i++) {
			store.schedule("p1", pageWith("p1", `c${i}`));
			await vi.advanceTimersByTimeAsync(500);
			if (i < 9) expect(fake.writeAttempts).toBe(0);
		}
		expect(fake.writeAttempts).toBe(1);
		g.release();
		fake.writeGate = null;
		await settle();
		expect(labelOf(fake.files.get(FINAL))).toBe("c11");
	});

	it("changes arriving during a write remain pending for the next write", async () => {
		const g = gate();
		fake.writeGate = g.promise;
		store.schedule("p1", pageWith("p1", "A"));
		await vi.advanceTimersByTimeAsync(700);
		expect(fake.writeAttempts).toBe(1);
		store.schedule("p1", pageWith("p1", "B"));
		g.release();
		fake.writeGate = null;
		await settle();
		expect(fake.writes()).toHaveLength(2);
		expect(labelOf(fake.files.get(FINAL))).toBe("B");
	});

	it("writes for one sidecar stay serialized under the maximum", async () => {
		const g = gate();
		fake.writeGate = g.promise;
		store.schedule("p1", pageWith("p1", "A"));
		await vi.advanceTimersByTimeAsync(700);
		store.schedule("p1", pageWith("p1", "B"));
		await vi.advanceTimersByTimeAsync(5500);
		expect(fake.writeAttempts).toBe(1);
		g.release();
		fake.writeGate = null;
		await settle();
		const order = fake.log.filter((l) => l.startsWith("rename") && l.endsWith(`-> ${FINAL}`));
		expect(order).toHaveLength(2);
		expect(labelOf(fake.files.get(FINAL))).toBe("B");
	});

	it("a failed maximum-wait write follows the existing bounded retry path", async () => {
		const errors: string[] = [];
		store.onWriteError = (id) => errors.push(id);
		fake.failWriteTimes = 1;
		for (let i = 0; i < 11; i++) {
			store.schedule("p1", pageWith("p1", `f${i}`));
			await vi.advanceTimersByTimeAsync(500);
		}
		expect(fake.writeAttempts).toBe(1);
		expect(fake.files.has(FINAL)).toBe(false);
		expect(errors).toHaveLength(0);
		await settle();
		expect(labelOf(fake.files.get(FINAL))).toBe("f10");
		expect(errors).toHaveLength(0);
	});

	it("no permanent timer remains once everything is written", async () => {
		for (let i = 0; i < 12; i++) {
			store.schedule("p1", pageWith("p1", `t${i}`));
			await vi.advanceTimersByTimeAsync(500);
		}
		await settle();
		expect(labelOf(fake.files.get(FINAL))).toBe("t11");
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("H4 — corrupt main file beside its own complete .tmp", () => {
	const GARBAGE = "{ garbage ///";

	it("promotes the valid .tmp, keeps the corrupt bytes under a collision-proof name, and notifies", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		const damagedMtime = fake.mtimes.get(FINAL)!;
		fake.externalWrite(TMP, serialize("p1", "FROM-TMP"));
		const recovered: Array<{ id: string; keptAs: string }> = [];
		store.onRecovered = (id, keptAs) => recovered.push({ id, keptAs });
		const r = await store.load("p1");
		expect(labelOf(fake.files.get(FINAL))).toBe("FROM-TMP");
		expect(fake.files.has(TMP)).toBe(false);
		const keptAs = `.handwriting/p1.damaged-${damagedMtime}.json`;
		expect(fake.files.get(keptAs)).toBe(GARBAGE);
		expect(r?.damaged).toBeFalsy();
		expect(r?.recovered).toBe(true);
		expect(r?.data.strokes[0]?.id).toBe("FROM-TMP");
		expect(r?.damagedKeptAs).toBe(keptAs);
		expect(recovered).toEqual([{ id: "p1", keptAs }]);
	});

	it("the promoted state is this session's own: the next save is not a false conflict", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		fake.externalWrite(TMP, serialize("p1", "FROM-TMP"));
		await store.load("p1");
		const conflicts: string[] = [];
		store.onConflict = (_id, keptAs) => conflicts.push(keptAs);
		store.schedule("p1", pageWith("p1", "NEXT"));
		await settle();
		expect(conflicts).toHaveLength(0);
		expect(labelOf(fake.files.get(FINAL))).toBe("NEXT");
	});

	it("a second damaged copy wanting the same name gets a counter, never an overwrite", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		const m = fake.mtimes.get(FINAL)!;
		fake.externalWrite(`.handwriting/p1.damaged-${m}.json`, "EARLIER-DAMAGED-COPY");
		fake.externalWrite(TMP, serialize("p1", "FROM-TMP"));
		const r = await store.load("p1");
		expect(r?.damagedKeptAs).toBe(`.handwriting/p1.damaged-${m}-2.json`);
		expect(fake.files.get(`.handwriting/p1.damaged-${m}.json`)).toBe("EARLIER-DAMAGED-COPY");
		expect(fake.files.get(`.handwriting/p1.damaged-${m}-2.json`)).toBe(GARBAGE);
	});

	it("refuses when the .tmp is missing: read-only, nothing moved", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		const r = await store.load("p1");
		expect(r?.damaged).toBe(true);
		expect(fake.files.get(FINAL)).toBe(GARBAGE);
		expect(fake.log).toHaveLength(0);
	});

	it("refuses when the .tmp is corrupt too: read-only, nothing moved", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		fake.externalWrite(TMP, "{ also garbage");
		const r = await store.load("p1");
		expect(r?.damaged).toBe(true);
		expect(fake.files.get(FINAL)).toBe(GARBAGE);
		expect(fake.files.get(TMP)).toBe("{ also garbage");
		expect(fake.log).toHaveLength(0);
	});

	it("refuses when the .tmp belongs to a different page id (mismatched)", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		fake.externalWrite(TMP, serialize("p9", "OTHER-PAGE"));
		const r = await store.load("p1");
		expect(r?.damaged).toBe(true);
		expect(fake.files.get(FINAL)).toBe(GARBAGE);
		expect(fake.log).toHaveLength(0);
	});

	it("refuses when the .tmp declares an unsupported future schema", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		fake.externalWrite(TMP, serialize("p1", "FUTURE", 99));
		const r = await store.load("p1");
		expect(r?.damaged).toBe(true);
		expect(fake.files.get(FINAL)).toBe(GARBAGE);
		expect(fake.log).toHaveLength(0);
	});

	it("never guesses between two VALID files, whatever their timestamps say", async () => {
		fake.externalWrite(FINAL, serialize("p1", "LIVE"));
		fake.externalWrite(TMP, serialize("p1", "NEWER-TMP"));
		const r = await store.load("p1");
		expect(r?.recovered).toBeFalsy();
		expect(r?.data.strokes[0]?.id).toBe("LIVE");
		expect(fake.files.get(FINAL)).toBe(serialize("p1", "LIVE"));
		expect(fake.log).toEqual([`rename ${TMP} -> .handwriting/p1.conflict-1002.json`]);
		expect(fake.files.get(".handwriting/p1.conflict-1002.json")).toBe(serialize("p1", "NEWER-TMP"));
	});

	it("a promotion whose final rename fails leaves a state a fresh load still recovers from", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		fake.externalWrite(TMP, serialize("p1", "FROM-TMP"));
		fake.failRenameTimes = 1;
		fake.failRenameWhen = (_from, to) => to === FINAL;
		const r = await store.load("p1");
		expect(r?.damaged).toBe(true);
		expect(fake.files.has(FINAL)).toBe(false);
		expect(fake.files.get(TMP)).toContain("FROM-TMP");
		const again = await new PageStore({ vault: { adapter: fake } }).load("p1");
		expect(again?.recovered).toBe(true);
		expect(again?.data.strokes[0]?.id).toBe("FROM-TMP");
	});

	async function occupyQueue(): Promise<{ release: () => void }> {
		const g = gate();
		fake.writeGate = g.promise;
		store.schedule("p2", pageWith("p2", "UNRELATED"));
		await vi.advanceTimersByTimeAsync(800);
		expect(fake.writeAttempts).toBe(1);
		return {
			release: () => {
				g.release();
				fake.writeGate = null;
			},
		};
	}

	it("a valid main file that replaced the corrupt one while recovery waited is kept, and the .tmp is not promoted", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		fake.externalWrite(TMP, serialize("p1", "FROM-TMP"));
		const recovered: string[] = [];
		store.onRecovered = (id) => recovered.push(id);
		const held = await occupyQueue();

		const loading = store.load("p1");
		await vi.advanceTimersByTimeAsync(0);

		fake.externalWrite(FINAL, serialize("p1", "REPAIRED"));

		held.release();
		await settle();
		const r = await loading;

		expect(labelOf(fake.files.get(FINAL))).toBe("REPAIRED");
		expect(r?.damaged).toBeFalsy();
		expect(r?.data.strokes[0]?.id).toBe("REPAIRED");
		expect(labelOf(fake.files.get(TMP))).toBe("FROM-TMP");
		expect(fake.log.some((l) => l.includes("damaged-"))).toBe(false);
		expect(recovered).toEqual([]);
	});

	it("a .tmp that CHANGED while recovery waited is not promoted: both files untouched", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		fake.externalWrite(TMP, serialize("p1", "SCREENED"));
		const recovered: string[] = [];
		store.onRecovered = (id) => recovered.push(id);
		const held = await occupyQueue();

		const loading = store.load("p1");
		await vi.advanceTimersByTimeAsync(0);

		fake.externalWrite(TMP, serialize("p1", "MOVED-ON"));

		held.release();
		await settle();
		const r = await loading;

		expect(fake.files.get(FINAL)).toBe(GARBAGE);
		expect(labelOf(fake.files.get(TMP))).toBe("MOVED-ON");
		expect(r?.damaged).toBe(true);
		expect(fake.log.some((l) => l.includes("damaged-"))).toBe(false);
		expect(recovered).toEqual([]);
	});

	it("a .tmp that became CORRUPT while recovery waited is not promoted: both files untouched", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		fake.externalWrite(TMP, serialize("p1", "SCREENED"));
		const held = await occupyQueue();

		const loading = store.load("p1");
		await vi.advanceTimersByTimeAsync(0);

		fake.externalWrite(TMP, '{ "schemaVersion": 1, "pageI');

		held.release();
		await settle();
		const r = await loading;

		expect(fake.files.get(FINAL)).toBe(GARBAGE);
		expect(fake.files.get(TMP)).toBe('{ "schemaVersion": 1, "pageI');
		expect(r?.damaged).toBe(true);
		expect(fake.log.some((l) => l.includes("damaged-"))).toBe(false);
	});

	it("unchanged corrupt main file plus unchanged valid .tmp still recovers after the wait", async () => {
		fake.externalWrite(FINAL, GARBAGE);
		const damagedMtime = fake.mtimes.get(FINAL)!;
		fake.externalWrite(TMP, serialize("p1", "FROM-TMP"));
		const recovered: Array<{ id: string; keptAs: string }> = [];
		store.onRecovered = (id, keptAs) => recovered.push({ id, keptAs });
		const held = await occupyQueue();

		const loading = store.load("p1");
		await vi.advanceTimersByTimeAsync(0);
		held.release();
		await settle();
		const r = await loading;

		expect(r?.recovered).toBe(true);
		expect(r?.damaged).toBeFalsy();
		expect(r?.data.strokes[0]?.id).toBe("FROM-TMP");
		const keptAs = `.handwriting/p1.damaged-${damagedMtime}.json`;
		expect(fake.files.get(keptAs)).toBe(GARBAGE);
		expect(labelOf(fake.files.get(FINAL))).toBe("FROM-TMP");
		expect(fake.files.has(TMP)).toBe(false);
		expect(recovered).toEqual([{ id: "p1", keptAs }]);
	});
});
