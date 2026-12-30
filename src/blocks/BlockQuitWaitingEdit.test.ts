import { stat } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { parsePage, type PageData } from "../model/PageData";
import { PageStore, recoverExactPage, WRITE_MAX_RETRIES } from "../persistence/PageStore";
import { findInkOffPage } from "../recover/FindInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { A, BLOCK_1, SHARED, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";
import { beginBlockRead, bindBlockPermission, changeBlockStrokes, finishBlockRead, liveBlockPage, setBlockSaves } from "./BlockInkSession";

declare module "node:fs" { export function stat(path: string, done: (err: unknown) => void): void; }

const PATH = `.handwriting/${BLOCK_1}.json`;

function lifted(): InkStroke {
	const width = 2;
	const points = [{ x: 200, y: 30, pressure: 0.5, t: 0 }, { x: 260, y: 60, pressure: 0.5, t: 8 }];
	return { id: "lifted", color: "#000", width, tool: "pen", points, bbox: computeBBox(points, width * 2), createdAt: 2 } as InkStroke;
}

function lift(): PageData {
	const next = changeBlockStrokes(BLOCK_1, (list) => [...list, lifted()], undefined, 24, 1000);
	expect(next, "precondition: the stroke went into the block").not.toBeNull();
	return next!;
}

async function open(r: Rig, keep: (id: string, page: PageData, base: PageData) => Promise<boolean>): Promise<void> {
	const page = (await r.plugin.store.load(BLOCK_1))!.data as PageData;
	const first = beginBlockRead(BLOCK_1, undefined, undefined, keep);
	finishBlockRead(BLOCK_1, first, page);
	expect(liveBlockPage(BLOCK_1)?.strokes.map((s) => s.id), "precondition: the block is open").toEqual(["block-one"]);
}

async function quit(r: Rig): Promise<number> {
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	await Promise.all(tasks.map((run) => run()));
	return tasks.length;
}

async function cold(r: Rig): Promise<{ live: boolean; kept: number; pairs: number }> {
	const page = await new PageStore({ vault: { adapter: r.fake } } as never).load(BLOCK_1);
	const outgoing = [...r.fake.files].filter(([name]) => name.includes(BLOCK_1) && name.endsWith("-outgoing.json"));
	const kept = outgoing.filter(([, text]) => recoverExactPage(parsePage(text, BLOCK_1).data).strokes.some((s) => s.id === "lifted"));
	return { live: !!page?.data.strokes.some((s) => s.id === "lifted"), kept: kept.length, pairs: outgoing.length };
}

describe("a block stroke waiting on a read at desktop quit", () => {
	let r: Rig;
	let keep: (id: string, page: PageData, base: PageData) => Promise<boolean>;
	let keeps: Mock<(id: string) => void>;
	let kept: Array<Promise<boolean>>;

	beforeEach(() => {
		setUpRig();
		r = rig([A]);
		r.plugin.pageIds.register(A, "shared-id");
		keeps = vi.fn<(id: string) => void>();
		kept = [];
		keep = (id, page, base) => {
			keeps(id);
			const write = r.plugin.store.keepWaitingBlock(id, page, base);
			kept.push(write);
			return write;
		};
		setBlockSaves(r.plugin.store);
		bindBlockPermission(() => true);
		const write = r.fake.write.bind(r.fake);
		vi.spyOn(r.fake, "write").mockImplementation(async (path: string, data: string) => {
			await new Promise<void>((resolve) => stat(".", () => resolve()));
			return write(path, data);
		});
	});

	afterEach(() => {
		setBlockSaves(null);
		tearDownRig();
	});

	it("(a) a read held open: the stroke is in the block page or a kept pair after the quit tasks", async () => {
		await open(r, keep);
		const before = r.fake.files.get(PATH);
		beginBlockRead(BLOCK_1, undefined, undefined, keep);
		lift();
		expect(r.plugin.store.hasAnyQueuedWrite(), "precondition: the edit waits on the read, not in the queue").toBe(false);
		const tasks = await quit(r);
		const where = await cold(r);
		expect(tasks, "the quit flush added a task for the waiting edit").toBeGreaterThan(0);
		expect(where.live || where.kept > 0, "the lifted stroke is in a file").toBe(true);
		expect(r.fake.files.get(PATH), "the live page is not written behind an open read").toBe(before);
	});

	it("(b) a refused read: the stroke is in a kept pair and the live page is untouched", async () => {
		await open(r, keep);
		const before = r.fake.files.get(PATH);
		const held = beginBlockRead(BLOCK_1, undefined, undefined, keep);
		lift();
		finishBlockRead(BLOCK_1, held, null);
		expect(r.plugin.store.hasAnyQueuedWrite(), "precondition: a refusal holds the edit").toBe(false);
		const tasks = await quit(r);
		const where = await cold(r);
		expect(tasks, "the quit flush added a task for the waiting edit").toBeGreaterThan(0);
		expect(where.kept, "the lifted stroke is in one kept pair").toBe(1);
		expect(where.live, "the refused page does not get the stroke").toBe(false);
		expect(r.fake.files.get(PATH), "the live page is byte-same").toBe(before);
	});

	for (const state of ["held", "refused"]) {
		it(`(c) quit flush then unload (${state} read): the waiting edit is written once`, async () => {
			await open(r, keep);
			const held = beginBlockRead(BLOCK_1, undefined, undefined, keep);
			lift();
			if (state === "refused") finishBlockRead(BLOCK_1, held, null);
			await quit(r);
			setBlockSaves(null);
			await Promise.all(kept);
			await vi.advanceTimersByTimeAsync(10_000);
			await r.plugin.store.flush();
			const where = await cold(r);
			expect(keeps, "the edit is handed to the keeper once").toHaveBeenCalledTimes(1);
			expect(where.pairs, "one kept pair").toBe(1);
			expect(where.kept).toBe(1);
		});
	}

	it("(d) a stroke lifted after the quit keep is still kept at unload", async () => {
		await open(r, keep);
		beginBlockRead(BLOCK_1, undefined, undefined, keep);
		lift();
		await quit(r);
		const later = changeBlockStrokes(BLOCK_1, (list) => [...list, { ...lifted(), id: "later" }], undefined, 24, 1000);
		expect(later).not.toBeNull();
		setBlockSaves(null);
		await Promise.all(kept);
		await vi.advanceTimersByTimeAsync(10_000);
		await r.plugin.store.flush();
		const outgoing = [...r.fake.files].filter(([name]) => name.includes(BLOCK_1) && name.endsWith("-outgoing.json"));
		const holding = outgoing.filter(([, text]) => recoverExactPage(parsePage(text, BLOCK_1).data).strokes.some((s) => s.id === "later"));
		expect(holding.length, "the later stroke is in a kept pair").toBe(1);
	});

	for (const state of ["held", "refused"]) {
		it(`(e) every quit write fails, storage recovers, then unload (${state} read): the stroke is in a listed pair or the page`, async () => {
			await open(r, keep);
			const before = r.fake.files.get(PATH);
			const read = beginBlockRead(BLOCK_1, undefined, undefined, keep);
			lift();
			if (state === "refused") finishBlockRead(BLOCK_1, read, null);
			r.fake.failWriteTimes = WRITE_MAX_RETRIES + 1;
			const tasks = await quit(r);
			const failed = await cold(r);
			expect(r.fake.failWriteTimes, "precondition: every quit write try failed").toBe(0);
			expect(failed.pairs, "precondition: the quit wrote no pair").toBe(0);
			setBlockSaves(null);
			await Promise.all(kept);
			await vi.advanceTimersByTimeAsync(10_000);
			await r.plugin.store.flush();
			const where = await cold(r);
			const rows = await listed(r);
			expect(where.live || rows > 0, "the lifted stroke is in a listed pair or the block page").toBe(true);
			expect(where.pairs, "one pair").toBe(1);
			expect(r.fake.files.get(PATH), "the live page is byte-same").toBe(before);
		});

		it(`(f) every quit write fails, storage recovers, then a second quit (${state} read): one task, one pair`, async () => {
			await open(r, keep);
			const before = r.fake.files.get(PATH);
			const read = beginBlockRead(BLOCK_1, undefined, undefined, keep);
			lift();
			if (state === "refused") finishBlockRead(BLOCK_1, read, null);
			r.fake.failWriteTimes = WRITE_MAX_RETRIES + 1;
			await quit(r);
			expect(r.fake.failWriteTimes, "precondition: every quit write try failed").toBe(0);
			expect((await cold(r)).pairs, "precondition: the first quit wrote no pair").toBe(0);
			const again = await quit(r);
			const where = await cold(r);
			const rows = await listed(r);
			expect(again, "the second quit adds one task for the edit still owed").toBe(1);
			expect(where.pairs, "one pair").toBe(1);
			expect(where.kept, "the pair holds the lifted stroke").toBe(1);
			expect(rows, "Recover ink lists it").toBeGreaterThan(0);
			expect(r.fake.files.get(PATH), "the live page is byte-same").toBe(before);
			setBlockSaves(null);
			await Promise.all(kept);
			await vi.advanceTimersByTimeAsync(10_000);
			await r.plugin.store.flush();
			expect((await cold(r)).pairs, "still one pair after unload").toBe(1);
		});
	}

	it("(g) a quit write still out at a second quit and at unload: one pair once it lands", async () => {
		await open(r, keep);
		beginBlockRead(BLOCK_1, undefined, undefined, keep);
		lift();
		let release = (): void => undefined;
		const held = new Promise<void>((resolve) => (release = resolve));
		const write = r.fake.write;
		const spy = vi.spyOn(r.fake, "write").mockImplementationOnce(async (path: string, data: string) => {
			await held;
			return write(path, data);
		});
		const tasks: Array<() => Promise<void>> = [];
		r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
		const first = Promise.all(tasks.map((run) => run()));
		await vi.advanceTimersByTimeAsync(3_000);
		await first;
		expect(spy, "precondition: the quit's first write is held").toHaveBeenCalledTimes(1);
		const tasks2: Array<() => Promise<void>> = [];
		r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks2.push(run) });
		expect(tasks2.length, "the edit is still owed while its write is out").toBe(1);
		const second = Promise.all(tasks2.map((run) => run()));
		setBlockSaves(null);
		release();
		await vi.advanceTimersByTimeAsync(3_000);
		await second;
		await Promise.all(kept);
		await vi.advanceTimersByTimeAsync(10_000);
		await r.plugin.store.flush();
		const where = await cold(r);
		expect(where.pairs, "one pair").toBe(1);
		expect(where.kept).toBe(1);
		expect(keeps, "the edit is handed to the keeper once").toHaveBeenCalledTimes(1);
	});

	async function settle(): Promise<void> {
		for (let seen = -1; seen !== kept.length; ) {
			seen = kept.length;
			await Promise.all(kept);
			for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
		}
	}

	for (const next of ["unload", "a later quit"]) {
		it(`(h) a retry of an older version lands after the live version's pair, then ${next}: one pair per version`, async () => {
			await open(r, keep);
			const before = r.fake.files.get(PATH);
			beginBlockRead(BLOCK_1, undefined, undefined, keep);
			const p = lift();
			let release = (): void => undefined;
			r.fake.writeGate = new Promise<void>((resolve) => (release = resolve));
			const a = await quitPastCap(r);
			const b = await quitPastCap(r);
			const p2 = changeBlockStrokes(BLOCK_1, (list) => [...list, { ...lifted(), id: "second" }], undefined, 24, 1000);
			expect(p2, "precondition: the second stroke went into the block").not.toBeNull();
			const c = await quitPastCap(r);
			expect([a, b, c], "precondition: quits A, B and C each add one task").toEqual([1, 1, 1]);
			expect(keeps, "precondition: P and P2 went to the keeper; the retry of P waits on quit A's write").toHaveBeenCalledTimes(2);
			r.fake.failWriteTimes = WRITE_MAX_RETRIES + 1;
			release();
			r.fake.writeGate = null;
			await settle();
			expect(await kept[0], "precondition: quit A's write failed every try").toBe(false);
			expect(r.fake.failWriteTimes, "precondition: every failure went to quit A's write").toBe(0);
			expect(keeps, "precondition: the retry of P ran once quit A's write failed").toHaveBeenCalledTimes(3);
			expect(order(r), "precondition: P2's pair was written, then the retry's pair of P").toEqual(["P2", "P"]);
			expect(await versions(r, p, p2!), "precondition: one pair per version once storage recovers").toEqual({ p: 1, p2: 1, pairs: 2 });
			const later = next === "a later quit" ? await quit(r) : 0;
			setBlockSaves(null);
			await settle();
			await vi.advanceTimersByTimeAsync(10_000);
			await r.plugin.store.flush();
			const where = await versions(r, p, p2!);
			expect(where, "one pair per version: nothing more is written").toEqual({ p: 1, p2: 1, pairs: 2 });
			expect(later, "a later quit adds no task: the live version is kept").toBe(0);
			expect(keeps, "nothing more goes to the keeper").toHaveBeenCalledTimes(3);
			expect(r.fake.files.get(PATH), "the live page is byte-same").toBe(before);
		});
	}
});

async function quitPastCap(r: Rig): Promise<number> {
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	const all = Promise.all(tasks.map((run) => run()));
	await vi.advanceTimersByTimeAsync(3_000);
	await all;
	return tasks.length;
}

async function versions(r: Rig, p: PageData, p2: PageData): Promise<{ p: number; p2: number; pairs: number }> {
	const ids = (page: PageData): string => page.strokes.map((s) => s.id).join(",");
	const outgoing = [...r.fake.files].filter(([name]) => name.includes(BLOCK_1) && name.endsWith("-outgoing.json"));
	const held = outgoing.map(([, text]) => ids(recoverExactPage(parsePage(text, BLOCK_1).data)));
	return { p: held.filter((h) => h === ids(p)).length, p2: held.filter((h) => h === ids(p2)).length, pairs: outgoing.length };
}

function order(r: Rig): string[] {
	return r.fake.log.filter((line) => line.startsWith("write ") && line.includes(BLOCK_1) && line.endsWith("-outgoing.json"))
		.map((line) => recoverExactPage(parsePage(r.fake.files.get(line.slice("write ".length)) ?? "", BLOCK_1).data).strokes
			.some((s) => s.id === "second") ? "P2" : "P");
}

async function listed(r: Rig): Promise<number> {
	const copy = new ListingAdapter();
	copy.dirs.add(".handwriting");
	for (const [path, text] of r.fake.files) copy.externalWrite(path, text);
	const hits = await findInkOffPage(copy, [".handwriting"], { censusReady: true, notesFor: (id) => (id === SHARED ? [A] : []), pdfHeadAt: async () => null });
	expect(hits.ready, "precondition: the listing ran").toBe(true);
	return hits.rows.filter((row) => row.path.endsWith("-outgoing.json") &&
		recoverExactPage(parsePage(copy.files.get(row.path)!, BLOCK_1).data).strokes.some((s) => s.id === "lifted")).length;
}
