import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import type { PageData } from "../model/PageData";
import { A, BLOCK_1, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";
import { beginBlockRead, bindBlockPermission, changeBlockStrokes, finishBlockRead, setBlockSaves } from "./BlockInkSession";
import { draftSaveOwed, holdDraftSave, makeDraft, openDrafts, saveDraftsAtHide, saveDraftsAtQuit, type DraftSaveHost } from "./BlockMake";

vi.mock("./BlockMake", async (original) => {
	const real = await original<typeof import("./BlockMake")>();
	return { ...real, saveDraftsAtHide: vi.fn(real.saveDraftsAtHide), saveDraftsAtQuit: vi.fn(real.saveDraftsAtQuit) };
});

function stroke(id: string): InkStroke {
	const points = [{ x: 40, y: 20, pressure: 0.5, t: 0 }, { x: 90, y: 30, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

async function turns(): Promise<void> {
	for (let i = 0; i < 200; i++) await Promise.resolve();
}

describe("a new block's first stroke, held in memory only, at a quit and at a hide", () => {
	let r: Rig;

	beforeEach(() => {
		setUpRig();
		vi.clearAllMocks();
		openDrafts();
		r = rig([A]);
		r.plugin.pageIds.register(A, SHARED);
		r.plugin.blockDraftsOwed = draftSaveOwed;
		r.plugin.blockDraftsAtQuit = saveDraftsAtQuit;
		setBlockSaves(r.plugin.store);
		bindBlockPermission(() => true);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
	});

	afterEach(() => {
		setBlockSaves(null);
		openDrafts();
		tearDownRig();
	});

	async function firstStrokeWaiting(fails: number): Promise<{ id: string; saved: string[]; claims: () => number }> {
		let claims = 0;
		let held = false;
		const saved: string[] = [];
		const host: DraftSaveHost = {
			canSave: () => held,
			claimId: async (_note, proposed) => {
				if (++claims <= fails) throw new Error("the note could not be written");
				held = true;
				return { pageId: proposed };
			},
			save: (id, page) => {
				saved.push(id);
				r.plugin.store.schedule(id, page);
			},
			freeNumber: () => Promise.reject(new Error("no other number is needed here")),
			sleep: (ms) => new Promise((wake) => window.setTimeout(wake, ms)),
			namesBesideNote: async () => [],
			placedIds: () => [],
			pageThere: async () => false,
			sendNow: () => r.plugin.store.flushDispatch(),
		};
		const make = { readPageId: () => null, newPageId: () => "new-note-id", inkFileNames: async () => [], namesBesideNote: async () => [], placedIds: () => [] };
		const { pageId, page } = await makeDraft(make, () => A, { width: 640, rowPx: 24 });
		holdDraftSave(host, pageId, { ...page, strokes: [stroke("first")] }, A);
		await turns();
		expect(claims, "precondition: the first save was tried").toBe(1);
		expect(draftSaveOwed(), "precondition: it failed, and only memory holds the stroke").toBe(true);
		return { id: pageId, saved, claims: () => claims };
	}

	async function quit(): Promise<void> {
		const tasks: Array<() => Promise<void>> = [];
		r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
		expect(tasks.length, "precondition: the quit holds the window for the stroke").toBeGreaterThan(0);
		let ended = false;
		void Promise.all(tasks.map((run) => run())).then(() => (ended = true));
		for (let ms = 0; ms < 3500 && !ended; ms += 50) await vi.advanceTimersByTimeAsync(50);
		expect(ended, "precondition: the quit's work is done").toBe(true);
	}

	it("a quit runs the quit's save once and the hide's never, and the stroke is on the disk", async () => {
		const { id, saved, claims } = await firstStrokeWaiting(1);
		await quit();
		expect(saveDraftsAtQuit, "the quit's save").toHaveBeenCalledTimes(1);
		expect(saveDraftsAtHide, "the hide's save").not.toHaveBeenCalled();
		expect(claims(), "the note's id line is written once more").toBe(2);
		expect(saved).toEqual([id]);
		expect(r.onDisk(id)).toEqual(["first"]);
	});

	it("a quit whose own try of the save fails does not try the hide's way after it", async () => {
		const { saved, claims } = await firstStrokeWaiting(2);
		await quit();
		expect(claims(), "one more try at the note's id line, the quit's own").toBe(2);
		expect(saveDraftsAtHide, "the hide's save").not.toHaveBeenCalled();
		expect(saved).toEqual([]);
	});

	it("control: a hide runs the hide's save once and the quit's never, and the stroke is on the disk", async () => {
		const { id, saved } = await firstStrokeWaiting(1);
		r.plugin.flushOnHide();
		await pastEveryTimer();
		expect(saveDraftsAtHide, "the hide's save").toHaveBeenCalledTimes(1);
		expect(saveDraftsAtQuit, "the quit's save").not.toHaveBeenCalled();
		expect(saved).toEqual([id]);
		expect(r.onDisk(id)).toEqual(["first"]);
	});

	it("a hide during an ink folder move: the keep once the move has ended does not run the hide's save again", async () => {
		const { store } = r.plugin;
		const keep = vi.fn((id: string, page: PageData, base: PageData): Promise<boolean> => store.keepWaitingBlock(id, page, base));
		const page0 = (await store.load(BLOCK_1))!.data as PageData;
		finishBlockRead(BLOCK_1, beginBlockRead(BLOCK_1, undefined, undefined, keep), page0);
		beginBlockRead(BLOCK_1, undefined, undefined, keep);
		expect(changeBlockStrokes(BLOCK_1, (list) => [...list, stroke("lifted")], undefined, 24, 1000), "precondition: the stroke went into the block").not.toBeNull();
		const pairs = (): number => [...r.fake.files.keys()].filter((path) => path.includes(".conflict-external-") && path.endsWith("-outgoing.json")).length;
		store.holdWrites();
		r.plugin.flushOnHide();
		await turns();
		expect(pairs(), "precondition: the hide sent its pair during the move").toBe(1);
		store.releaseWrites();
		await pastEveryTimer();
		expect(pairs(), "precondition: the stroke was kept once more after the move").toBe(2);
		expect(saveDraftsAtHide, "the hide's save").toHaveBeenCalledTimes(1);
	});
});
