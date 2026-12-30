import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { copySavePending } from "../inline/InlineInkStorePersist";
import { parsePage } from "../model/PageData";
import { gate } from "../persistence/FakeAdapter";
import { A, SHARED, pastEveryTimer, rig, setUpRig, tearDownRig, type Rig } from "./blockDuplicateMoveRig.test.util";

const NOTE_FILE = `.handwriting/${SHARED}.json`;
const OTHER = "Other.md";

beforeEach(() => {
	setUpRig();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	inlineInk.handleDelete(OTHER);
	tearDownRig();
});

function draw(id: string, x: number): void {
	const points = [{ x, y: 10, pressure: 0.5, t: 0 }, { x: x + 10, y: 20, pressure: 0.5, t: 8 }];
	inlineInk.commitGesture(A, [{ id, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke]);
	expect(inlineInk.strokes(A).map((s) => s.id), "precondition: the stroke is on the note").toContain(id);
	expect(copySavePending(inlineInk), "precondition: the note's save is held").toBe(true);
}

async function beforeCount(): Promise<Rig> {
	const r = rig([A]);
	r.plugin.pageIdWatchReady = false;
	await inlineInk.ensureLoaded(A);
	return r;
}

async function otherUnread(): Promise<{ r: Rig; read: () => void }> {
	const r = rig([A, OTHER]);
	r.texts.set(OTHER, "Body\n");
	r.plugin.settings.pageOwners[SHARED] = OTHER;
	const cache = r.plugin.app.metadataCache;
	const byPath = cache.getCache, byFile = cache.getFileCache;
	cache.getCache = (path: string) => (path === OTHER ? null : byPath(path));
	cache.getFileCache = (f: { path: string }) => (f.path === OTHER ? null : byFile(f));
	r.plugin.buildPageIdIndex();
	await inlineInk.ensureLoaded(A);
	return {
		r,
		read: () => {
			cache.getCache = byPath;
			cache.getFileCache = byFile;
			r.texts.set(OTHER, "---\nhandwriting-page-id: other-id\n---\nBody\n");
			r.plugin.checkPageIdentity(OTHER);
			expect(r.plugin.pageIds.owner(SHARED), "precondition: the note is known as the owner of its id").toBe(A);
		},
	};
}

function slowFile(r: Rig): () => void {
	const held = gate();
	const read = r.fake.read.bind(r.fake);
	vi.spyOn(r.fake, "read").mockImplementation(async (path: string) => {
		if (path === NOTE_FILE) await held.promise;
		return read(path);
	});
	return held.release;
}

async function quit(r: Rig): Promise<void> {
	const tasks: Array<() => Promise<void>> = [];
	r.plugin.flushOnQuit({ add: (task: () => Promise<void>) => tasks.push(task) });
	const done = Promise.all(tasks.map((task) => task()));
	await pastEveryTimer();
	await done;
}

function inkFiles(r: Rig): Record<string, string[]> {
	const found: Record<string, string[]> = {};
	for (const [path, text] of r.fake.files) {
		if (!path.startsWith(".handwriting/") || path.includes(".block")) continue;
		const page = JSON.parse(text) as { pageId?: unknown };
		if (typeof page.pageId === "string") found[path] = parsePage(text, page.pageId).data.strokes.map((s) => s.id);
	}
	return found;
}

const roads: Record<string, () => Promise<{ r: Rig; answer: () => void }>> = {
	"the note's file reads slowly as the hold ends": async () => {
		const { r, read } = await otherUnread();
		draw("first", 30);
		const answer = slowFile(r);
		read();
		await pastEveryTimer();
		return { r, answer };
	},
	"a quit with a slow file is called off": async () => {
		const { r } = await otherUnread();
		draw("first", 30);
		const answer = slowFile(r);
		await quit(r);
		return { r, answer };
	},
	"a quit with a slow file is called off before the notes are counted": async () => {
		const r = await beforeCount();
		draw("first", 30);
		const answer = slowFile(r);
		await quit(r);
		return { r, answer };
	},
};

it.each(Object.keys(roads).flatMap((road) => [true, false].map((answers) => [road, answers] as const)))("%s, a stroke later, a quit (the file can be read then: %s): the later stroke is in a file", async (road, answers) => {
	const { r, answer } = await roads[road]!();
	const before = inkFiles(r), own = Object.keys(before).filter((path) => path !== NOTE_FILE);
	expect(own.map((path) => before[path]), `precondition: the first stroke is in a page of its own. ${JSON.stringify(before)}`).toEqual([["first"]]);
	if (answers) {
		answer();
		await pastEveryTimer();
	}
	draw("later", 60);
	await vi.advanceTimersByTimeAsync(60_000);
	await quit(r);
	const after = inkFiles(r);
	expect(after, JSON.stringify(after)).toEqual(answers
		? { [NOTE_FILE]: ["orig", "first", "later"], [own[0]!]: ["first"] }
		: { [NOTE_FILE]: ["orig"], [own[0]!]: ["first", "later"] });
	expect(inlineInk.strokes(A).map((s) => s.id), "the note shows each stroke once").toEqual(["orig", "first", "later"]);
	answer();
});
