import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { computeBBox, type InkStroke } from "../ink/Stroke";
import { inlineInk } from "../inline/InkOverlay";
import { emptyPage, parsePage, serializePage } from "../model/PageData";
import { A, B, KEY, NOTE_FILE, PLAIN, SHARED, WITH_ID, close, draw, idIn, nextStart, pastEveryTimer, setUpStart, shown, start, tearDownStart, type Start } from "./unreadNoteRig.test.util";

beforeEach(() => {
	setUpStart();
	vi.useFakeTimers();
});
afterEach(tearDownStart);

const OTHER = "other-id";
const OTHER_FILE = `.handwriting/${OTHER}.json`;
const OTHER_ID = `---\ntitle: Plan\n${KEY}: ${OTHER}\n---\nBody\n`;

function pageOf(id: string, strokes: [string, number][]): string {
	const page = emptyPage(id);
	page.surface = "inline";
	page.strokes = strokes.map(([name, x]) => {
		const points = [{ x, y: 10, pressure: 0.5, t: 0 }, { x: x + 10, y: 20, pressure: 0.5, t: 8 }];
		return { id: name, color: "#000", width: 2, tool: "pen", points, bbox: computeBBox(points, 4), createdAt: 1 } as InkStroke;
	});
	return serializePage(page);
}

function inFile(r: Start, file: string): string[] | null {
	const text = r.fake.files.get(file);
	return text === undefined ? null : parsePage(text, file.slice(".handwriting/".length, -".json".length)).data.strokes.map((s) => `${s.id} ${Math.round(s.points[0]!.x)}`).sort();
}
const inkFiles = (r: Start): string[] => [...r.fake.files.keys()].filter((path) => path.startsWith(".handwriting/")).sort();
const owner = (r: Start): string | undefined => r.plugin.pageIds.owner(SHARED);

const NEWER_INK = (r: Start): void => void r.fake.externalWrite(NOTE_FILE, pageOf(SHARED, [["was1", 5], ["was8", 25], ["peer", 400]]));

interface Scene {
	r: Start;
	reads: (path: string, text?: string) => void;
}

async function atCount(notes: Record<string, string>, o: { known: string[]; open: string[]; gone: string[]; owners?: Record<string, string>; before?: (r: Start) => void }): Promise<Scene> {
	const files = new Map([[NOTE_FILE, pageOf(SHARED, [["was1", 5], ["was8", 25]])], [OTHER_FILE, pageOf(OTHER, [["theirs", 300]])]]);
	const r = start(notes, { owners: o.owners ?? { [SHARED]: A }, files });
	for (const path of o.known) r.reads(path);
	for (const path of o.open) {
		r.panes.push(path);
		await inlineInk.ensureLoaded(path);
	}
	await vi.advanceTimersByTimeAsync(3_000);
	const gone = new Set(o.gone), { metadataCache } = r.plugin.app, get = metadataCache.getCache;
	metadataCache.getCache = (path: string) => (gone.has(path) ? null : get(path));
	o.before?.(r);
	r.resolved();
	const reads = (path: string, text?: string): void => {
		gone.delete(path);
		if (text !== undefined) r.texts.set(path, text);
		r.reads(path);
	};
	return { r, reads };
}

it.each(["closed", "ended by force"])("the open note is read again just at the count, then drawn on, its older ink moved and erased, %s: all of it is in its file", async (end) => {
	const { r, reads } = await atCount({ [A]: WITH_ID }, { known: [A], open: [A], gone: [A] });
	expect(shown(A), "premise: its ink is on the screen").toEqual(["was1", "was8"]);
	await draw(r, A, "new1", 60, 300);
	reads(A);
	await pastEveryTimer();
	await draw(r, A, "new2", 90, 100);
	inlineInk.moveStrokes(A, ["was1"], 200, 60);
	expect(inlineInk.applyRemove(A, ["was8"]), "premise: erased").toHaveLength(1);
	await pastEveryTimer();
	if (end === "closed") await close(r);
	expect(inFile(r, NOTE_FILE)).toEqual(["new1 65", "new2 95", "was1 205"]);
	expect(inkFiles(r)).toEqual([OTHER_FILE, NOTE_FILE].sort());
	expect(r.said).toEqual([]);
	expect(r.plugin.settings.pageOwners[SHARED]).toBe(A);
	const n = await nextStart(r);
	expect(shown(A).sort()).toEqual(["new1", "new2", "was1"]);
	expect(n.said).toEqual([]);
});

it("another note stands under the name now, and the note itself under a new one: it keeps its id, and the old ink goes with it", async () => {
	const { r, reads } = await atCount({ [A]: WITH_ID, [B]: WITH_ID }, {
		known: [A, B], open: [A], gone: [A],
		before: (s) => {
			const { vault } = s.plugin.app, was = vault.getFileByPath, fresh = { path: A, extension: "md", basename: A.slice(0, -3) };
			s.texts.set(A, PLAIN);
			vault.getFileByPath = vault.getAbstractFileByPath = (path: string) => (path === A ? fresh : was(path));
			vault.getMarkdownFiles = () => [fresh, was(B)];
		},
	});
	expect(owner(r), "nothing tells yet").toBeUndefined();
	reads(A);
	await pastEveryTimer();
	expect(owner(r)).toBe(B);
	expect(idIn(r, B)).toBe(SHARED);
	expect(r.texts.get(A)).toBe(PLAIN);
	expect(inkFiles(r)).toEqual([OTHER_FILE, NOTE_FILE].sort());
	expect(inFile(r, NOTE_FILE)).toEqual(["was1 5", "was8 25"]);
});

it("a copy with the same id beside it: the note stays the owner, the copy gets an id and a page of its own", async () => {
	const { r, reads } = await atCount({ [A]: WITH_ID, [B]: WITH_ID }, { known: [A, B], open: [A, B], gone: [A] });
	expect(owner(r)).not.toBe(B);
	expect(r.plugin.settings.pageOwners[SHARED]).toBe(A);
	await draw(r, A, "mine", 60, 300);
	await draw(r, B, "copy1", 90, 300);
	reads(A);
	await pastEveryTimer();
	await close(r);
	expect(owner(r)).toBe(A);
	expect(idIn(r, A)).toBe(SHARED);
	const own = idIn(r, B)!;
	expect(own).not.toBe(SHARED);
	expect(inFile(r, NOTE_FILE)).toEqual(["mine 65", "was1 5", "was8 25"]);
	expect(inFile(r, `.handwriting/${own}.json`)).toEqual(["copy1 95", "was1 5", "was8 25"]);
});

it.each(["read", "not read either"])("the copy is open and read again just at the count, the first note is closed and %s: the first note stays the owner, nothing of the copy is in its page", async (first) => {
	const { r, reads } = await atCount({ [A]: WITH_ID, [B]: WITH_ID }, { known: first === "read" ? [A, B] : [B], open: [B], gone: [B] });
	expect(shown(B), "premise: the copy's ink is loaded").toEqual(["was1", "was8"]);
	expect(owner(r)).toBe(first === "read" ? A : undefined);
	await draw(r, B, "copy1", 90, 3_000);
	expect(r.texts.get(B), "nothing is done to a copy Obsidian has not read").toBe(WITH_ID);
	reads(B);
	await vi.advanceTimersByTimeAsync(1_000);
	if (first !== "read") reads(A);
	await pastEveryTimer();
	await close(r);
	expect(owner(r)).toBe(A);
	expect(r.texts.get(A)).toBe(WITH_ID);
	expect(inFile(r, NOTE_FILE)).toEqual(["was1 5", "was8 25"]);
	const own = idIn(r, B)!;
	expect(own).not.toBe(SHARED);
	expect(inFile(r, `.handwriting/${own}.json`)).toEqual(["copy1 95", "was1 5", "was8 25"]);
});

it("our list names no note for the id: the open note does not count by its ink alone", async () => {
	const { r } = await atCount({ [A]: WITH_ID, [B]: WITH_ID }, { known: [B], open: [B], gone: [B], owners: {} });
	expect(owner(r)).toBeUndefined();
	expect(r.plugin.settings.pageOwners[SHARED]).toBeUndefined();
});

it.each(["closed", "open, its ink not loaded as Obsidian never read it"])("the note our list names is %s: it does not count, and a copy waits for it", async (how) => {
	const { r, reads } = await atCount({ [A]: WITH_ID, [B]: WITH_ID }, { known: [B], open: how === "closed" ? [B] : [A, B], gone: [] });
	expect(owner(r)).toBeUndefined();
	expect(r.plugin.settings.pageOwners[SHARED], "the list still names it").toBe(A);
	expect(r.texts.get(B)).toBe(WITH_ID);
	reads(A);
	await pastEveryTimer();
	expect(owner(r)).toBe(A);
	expect(idIn(r, B)).not.toBe(SHARED);
});

it.each(["closed", "ended by force"])("drawn on, its older ink moved and erased, %s before Obsidian has read the note again: the older ink stands, and a close keeps the new stroke", async (end) => {
	const { r } = await atCount({ [A]: WITH_ID }, { known: [A], open: [A], gone: [A] });
	await draw(r, A, "new1", 60, 100);
	inlineInk.moveStrokes(A, ["was1"], 200, 60);
	inlineInk.applyRemove(A, ["was8"]);
	await vi.advanceTimersByTimeAsync(3_000);
	if (end === "closed") await close(r);
	const all = inkFiles(r).flatMap((path) => inFile(r, path)!.map((stroke) => `${stroke} in ${path}`));
	console.log(`END in the gap, ${end}: ${JSON.stringify(all)}`);
	expect(all.some((row) => row.startsWith("was1 "))).toBe(true);
	if (end === "closed") expect(all.some((row) => row.startsWith("new1 65"))).toBe(true);
});

it.each([
	["closed", "known at the count"], ["ended by force", "known at the count"],
	["closed", "read before the note"], ["ended by force", "read before the note"],
])("a copy stands beside it, drawn on, its older ink moved and erased before Obsidian has read the note, nothing after that, %s, the copy %s: all of it is in its file", async (end, how) => {
	const { r, reads } = await atCount({ [A]: WITH_ID, [B]: WITH_ID }, { known: how === "known at the count" ? [A, B] : [A], open: [A], gone: [A] });
	await draw(r, A, "new1", 60, 100);
	inlineInk.moveStrokes(A, ["was1"], 200, 60);
	inlineInk.applyRemove(A, ["was8"]);
	await vi.advanceTimersByTimeAsync(300);
	if (how !== "known at the count") reads(B);
	await vi.advanceTimersByTimeAsync(300);
	reads(A);
	await pastEveryTimer();
	if (end === "closed") await close(r);
	console.log(`END a copy beside it, ${how}, nothing drawn after, ${end}: ${JSON.stringify(inkFiles(r).map((path) => [path === NOTE_FILE || path === OTHER_FILE ? path : "a new one", inFile(r, path)]))}`);
	expect(inFile(r, NOTE_FILE)).toEqual(["new1 65", "was1 205"]);
	expect(r.texts.get(A)).toBe(WITH_ID);
	const own = idIn(r, B)!;
	expect(own).not.toBe(SHARED);
	expect(inFile(r, `.handwriting/${own}.json`)).toEqual(["was1 5", "was8 25"]);
});

it.each([
	["the copy", false],
	["the copy, open in a pane,", true],
	["the note", false],
])("one sync changed the open note and brought a copy of it, neither is read at the count, %s is read first: the note keeps its id and its ink, the copy gets its own", async (first, pane) => {
	const { r, reads } = await atCount({ [A]: WITH_ID, [B]: WITH_ID }, { known: [A], open: pane ? [A, B] : [A], gone: [A] });
	await draw(r, A, "mine", 60, 300);
	const [one, two] = first === "the note" ? [A, B] : [B, A];
	reads(one);
	await vi.advanceTimersByTimeAsync(1_000);
	expect(owner(r), "between the two readings").not.toBe(B);
	expect(r.plugin.settings.pageOwners[SHARED], "between the two readings").toBe(A);
	reads(two);
	await pastEveryTimer();
	console.log(`END ${first} read first, not closed: ${JSON.stringify(inFile(r, NOTE_FILE))}`);
	await close(r);
	expect(owner(r)).toBe(A);
	expect(r.plugin.settings.pageOwners[SHARED]).toBe(A);
	expect(r.texts.get(A)).toBe(WITH_ID);
	expect(inFile(r, NOTE_FILE)).toEqual(["mine 65", "was1 5", "was8 25"]);
	const own = idIn(r, B)!;
	expect(own).not.toBe(SHARED);
	expect(r.plugin.settings.pageOwners[own]).toBe(B);
	expect(inFile(r, `.handwriting/${own}.json`)).toEqual(expect.arrayContaining(["was1 5", "was8 25"]));
});

async function both(name: string, scene: (s: Scene) => Promise<void>, o: { before?: (r: Start) => void; copy?: boolean } = {}): Promise<{ known: unknown; gone: unknown }> {
	const ends: unknown[] = [];
	for (const gone of [[], [A]]) {
		const s = await atCount({ [A]: WITH_ID, ...(o.copy ? { [B]: WITH_ID } : {}) }, { known: [A], open: [A], gone, before: o.before });
		await scene(s);
		const files = inkFiles(s.r).map((path) => [path.replace(/conflict-[^.]*/, "conflict"), inFile(s.r, path)]);
		let end = JSON.stringify({ files, texts: [...s.r.texts], shown: shown(A).sort(), said: s.r.said, owners: Object.entries(s.r.plugin.settings.pageOwners) });
		for (const path of s.r.texts.keys()) {
			const id = idIn(s.r, path);
			if (id !== null && id !== SHARED && id !== OTHER) end = end.replaceAll(id, `new id of ${path}`);
		}
		const { files: named, owners, ...rest } = JSON.parse(end) as { files: unknown[]; owners: unknown[] };
		const inOrder = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).sort();
		ends.push({ ...rest, files: inOrder(named), owners: inOrder(owners) });
		console.log(`END ${name}, the note ${gone.length ? "gone" : "known"} at the count: ${JSON.stringify(ends.at(-1))}`);
		tearDownStart();
		setUpStart();
	}
	return { known: ends[0], gone: ends[1] };
}

it.each([["another page id", OTHER_ID], ["no page id", PLAIN]])("the text Obsidian reads has %s: the page of the old id stays as it is, and the page of the other id is not written over", async (what, text) => {
	await both(what, async ({ r, reads }) => {
		reads(A, text);
		await pastEveryTimer();
		await draw(r, A, "after", 60);
		await close(r);
		const theirs = inFile(r, OTHER_FILE)!;
		expect(theirs).toContain("theirs 300");
		if (text === PLAIN) expect(theirs).toEqual(["theirs 300"]);
		expect(inFile(r, NOTE_FILE)).toEqual(["was1 5", "was8 25"]);
	});
});

it("the note lost its id line in that sync, and its copy is read first: the ink is on the copy", async () => {
	await both("the copy read first, then the note with no page id", async ({ r, reads }) => {
		reads(B);
		await vi.advanceTimersByTimeAsync(1_000);
		reads(A, PLAIN);
		await pastEveryTimer();
		await close(r);
		expect(inFile(r, `.handwriting/${idIn(r, B)}.json`)).toEqual(["was1 5", "was8 25"]);
	}, { copy: true });
});

it.each([["another page id", OTHER_ID], ["no page id", PLAIN]])("drawn on between the count and the reading, and the text Obsidian reads has %s: the page of the other id keeps its ink, the stroke is in a file", async (what, text) => {
	const { r, reads } = await atCount({ [A]: WITH_ID }, { known: [A], open: [A], gone: [A] });
	await draw(r, A, "between", 60, 300);
	reads(A, text);
	await vi.advanceTimersByTimeAsync(1);
	const read = inFile(r, NOTE_FILE);
	await pastEveryTimer();
	expect(inFile(r, NOTE_FILE), "nothing goes under the old id after the reading").toEqual(read);
	await close(r);
	console.log(`END drawn on in the gap, then ${what}: ${JSON.stringify(inkFiles(r).map((path) => [path === NOTE_FILE || path === OTHER_FILE ? path : "a new one", inFile(r, path)]))}`);
	expect(inFile(r, OTHER_FILE)).toContain("theirs 300");
	expect(inkFiles(r).filter((path) => inFile(r, path)!.includes("between 65"))).not.toEqual([]);
	expect(inkFiles(r).some((path) => inFile(r, path)!.includes("was8 25"))).toBe(true);
});

it("the same sync brought newer ink into the ink file: drawn on after that, the other device's stroke stays in a file, as on a known note", async () => {
	const ends = await both("newer ink from the sync", async ({ r, reads }) => {
		reads(A);
		await vi.advanceTimersByTimeAsync(100);
		await draw(r, A, "new1", 60);
		inlineInk.moveStrokes(A, ["was1"], 200, 60);
		await draw(r, A, "new2", 90);
		await close(r);
		const all = inkFiles(r).flatMap((path) => inFile(r, path)!);
		for (const stroke of ["peer 400", "new1 65", "new2 95", "was1 205", "was8 25"]) expect(all, stroke).toContain(stroke);
	}, { before: NEWER_INK });
	expect(ends.gone).toEqual(ends.known);
});

it("the same sync brought newer ink into the ink file, and the note was drawn on before Obsidian read it: every stroke is in a file", async () => {
	const { r, reads } = await atCount({ [A]: WITH_ID }, { known: [A], open: [A], gone: [A], before: NEWER_INK });
	await draw(r, A, "gap", 60, 300);
	reads(A);
	await pastEveryTimer();
	inlineInk.moveStrokes(A, ["was1"], 200, 60);
	await draw(r, A, "new2", 90);
	console.log(`END newer ink from the sync, drawn on in the gap: ${JSON.stringify(inkFiles(r).map((path) => [path.replace(/conflict-[^.]*/, "conflict"), inFile(r, path)]))}`);
	const all = inkFiles(r).flatMap((path) => inFile(r, path)!);
	for (const stroke of ["peer 400", "gap 65", "new2 95", "was1 205", "was8 25"]) expect(all, stroke).toContain(stroke);
});
