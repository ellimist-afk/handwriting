import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BoardStore } from "../board/BoardStore";
import { PageStore, newPageWriter } from "../persistence/PageStore";
import { forkHostFor, scanForForks } from "../persistence/ForkResolution";
import { splitStrokeByCircle } from "../ink/Eraser";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { cardAttachmentData } from "../inline/InkAttachments";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, lookups, pageOf, pageText, paths, runFind, stroke } from "../../test/recover/findHarness";
import { canRecover } from "./RecoverInk";
import { FIND_INK_WORDS, lookRow, plainLook, restoreDoes, rowLine, rowName, type FindInkLookups, type FoundRow } from "./FindInk";
import { findInkLookups } from "./FindInkModal";
import { REPLACE_WORDS, replaceRow, type ReplaceHost } from "./ReplaceInk";
import { replaceHostFor } from "./ReplaceInkHost";

const F = ".handwriting";
const FOLDERS = [F, "handwriting"];
const CLOCK = 5000;
const BOARD = "0b6f1d2e-0000-4000-8000-00000000a001.board";
const PATH = "Boards/Plan.canvas";
const LIVE = `${F}/${BOARD}.json`;
const COPY = /^\.handwriting\/0b6f1d2e-0000-4000-8000-00000000a001\.board\.conflict-\d+(-\d+)?\.json$/;

let undoWindow: () => void = () => {};
beforeEach(() => {
	undoWindow = installFakeWindow();
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	undoWindow();
});

async function settle(): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
}

const boardPage = (names: string[], extra: Record<string, unknown> = {}) => ({ surface: "canvas-board" as const, boardPaths: [PATH], strokes: pageOf(BOARD, names).strokes, ...extra });
const ids = (strokes: readonly { id: string }[]): string[] => strokes.map((s) => s.id).sort();
const strokeText = (strokes: readonly InkStroke[], id: string): string => JSON.stringify(strokes.find((s) => s.id === id) ?? null);

interface Rig {
	d: ListingAdapter;
	pages: PageStore;
	boards: BoardStore;
	owners: Record<string, string>;
	released: Record<string, true>;
	saves: { owners: Record<string, string>; files: string[] }[];
	look: FindInkLookups;
	host: ReplaceHost;
}

function rig(): Rig {
	const d = new ListingAdapter();
	d.dirs.add(F);
	d.dirs.add("Boards");
	d.externalWrite(PATH, "{}");
	const pages = new PageStore({ vault: { adapter: d } } as never, F, () => CLOCK);
	const writer = newPageWriter("board");
	const owners: Record<string, string> = {};
	const released: Record<string, true> = {};
	let made = 0;
	const boards = new BoardStore({
		owners: () => owners,
		released: () => released,
		saveOwners: () => undefined,
		newId: () => (made++ === 0 ? BOARD : `0b6f1d2e-0000-4000-8000-00000000b00${made}.board`),
		load: (id) => pages.load(id),
		schedule: (id, page) => pages.schedule(id, page, writer),
		saveNow: (id, page) => pages.saveNow(id, page, writer),
		landed: (page) => pages.hasLanded(page),
		listIds: (cut) => pages.listIds("", cut),
		remove: (id) => pages.remove(id),
		exists: (path) => d.files.has(path),
		setTimer: (fn, ms) => window.setTimeout(fn, ms) as unknown as number,
		clearTimer: (handle) => window.clearTimeout(handle),
		notice: () => undefined,
	});
	const boardAt = (id: string): string | null => (owners[id] !== undefined && d.files.has(owners[id]!) ? owners[id]! : null);
	const boardUnclaimed = (id: string): boolean => owners[id] === undefined && released[id] !== true;
	const saves: Rig["saves"] = [];
	const boardOwners = () => ({ rows: owners, save: () => void saves.push({ owners: { ...owners }, files: paths(d) }) });
	const look: FindInkLookups = { ...lookups({}), boardClaimed: (id) => boardAt(id) !== null, boardAt, boardUnclaimed, shownPath: (id) => pages.resolvePath(id) };
	const host = { adapter: d, store: pages, lookups: look, openNote: () => null, openPdf: () => null, confirm: async () => true, endGestures: async () => {}, boardOwners } as unknown as ReplaceHost;
	return { d, pages, boards, owners, released, saves, look, host };
}

async function twoDevicesDraw(r: Rig, theirs: string = pageText(BOARD, ["a", "theirs"], boardPage(["a", "theirs"])), first: InkStroke = stroke("a")): Promise<string> {
	await r.boards.open(PATH);
	r.boards.commit(PATH, [first]);
	await r.boards.flush(PATH);
	await r.pages.flush();
	r.boards.commit(PATH, [...r.boards.strokes(PATH), stroke("mine", 40)]);
	r.d.externalWrite(LIVE, theirs);
	await settle();
	await r.pages.flush();
	const made = paths(r.d).filter((p) => COPY.test(p));
	expect(made, `precondition: the save guard kept one copy; disk: ${paths(r.d).join(", ")}`).toHaveLength(1);
	const copy = made[0] ?? "";
	expect(await r.d.read(copy), "precondition: the copy holds the other device's stroke").toContain('"theirs"');
	expect(await r.d.read(LIVE), "precondition: the live file lacks it").not.toContain('"theirs"');
	return copy;
}

async function otherDevice(first: InkStroke, next: InkStroke[], removed: string[]): Promise<string> {
	const other = rig();
	await other.boards.open(PATH);
	other.boards.commit(PATH, [first]);
	other.boards.commit(PATH, next, removed);
	await other.boards.flush(PATH);
	await other.pages.flush();
	return other.d.read(LIVE);
}

async function rowOf(r: Rig, path: string): Promise<FoundRow | undefined> {
	return (await runFind(r.d, FOLDERS, r.look)).rows.find((row) => row.path === path);
}

async function restore(r: Rig, copy: string): Promise<void> {
	const row = await rowOf(r, copy);
	expect(row?.canPutBack, "precondition: the copy has Restore").toBe(true);
	expect(await replaceRow(row!, r.host)).toMatchObject({ replaced: true });
	await r.pages.flush();
}

async function reloadLook(r: Rig): Promise<boolean> {
	await vi.advanceTimersByTimeAsync(2000);
	return r.boards.reloadOpen(r.pages, true);
}

async function reopened(r: Rig): Promise<InkStroke[]> {
	await r.boards.flush(PATH);
	r.boards.close(PATH);
	await settle();
	await r.pages.flush();
	return r.boards.open(PATH);
}

async function savedText(r: Rig, id: string): Promise<string> {
	const text = strokeText((await r.pages.load(BOARD))?.data.strokes ?? [], id);
	expect(text, `precondition: the board's file holds ${id}`).not.toBe("null");
	return text;
}

function erase(r: Rig, ...gone: string[]): void {
	r.boards.commit(PATH, r.boards.strokes(PATH).filter((s) => !gone.includes(s.id)), gone);
}

function line(id: string, y = 50): InkStroke {
	const points = Array.from({ length: 11 }, (_, i) => ({ x: i * 10, y, pressure: 0.5, t: i * 8 }));
	return { ...stroke(id), createdAt: 7001, points, bbox: computeBBox(points, 2) };
}

function cut(whole: InkStroke, at: number[] = [50], name = "piece"): InkStroke[] {
	let pieces = [whole];
	for (const x of at) pieces = pieces.flatMap((s) => splitStrokeByCircle(s, x, 50, 6, () => "cut"));
	expect(pieces, "precondition: a piece on each side of each cut").toHaveLength(at.length + 1);
	return pieces.map((s, i) => ({ ...s, id: `${name}-${i + 1}` }));
}

describe("a board's kept copy: listed, and Restore takes its strokes into the board", () => {
	it("control: a note's copy is a Recover ink row and a Fix ink de-sync pair, and its Restore refuses on the note's ink as before", async () => {
		const d = new ListingAdapter();
		d.dirs.add(F);
		d.externalWrite(`${F}/X.json`, pageText("X", ["theirs"]));
		const store = new PageStore({ vault: { adapter: d } }, F, () => CLOCK);
		store.schedule("X", pageOf("X", ["mine"]));
		await settle();
		const made = paths(d).filter((p) => /^\.handwriting\/X\.conflict-\d+(-\d+)?\.json$/.test(p));
		expect(made).toHaveLength(1);
		const look = lookups({ X: ["Notes/A.md"] });
		const result = await runFind(d, FOLDERS, look);
		const row = result.rows.find((r) => r.path === made[0]);
		expect(row, "Recover ink lists the copy").toBeDefined();
		expect(row!.boardPaths, "a note's row names no board").toBeUndefined();
		expect(canRecover(row!), "a note's copy keeps New note").toBe(true);
		const forks = await scanForForks(forkHostFor({ adapter: d, store }), F);
		expect(forks.map((f) => f.incomingPath), "Fix ink de-sync lists the copy").toContain(made[0]);
		const host = { adapter: d, store, lookups: look, openNote: () => null, openPdf: () => null, confirm: async () => true, endGestures: async () => {} } as unknown as ReplaceHost;
		const before = paths(d);
		expect(await replaceRow(row!, host)).toEqual({ replaced: false, reason: REPLACE_WORDS.noteHasInk });
		expect(paths(d), "nothing written").toEqual(before);
	});

	it("the board's copy holding the other device's stroke is a Recover ink row with Restore, named by its board", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		const row = await rowOf(r, copy);
		expect(row, `the copy ${copy} is a Recover ink row`).toBeDefined();
		expect(row!.canPutBack, "it has Restore").toBe(true);
		expect(rowName(row!)).toBe("Plan.canvas");
		expect(rowLine(row!)).toBe("2 strokes");
		expect(canRecover(row!), "it has no New note: its ink is a board's").toBe(false);
		const look = await lookRow(row!, { lookups: r.look, holdsInk: async () => true, newNoteName: async () => "never" });
		expect(look.hasInk, "a board holding ink does not stop Restore: the two are joined").toBeNull();
		expect(restoreDoes(row!, look)).toBe("Puts this ink back on Plan.canvas.");
		expect(restoreDoes(row!, plainLook(row!)), "named with nothing read, too").toBe("Puts this ink back on Plan.canvas.");
	});

	it("Restore with the board closed: the board opens with its own strokes as they were and the copy's, each once", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		r.boards.close(PATH);
		const mine = await savedText(r, "mine");
		await restore(r, copy);
		const shown = await r.boards.open(PATH);
		expect(ids(shown)).toEqual(["a", "mine", "theirs"]);
		expect(strokeText(shown, "mine"), "the board's own stroke is not changed").toBe(mine);
		expect(await rowOf(r, copy), "the copy is no row once restored").toBeUndefined();
		expect(ids(await reopened(r))).toEqual(["a", "mine", "theirs"]);
		expect(await r.pages.listIds(""), "the board's ink is one file again").toEqual([BOARD]);
	});

	it("Restore with the board open: the board takes the copy's strokes in, each once, and its next save keeps them", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		const mine = strokeText(r.boards.strokes(PATH), "mine");
		await restore(r, copy);
		expect(await reloadLook(r), "the open board took the copy's strokes in").toBe(true);
		expect(ids(r.boards.strokes(PATH))).toEqual(["a", "mine", "theirs"]);
		expect(strokeText(r.boards.strokes(PATH), "mine"), "the board's own stroke is not changed").toBe(mine);
		await reloadLook(r);
		expect(ids(r.boards.strokes(PATH)), "a later look adds nothing").toEqual(["a", "mine", "theirs"]);
		r.boards.commit(PATH, [...r.boards.strokes(PATH), stroke("later", 70)]);
		expect(ids(await reopened(r))).toEqual(["a", "later", "mine", "theirs"]);
		expect(await r.pages.listIds(""), "the board's ink is one file again").toEqual([BOARD]);
	});

	it("the copy's erase of a stroke the board holds does not take it off the board; a stroke both hold is drawn once, as the board holds it", async () => {
		const theirs = await otherDevice(stroke("a"), [stroke("theirs", 15), stroke("mine", 400)], ["a"]);
		expect((JSON.parse(theirs) as { gone?: unknown }).gone, "precondition: the other device's file holds its erase of a").toEqual([expect.objectContaining({ id: "a", live: false })]);
		const r = rig();
		const copy = await twoDevicesDraw(r, theirs);
		r.boards.close(PATH);
		const mine = await savedText(r, "mine");
		await restore(r, copy);
		const shown = await r.boards.open(PATH);
		expect(ids(shown)).toEqual(["a", "mine", "theirs"]);
		expect(strokeText(shown, "mine")).toBe(mine);
	});

	it("a stroke erased on the board after the copy was made stays erased, the board open and the erase not saved yet", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		erase(r, "a");
		expect(r.pages.hasQueuedWrite(BOARD), "precondition: the erase waits to be saved").toBe(true);
		await restore(r, copy);
		const added = (await r.pages.listIds("")).filter((id) => id !== BOARD);
		expect(added, "one new ink file").toHaveLength(1);
		expect(ids((await r.pages.load(added[0]!))!.data.strokes), "the erased stroke is not in it").toEqual(["theirs"]);
		expect(await reloadLook(r)).toBe(true);
		expect(ids(r.boards.strokes(PATH))).toEqual(["mine", "theirs"]);
		expect(ids(await reopened(r))).toEqual(["mine", "theirs"]);
	});

	it("a stroke erased on the board after the copy was made stays erased, the board closed", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		erase(r, "a");
		await reopened(r);
		r.boards.close(PATH);
		await restore(r, copy);
		expect(ids(await r.boards.open(PATH))).toEqual(["mine", "theirs"]);
		expect(ids(await reopened(r))).toEqual(["mine", "theirs"]);
	});

	it("two copies hold the stroke: brought back from one and erased again, it is not brought back by the other, the erase not saved yet", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		const second = `${F}/${BOARD}.flush-conflict-1700000000001.json`;
		r.d.externalWrite(second, pageText(BOARD, [], boardPage(["a", "theirs"])));
		const row = await rowOf(r, second);
		await restore(r, copy);
		expect(await reloadLook(r)).toBe(true);
		erase(r, "theirs");
		for (const id of await r.pages.listIds("")) if (id !== BOARD) await r.d.remove(`${F}/${id}.json`);
		expect(await r.pages.listIds(""), "precondition: the board's own file alone").toEqual([BOARD]);
		expect(await r.d.read(LIVE), "precondition: the board's own file does not know the stroke or its erase yet").not.toContain('"theirs"');
		expect(row?.canPutBack, "precondition: the other copy has Restore").toBe(true);
		expect(await replaceRow(row!, r.host)).toEqual({ replaced: false, reason: FIND_INK_WORDS.changed });
		await reloadLook(r);
		expect(ids(r.boards.strokes(PATH))).toEqual(["a", "mine"]);
		expect(ids(await reopened(r))).toEqual(["a", "mine"]);
	});

	it("a copy whose every stroke the board holds, or has erased, is no row; a press from an older list writes nothing and leaves the file", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		const listed = await rowOf(r, copy);
		expect(listed?.canPutBack, "precondition: a row while the board lacks a stroke").toBe(true);
		r.d.externalWrite(LIVE, pageText(BOARD, [], boardPage([], { strokes: [stroke("a"), stroke("mine", 40), stroke("theirs", 15)] })));
		expect(await reloadLook(r)).toBe(true);
		expect(await rowOf(r, copy), "the board holds all of it").toBeUndefined();
		erase(r, "theirs");
		await r.boards.flush(PATH);
		await r.pages.flush();
		expect(await rowOf(r, copy), "the board erased what it does not hold").toBeUndefined();
		const before = paths(r.d);
		expect(await replaceRow(listed!, r.host)).toEqual({ replaced: false, reason: FIND_INK_WORDS.changed });
		expect(paths(r.d)).toEqual(before);
	});

	it("pieces the other device cut from a stroke the board holds whole are not drawn over it", async () => {
		const whole = line("a");
		const r = rig();
		const copy = await twoDevicesDraw(r, await otherDevice(whole, [...cut(whole), stroke("theirs")], ["a"]), whole);
		expect(await r.d.read(copy), "precondition: the copy holds the pieces").toContain('"piece-1"');
		await restore(r, copy);
		expect(await reloadLook(r)).toBe(true);
		expect(ids(r.boards.strokes(PATH))).toEqual(["a", "mine", "theirs"]);
		expect(ids(await reopened(r))).toEqual(["a", "mine", "theirs"]);
	});

	it("the whole of a stroke the board has cut is not drawn over its pieces; a duplicate of it drawn elsewhere is brought back", async () => {
		const whole = line("a");
		const r = rig();
		const copy = await twoDevicesDraw(r, await otherDevice(whole, [whole, line("twin", 250), stroke("theirs")], []), whole);
		r.boards.commit(PATH, [...cut(whole), ...r.boards.strokes(PATH).filter((s) => s.id !== "a")], ["a"]);
		await restore(r, copy);
		expect(await reloadLook(r)).toBe(true);
		expect(ids(r.boards.strokes(PATH))).toEqual(["mine", "piece-1", "piece-2", "theirs", "twin"]);
		expect(ids(await reopened(r))).toEqual(["mine", "piece-1", "piece-2", "theirs", "twin"]);
	});

	it("a stroke both devices cut in different places: the piece the other device left where this board erased is not drawn again; a duplicate of the stroke drawn elsewhere is brought back", async () => {
		const whole = line("a");
		const r = rig();
		const theirs = cut(whole, [40, 60], "their-piece");
		const copy = await twoDevicesDraw(r, await otherDevice(whole, [...theirs, line("twin", 250), stroke("theirs")], ["a"]), whole);
		const pieces = cut(whole);
		const times = new Set(pieces.flatMap((s) => s.points.map((p) => p.t)));
		expect(theirs[1]!.points.filter((p) => times.has(p.t)), "precondition: their middle piece lies wholly in what this board erased").toEqual([]);
		r.boards.commit(PATH, [...pieces, ...r.boards.strokes(PATH).filter((s) => s.id !== "a")], ["a"]);
		await restore(r, copy);
		expect(await reloadLook(r)).toBe(true);
		expect(ids(r.boards.strokes(PATH))).toEqual(["mine", "piece-1", "piece-2", "theirs", "twin"]);
		expect(ids(await reopened(r))).toEqual(["mine", "piece-1", "piece-2", "theirs", "twin"]);
	});

	it("a board renamed while closed gets its ink, and a new board at its old name gets none", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await reopened(r);
		r.boards.close(PATH);
		const next = "Boards/Renamed.canvas";
		r.d.externalWrite(next, "{}");
		r.boards.renamed(PATH, next);
		r.d.externalWrite(PATH, "{ }");
		const row = await rowOf(r, copy);
		expect(row, "listed under the board's name now").toBeDefined();
		expect(rowName(row!)).toBe("Renamed.canvas");
		await restore(r, copy);
		expect(ids(await r.boards.open(PATH)), "the new board at the old name").toEqual([]);
		expect(ids(await r.boards.open(next))).toEqual(["a", "mine", "theirs"]);
	});

	it("ink the other device tied to a card stays tied to it", async () => {
		const r = rig();
		const group = { v: 2 as const, id: "att-1", strokeIds: ["theirs"], target: { kind: "card" as const, card: "card-1" }, ref: { x: 3, y: 4 }, shown: { dx: 5, dy: 6 } };
		const copy = await twoDevicesDraw(r, pageText(BOARD, [], boardPage(["a", "theirs"], { attachments: [cardAttachmentData(group)] })));
		await restore(r, copy);
		expect(ids(await reopened(r))).toEqual(["a", "mine", "theirs"]);
		expect(r.boards.cardGroups(PATH)).toEqual([group]);
	});

	it("a board copy whose board no longer stands is a row with Show file alone, and Restore writes nothing", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		r.boards.close(PATH);
		await r.d.remove(PATH);
		const row = await rowOf(r, copy);
		expect(row, "still listed, so the file can be found").toBeDefined();
		expect(row!.canPutBack).toBe(false);
		expect(canRecover(row!)).toBe(false);
		const before = paths(r.d);
		expect((await replaceRow(row!, r.host)).replaced).toBe(false);
		expect(paths(r.d)).toEqual(before);
	});

	it("Restore twice: the second press writes nothing more", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		r.boards.close(PATH);
		const row = await rowOf(r, copy);
		expect(row?.canPutBack, "precondition: the copy has Restore").toBe(true);
		expect((await replaceRow(row!, r.host)).replaced).toBe(true);
		await r.pages.flush();
		const after = paths(r.d);
		expect(await replaceRow(row!, r.host)).toEqual({ replaced: false, reason: FIND_INK_WORDS.changed });
		expect(paths(r.d)).toEqual(after);
	});

	it.each([
		["a cut save's copy kept at load", `${F}/${BOARD}.flush-conflict-1700000000001.json`],
		["a copy a folder move kept", `${F}/${BOARD}.conflict-migration-1700000000002.json`],
	])("%s is a row and Restore brings its stroke back; an empty one is no row, one that cannot be read has no Restore", async (_what, copy) => {
		const r = rig();
		await r.boards.open(PATH);
		r.boards.commit(PATH, [stroke("a")]);
		await r.boards.flush(PATH);
		await r.pages.flush();
		r.d.externalWrite(copy, pageText(BOARD, [], boardPage([])));
		expect(await rowOf(r, copy), "holds nothing").toBeUndefined();
		r.d.externalWrite(copy, pageText(BOARD, [], boardPage(["a", "theirs"])).slice(0, 200));
		expect(await rowOf(r, copy)).toMatchObject({ readable: false, canPutBack: false });
		r.d.externalWrite(copy, pageText(BOARD, [], boardPage(["a", "theirs"])));
		await restore(r, copy);
		expect(ids(await reopened(r))).toEqual(["a", "theirs"]);
	});

	it.each([
		["Syncthing's copy", `${F}/${BOARD}.sync-conflict-20261105-120000-ABCDEFG.json`],
		["Dropbox's copy", `${F}/${BOARD} (Someone's conflicted copy 2026-11-05).json`],
		["iCloud's copy", `${F}/${BOARD} 2.json`],
		["OneDrive's copy", `${F}/${BOARD}-DESKTOP-4F2.json`],
	])("%s of a board's ink file is a row named by its board while the board lacks a stroke of it, and Restore brings that stroke back", async (_what, copy) => {
		const r = rig();
		await r.boards.open(PATH);
		r.boards.commit(PATH, [stroke("a"), stroke("cleared", 30)]);
		await r.boards.flush(PATH);
		await r.pages.flush();
		erase(r, "cleared");
		await r.boards.flush(PATH);
		await r.pages.flush();
		r.d.externalWrite(copy, pageText(BOARD, [], boardPage([], { strokes: [stroke("a"), stroke("cleared", 30)] })));
		expect(await rowOf(r, copy), "the board holds or has erased all of it").toBeUndefined();
		r.d.externalWrite(copy, pageText(BOARD, [], boardPage([], { strokes: [stroke("a"), stroke("cleared", 30), stroke("theirs", 15)] })));
		const row = await rowOf(r, copy);
		expect(row, "listed").toMatchObject({ where: "kept", kind: "sync-copy", pageId: BOARD, canPutBack: true });
		expect(rowName(row!)).toBe("Plan.canvas");
		expect(canRecover(row!)).toBe(false);
		await restore(r, copy);
		expect(await reloadLook(r)).toBe(true);
		expect(ids(r.boards.strokes(PATH))).toEqual(["a", "theirs"]);
		expect(await rowOf(r, copy), "no row once restored").toBeUndefined();
		expect(ids(await reopened(r))).toEqual(["a", "theirs"]);
	});

	it("without the boards to ask, no copy of a board's ink file is read or listed", async () => {
		const r = rig();
		const copies = [`${BOARD}-DESKTOP-4F2.json`, `${BOARD} 2.json`, `${BOARD}.conflict-external-0011223344556677-outgoing.json`].map((name) => `${F}/${name}`);
		for (const copy of copies) r.d.externalWrite(copy, pageText(BOARD, [], boardPage(["theirs"])));
		const read = vi.spyOn(r.d, "read");
		const result = await runFind(r.d, FOLDERS, lookups({}));
		expect(result.rows).toEqual([]);
		expect(read.mock.calls.map(([path]) => path).filter((path) => copies.includes(path))).toEqual([]);
	});

	it("a board with a different ink file in each ink folder: the one it does not show is kept as a pair, whose row gives its strokes back; the pair's other half is no row", async () => {
		const r = rig();
		r.owners[BOARD] = PATH;
		r.d.dirs.add("handwriting");
		r.d.externalWrite(LIVE, pageText(BOARD, [], boardPage(["a", "hidden"])));
		r.d.externalWrite(`handwriting/${BOARD}.json`, pageText(BOARD, [], boardPage([], { strokes: [stroke("a"), stroke("shown", 60)] })));
		expect(ids(await r.boards.open(PATH)), "precondition: the board shows one of the two").toEqual(["a", "shown"]);
		await settle();
		await r.pages.flush();
		const pair = paths(r.d).filter((p) => p.includes(`${BOARD}.conflict-external-`));
		const outgoing = pair.find((p) => p.endsWith("-outgoing.json")) ?? "";
		const incoming = pair.find((p) => p.endsWith("-incoming.json")) ?? "";
		expect(pair, `precondition: the store kept a pair; disk: ${paths(r.d).join(", ")}`).toHaveLength(2);
		expect(await r.d.read(outgoing), "precondition: it holds the strokes the board does not show").toContain('"hidden"');
		expect(await rowOf(r, outgoing), "listed").toMatchObject({ where: "kept", kind: "adoption", pageId: BOARD, canPutBack: true });
		expect(await rowOf(r, incoming), "the half the board shows").toBeUndefined();
		await restore(r, outgoing);
		expect(await reloadLook(r)).toBe(true);
		expect(ids(r.boards.strokes(PATH))).toEqual(["a", "hidden", "shown"]);
		expect(ids(await reopened(r))).toEqual(["a", "hidden", "shown"]);
		const left = (await runFind(r.d, FOLDERS, r.look)).rows.map((row) => row.path);
		expect(left, "nothing of the board's is left to restore").toEqual([]);
	});

	it("once the board has joined the ink Restore brought, nothing of it is listed; a deleted board's ink from the same place still is, as the board lacks it", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await restore(r, copy);
		expect(ids(await reopened(r))).toEqual(["a", "mine", "theirs"]);
		const trashed = paths(r.d).filter((p) => p.startsWith(`${F}/trash/`) && p.includes(".board-"));
		expect(trashed, "precondition: the file Restore made went to the ink trash when the board joined it").toHaveLength(1);
		const listed = async (): Promise<string[]> => (await runFind(r.d, FOLDERS, r.look)).rows.map((row) => row.path);
		expect(await listed()).toEqual([]);
		erase(r, "theirs");
		await r.boards.flush(PATH);
		await r.pages.flush();
		expect(await listed(), "erased on the board since").toEqual([]);
		const older = `${F}/trash/0b6f1d2e-0000-4000-8000-00000000c001.board-4000.json`;
		r.d.externalWrite(older, pageText("0b6f1d2e-0000-4000-8000-00000000c001.board", [], boardPage([], { strokes: [stroke("a"), stroke("older", 90)] })));
		expect(await listed()).toEqual([older]);
		await r.d.remove(PATH);
		expect((await listed()).sort(), "with no board standing there, both").toEqual([older, ...trashed].sort());
	});

	it("the plugin's lookup names the board that claims the ink now, and none for a board that is gone or was never one", () => {
		const standing = new Set(["Boards/Here.canvas"]);
		const plugin = {
			pageIdWatchReady: false,
			settings: { boardOwners: { "held.board": "Boards/Here.canvas", "gone.board": "Boards/Gone.canvas" } },
			store: {},
			app: { loadLocalStorage: () => null, vault: { getAbstractFileByPath: (p: string) => (standing.has(p) ? { path: p } : null) } },
		};
		const at = findInkLookups(plugin as never).boardAt;
		expect(at).toBeTypeOf("function");
		expect(["held.board", "gone.board", "never.board", "constructor"].map((id) => at?.(id))).toEqual(["Boards/Here.canvas", null, null, null]);
	});

	it("the plugin's lookup says which board ink no owner claims, leaving out a claim let go on purpose", () => {
		const plugin = {
			pageIdWatchReady: false,
			settings: { boardOwners: { "held.board": "Boards/Here.canvas", "gone.board": "Boards/Gone.canvas" }, boardReleased: { "let-go.board": true } },
			store: {},
			app: { loadLocalStorage: () => null, vault: { getAbstractFileByPath: () => null } },
		};
		const unclaimed = findInkLookups(plugin as never).boardUnclaimed;
		expect(unclaimed).toBeTypeOf("function");
		expect(["held.board", "gone.board", "let-go.board", "never.board"].map((id) => unclaimed?.(id))).toEqual([false, false, false, true]);
	});
});

const LATER = `${F}/${BOARD}.sync-conflict-20261105-120000-ABCDEFG.json`;
const OTHER = "0b6f1d2e-0000-4000-8000-00000000d001.board";

const theirLine = (): InkStroke => ({ ...line("theirs"), createdAt: 9009 });

function drawnTwice(strokes: readonly InkStroke[]): number {
	const seen = new Set<string>();
	let twice = 0;
	for (const s of strokes) {
		for (const p of s.points) {
			const key = `${s.createdAt}|${p.t}|${p.x}|${p.y}`;
			if (seen.has(key)) twice++;
			seen.add(key);
		}
	}
	return twice;
}

async function theirFile(first: InkStroke[], next: InkStroke[] = first, removed: string[] = []): Promise<string> {
	const other = rig();
	await other.boards.open(PATH);
	other.boards.commit(PATH, first);
	if (next !== first) other.boards.commit(PATH, next, removed);
	await other.boards.flush(PATH);
	await other.pages.flush();
	return other.d.read(LIVE);
}

async function wholeThenPieces(r: Rig): Promise<[whole: string, pieces: string]> {
	const whole = await twoDevicesDraw(r, await theirFile([stroke("a"), theirLine()]));
	r.d.externalWrite(LATER, await theirFile([stroke("a"), theirLine()], [stroke("a"), ...cut(theirLine())], ["theirs"]));
	return [whole, LATER];
}

async function closed(r: Rig): Promise<void> {
	await reopened(r);
	r.boards.close(PATH);
}

async function listedRow(r: Rig, copy: string): Promise<FoundRow> {
	const row = await rowOf(r, copy);
	expect(row?.canPutBack, `precondition: ${copy} has Restore`).toBe(true);
	return row!;
}

async function press(r: Rig, row: FoundRow): Promise<Awaited<ReturnType<typeof replaceRow>>> {
	const result = await replaceRow(row, r.host);
	await r.pages.flush();
	return result;
}

describe("two kept copies of one board, restored one after the other", () => {
	it("board closed, the whole line then its pieces: the line is drawn once, and the pieces are neither listed nor written", async () => {
		const r = rig();
		const [whole, pieces] = await wholeThenPieces(r);
		await closed(r);
		const older = await listedRow(r, pieces);
		await restore(r, whole);
		const row = await rowOf(r, pieces);
		const before = paths(r.d);
		const second = await press(r, older);
		const after = paths(r.d);
		const shown = await r.boards.open(PATH);
		expect(drawnTwice(shown), "samples drawn by two strokes").toBe(0);
		expect(ids(shown)).toEqual(["a", "mine", "theirs"]);
		expect(row, "a list opened after the first Restore").toBeUndefined();
		expect(second, "the older list's button").toEqual({ replaced: false, reason: FIND_INK_WORDS.changed });
		expect(after, "nothing written").toEqual(before);
	});

	it("board open and already showing the whole line: its pieces are not drawn over it, now or at the next open", async () => {
		const r = rig();
		const [whole, pieces] = await wholeThenPieces(r);
		const older = await listedRow(r, pieces);
		await restore(r, whole);
		expect(await reloadLook(r)).toBe(true);
		expect(ids(r.boards.strokes(PATH)), "precondition: the board shows it").toEqual(["a", "mine", "theirs"]);
		const row = await rowOf(r, pieces);
		await press(r, older);
		await reloadLook(r);
		expect(drawnTwice(r.boards.strokes(PATH)), "samples drawn by two strokes").toBe(0);
		expect(row, "the board shows its ink").toBeUndefined();
		expect(ids(await reopened(r))).toEqual(["a", "mine", "theirs"]);
	});

	it("control: the board closed and opened between the two, the pieces are no row", async () => {
		const r = rig();
		const [whole, pieces] = await wholeThenPieces(r);
		await restore(r, whole);
		await reopened(r);
		expect(await rowOf(r, pieces)).toBeUndefined();
		expect(ids(await reopened(r))).toEqual(["a", "mine", "theirs"]);
	});

	it("board closed, the pieces then the whole line: the pieces stay as they are, and the part the other device rubbed out does not come back", async () => {
		const r = rig();
		const [whole, pieces] = await wholeThenPieces(r);
		await closed(r);
		const older = await listedRow(r, whole);
		await restore(r, pieces);
		const row = await rowOf(r, whole);
		const second = await press(r, older);
		const shown = await r.boards.open(PATH);
		expect(drawnTwice(shown), "samples drawn by two strokes").toBe(0);
		expect(ids(shown)).toEqual(["a", "mine", "piece-1", "piece-2"]);
		expect(row).toBeUndefined();
		expect(second).toEqual({ replaced: false, reason: FIND_INK_WORDS.changed });
	});

	it("the board opened, and its ink files joined, while the second Restore reads them: the line is drawn once", async () => {
		const r = rig();
		const [whole, pieces] = await wholeThenPieces(r);
		await closed(r);
		const older = await listedRow(r, pieces);
		await restore(r, whole);
		const files = (await r.pages.listIds("")).map((id) => `${F}/${id}.json`);
		expect(files, "precondition: the board's own file and the one Restore made").toHaveLength(2);
		const read = r.d.read.bind(r.d);
		let opened = false;
		vi.spyOn(r.d, "read").mockImplementation(async (path) => {
			const text = await read(path);
			if (!opened && files.includes(path)) {
				opened = true;
				await r.boards.open(PATH);
			}
			return text;
		});
		await press(r, older);
		expect(opened, "precondition: the board opened between the reads").toBe(true);
		await reloadLook(r);
		const shown = await reopened(r);
		expect(drawnTwice(shown), "samples drawn by two strokes").toBe(0);
		expect(ids(shown)).toEqual(["a", "mine", "theirs"]);
	});

	it.each([["closed", false], ["open", true]])("two copies with no erase marks, a stroke whole in the first and cut in the second, the board %s: the whole stroke alone is drawn", async (_what, open) => {
		const long = { ...line("long"), createdAt: 9010 };
		const r = rig();
		const first = await twoDevicesDraw(r, pageText(BOARD, [], boardPage([], { strokes: [stroke("a"), stroke("theirs", 15), long] })));
		r.d.externalWrite(LATER, pageText(BOARD, [], boardPage([], { strokes: [stroke("a"), stroke("theirs", 15), ...cut(long)] })));
		if (!open) await closed(r);
		const older = await listedRow(r, LATER);
		await restore(r, first);
		if (open) await reloadLook(r);
		await press(r, older);
		const shown = await reopened(r);
		expect(drawnTwice(shown), "samples drawn by two strokes").toBe(0);
		expect(ids(shown)).toEqual(["a", "long", "mine", "theirs"]);
	});

	it("one stroke at two places in the two copies: it stays where the first Restore put it, and the second place is not added", async () => {
		const r = rig();
		const first = await twoDevicesDraw(r);
		r.d.externalWrite(LATER, pageText(BOARD, [], boardPage([], { strokes: [stroke("a"), stroke("theirs", 300)] })));
		await closed(r);
		const older = await listedRow(r, LATER);
		await restore(r, first);
		await press(r, older);
		const shown = await r.boards.open(PATH);
		expect(shown.filter((s) => s.id.startsWith("theirs")).map((s) => [s.id, s.points[0]!.x])).toEqual([["theirs", 15]]);
		expect(ids(shown)).toEqual(["a", "mine", "theirs"]);
	});

	it("control: two copies alike, the stroke is drawn once and the board's ink is one file again", async () => {
		const r = rig();
		const first = await twoDevicesDraw(r, await theirFile([stroke("a"), theirLine()]));
		r.d.externalWrite(LATER, await r.d.read(first));
		await closed(r);
		const older = await listedRow(r, LATER);
		await restore(r, first);
		await press(r, older);
		const shown = await r.boards.open(PATH);
		expect(drawnTwice(shown)).toBe(0);
		expect(ids(shown)).toEqual(["a", "mine", "theirs"]);
		expect(await r.pages.listIds("")).toEqual([BOARD]);
	});

	it.each([["closed", false], ["open", true]])("the card their ink is tied to moved between the copies, the board %s: the board opens unlocked and saves a new stroke", async (_what, open) => {
		const record = (dx: number, strokeIds: string[]) => ({ v: 2 as const, id: "att-1", strokeIds, target: { kind: "card" as const, card: "card-1" }, ref: { x: 3, y: 4 }, shown: { dx, dy: 6 } });
		const r = rig();
		const first = await twoDevicesDraw(r, pageText(BOARD, [], boardPage(["a", "theirs"], { attachments: [cardAttachmentData(record(5, ["theirs"]))] })));
		r.d.externalWrite(LATER, pageText(BOARD, [], boardPage([], { strokes: [stroke("a"), stroke("theirs", 15), stroke("more", 90)], attachments: [cardAttachmentData(record(80, ["theirs", "more"]))] })));
		if (!open) await closed(r);
		await restore(r, first);
		if (open) await reloadLook(r);
		await restore(r, LATER);
		if (open) await reloadLook(r);
		if (open) await reopened(r);
		else await r.boards.open(PATH);
		expect(r.boards.locked(PATH), "the board is locked").toBe(false);
		expect(ids(r.boards.strokes(PATH))).toEqual(["a", "mine", "more", "theirs"]);
		expect(r.boards.cardGroups(PATH), "one place for the card's ink").toEqual([record(5, ["theirs"])]);
		r.boards.commit(PATH, [...r.boards.strokes(PATH), stroke("after", 120)]);
		expect(ids(await reopened(r)), "the new stroke is saved").toEqual(["a", "after", "mine", "more", "theirs"]);
	});

	it("a file whose claim was let go on purpose is not the board's: ink only it holds has Restore. Claimed again, its ink and its erases are the board's", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r, pageText(BOARD, [], boardPage([], { strokes: [stroke("a"), stroke("theirs", 15), stroke("rubbed", 200)] })));
		const text = await theirFile([stroke("theirs", 15), stroke("rubbed", 200)], [stroke("theirs", 15)], ["rubbed"]);
		r.d.externalWrite(`${F}/${OTHER}.json`, text.replaceAll(BOARD, OTHER));
		r.released[OTHER] = true;
		await closed(r);
		expect(await rowOf(r, copy), "let go").toMatchObject({ canPutBack: true });
		r.owners[OTHER] = PATH;
		expect(await rowOf(r, copy), "claimed again, still marked as once let go").toBeUndefined();
		delete r.owners[OTHER];
		await restore(r, copy);
		expect(ids(await r.boards.open(PATH))).toEqual(["a", "mine", "rubbed", "theirs"]);
	});

	it("a file the board let go to the ink trash is no row when the board holds its ink in two files", async () => {
		const r = rig();
		await twoDevicesDraw(r);
		await closed(r);
		r.d.externalWrite(`${F}/${OTHER}.json`, pageText(OTHER, [], boardPage(["theirs"])));
		const used = `${F}/trash/0b6f1d2e-0000-4000-8000-00000000c001.board-4000.json`;
		r.d.externalWrite(used, pageText("0b6f1d2e-0000-4000-8000-00000000c001.board", [], boardPage(["a", "theirs"])));
		expect(await rowOf(r, used)).toBeUndefined();
	});

	it.each([
		["one the board claims, cut short", (text: string) => text.slice(0, 200), PATH],
		["one no owner claims, from a newer version, that names the board", (text: string) => text.replace(/"schemaVersion":\s*\d+/, '"schemaVersion":99'), null],
	])("another ink file of the board cannot be read whole (%s): its copies stay listed with no Restore, and an older list's button writes nothing", async (_what, spoil, owner) => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		const older = await listedRow(r, copy);
		r.d.externalWrite(`${F}/${OTHER}.json`, spoil(pageText(OTHER, [], boardPage(["elsewhere"]))));
		if (owner !== null) r.owners[OTHER] = owner;
		const row = await rowOf(r, copy);
		expect(row).toMatchObject({ readable: true, canPutBack: false });
		expect(rowName(row!)).toBe("Plan.canvas");
		expect(rowLine(row!)).toBe("2 strokes");
		const before = paths(r.d);
		expect(await press(r, older)).toEqual({ replaced: false, reason: REPLACE_WORDS.notFinished });
		expect(paths(r.d)).toEqual(before);
	});

	it("an ink file of another board that cannot be read whole, standing or gone, does not hold this board's copies back", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		r.d.externalWrite(`${F}/${OTHER}.json`, pageText(OTHER, [], boardPage(["elsewhere"])).replace(/"schemaVersion":\s*\d+/, '"schemaVersion":99'));
		r.owners[OTHER] = "Boards/Gone.canvas";
		expect(await rowOf(r, copy), "its board is gone").toMatchObject({ canPutBack: true });
		r.d.externalWrite("Boards/Gone.canvas", "{}");
		await restore(r, copy);
		expect(ids(await r.boards.open(PATH))).toEqual(["a", "mine", "theirs"]);
	});

	it("a file no owner claims that names another board is not this board's: ink it holds too is still brought back here", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		r.d.externalWrite(`${F}/${OTHER}.json`, pageText(OTHER, [], boardPage(["a", "theirs"], { boardPaths: ["Boards/Other.canvas"] })));
		await restore(r, copy);
		expect(ids(await r.boards.open(PATH))).toEqual(["a", "mine", "theirs"]);
	});

	it("the list reads each of the board's ink files once, however many copies it compares", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		const copies = [copy, LATER, `${F}/${BOARD}.flush-conflict-1700000000001.json`];
		for (const path of copies.slice(1)) r.d.externalWrite(path, await r.d.read(copy));
		const second = `${F}/${OTHER}.json`;
		r.d.externalWrite(second, pageText(OTHER, [], boardPage([], { strokes: [stroke("elsewhere", 300)] })));
		const read = vi.spyOn(r.d, "read");
		const listed = (await runFind(r.d, FOLDERS, r.look)).rows.map((row) => row.path);
		expect(listed.sort()).toEqual([...copies].sort());
		const reads = read.mock.calls.map(([path]) => path);
		expect([LIVE, second].map((path) => reads.filter((p) => p === path).length)).toEqual([1, 1]);
	});
});

const RENAMED = "Boards/Renamed.canvas";

async function rename(r: Rig): Promise<void> {
	r.d.externalWrite(RENAMED, "{}");
	await r.d.remove(PATH);
	r.boards.renamed(PATH, RENAMED);
}

function atNewFile(r: Rig, then: () => Promise<void>): () => void {
	const write = r.d.write.bind(r.d);
	const spy = vi.spyOn(r.d, "write").mockImplementation(async (path, data) => {
		if (path.includes(".board") && !path.includes(BOARD)) await then();
		return write(path, data);
	});
	return () => spy.mockRestore();
}

describe("a board's kept copy restored: its ink is the board's from then on", () => {
	it("the board closed, renamed before it is opened: its ink is there, and a new board at its old name shows none of it", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		await restore(r, copy);
		await rename(r);
		r.d.externalWrite(PATH, "{ }");
		const fresh = ids(await r.boards.open(PATH));
		expect(ids(await r.boards.open(RENAMED)), "the renamed board").toEqual(["a", "mine", "theirs"]);
		expect(fresh, "the new board at the old name").toEqual([]);
	});

	it("the board open, renamed before it looks at the ink folder: its next look shows the ink, though that look lists no folder", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await restore(r, copy);
		await rename(r);
		await vi.advanceTimersByTimeAsync(2000);
		await r.boards.reloadOpen(r.pages, false);
		expect(ids(r.boards.strokes(RENAMED))).toEqual(["a", "mine", "theirs"]);
		r.d.externalWrite(PATH, "{ }");
		expect(ids(await r.boards.open(PATH)), "a new board at the old name").toEqual([]);
	});

	it("control: opened and closed, then renamed", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		await restore(r, copy);
		await r.boards.open(PATH);
		await closed(r);
		await rename(r);
		expect(ids(await r.boards.open(RENAMED))).toEqual(["a", "mine", "theirs"]);
	});

	it("the board renamed while Restore writes the file: its ink goes along", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		let renames = 0;
		const undo = atNewFile(r, async () => {
			if (renames++ === 0) await rename(r);
		});
		await restore(r, copy);
		undo();
		expect(renames, "precondition: renamed during the write").toBeGreaterThan(0);
		expect(ids(await r.boards.open(RENAMED))).toEqual(["a", "mine", "theirs"]);
		r.d.externalWrite(PATH, "{ }");
		expect(ids(await r.boards.open(PATH)), "a new board at the old name").toEqual([]);
	});

	it("the board deleted before it is opened: all its ink goes to the ink trash and stays listed, and a new board at its name shows none of it", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		await restore(r, copy);
		const files = await r.pages.listIds("");
		expect(files, "precondition: the board's own file and the one Restore made").toHaveLength(2);
		await r.d.remove(PATH);
		r.boards.deleted(PATH);
		await settle();
		expect(await r.pages.listIds(""), "left in the ink folder").toEqual([]);
		const rows = (await runFind(r.d, FOLDERS, r.look)).rows;
		expect(rows.map((row) => [row.where, row.pageId]).sort(), "listed").toEqual(files.map((id) => ["trash", id]).sort());
		r.d.externalWrite(PATH, "{ }");
		expect(ids(await r.boards.open(PATH))).toEqual([]);
	});

	it("control: a delete of the board undone at once, and the board opens with all its ink", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		await restore(r, copy);
		await r.d.remove(PATH);
		r.boards.deleted(PATH);
		await vi.advanceTimersByTimeAsync(2000);
		r.d.externalWrite(PATH, "{}");
		r.boards.created(PATH);
		await settle();
		expect(ids(await r.boards.open(PATH))).toEqual(["a", "mine", "theirs"]);
	});

	it("the board claims the new ink, and the claim is saved once, after the file is there", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		await restore(r, copy);
		const added = (await r.pages.listIds("")).filter((id) => id !== BOARD);
		expect(added).toHaveLength(1);
		expect(r.owners).toEqual({ [BOARD]: PATH, [added[0]!]: PATH });
		expect(r.saves.map((s) => s.owners)).toEqual([r.owners]);
		expect(r.saves[0]!.files).toContain(`${F}/${added[0]!}.json`);
	});

	it.each([["", false], [", the board renamed meanwhile", true]])("the disk refuses the file%s: Restore says it did not finish, no claim is left, and the copy stays", async (_what, renamed) => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		const row = await listedRow(r, copy);
		let tries = 0;
		const undo = atNewFile(r, async () => {
			if (tries++ === 0 && renamed) await rename(r);
			throw new Error("the disk is full");
		});
		expect(await replaceRow(row, r.host)).toEqual({ replaced: false, reason: REPLACE_WORDS.notFinished });
		expect(tries, "precondition: the write was tried").toBeGreaterThan(0);
		expect(r.owners).toEqual({ [BOARD]: renamed ? RENAMED : PATH });
		expect(r.saves.map((s) => s.owners), "nor in a later settings file").toEqual([r.owners]);
		expect(paths(r.d)).toContain(copy);
		undo();
	});

	it("the save throws: Restore says it did not finish, and no claim is left", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		const row = await listedRow(r, copy);
		vi.spyOn(r.pages, "saveNow").mockRejectedValue(new Error("no ink folder"));
		expect(await replaceRow(row, r.host)).toEqual({ replaced: false, reason: REPLACE_WORDS.notFinished });
		expect(r.owners).toEqual({ [BOARD]: PATH });
	});

	it("a file the disk refused at first and took later: the board draws each stroke once", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		await closed(r);
		const row = await listedRow(r, copy);
		const undo = atNewFile(r, () => Promise.reject(new Error("the disk is full")));
		await press(r, row);
		undo();
		await settle();
		await r.pages.flush();
		const again = await rowOf(r, copy);
		if (again?.canPutBack) await press(r, again);
		expect(ids(await r.boards.open(PATH))).toEqual(["a", "mine", "theirs"]);
		expect(ids(await reopened(r))).toEqual(["a", "mine", "theirs"]);
	});

	it("an erase on the board that will not save: Restore says it did not finish and writes nothing, and once it saves Restore works", async () => {
		const r = rig();
		const copy = await twoDevicesDraw(r);
		const row = await listedRow(r, copy);
		erase(r, "a");
		const write = r.d.write.bind(r.d);
		const spy = vi.spyOn(r.d, "write").mockImplementation((path, data) => (path.includes(BOARD) ? Promise.reject(new Error("the disk is full")) : write(path, data)));
		expect(await replaceRow(row, r.host)).toEqual({ replaced: false, reason: REPLACE_WORDS.notFinished });
		expect(await r.pages.listIds(""), "no new ink file").toEqual([BOARD]);
		expect(r.owners).toEqual({ [BOARD]: PATH });
		spy.mockRestore();
		await settle();
		await restore(r, copy);
		expect(ids(await reopened(r))).toEqual(["mine", "theirs"]);
	});

	it("the plugin hands Restore the owners in its settings now, and saves the settings", () => {
		const saveSettingsNow = vi.fn();
		const plugin = { app: { vault: { adapter: {} } }, store: {}, settings: { boardOwners: { "one.board": PATH } as Record<string, string> }, saveSettingsNow };
		const host = replaceHostFor(plugin as never, lookups({}));
		expect(host.boardOwners).toBeTypeOf("function");
		plugin.settings = { boardOwners: { "two.board": PATH } };
		host.boardOwners!().rows["three.board"] = PATH;
		expect(plugin.settings.boardOwners).toEqual({ "two.board": PATH, "three.board": PATH });
		expect(saveSettingsNow).not.toHaveBeenCalled();
		host.boardOwners!().save();
		expect(saveSettingsNow).toHaveBeenCalledTimes(1);
	});
});
