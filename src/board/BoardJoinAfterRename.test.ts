import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { cardAttachmentData } from "../inline/InkAttachments";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { newPageWriter, PageStore } from "../persistence/PageStore";
import type { BoardDeleted } from "../settings/SettingsModel";
import { BoardStore, boardTrashHolds } from "./BoardStore";

const A = "Ideas.canvas";
const B = "Renamed.canvas";
const K1 = "k1.board";
const K2 = "k2.board";
const file = (id: string) => `.handwriting/${id}.json`;

function ink(id: string, x = 12): InkStroke {
	const points = [{ x, y: -4, pressure: 0.5, t: 0 }, { x: x + 7, y: 3, pressure: 0.75, t: 17 }];
	return { id, points, tool: "pen", width: 2, color: "#123456", createdAt: 100, bbox: computeBBox(points, 2) };
}

function seed(disk: FakeAdapter, id: string, strokes: InkStroke[], dx: number): void {
	const page: PageData = { ...emptyPage(id), surface: "canvas-board", boardPaths: [A], strokes };
	page.attachments = [cardAttachmentData({ v: 2, id: "rec1", strokeIds: strokes.map((s) => s.id), target: { kind: "card", card: "card1" }, ref: { x: 0, y: 0 }, shown: { dx, dy: 0 } })];
	disk.externalWrite(file(id), serializePage(page));
}

let disk: FakeAdapter;
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", globalThis);
	disk = new FakeAdapter();
	disk.refuseRenameOntoFile = true;
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("a stroke drawn on a board renamed outside Obsidian, after the grace end joins its old ink, is kept, or the panes are told the board takes no ink", async () => {
	seed(disk, K1, [ink("s1")], 0);
	seed(disk, K2, [ink("s2", 60)], 40);
	const owners: Record<string, string> = { [K1]: A, [K2]: A };
	const pages = new PageStore({ vault: { adapter: disk } } as never, ".handwriting", () => Date.now());
	const writer = newPageWriter("board");
	const paths = new Set([A]);
	const deleted: Record<string, BoardDeleted> = {};
	const notices: string[] = [];
	let seq = 0;
	const boards = new BoardStore({
		owners: () => owners, released: () => ({}), saveOwners: () => undefined, newId: () => `fresh${++seq}.board`,
		deleted: () => deleted, fileTime: () => 0,
		trashHolds: (list) => boardTrashHolds(disk as never, pages.searchFolders().map((f) => pages.trashDirIn(f)), list),
		load: (id) => pages.load(id), schedule: (id, page) => pages.schedule(id, page, writer),
		saveNow: (id, page) => pages.saveNow(id, page, writer), landed: (page) => pages.hasLanded(page),
		remove: (id) => pages.remove(id), exists: (p) => paths.has(p), setTimer: (fn, ms) => window.setTimeout(fn, ms),
		clearTimer: (h) => window.clearTimeout(h), notice: (text) => void notices.push(text),
	});
	let paneLocks = 0;
	boards.onLocked(() => void paneLocks++);

	const stat = { mtime: 1_700_000_000_000, size: 321 };
	paths.delete(A);
	boards.deleted(A, stat);
	paths.add(B);
	boards.created(B, stat);
	expect(await boards.open(B), "premise: the board opens blank at its new name").toEqual([]);
	expect(boards.locked(B), "premise: the open copy takes ink").toBe(false);

	await vi.advanceTimersByTimeAsync(10_000);
	await vi.advanceTimersByTimeAsync(0);
	expect([owners[K1], owners[K2]], "premise: the grace end found the board at its new name").toEqual([B, B]);
	expect(boards.strokes(B).map((s) => s.id).sort(), "the old name's ink shows on the open board").toEqual(["s1", "s2"]);

	boards.commit(B, [...boards.strokes(B), ink("drawn-after", 120)]);
	await boards.flush(B);
	await vi.advanceTimersByTimeAsync(5_000);
	const kept = boards.strokes(B).some((s) => s.id === "drawn-after") && [...disk.files.values()].some((t) => t.includes("drawn-after"));
	expect(kept || (paneLocks > 0 && notices.length > 0), "the stroke is kept, or the panes are locked with a notice").toBe(true);
	const holding = (id: string) =>
		[...disk.files.entries()].filter(([name, text]) => /^\.handwriting\/[^/]+\.board\.json$/.test(name) && (JSON.parse(text) as PageData).strokes.some((s) => s.id === id)).length;
	expect([holding("s1"), holding("s2")], "files holding each joined stroke").toEqual([1, 1]);
});
