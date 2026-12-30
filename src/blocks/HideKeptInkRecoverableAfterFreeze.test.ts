import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { parseMarkdownPage } from "../model/MarkdownPage";
import { newPageId, parsePage, serializePage } from "../model/PageData";
import { PageStore } from "../persistence/PageStore";
import { findInkOffPage } from "../recover/FindInk";
import { canRecover, recoverRow } from "../recover/RecoverInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { recoverRig } from "../../test/recover/recoverHarness";
import { A, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const NOTE_FILE = `.handwriting/${SHARED}.json`;

beforeEach(setUpRig);
afterEach(tearDownRig);

function draw(sample: InkStroke, id: string, at: number): InkStroke {
	const points = sample.points.map((p) => ({ ...p, x: p.x + at }));
	const stroke = { ...sample, id, points, bbox: computeBBox(points, sample.width * 2) };
	inlineInk.commitGesture(A, [stroke]);
	expect(inlineInk.strokes(A), "precondition: the stroke is on the note").toContainEqual(stroke);
	return stroke;
}

async function held(): Promise<{ r: Rig; sample: InkStroke }> {
	const r = rig([A]);
	const sample = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data.strokes[0]!;
	r.plugin.pageIdWatchReady = false;
	await inlineInk.ensureLoaded(A);
	return { r, sample };
}

async function unread(): Promise<{ r: Rig; sample: InkStroke }> {
	const r = rig([A]);
	const sample = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data.strokes[0]!;
	const read = r.fake.read.bind(r.fake);
	r.fake.read = async (path: string) => {
		if (path === NOTE_FILE) throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: "EBUSY" });
		return read(path);
	};
	await inlineInk.ensureLoaded(A);
	return { r, sample };
}

async function recoverableAfterFreeze(r: Rig, strokes: InkStroke[]): Promise<void> {
	const noteBytes = r.fake.files.get(NOTE_FILE);
	r.plugin.flushOnHide();
	await newNoteFromFrozenDisk(r, strokes, noteBytes);
}

async function newNoteFromFrozenDisk(r: Rig, strokes: InkStroke[], noteBytes: string | undefined): Promise<void> {
	const disk = new ListingAdapter();
	for (const dir of r.fake.dirs) disk.dirs.add(dir);
	for (const [path, text] of r.fake.files) disk.externalWrite(path, text);
	const notes: Record<string, string[]> = {};
	for (const [path, text] of r.texts) {
		disk.externalWrite(path, text);
		const id = parseMarkdownPage(text).pageId;
		if (id) (notes[id] ??= []).push(path);
	}
	expect(disk.files.get(NOTE_FILE), "the note's own ink file is not written by the hide").toBe(noteBytes);
	const { host, store } = recoverRig(disk, ".handwriting", Date.now, { notes });
	const found = await findInkOffPage(disk, store.inkFolders(), host.lookups);
	expect(found.ready, "Find Ink read the frozen disk").toBe(true);
	const ids = strokes.map((s) => s.id);
	const rows = found.rows.filter((row) => row.pageId !== SHARED && ids.some((id) => (disk.files.get(row.path) ?? "").includes(`"${id}"`)));
	expect(rows.length, "Find Ink lists the kept strokes").toBeGreaterThan(0);
	const row = rows[0]!;
	expect(row, "a whole page no note names, not an unfinished save").toMatchObject({ kind: "live", notes: [], readable: true });
	expect(canRecover(row), "the row has New note").toBe(true);
	const kept = parsePage(disk.files.get(row.path)!, row.pageId!).data;
	expect(kept.strokes.map((s) => s.id), "the page holds every kept stroke").toEqual(expect.arrayContaining(ids));
	const made = await recoverRow(row, { ...host, store, newPageId });
	if (!made.recovered) throw new Error(`New note did not make a note: ${made.reason}`);
	const id = parseMarkdownPage(await disk.read(made.path)).pageId!;
	expect(id, "the new note has an id of its own").not.toBe(row.pageId);
	const back = await new PageStore({ vault: { adapter: disk } } as never).load(id);
	expect(back?.damaged, "the new note's ink reads").toBeFalsy();
	expect(serializePage(back!.data), "New note brings the strokes back byte for byte").toBe(serializePage({ ...kept, pageId: id }));
	for (const s of strokes) expect(JSON.stringify(back!.data.strokes.find((t) => t.id === s.id)), "each stroke as drawn").toBe(JSON.stringify(s));
	await pastEveryTimer();
}

it("a held note: after a hide and a freeze, Find Ink gives New note for the held strokes, and it brings them back", async () => {
	const { r, sample } = await held();
	const s = draw(sample, "held-frozen", 30);
	await recoverableAfterFreeze(r, [s]);
});

it("a note whose ink file read throws: after a hide and a freeze, Find Ink gives New note for its strokes, and it brings them back", async () => {
	const { r, sample } = await unread();
	const s = draw(sample, "unread-frozen", 30);
	await pastEveryTimer();
	await recoverableAfterFreeze(r, [s]);
});

it("guard: a hide, a new stroke, then a hide and a quit: one page of its own holds both strokes, with no copy beside it", async () => {
	const { r, sample } = await unread();
	const first = draw(sample, "unread-first", 30);
	await pastEveryTimer();
	r.plugin.flushOnHide();
	await pastEveryTimer();
	const second = draw(sample, "unread-second", 60);
	await pastEveryTimer();
	r.plugin.flushOnHide();
	await pastEveryTimer();
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	const all = Promise.all(tasks.map((run) => run()));
	await pastEveryTimer();
	await all;
	const holding = [...r.fake.files].filter(([path, text]) => path !== NOTE_FILE && (text.includes(`"${first.id}"`) || text.includes(`"${second.id}"`)));
	expect(holding.length, "one file holds the strokes").toBe(1);
	const [path, text] = holding[0]!;
	expect(path.endsWith(".json") && !path.includes(".conflict"), "a page, not a copy").toBe(true);
	const page = JSON.parse(text) as { pageId: string };
	expect(parsePage(text, page.pageId).data.strokes.map((s) => s.id)).toEqual(expect.arrayContaining([first.id, second.id]));
});

function ofNote(path: string): boolean {
	return path.startsWith(`.handwriting/${SHARED}`);
}

async function turns(): Promise<void> {
	for (let i = 0; i < 200; i++) await Promise.resolve();
}

function holding(r: Rig, strokes: InkStroke[]): Array<[string, string]> {
	return [...r.fake.files].filter(([path, text]) => !ofNote(path) && strokes.some((s) => text.includes(`"${s.id}"`)));
}

async function newestStaysAfterFailedWrite(r: Rig, sample: InkStroke, first: InkStroke): Promise<void> {
	let busy = true;
	const failed: string[] = [];
	const write = r.fake.write.bind(r.fake);
	r.fake.write = async (path: string, data: string) => {
		if (busy && !ofNote(path)) {
			failed.push(path);
			throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: "EBUSY" });
		}
		return write(path, data);
	};
	r.plugin.flushOnHide();
	await turns();
	expect(failed.length, "precondition: the first hide's write of the page failed").toBeGreaterThan(0);
	expect(failed[0]!.endsWith(".json"), "precondition: the first write that failed was the whole page").toBe(true);
	expect(holding(r, [first]), "precondition: the first hide's page is in no file").toEqual([]);
	const second = draw(sample, `${first.id}-second`, 60);
	await turns();
	busy = false;
	r.plugin.flushOnHide();
	await pastEveryTimer();
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	const all = Promise.all(tasks.map((run) => run()));
	await pastEveryTimer();
	await all;
	const files = holding(r, [first, second]);
	expect(files.length, "one file holds the strokes").toBe(1);
	const [path, text] = files[0]!;
	expect(path.endsWith(".json") && !path.includes(".conflict"), "a page, not a copy").toBe(true);
	const page = JSON.parse(text) as { pageId: string };
	expect(page.pageId, "a page of its own, not the note's").not.toBe(SHARED);
	const kept = parsePage(text, page.pageId).data.strokes;
	expect(kept.map((s) => s.id), "the page holds both strokes").toEqual(expect.arrayContaining([first.id, second.id]));
	for (const s of [first, second]) expect(JSON.stringify(kept.find((t) => t.id === s.id)), "each stroke as drawn").toBe(JSON.stringify(s));
}

it("a held note: the first hide's write fails, a new stroke, a second hide, every timer, a quit: the one page of its own holds both strokes", async () => {
	const { r, sample } = await held();
	await newestStaysAfterFailedWrite(r, sample, draw(sample, "held-failed", 30));
});

it("a note whose ink file read throws: the first hide's write fails, a new stroke, a second hide, every timer, a quit: the one page of its own holds both strokes", async () => {
	const { r, sample } = await unread();
	const first = draw(sample, "unread-failed", 30);
	await pastEveryTimer();
	await newestStaysAfterFailedWrite(r, sample, first);
});

type SlowWrite = { path: string; land: () => void; fail: () => void };

function slowWrites(r: Rig): { sent: SlowWrite[]; pageSends: () => string[] } {
	const write = r.fake.write.bind(r.fake);
	const sent: SlowWrite[] = [];
	r.fake.write = (path: string, data: string) =>
		new Promise<void>((resolve, reject) => {
			sent.push({
				path,
				land: () => void write(path, data).then(resolve, reject),
				fail: () => reject(Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: "EBUSY" })),
			});
		});
	return { sent, pageSends: () => sent.map((w) => w.path).filter((path) => !ofNote(path)) };
}

async function newestStaysWithSlowWrites(r: Rig, sample: InkStroke, first: InkStroke): Promise<void> {
	const noteBytes = r.fake.files.get(NOTE_FILE);
	const { sent, pageSends } = slowWrites(r);
	r.plugin.flushOnHide();
	await turns();
	expect(pageSends().length, "precondition: the first hide sent its page, and it has not landed").toBe(1);
	expect(ofNote(sent[0]!.path), "precondition: it was the first write sent").toBe(false);
	expect(holding(r, [first]), "precondition: no file holds the first stroke yet").toEqual([]);
	const second = draw(sample, `${first.id}-second`, 60);
	await turns();
	r.plugin.flushOnHide();
	expect(pageSends().length, "precondition: the second hide sent the newer page before the first landed").toBe(2);
	expect(new Set(pageSends()).size, "precondition: both are the same page").toBe(1);
	sent.shift()!.land();
	await turns();
	const atFreeze = sent.splice(0);
	for (const w of atFreeze) w.land();
	await newNoteFromFrozenDisk(r, [first, second], noteBytes);
	for (let i = 0; i < 40; i++) {
		for (const w of sent.splice(0)) w.land();
		await vi.advanceTimersByTimeAsync(2000);
	}
}

it("a held note: a second hide while the first hide's page is still on its way, then a freeze: Find Ink gives New note for both strokes", async () => {
	const { r, sample } = await held();
	await newestStaysWithSlowWrites(r, sample, draw(sample, "held-slow", 30));
});

it("a note whose ink file read throws: a second hide while the first hide's page is still on its way, then a freeze: Find Ink gives New note for both strokes", async () => {
	const { r, sample } = await unread();
	const first = draw(sample, "unread-slow", 30);
	await pastEveryTimer();
	await newestStaysWithSlowWrites(r, sample, first);
});

async function newestStaysAfterLateFailure(r: Rig, sample: InkStroke, first: InkStroke): Promise<void> {
	const { sent, pageSends } = slowWrites(r);
	r.plugin.flushOnHide();
	await turns();
	expect(pageSends().length, "precondition: the first hide sent its page, and it has not landed").toBe(1);
	expect(ofNote(sent[0]!.path), "precondition: it was the first write sent").toBe(false);
	const second = draw(sample, `${first.id}-second`, 60);
	await turns();
	r.plugin.flushOnHide();
	expect(pageSends().length, "precondition: the second hide sent the newer page before the first was heard of").toBe(2);
	sent.shift()!.fail();
	const landEveryWrite = async (): Promise<void> => {
		for (let i = 0; i < 40; i++) {
			for (const w of sent.splice(0)) w.land();
			await vi.advanceTimersByTimeAsync(2000);
		}
	};
	await landEveryWrite();
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	const all = Promise.all(tasks.map((run) => run()));
	await landEveryWrite();
	await all;
	const files = holding(r, [first, second]);
	expect(files.length, "one file holds the strokes").toBe(1);
	const [path, text] = files[0]!;
	expect(path.endsWith(".json") && !path.includes(".conflict"), "a page, not a copy").toBe(true);
	const page = JSON.parse(text) as { pageId: string };
	expect(page.pageId, "a page of its own, not the note's").not.toBe(SHARED);
	const kept = parsePage(text, page.pageId).data.strokes;
	expect(kept.map((s) => s.id), "the page holds both strokes").toEqual(expect.arrayContaining([first.id, second.id]));
	for (const s of [first, second]) expect(JSON.stringify(kept.find((t) => t.id === s.id)), "each stroke as drawn").toBe(JSON.stringify(s));
}

it("a held note: the first hide's write fails after a second hide sent the newer page, every timer, a quit: the one page of its own holds both strokes", async () => {
	const { r, sample } = await held();
	await newestStaysAfterLateFailure(r, sample, draw(sample, "held-late", 30));
});

it("a note whose ink file read throws: the first hide's write fails after a second hide sent the newer page, every timer, a quit: the one page of its own holds both strokes", async () => {
	const { r, sample } = await unread();
	const first = draw(sample, "unread-late", 30);
	await pastEveryTimer();
	await newestStaysAfterLateFailure(r, sample, first);
});
