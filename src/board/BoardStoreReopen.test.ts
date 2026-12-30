import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";
import { FakeAdapter, gate } from "../persistence/FakeAdapter";
import { PageStore, newPageWriter } from "../persistence/PageStore";
import { BoardStore } from "./BoardStore";

const PATH = "Board.canvas";

function stroke(id: string): InkStroke {
	const points: InkPoint[] = [{ x: 0, y: 0, pressure: 0.5, t: 0 }, { x: 10, y: 5, pressure: 0.5, t: 8 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 2) } as unknown as InkStroke;
}

const ids = (strokes: readonly InkStroke[]): string[] => strokes.map((s) => s.id);

let fake: FakeAdapter;
let pages: PageStore;
let boards: BoardStore;

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	fake = new FakeAdapter();
	pages = new PageStore({ vault: { adapter: fake } } as never, ".handwriting", () => 5_000_000);
	const writer = newPageWriter("board");
	const owners: Record<string, string> = {};
	let n = 0;
	boards = new BoardStore({
		owners: () => owners,
		saveOwners: () => undefined,
		newId: () => `b${++n}.board`,
		load: (id) => pages.load(id),
		schedule: (id, page) => pages.schedule(id, page, writer),
		saveNow: (id, page) => pages.saveNow(id, page, writer),
		landed: (page) => pages.hasLanded(page),
		remove: (id) => pages.remove(id),
		exists: () => true,
		setTimer: () => 0,
		clearTimer: () => undefined,
		notice: () => undefined,
	});
});

afterEach(async () => {
	try {
		fake.writeGate = null;
		await pages.flush();
	} finally {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	}
});

async function until(done: () => boolean, label: string): Promise<void> {
	for (let step = 0; step < 100 && !done(); step++) await vi.advanceTimersByTimeAsync(0);
	expect(done(), `never reached: ${label}`).toBe(true);
}

async function seedBoard(): Promise<string> {
	await boards.open(PATH);
	boards.commit(PATH, [stroke("s1")]);
	await boards.flush(PATH);
	await pages.flush();
	boards.close(PATH);
	return boards.idForPath(PATH) ?? "";
}

describe("board store over the page store: close, reopen at once with the save out", () => {
	it("a stroke still queued: the reopen shows all strokes", async () => {
		const id = await seedBoard();
		const strokes = await boards.open(PATH);
		boards.commit(PATH, [...strokes, stroke("s2")]);
		boards.close(PATH);
		expect(pages.hasQueuedWrite(id), "the write is still queued").toBe(true);
		expect(ids(await boards.open(PATH))).toEqual(["s1", "s2"]);
	});

	it("a save still writing: the reopen shows all strokes", async () => {
		const id = await seedBoard();
		const strokes = await boards.open(PATH);
		boards.commit(PATH, [...strokes, stroke("s2")]);
		const hold = gate();
		fake.writeGate = hold.promise;
		const before = fake.writeAttempts;
		const saving = boards.flush(PATH);
		try {
			await until(() => fake.writeAttempts > before, "the held write reached the adapter");
			boards.close(PATH);
			expect(pages.hasQueuedWrite(id), "the save is still writing").toBe(true);
			const reopened = boards.open(PATH);
			await vi.advanceTimersByTimeAsync(0);
			fake.writeGate = null;
			hold.release();
			expect(ids(await reopened)).toEqual(["s1", "s2"]);
		} finally {
			fake.writeGate = null;
			hold.release();
			await saving;
		}
	});
});
