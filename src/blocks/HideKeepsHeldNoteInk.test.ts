import { afterEach, beforeEach, expect, it } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { copySavePending } from "../inline/InlineInkStorePersist";
import { parsePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { findInkOffPage } from "../recover/FindInk";
import { canRecover } from "../recover/RecoverInk";
import { ListingAdapter } from "../../test/recover/findHarness";
import { A, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const NOTE_FILE = `.handwriting/${SHARED}.json`;
const GONE = "Gone.md";

beforeEach(setUpRig);
afterEach(() => {
	inlineInk.handleDelete(GONE);
	tearDownRig();
});

function draw(r: Rig, id: string, at: number): InkStroke {
	const sample = parsePage(r.fake.files.get(NOTE_FILE)!, SHARED).data.strokes[0]!;
	const points = sample.points.map((p) => ({ ...p, x: p.x + at }));
	const stroke = { ...sample, id, points, bbox: computeBBox(points, sample.width * 2) };
	inlineInk.commitGesture(A, [stroke]);
	expect(inlineInk.strokes(A), "precondition: the stroke is on the note").toContainEqual(stroke);
	return stroke;
}

async function beforeCount(): Promise<Rig> {
	const r = rig([A]);
	r.plugin.pageIdWatchReady = false;
	expect(r.plugin.settings.pageOwners[SHARED], "precondition: no owner row").toBeUndefined();
	await inlineInk.ensureLoaded(A);
	expect(inlineInk.pageIdOf(A)).toBe(SHARED);
	return r;
}

async function ownerUnread(): Promise<Rig> {
	const r = rig([A, GONE]);
	r.texts.set(GONE, "Body\n");
	r.plugin.settings.pageOwners[SHARED] = GONE;
	const cache = r.plugin.app.metadataCache;
	const byPath = cache.getCache, byFile = cache.getFileCache;
	cache.getCache = (path: string) => (path === GONE ? null : byPath(path));
	cache.getFileCache = (f: { path: string }) => (f.path === GONE ? null : byFile(f));
	let resolved: (() => void) | undefined;
	cache.on = (name: string, run: () => void) => {
		if (name === "resolved") resolved = run;
	};
	r.plugin.registerEvent = r.plugin.app.vault.on = () => {};
	r.plugin.app.workspace.layoutReady = true;
	r.plugin.onloadPageIdWatch();
	if (!r.plugin.pageIdWatchReady) resolved?.();
	expect(r.plugin.pageIdWatchReady, "precondition: the count ran").toBe(true);
	await inlineInk.ensureLoaded(A);
	expect(inlineInk.pageIdOf(A)).toBe(SHARED);
	return r;
}

function pageIn(text: string): PageData | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	const inner = raw && typeof raw === "object" && "flushBase" in raw ? (raw as Record<string, unknown>).page : raw;
	const id = (inner as { pageId?: unknown } | null)?.pageId;
	if (typeof id !== "string") return null;
	const parsed = parsePage(JSON.stringify(inner), id);
	return parsed.damaged ? null : parsed.data;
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

async function keptAtHide(r: Rig, strokes: InkStroke[]): Promise<void> {
	const bytes = r.fake.files.get(NOTE_FILE);
	expect(r.plugin.store.hasAnyQueuedWrite(), "precondition: the held ink is in no queue").toBe(false);
	expect(copySavePending(inlineInk), "precondition: the ink is held").toBe(true);
	const { disk, handed } = hideThenFreeze(r);
	const holding = [...handed].filter(([, text]) => strokes.every((s) => pageIn(text)?.strokes.some((t) => t.id === s.id)));
	expect(holding.length, "a write handed over at the hide holds the held strokes").toBeGreaterThan(0);
	expect(disk.files.get(NOTE_FILE), "the note's own page is not written by the hide").toBe(bytes);
	expect([...handed.keys()].filter((p) => p.startsWith(NOTE_FILE)), "nothing under the note's page name").toEqual([]);
	const id = pageIn(holding[0]![1])!.pageId;
	expect(id, "the held strokes are under an id of their own").not.toBe(SHARED);
	const cold = await new PageStore({ vault: { adapter: disk } } as never).load(id);
	const ids = cold?.data.strokes.map((s) => s.id) ?? [];
	for (const s of strokes) expect(ids, "a cold read finds the held stroke").toContain(s.id);
	await pastEveryTimer();
}

it("before the count, a note with no owner row: the held stroke is written at the hide, before any wait", async () => {
	const r = await beforeCount();
	const s = draw(r, "held-before-count", 30);
	await keptAtHide(r, [s]);
});

it("after the count, a note whose owner row names an unread note: the held strokes are written at the hide", async () => {
	const r = await ownerUnread();
	const first = draw(r, "held-first", 30);
	await pastEveryTimer();
	const second = draw(r, "held-second", 60);
	expect(r.onDisk(SHARED), "precondition: the hold lasts past the timers").toEqual(["orig"]);
	await keptAtHide(r, [first, second]);
});

async function apartAfterHide(r: Rig, s: InkStroke): Promise<void> {
	r.plugin.flushOnHide();
	await pastEveryTimer();
	expect(r.onDisk(SHARED), "not on the note's page: the note still waits, and the stroke may still change").toEqual(["orig"]);
	expect(copySavePending(inlineInk), "the note still holds the stroke").toBe(true);
	const copy = new ListingAdapter();
	copy.dirs.add(".handwriting");
	for (const [path, text] of r.fake.files) copy.externalWrite(path, text);
	const found = await findInkOffPage(copy, [".handwriting"], { censusReady: true, notesFor: (id) => (id === SHARED ? [A] : []), pdfHeadAt: async () => null });
	expect(found.ready).toBe(true);
	const rows = found.rows.filter((row) => row.pageId !== SHARED);
	expect(rows, "one page of its own").toHaveLength(1);
	expect(rows[0], "a whole page, not an unfinished save").toMatchObject({ kind: "live", notes: [] });
	expect(canRecover(rows[0]!), "it can be opened as a new note").toBe(true);
	expect(parsePage(copy.files.get(rows[0]!.path)!, rows[0]!.pageId!).data.strokes, "it holds the stroke whole, and nothing else").toEqual([JSON.parse(JSON.stringify(s))]);
}

it("guard: the app runs on after the hide: the held stroke is on a page of its own that Find Ink gives New note, and the close puts it on the note's page once", async () => {
	const r = await beforeCount();
	const s = draw(r, "held-runs-on", 30);
	await apartAfterHide(r, s);
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (run: () => Promise<void>) => tasks.push(run) });
	const all = Promise.all(tasks.map((run) => run()));
	await pastEveryTimer();
	await all;
	expect(r.onDisk(SHARED), "the close puts the held stroke on the note's page").toEqual(["orig", s.id]);
});

it("guard: the app runs on after the hide and the wait ends with the note open: the held stroke reaches the note's page by itself, once", async () => {
	const r = await beforeCount();
	const s = draw(r, "held-wait-ends", 30);
	await apartAfterHide(r, s);
	let resolved: (() => void) | undefined;
	r.plugin.app.metadataCache.on = (name: string, run: () => void) => {
		if (name === "resolved") resolved = run;
	};
	r.plugin.registerEvent = r.plugin.app.vault.on = () => {};
	r.plugin.app.workspace.layoutReady = true;
	r.plugin.onloadPageIdWatch();
	if (!r.plugin.pageIdWatchReady) resolved?.();
	expect(r.plugin.pageIdWatchReady, "premise: the count ran").toBe(true);
	await pastEveryTimer();
	expect(r.onDisk(SHARED), "with no close").toEqual(["orig", s.id]);
	expect(copySavePending(inlineInk), "nothing waits any more").toBe(false);
});

it("guard: a second hide with nothing drawn since hands over nothing more", async () => {
	const r = await beforeCount();
	draw(r, "held-once", 30);
	r.plugin.flushOnHide();
	await pastEveryTimer();
	const settled = new Map(r.fake.files);
	const { handed } = hideThenFreeze(r);
	expect([...handed.keys()], "nothing new to write").toEqual([]);
	expect(r.fake.files).toEqual(settled);
});
