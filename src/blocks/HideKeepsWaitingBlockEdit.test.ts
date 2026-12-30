import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { parsePage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore, recoverExactPage } from "../persistence/PageStore";
import { findInkOffPage } from "../recover/FindInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { A, BLOCK_1, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";
import { beginBlockRead, bindBlockPermission, changeBlockStrokes, finishBlockRead, liveBlockPage, setBlockSaves } from "./BlockInkSession";

const PATH = `.handwriting/${BLOCK_1}.json`;
type Keep = (id: string, page: PageData, base: PageData) => Promise<boolean>;

function lifted(): InkStroke {
	const width = 2;
	const points = [{ x: 200, y: 30, pressure: 0.5, t: 0 }, { x: 260, y: 60, pressure: 0.5, t: 8 }];
	return { id: "lifted", color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 2 } as InkStroke;
}

async function open(r: Rig, keep: Keep): Promise<PageData> {
	const page = (await r.plugin.store.load(BLOCK_1))!.data as PageData;
	const first = beginBlockRead(BLOCK_1, undefined, undefined, keep);
	finishBlockRead(BLOCK_1, first, page);
	expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "precondition: the block is open").toEqual(["block-one"]);
	return liveBlockPage(BLOCK_1)!;
}

function lift(): PageData {
	const next = changeBlockStrokes(BLOCK_1, (list) => [...list, lifted()], undefined, 24, 1000);
	expect(next, "precondition: the stroke went into the block").not.toBeNull();
	return next!;
}

function hideThenFreeze(r: Rig): { disk: FakeAdapter; handed: Map<string, string> } {
	const before = new Map(r.fake.files);
	r.plugin.flushOnHide();
	const disk = new FakeAdapter();
	disk.dirs.add(".handwriting");
	const handed = new Map<string, string>();
	for (const [path, text] of r.fake.files) {
		disk.externalWrite(path, text);
		if (before.get(path) !== text) handed.set(path, text);
	}
	return { disk, handed };
}

function pairs(files: Map<string, string>): Array<{ outgoing: PageData; incoming: string | undefined; name: string }> {
	const out: Array<{ outgoing: PageData; incoming: string | undefined; name: string }> = [];
	for (const [name, text] of files) {
		if (!name.startsWith(`.handwriting/${BLOCK_1}.conflict-external-`) || !name.endsWith("-outgoing.json")) continue;
		const outgoing = recoverExactPage(parsePage(text, BLOCK_1).data);
		out.push({ outgoing, incoming: files.get(name.replace(/-outgoing\.json$/, "-incoming.json")), name });
	}
	return out;
}

async function listed(files: Map<string, string>): Promise<number> {
	const copy = new ListingAdapter();
	copy.dirs.add(".handwriting");
	for (const [path, text] of files) copy.externalWrite(path, text);
	const hits = await findInkOffPage(copy, [".handwriting"], { censusReady: true, notesFor: (id) => (id === SHARED ? [A] : []), pdfHeadAt: async () => null });
	expect(hits.ready, "precondition: the listing ran").toBe(true);
	return hits.rows.filter((row) => row.path.endsWith("-outgoing.json") &&
		recoverExactPage(parsePage(copy.files.get(row.path)!, BLOCK_1).data).strokes.some((s) => s.id === "lifted")).length;
}

describe("a block stroke waiting on a read when the app is hidden", () => {
	let r: Rig;
	let keep: Keep;

	beforeEach(() => {
		setUpRig();
		r = rig([A]);
		r.plugin.pageIds.register(A, SHARED);
		keep = (id, page, base) => r.plugin.store.keepWaitingBlock(id, page, base);
		setBlockSaves(r.plugin.store);
		bindBlockPermission(() => true);
	});

	afterEach(() => {
		setBlockSaves(null);
		tearDownRig();
	});

	for (const state of ["held", "refused"]) {
		it(`(${state} read) the pair is handed over at the hide, before any wait, and read cold`, async () => {
			const base = await open(r, keep);
			const before = r.fake.files.get(PATH);
			const read = beginBlockRead(BLOCK_1, undefined, undefined, keep);
			const page = lift();
			if (state === "refused") finishBlockRead(BLOCK_1, read, null);
			expect(r.plugin.store.hasAnyQueuedWrite(), "precondition: the edit waits on the read, not in the queue").toBe(false);
			const { disk, handed } = hideThenFreeze(r);
			const kept = pairs(handed);
			expect(kept, "one pair handed over at the hide").toHaveLength(1);
			expect(kept[0]!.outgoing.strokes.map((s) => s.id), "its outgoing copy holds the lifted stroke").toEqual(["block-one", "lifted"]);
			expect(kept[0]!.outgoing).toEqual(page);
			expect(kept[0]!.incoming, "its incoming copy is the edit's base").toBe(serializePage(base));
			expect(disk.files.get(PATH), "the live page is not written").toBe(before);
			expect(pairs(disk.files).filter((p) => p.outgoing.strokes.some((s) => s.id === "lifted")), "read cold").toHaveLength(1);
			expect(await listed(disk.files), "Find Ink lists the kept stroke").toBe(1);
			const cold = await new PageStore({ vault: { adapter: disk } } as never).load(BLOCK_1);
			expect(cold?.data.strokes.map((s) => s.id), "the block's own page reads as before").toEqual(["block-one"]);
			await pastEveryTimer();
		});
	}

	it("guard: the hide's pair is the one a quit writes, byte for byte", async () => {
		const base = await open(r, keep);
		beginBlockRead(BLOCK_1, undefined, undefined, keep);
		const page = lift();
		r.plugin.flushOnHide();
		await pastEveryTimer();
		const files = new Map(r.fake.files);
		expect(pairs(files), "one pair after the hide").toHaveLength(1);
		expect(await r.plugin.store.keepWaitingBlock(BLOCK_1, page, base)).toBe(true);
		expect(r.fake.files, "nothing new written").toEqual(files);
	});

	it("guard: a quit and unload after the hide keep the same edit no more", async () => {
		await open(r, keep);
		beginBlockRead(BLOCK_1, undefined, undefined, keep);
		lift();
		r.plugin.flushOnHide();
		await pastEveryTimer();
		const tasks: Array<() => Promise<void>> = [];
		r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
		await Promise.all(tasks.map((run) => run()));
		setBlockSaves(null);
		await pastEveryTimer();
		expect(pairs(r.fake.files).filter((p) => p.outgoing.strokes.some((s) => s.id === "lifted")), "one pair").toHaveLength(1);
	});

	it("guard: a hide with no block edit waiting writes no pair", async () => {
		await open(r, keep);
		const { handed } = hideThenFreeze(r);
		expect(pairs(handed)).toEqual([]);
		await pastEveryTimer();
		expect(pairs(r.fake.files)).toEqual([]);
	});
});
