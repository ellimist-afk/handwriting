import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { beginBlockRead, bindBlockPermission, changeBlockStrokes, finishBlockRead, setBlockSaves } from "../blocks/BlockInkSession";
import { BLOCK_1 } from "../blocks/blockDuplicateMoveRig.test.util";
import { inlineInk } from "../inline/InkOverlay";
import { emptyPage, parsePage, serializePage, type PageData } from "../model/PageData";
import { A, B, BROKEN, NOTE_FILE, SHARED, THIRD, WITH_ID, pastEveryTimer, setUpStart, shown, start, tearDownStart, type Start } from "./unreadNoteRig.test.util";

beforeEach(() => {
	setUpStart();
	vi.useFakeTimers();
});
afterEach(tearDownStart);

const CAP_MS = 3_000;
const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const later = (ms: number): Promise<void> => new Promise((done) => void window.setTimeout(done, ms));

function strokeAt(id: string, x: number): InkStroke {
	const points = [{ x, y: 10, pressure: 0.5, t: 0 }, { x: x + 10, y: 20, pressure: 0.5, t: 8 }];
	return { id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
}

const KINDS: Record<string, { path: string; ready: (r: Start) => void }> = {
	"a copy Obsidian has not read": { path: B, ready: (r) => (r.reads(A), r.resolved()) },
	"a copy that waits to know whose page it is": { path: B, ready: (r) => r.reads(B) },
	"a note whose ink file is damaged": {
		path: A,
		ready: (r) => (r.fake.externalWrite(NOTE_FILE, "{ this is no page"), r.reads(A), r.reads(B), r.resolved()),
	},
};
const DONE_AT_HIDE = ["a copy Obsidian has not read", "a note whose ink file is damaged"];

async function pen(r: Start, path: string, id: string, x: number): Promise<void> {
	if (!r.panes.includes(path)) r.panes.push(path);
	void inlineInk.ensureLoaded(path).catch(() => undefined);
	await wait(1);
	inlineInk.commitGesture(path, [strokeAt(id, x)]);
	expect(shown(path), "premise: the stroke is on the note").toContain(id);
}

async function drawnOn(kind: string): Promise<{ r: Start; path: string }> {
	const { path, ready } = KINDS[kind]!, r = start({ [A]: WITH_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
	ready(r);
	await wait(6_000);
	await pen(r, path, "late", 60);
	await wait(4_000);
	expect(whole(r.fake.files, "late"), "premise: in no file").toEqual([]);
	return { r, path };
}

function whole(files: Map<string, string>, id: string): string[][] {
	return [...files].filter(([path, text]) => /^\.handwriting\/[^/]+\.json$/.test(path) && text.includes(`"${id}"`))
		.map(([path, text]) => parsePage(text, path.slice(".handwriting/".length, -".json".length)).data.strokes.map((s) => s.id));
}

function ownWrites(r: Start, turn: (write: () => Promise<void>) => Promise<void>, count = 1): { sent: number } {
	const write = r.fake.write.bind(r.fake), seen = { sent: 0 };
	r.fake.write = (path, data) => {
		if (!/^\.handwriting\/[^/]+\.json$/.test(path) || path === NOTE_FILE || seen.sent++ >= count) return write(path, data);
		return turn(() => write(path, data));
	};
	return seen;
}

interface Closed {
	tasks: number;
	held: number;
	files: Map<string, string>;
}

async function quit(r: Start): Promise<Closed> {
	const tasks: (() => Promise<void>)[] = [], from = Date.now();
	r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
	const end: Closed = { tasks: tasks.length, held: 0, files: new Map(r.fake.files) };
	if (tasks.length === 0) return end;
	const all = Promise.all(tasks.map((task) => task())).then(() => {
		end.held = Date.now() - from;
		end.files = new Map(r.fake.files);
	});
	await pastEveryTimer();
	await all;
	return end;
}

describe.each(Object.keys(KINDS))("%s, drawn on, Obsidian put away, then closed with the hide's write still on its way", (kind) => {
	it.each([0, 1, 5])("%i ms later: the stroke is in a file when the window goes, and the window goes once it is", async (gap) => {
		const { r } = await drawnOn(kind);
		const own = ownWrites(r, async (write) => {
			await later(400);
			await write();
		});
		r.plugin.flushOnHide();
		await wait(gap);
		expect(own.sent, "premise: the hide has sent its page").toBe(1);
		expect(whole(r.fake.files, "late"), "premise: not landed").toEqual([]);
		const end = await quit(r);
		expect(whole(end.files, "late").length).toBeGreaterThan(0);
		expect(end.held).toBeLessThan(1_000);
	});

	it("and that write fails: the stroke is in a file when the window goes", async () => {
		const { r } = await drawnOn(kind);
		ownWrites(r, async () => {
			await later(400);
			throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
		});
		r.plugin.flushOnHide();
		await wait(1);
		const end = await quit(r);
		expect(whole(end.files, "late").length).toBeGreaterThan(0);
		expect(end.held).toBeLessThan(CAP_MS);
	});

	it("over a disk that does one step at a time, other steps in front: the stroke is in a file when the window goes", async () => {
		const table: string[] = [], lost: string[] = [];
		for (const ms of [1, 10, 40, 90]) {
			for (const before of [0, 10]) {
				for (const gap of [0, 20, 100, 300, 1_000]) {
					const { r } = await drawnOn(kind);
					oneStepAtATime(r, ms, before);
					r.plugin.flushOnHide();
					await wait(gap);
					const end = await quit(r), line = `${ms} ms a step, ${before} steps in front, closed ${gap} ms later: held ${end.held} ms`;
					table.push(line);
					if (whole(end.files, "late").length === 0) lost.push(line);
					tearDownStart();
					setUpStart();
				}
			}
		}
		console.log(`${kind}\n${table.join("\n")}`);
		expect(lost).toEqual([]);
	}, 60_000);
});

function oneStepAtATime(r: Start, ms: number, before: number): void {
	let turn: Promise<unknown> = Promise.resolve();
	const queue = <T>(step: () => Promise<T>): Promise<T> => {
		const mine = turn.then(() => later(ms)).then(step);
		turn = mine.catch(() => undefined);
		return mine;
	};
	const vault = r.plugin.app.vault as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
	const disk = r.fake as unknown as typeof vault;
	for (const [on, names] of [[disk, ["exists", "read", "write", "rename", "remove", "stat", "mkdir"]], [vault, ["cachedRead", "read", "process"]]] as const) {
		for (const name of names) {
			const step = on[name]!.bind(on);
			on[name] = (...args) => queue(() => step(...args));
		}
	}
	for (let i = 0; i < before; i++) void queue(async () => {});
}

it.each(DONE_AT_HIDE)("%s: closed once the hide's write has landed, the window is not held", async (kind) => {
	const { r } = await drawnOn(kind);
	r.plugin.flushOnHide();
	await wait(5_000);
	expect(whole(r.fake.files, "late"), "premise: landed").toEqual([["late"]]);
	r.plugin.settingsDirty = false;
	expect((await quit(r)).tasks).toBe(0);
});

it("nothing drawn, Obsidian put away and closed at once: the window is not held", async () => {
	const r = start({ [A]: WITH_ID, [B]: WITH_ID }, { owners: { [SHARED]: A } });
	r.reads(A);
	r.reads(B);
	r.resolved();
	await inlineInk.ensureLoaded(A);
	await wait(6_000);
	r.plugin.flushOnHide();
	r.plugin.settingsDirty = false;
	expect((await quit(r)).tasks).toBe(0);
});

it("put away twice, more drawn in between, then closed: one page of its own with both strokes", async () => {
	const { r, path } = await drawnOn("a copy Obsidian has not read");
	const own = ownWrites(r, async (write) => {
		await later(400);
		await write();
	}, 2);
	r.plugin.flushOnHide();
	await wait(5);
	await pen(r, path, "later", 90);
	r.plugin.flushOnHide();
	await wait(1);
	expect(own.sent, "premise: both hides have sent the page").toBe(2);
	const end = await quit(r);
	expect(whole(end.files, "late")).toEqual([["late", "later"]]);
	expect(end.held).toBeLessThan(CAP_MS);
});

async function threeNotes(turn: (write: () => Promise<void>) => Promise<void>): Promise<{ r: Start; saved: number[]; from: number }> {
	const r = start({ [A]: WITH_ID, [B]: WITH_ID, [THIRD]: BROKEN }, { owners: { [SHARED]: A } });
	r.reads(A);
	r.reads(THIRD);
	r.resolved();
	await wait(6_000);
	await pen(r, B, "late", 60);
	await wait(4_000);
	const own = ownWrites(r, turn);
	r.plugin.flushOnHide();
	expect(own.sent, "premise: the hide has sent its page").toBe(1);
	await wait(100);
	await pen(r, A, "queued", 90);
	await pen(r, THIRD, "kept", 120);
	const from = Date.now(), saved: number[] = [];
	r.plugin.flushSettings = async () => {
		await later(100);
		saved.push(Date.now() - from);
		r.plugin.settingsDirty = false;
	};
	return { r, saved, from };
}

it("the hide's write never answers: ink on two other notes is saved, the settings too, and the window goes in its time", async () => {
	const { r, saved } = await threeNotes(() => new Promise<void>(() => {}));
	const end = await quit(r);
	expect(whole(end.files, "late"), "premise: it never answered").toEqual([]);
	expect(whole(end.files, "queued")).toEqual([["orig", "queued"]]);
	expect(whole(end.files, "kept")).toEqual([["kept"]]);
	expect(saved, "the settings are saved once").toHaveLength(1);
	expect(saved[0], "before the window goes").toBeLessThan(end.held);
	expect(end.held).toBeLessThanOrEqual(CAP_MS);
});

it("the hide's write is slow, and ink on two other notes lands only 2.7 s into the close: all of it is in its file, the settings are saved, and the window goes once it is", async () => {
	let lands = Infinity;
	const { r, saved, from } = await threeNotes(async (write) => {
		await later(2_600);
		await write();
	});
	lands = from + 2_700;
	const rename = r.fake.rename.bind(r.fake);
	r.fake.rename = async (path, to) => {
		if (/^\.handwriting\/[^/]+\.json$/.test(to)) await later(Math.max(0, lands - Date.now()));
		await rename(path, to);
	};
	const end = await quit(r);
	expect(whole(end.files, "queued")).toEqual([["orig", "queued"]]);
	expect(whole(end.files, "kept")).toEqual([["kept"]]);
	expect(whole(end.files, "late")).toEqual([["late"]]);
	expect(saved, "the settings are saved once").toHaveLength(1);
	expect(end.held).toBeGreaterThanOrEqual(2_700);
	expect(end.held).toBeLessThan(CAP_MS);
});

it.each([0, 1, 5])("a handwriting block's stroke that waits on a read, put away, closed %i ms later with the pair on its way: both files are there when the window goes", async (gap) => {
	const r = start({ [A]: WITH_ID }, { owners: { [SHARED]: A } });
	r.reads(A);
	r.resolved();
	await wait(6_000);
	const keep = (id: string, page: PageData, base: PageData): Promise<boolean> => r.plugin.store.keepWaitingBlock(id, page, base);
	setBlockSaves(r.plugin.store);
	bindBlockPermission(() => true);
	try {
		const page: PageData = { ...emptyPage(BLOCK_1), surface: "block", blockBox: { width: 600, height: 120 }, strokes: [strokeAt("inblock", 40)] };
		r.fake.externalWrite(`.handwriting/${BLOCK_1}.json`, serializePage(page));
		finishBlockRead(BLOCK_1, beginBlockRead(BLOCK_1, undefined, undefined, keep), (await r.plugin.store.load(BLOCK_1))!.data as PageData);
		beginBlockRead(BLOCK_1, undefined, undefined, keep);
		expect(changeBlockStrokes(BLOCK_1, (list) => [...list, strokeAt("late", 60)], undefined, 24, 1000), "premise: drawn").not.toBeNull();
		const write = r.fake.write.bind(r.fake);
		r.fake.write = async (path, data) => {
			await later(400);
			await write(path, data);
		};
		r.plugin.flushOnHide();
		await wait(gap);
		const end = await quit(r);
		const pair = [...end.files.keys()].filter((path) => path.startsWith(`.handwriting/${BLOCK_1}.conflict-external-`)).map((path) => path.replace(/^.*-/, "")).sort();
		expect(pair).toEqual(["incoming.json", "outgoing.json"]);
		expect(end.held).toBeLessThan(CAP_MS);
	} finally {
		setBlockSaves(null);
	}
});
