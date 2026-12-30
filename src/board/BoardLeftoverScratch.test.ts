import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkPoint, type InkStroke } from "../ink/Stroke";
import { parsePage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { deviceNamePart, saveTmpFileName } from "../persistence/InkFolder";
import { PageStore, newPageWriter } from "../persistence/PageStore";
import { BoardStore } from "./BoardStore";

const PATH = "Board.canvas";
const FOLDER = ".handwriting";

function stroke(id: string): InkStroke {
	const points: InkPoint[] = [{ x: 0, y: 0, pressure: 0.5, t: 0 }, { x: 10, y: 5, pressure: 0.5, t: 8 }];
	return { id, tool: "pen", color: "#000000", width: 2, createdAt: 1, points, bbox: computeBBox(points, 2) } as unknown as InkStroke;
}

let fake: FakeAdapter;
const made: PageStore[] = [];

function session(owners: Record<string, string>): { pages: PageStore; boards: BoardStore } {
	const pages = new PageStore({ vault: { adapter: fake } } as never, FOLDER, () => 5_000_000);
	made.push(pages);
	const writer = newPageWriter("board");
	let n = 0;
	const boards = new BoardStore({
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
	return { pages, boards };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	fake = new FakeAdapter();
	made.length = 0;
});

afterEach(async () => {
	try {
		fake.writeGate = null;
		for (const pages of made) await pages.flush();
	} finally {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	}
});

describe("a board's leftover save scratch file", () => {
	it("its bytes are still on disk, unchanged, after the board opens again; the live file is unchanged too", async () => {
		const owners: Record<string, string> = {};
		const first = session(owners);
		await first.boards.open(PATH);
		first.boards.commit(PATH, [stroke("s1")]);
		await first.boards.flush(PATH);
		await first.pages.flush();
		first.boards.close(PATH);
		const id = first.boards.idForPath(PATH) ?? "";
		expect(id.endsWith(".board"), "precondition: the board has its ink id").toBe(true);
		const live = `${FOLDER}/${id}.json`;
		const liveText = fake.files.get(live);
		expect(liveText, "precondition: the board's first stroke landed").toBeDefined();

		const page = parsePage(liveText!, id).data;
		const scratch = `${FOLDER}/${saveTmpFileName({ pageId: id, device: deviceNamePart(null) })}`;
		const scratchText = serializePage({ ...page, strokes: [...page.strokes, stroke("s2")] });
		fake.files.set(scratch, scratchText);

		const again = session(owners);
		await again.boards.open(PATH);
		await again.pages.flush();

		expect(fake.files.get(live), "the live file").toBe(liveText);
		const holding = [...fake.files].filter(([, text]) => text === scratchText).map(([path]) => path);
		expect(holding.length, `the scratch file's bytes under some name; on disk: ${[...fake.files.keys()].join(", ")}`).toBeGreaterThan(0);
	});
});
