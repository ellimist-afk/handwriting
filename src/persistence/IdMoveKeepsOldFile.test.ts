// A closed note's id move copies the old id's files and leaves them under their names; green = the correct behaviour.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, type PageData, parsePage, serializePage } from "../model/PageData";
import { FakeAdapter } from "./FakeAdapter";
import { PageStore } from "./PageStore";
import { forkHostFor, listForks, refreshForks, resetForks } from "./ForkResolution";
import { slidesSidecarId } from "../slides/SlidesSections";
import type { InkStroke } from "../ink/Stroke";
import { installFakeWindow } from "../../test/routerHarness";

installFakeWindow();

const N = "Journal/Closed.md";
const M = "Journal/Closed copy.md";
const Q = "Inbox/Arrived.md";
const X = "page-old-x";
const Y = "page-new-y";
const INK = ["n1", "n2", "n3", "n4"];
const DECK = ["d1"];

function stroke(id: string, x = 10, page?: number): InkStroke {
	return {
		id,
		color: "#000",
		width: 2,
		tool: "pen",
		points: [
			{ x, y: 10, pressure: 0.5, t: 0 },
			{ x: x + 10, y: 20, pressure: 0.5, t: 8 },
		],
		bbox: { x: x - 2, y: 8, width: 16, height: 16 },
		createdAt: 1,
		...(page !== undefined ? { page } : {}),
	};
}

function inlinePage(id: string, strokeIds: string[]): string {
	const p = emptyPage(id);
	p.surface = "inline";
	p.strokes = strokeIds.map((s, i) => stroke(s, 5 + 30 * i));
	return serializePage(p);
}

function slidesPage(id: string, strokeIds: string[]): string {
	const p = { ...emptyPage(slidesSidecarId(id)), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 } } as PageData;
	p.strokes = strokeIds.map((s, i) => stroke(s, 40 + 30 * i, 1));
	return serializePage(p);
}

const file = (id: string): string => `.handwriting/${id}.json`;
const note = (id: string): string => `---\nhandwriting-page-id: ${id}\n---\nThe page\n`;
// Frontmatter the index cannot parse: a flow list left open.
const brokenNote = (id: string): string => `---\nhandwriting-page-id: ${id}\ntags: [journal\n---\nThe page\n`;

function frontmatterOf(text: string): Record<string, string> | undefined {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	if (lines[0] !== "---") return undefined;
	const close = lines.indexOf("---", 1);
	if (close < 0) return undefined;
	const out: Record<string, string> = {};
	for (const line of lines.slice(1, close)) {
		if (line.trim() === "") continue;
		const i = line.indexOf(":");
		if (i <= 0) return undefined;
		out[line.slice(0, i)] = line.slice(i + 1).trim();
	}
	return out;
}

/** The fake adapter seen through a folder listing, as the fork scan needs. */
function listing(fake: FakeAdapter): FakeAdapter {
	return Object.assign(Object.create(fake) as FakeAdapter, {
		async list(dir: string): Promise<{ files: string[]; folders: string[] }> {
			const prefix = dir.endsWith("/") ? dir : dir + "/";
			return { files: [...fake.files.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")), folders: [] };
		},
	});
}

type Vault = {
	fake: FakeAdapter;
	texts: Map<string, string>;
	files: Map<string, TFile>;
	listed: Set<string>;
	/** Notes the index has an entry for. */
	cached: Set<string>;
	/** Notes whose entry has no frontmatter and a first section of type yaml: frontmatter the index cannot parse. */
	broken: Set<string>;
	/** Each note's text reads through vault.read, counted; a read waits on `readGate` while it is set. */
	readCount: Map<string, number>;
	readGate?: Promise<void>;
};

const tfile = (path: string): TFile => Object.assign(new TFile(), { path, extension: "md", basename: path.slice(path.lastIndexOf("/") + 1, -3) });

/** N carries X, with an ink file and a Slides file; `liveY` gives Y a live ink file of another device's. */
function vaultWith(liveY = false): Vault {
	const fake = new FakeAdapter();
	fake.files.set(file(X), inlinePage(X, INK));
	fake.files.set(file(slidesSidecarId(X)), slidesPage(X, DECK));
	if (liveY) fake.files.set(file(Y), inlinePage(Y, ["y1"]));
	const texts = new Map<string, string>([[N, note(X)]]);
	const files = new Map<string, TFile>([[N, tfile(N)]]);
	return { fake, texts, files, listed: new Set([N]), cached: new Set([N]), broken: new Set(), readCount: new Map() };
}

function cacheOf(vault: Vault, path: string) {
	if (!vault.cached.has(path) || !vault.texts.has(path)) return null;
	if (vault.broken.has(path)) return { sections: [{ type: "yaml" }, { type: "paragraph" }] };
	const frontmatter = frontmatterOf(vault.texts.get(path)!);
	const sections = [...(frontmatter !== undefined ? [{ type: "yaml" }] : []), { type: "paragraph" }];
	return frontmatter === undefined ? { sections } : { frontmatter, sections };
}

/** One app session over `vault`; `settings` carries what the last session kept (a launch). */
function session(vault: Vault, settings: Record<string, unknown> = { pageOwners: {}, cameras: {} }) {
	const { fake, texts, files, listed } = vault;
	const store = new PageStore({ vault: { adapter: fake } });
	const readNote = async (f: { path: string }): Promise<string> => {
		vault.readCount.set(f.path, (vault.readCount.get(f.path) ?? 0) + 1);
		if (vault.readGate) await vault.readGate;
		const t = texts.get(f.path);
		if (t === undefined) throw new Error(`no note ${f.path}`);
		return t;
	};
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as HandwritingPlugin, {
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		resolvingDuplicates: new Set<TFile>(),
		pendingRecycle: new Map(),
		settings,
		settingsDirty: false,
		settingsTimer: null,
		flushSettings: async () => undefined,
		persistOwners: () => {},
		store,
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => (listed.has(p) ? files.get(p)! : null),
				getAbstractFileByPath: (p: string) => (listed.has(p) ? files.get(p)! : null),
				getMarkdownFiles: () => [...listed].map((p) => files.get(p)!),
				getFiles: () => [...listed].map((p) => files.get(p)!),
				read: readNote,
				cachedRead: readNote,
				process: async (f: { path: string }, fn: (data: string) => string) => {
					await Promise.resolve();
					const after = fn(texts.get(f.path)!);
					texts.set(f.path, after);
					return after;
				},
			},
			metadataCache: {
				getCache: (p: string) => cacheOf(vault, p),
				getFileCache: (f: { path: string }) => cacheOf(vault, f.path),
			},
		},
	});
	const host: InlineInkHost = {
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposedId) => plugin.claimNotePageId(path, proposedId),
		loadSidecar: (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		notify: () => undefined,
	};
	inlineInk.attachHost(host);
	plugin.buildPageIdIndex();
	return Object.assign(vault, { store, plugin });
}

type Rig = ReturnType<typeof session>;

async function settle(r: Rig): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
	await r.store.flush();
}

/** A sync rewrites a note's id line; the index hears it unless the note is held back. */
function setId(r: Rig, path: string, id: string): void {
	r.texts.set(path, note(id));
	r.broken.delete(path);
	if (r.cached.has(path)) r.plugin.checkPageIdentity(path);
}

/** A note arrives: listed at once, heard by the index only when `indexed`. */
function arrive(r: Rig, path: string, text: string, indexed: boolean): void {
	r.texts.set(path, text);
	r.files.set(path, tfile(path));
	r.listed.add(path);
	if (indexed) {
		r.cached.add(path);
		r.plugin.checkPageIdentity(path);
	}
}

/** M carries X on disk from the start, in a first block that does not parse. */
function brokenOnDisk(v: Vault): void {
	v.texts.set(M, brokenNote(X));
	v.files.set(M, tfile(M));
	v.listed.add(M);
	v.cached.add(M);
	v.broken.add(M);
}

/** The index reaches a note it held back, or parses it again. */
function index(r: Rig, path: string): void {
	r.cached.add(path);
	r.broken.delete(path);
	r.plugin.checkPageIdentity(path);
}

function idsIn(r: Rig, path: string, id: string): string[] | null {
	const t = r.fake.files.get(path);
	return t === undefined ? null : parsePage(t, id).data.strokes.map((s) => s.id);
}

/** Stroke ids of each kept copy beside `id`'s live file, by file name. */
function copiesBeside(r: Rig, id: string): string[][] {
	const prefix = `.handwriting/${id}.conflict-`;
	return [...r.fake.files.keys()].filter((k) => k.startsWith(prefix)).sort().map((k) => idsIn(r, k, id) ?? []);
}

async function listedAgainst(r: Rig, id: string): Promise<string[][]> {
	const host = forkHostFor({ adapter: listing(r.fake), store: r.store });
	resetForks();
	await refreshForks(host, ".handwriting");
	return listForks()
		.filter((f) => f.pageId === id)
		.map((f) => idsIn(r, f.incomingPath, id) ?? []);
}

function declaredId(r: Rig, id: string): string | null {
	const t = r.fake.files.get(file(id));
	return t === undefined ? null : ((JSON.parse(t) as { pageId?: string }).pageId ?? null);
}

/** The old id's two files, as the vault started. */
function oldBytes(r: Rig): Map<string, string | undefined> {
	return new Map([X, slidesSidecarId(X)].map((id) => [file(id), r.fake.files.get(file(id))]));
}

/** Each old file under its name, byte-same. */
function oldKept(r: Rig, was: Map<string, string | undefined>, when: string): void {
	for (const [path, text] of was) expect.soft(r.fake.files.get(path), `${when}: ${path} is not under its name with its bytes`).toBe(text);
}

/** What a note reads once opened, each stroke once. */
async function reads(path: string): Promise<string[]> {
	await inlineInk.ensureLoaded(path);
	const ids = inlineInk.strokes(path).map((s) => s.id);
	expect.soft(new Set(ids).size, `${path} shows a stroke twice: ${ids.join(", ")}`).toBe(ids.length);
	return ids;
}

const partDone = (r: Rig): Record<string, unknown> => r.plugin.settings.partDoneFollows ?? {};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	for (const p of [N, M, Q]) inlineInk.handleDelete(p);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetForks();
	vi.restoreAllMocks();
});

describe("a closed note's id changed, no other note on the old id", () => {
	it("the old id's files stay; the new id's files are copies of them, and the note reads its ink", async () => {
		const r = session(vaultWith());
		const was = oldBytes(r);
		setId(r, N, Y);
		await settle(r);
		oldKept(r, was, "after the move");
		expect.soft(idsIn(r, file(Y), Y), "the new id's page is not a copy of the old id's ink").toEqual(INK);
		expect.soft(declaredId(r, Y), "the new id's page does not declare its id").toBe(Y);
		expect.soft(idsIn(r, file(slidesSidecarId(Y)), slidesSidecarId(Y)), "the new id's Slides page is not a copy of the old one").toEqual(DECK);
		expect.soft(r.plugin.pageIds.owner(X), "the note kept the id it let go").toBeUndefined();
		expect.soft(partDone(r)[N], "a part-done entry was left").toBeUndefined();
		expect.soft(await reads(N), "the note does not read its ink under its new id").toEqual(INK);
	});

	it("a note carrying the old id arrives after: it reads the old id's ink, and the moved note keeps its copy", async () => {
		const r = session(vaultWith());
		const was = oldBytes(r);
		setId(r, N, Y);
		await settle(r);
		oldKept(r, was, "after the move");
		arrive(r, Q, note(X), true);
		await settle(r);
		oldKept(r, was, "after the late note");
		expect.soft(r.plugin.pageIds.owner(X), "the late note does not own the old id").toBe(Q);
		expect.soft(await reads(Q), "the late note does not read the old id's ink").toEqual(INK);
		expect.soft(await reads(N), "the moved note does not read its copy").toEqual(INK);
		oldKept(r, was, "after both notes opened");
	});

	it("the note carrying the old id arrives first (a duplicate, repaired): the old id's files stay under it", async () => {
		const r = session(vaultWith());
		const was = oldBytes(r);
		arrive(r, Q, note(X), true);
		await vi.advanceTimersByTimeAsync(50);
		r.plugin.checkPageIdentity(Q);
		await settle(r);
		const qId = frontmatterOf(r.texts.get(Q)!)!["handwriting-page-id"]!;
		expect(qId, "precondition: the duplicate's repair gave the late note a fresh id").not.toBe(X);
		oldKept(r, was, "after the repair");
		setId(r, N, Y);
		await settle(r);
		oldKept(r, was, "after the move");
		expect.soft(await reads(N), "the moved note does not read its ink").toEqual(INK);
		expect.soft(await reads(Q), "the repaired note does not read its clone").toEqual(INK);
	});

	it("the new id already has a live page: it stays, the old id's ink is a listed copy beside it, and the old file stays", async () => {
		const r = session(vaultWith(true));
		const was = oldBytes(r);
		const live = r.fake.files.get(file(Y));
		setId(r, N, Y);
		await settle(r);
		oldKept(r, was, "after the move");
		expect.soft(r.fake.files.get(file(Y)), "the new id's live page changed").toBe(live);
		expect.soft(copiesBeside(r, Y), "no copy of the old id's ink beside the new page").toEqual([INK]);
		expect.soft(await listedAgainst(r, Y), "the copy is not listed against the new page").toContainEqual(INK);
		expect.soft(idsIn(r, file(slidesSidecarId(Y)), slidesSidecarId(Y)), "the new id's Slides page is not a copy of the old one").toEqual(DECK);
		expect.soft(await reads(N), "the note does not read the new id's live page").toEqual(["y1"]);
	});
});

describe("another note carries the old id on disk, and the index cannot read it", () => {
	type Case = "unindexed" | "unindexed-control" | "broken-control";
	const cases: { name: Case; does: string }[] = [
		{ name: "unindexed", does: "arrives 1 s after the edit, not indexed until the move is over" },
		{ name: "unindexed-control", does: "arrives 1 s after the edit, indexed" },
		{ name: "broken-control", does: "on disk from the start, its frontmatter not parseable, fixed 1 s after the edit" },
	];
	for (const { name, does } of cases) {
		it(`${name} (M ${does}): the old id's files stay, nothing is copied, and M reads the ink`, async () => {
			const v = vaultWith();
			if (name === "broken-control") brokenOnDisk(v);
			const r = session(v);
			const was = oldBytes(r);
			setId(r, N, Y);
			await vi.advanceTimersByTimeAsync(1000);
			if (name === "unindexed") arrive(r, M, note(X), false);
			if (name === "unindexed-control") arrive(r, M, note(X), true);
			if (name === "broken-control") {
				r.texts.set(M, note(X));
				index(r, M);
			}
			await settle(r);
			oldKept(r, was, "after the edit's wait");
			expect.soft(r.fake.files.has(file(Y)), "the old id's ink was copied to the new id").toBe(false);
			expect.soft(copiesBeside(r, Y), "the old id's ink was set beside the new id").toEqual([]);
			index(r, M);
			await settle(r);
			oldKept(r, was, "after M is read");
			expect.soft(r.plugin.pageIds.owner(X), "M does not own the old id").toBe(M);
			expect.soft(await reads(M), "M does not read the old id's ink").toEqual(INK);
			expect.soft(await reads(N), "N reads ink of an id M carries").toEqual([]);
		});
	}

	it("broken (M on disk from the start, its first block never parses until after the move): no carrier, so the edited note gets a copy, the old id's files stay, and M reads the ink once fixed", async () => {
		const v = vaultWith();
		brokenOnDisk(v);
		const r = session(v);
		const was = oldBytes(r);
		setId(r, N, Y);
		await settle(r);
		oldKept(r, was, "after the edit's wait");
		expect.soft(idsIn(r, file(Y), Y), "the edited note got no copy of the old id's ink").toEqual(INK);
		expect.soft(await reads(N), "the edited note does not read its ink").toEqual(INK);
		r.texts.set(M, note(X));
		index(r, M);
		await settle(r);
		oldKept(r, was, "after M is fixed and read");
		expect.soft(r.plugin.pageIds.owner(X), "M does not own the old id").toBe(M);
		expect.soft(await reads(M), "M does not read the old id's ink").toEqual(INK);
	});

	it("broken, never fixed: the edited note reads a copy of the ink, and the old id's files stay byte-same", async () => {
		const v = vaultWith();
		brokenOnDisk(v);
		const r = session(v);
		const was = oldBytes(r);
		setId(r, N, Y);
		await settle(r);
		await settle(r);
		oldKept(r, was, "after every round");
		expect.soft(await reads(N), "the edited note does not read the old id's ink").toEqual(INK);
		expect.soft(r.texts.get(M), "M's text changed").toBe(brokenNote(X));
	});
});

describe("the launch finishes a kept move of a closed note", () => {
	const kept = (): Record<string, unknown> => ({ pageOwners: {}, cameras: {}, partDoneFollows: { [N]: { held: X, id: Y, rounds: 4, keptLive: false } } });

	it("the old id's files stay; the new id's files are copies of them", async () => {
		const v = vaultWith();
		v.texts.set(N, note(Y));
		const r = session(v, kept());
		const was = oldBytes(r);
		await settle(r);
		oldKept(r, was, "after the launch");
		expect.soft(idsIn(r, file(Y), Y), "the new id's page is not a copy of the old id's ink").toEqual(INK);
		expect.soft(declaredId(r, Y), "the new id's page does not declare its id").toBe(Y);
		expect.soft(idsIn(r, file(slidesSidecarId(Y)), slidesSidecarId(Y)), "the new id's Slides page is not a copy of the old one").toEqual(DECK);
		expect.soft(partDone(r)[N], "the kept entry outlived the launch's move").toBeUndefined();
		expect.soft(await reads(N), "the note does not read its ink").toEqual(INK);
	});

	it("the launch's move throws: its fallback copies too, and the old id's files stay", async () => {
		const v = vaultWith();
		v.texts.set(N, note(Y));
		v.fake.failRenameTimes = 1;
		v.fake.failRenameWhen = () => true;
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = session(v, kept());
		const was = oldBytes(r);
		await settle(r);
		expect(r.fake.failRenameTimes, "precondition: a rename of the launch's move failed").toBe(0);
		oldKept(r, was, "after the launch");
		expect.soft(idsIn(r, file(Y), Y), "the new id's page is not a copy of the old id's ink").toEqual(INK);
		expect.soft(idsIn(r, file(slidesSidecarId(Y)), slidesSidecarId(Y)), "the new id's Slides page is not a copy of the old one").toEqual(DECK);
		expect.soft(await reads(N), "the note does not read its ink").toEqual(INK);
	});

	it("the launch's move throws, and an earlier round's copy of the old Slides file is already beside the new id's own Slides page: the fallback keeps that one copy and writes no second", async () => {
		const v = vaultWith(true);
		v.texts.set(N, note(Y));
		v.fake.files.set(file(slidesSidecarId(Y)), slidesPage(Y, ["e1"]));
		v.fake.mtimes.set(file(slidesSidecarId(X)), 7);
		const deck = v.fake.files.get(file(slidesSidecarId(X)))!;
		v.fake.files.set(`.handwriting/${slidesSidecarId(Y)}.conflict-7.json`, deck);
		v.fake.failRenameTimes = 1;
		v.fake.failRenameWhen = (from) => !from.includes(".slides") && from.endsWith(".tmp");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = session(v, kept());
		const was = oldBytes(r);
		await settle(r);
		expect(r.fake.failRenameTimes, "precondition: the launch's move threw on the ink file's copy").toBe(0);
		oldKept(r, was, "after the launch");
		expect.soft(copiesBeside(r, Y), "the fallback did not set the old id's ink beside the new id's own page once").toEqual([INK]);
		expect.soft(copiesBeside(r, slidesSidecarId(Y)), "the fallback wrote a second copy of the old Slides file beside the one already there").toEqual([DECK]);
		expect.soft(partDone(r)[N], "the kept entry outlived the launch's fallback").toBeUndefined();
	});

	it("a save that lands under the old id after the launch's copy: the old file holds it under its name, and the new id's live file holds it too", async () => {
		const v = vaultWith();
		v.texts.set(N, note(Y));
		const r = session(v, kept());
		await settle(r);
		expect(idsIn(r, file(Y), Y), "precondition: the launch copied the old id's ink to the new id").toEqual(INK);
		const page = parsePage(r.fake.files.get(file(X)) ?? inlinePage(X, INK), X).data;
		await r.store.saveNow(X, { ...page, strokes: [...page.strokes, stroke("n5", 160)] });
		await settle(r);
		expect.soft(idsIn(r, file(X), X), "the late save is not under the old id's name").toEqual([...INK, "n5"]);
		expect.soft(idsIn(r, file(Y), Y), "the new id's live file lacks the late save").toEqual([...INK, "n5"]);
		expect.soft(copiesBeside(r, Y), "the late save was set beside the new page").toEqual([]);
	});

	it("an entry the loaded follow kept (a move) still finishes as a move", async () => {
		const v = vaultWith();
		v.texts.set(N, note(Y));
		const r = session(v, { pageOwners: {}, cameras: {}, partDoneFollows: { [N]: { held: X, id: Y, rounds: 4, keptLive: false, kind: "move" } } });
		await settle(r);
		expect.soft(r.fake.files.has(file(X)), "a loaded follow's entry left the old id's file").toBe(false);
		expect.soft(idsIn(r, file(Y), Y), "the new id's page is not the old id's ink").toEqual(INK);
		expect.soft(await reads(N), "the note does not read its ink").toEqual(INK);
	});

	it("another note carries the old id on disk, not indexed: the launch copies nothing, and that note reads the ink", async () => {
		const v = vaultWith();
		v.texts.set(N, note(Y));
		v.texts.set(M, note(X));
		v.files.set(M, tfile(M));
		v.listed.add(M);
		const r = session(v, kept());
		const was = oldBytes(r);
		await settle(r);
		oldKept(r, was, "after the launch");
		expect.soft(r.fake.files.has(file(Y)), "the launch copied the old id's ink to the new id").toBe(false);
		index(r, M);
		await settle(r);
		oldKept(r, was, "after M is read");
		expect.soft(await reads(M), "M does not read the old id's ink").toEqual(INK);
		expect.soft(await reads(N), "N reads ink of an id M carries").toEqual([]);
	});
});

describe("what the copy must not do", () => {
	it("the id set back after the copy, in the same session: the note keeps the strokes drawn since, with no copy beside", async () => {
		const r = session(vaultWith());
		setId(r, N, Y);
		await settle(r);
		await inlineInk.ensureLoaded(N);
		inlineInk.commit(N, stroke("s5", 200));
		await settle(r);
		expect(idsIn(r, file(Y), Y), "precondition: the new stroke is saved under the new id").toEqual([...INK, "s5"]);
		setId(r, N, X);
		await settle(r);
		expect.soft(await reads(N), "the note set back does not show the stroke drawn since").toEqual([...INK, "s5"]);
		expect.soft(copiesBeside(r, X), "a copy was set beside the page the note went back to").toEqual([]);
	});

	it("the id set back after the copy and an erase, in the same session: the note keeps the erase, with no copy beside", async () => {
		const r = session(vaultWith());
		setId(r, N, Y);
		await settle(r);
		await inlineInk.ensureLoaded(N);
		inlineInk.applyRemove(N, ["n1"]);
		await settle(r);
		expect(idsIn(r, file(Y), Y), "precondition: the erase is saved under the new id").toEqual(INK.slice(1));
		setId(r, N, X);
		await settle(r);
		expect.soft(await reads(N), "the note set back shows the stroke it erased").toEqual(INK.slice(1));
		expect.soft(copiesBeside(r, X), "a copy was set beside the page the note went back to").toEqual([]);
	});

	it("pinned limit: the id set back after a restart, the note closed: it reads the old page, and the newer one is a listed copy beside it", async () => {
		const r = session(vaultWith());
		setId(r, N, Y);
		await settle(r);
		await inlineInk.ensureLoaded(N);
		inlineInk.commit(N, stroke("s5", 200));
		await settle(r);
		expect(idsIn(r, file(Y), Y), "precondition: the new stroke is saved under the new id").toEqual([...INK, "s5"]);
		const newer = r.fake.files.get(file(Y));
		const owners = JSON.parse(JSON.stringify(r.plugin.pageIds.snapshot())) as Record<string, unknown>;
		inlineInk.handleDelete(N);
		const next = session(r, { pageOwners: owners, cameras: {} });
		setId(next, N, X);
		await settle(next);
		expect.soft(await reads(N), "the note set back after a restart does not read the old id's page").toEqual(INK);
		expect.soft(await listedAgainst(next, X), "the newer page is not a listed copy beside the old one").toContainEqual([...INK, "s5"]);
		expect.soft(next.fake.files.get(file(Y)), "the newer page is not under its own name, byte-same").toBe(newer);
	});

	it("the note opened under the new id during the wait and drawn on: it shows the old id's ink and the new stroke, and its own file is not set aside", async () => {
		const r = session(vaultWith());
		const was = oldBytes(r);
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(2000);
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.pageIdOf(N), "precondition: the note opened under the new id").toBe(Y);
		await vi.advanceTimersByTimeAsync(1000);
		inlineInk.commit(N, stroke("s5", 200));
		await settle(r);
		oldKept(r, was, "after the wait");
		expect.soft([...(await reads(N))].sort(), "the note does not show the old id's ink and the new stroke").toEqual([...INK, "s5"].sort());
		expect.soft(copiesBeside(r, Y).filter((c) => c.includes("s5")), "the pane's own file was set aside").toEqual([]);
	});

	it("the note opened under the new id between the copy's last test and its rename, and drawn on: it shows the old id's ink and the new stroke", async () => {
		const v = vaultWith();
		v.fake.refuseRenameOntoFile = true;
		const r = session(v);
		const was = oldBytes(r);
		const rename = r.fake.rename.bind(r.fake);
		let open!: () => void;
		const gate = new Promise<void>((resolve) => (open = resolve));
		let held = false;
		vi.spyOn(r.fake, "rename").mockImplementation(async (from: string, to: string) => {
			if (to === file(Y) && from.includes(`+from-${X}.json.tmp`) && !held) {
				held = true;
				await gate;
			}
			return rename(from, to);
		});
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(5200);
		expect(held, "precondition: the copy waits at its last rename").toBe(true);
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.pageIdOf(N), "precondition: the note opened under the new id").toBe(Y);
		inlineInk.commit(N, stroke("s5", 200));
		await vi.advanceTimersByTimeAsync(1000);
		open();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		await settle(r);
		await settle(r);
		oldKept(r, was, "after the copy");
		expect.soft([...(await reads(N))].sort(), "the note does not show the old id's ink and the new stroke").toEqual([...INK, "s5"].sort());
	});

	it("a save queued under the old id as the round starts is in the copy, and stays under the old id", async () => {
		const r = session(vaultWith());
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(4800);
		const page = parsePage(r.fake.files.get(file(X))!, X).data;
		r.store.schedule(X, { ...page, strokes: [...page.strokes, stroke("n5", 160)] });
		await settle(r);
		expect.soft(idsIn(r, file(X), X), "the queued save is not under the old id's name").toEqual([...INK, "n5"]);
		expect.soft(idsIn(r, file(Y), Y), "the copy lacks the save queued under the old id").toEqual([...INK, "n5"]);
		expect.soft(await reads(N), "the note does not read the queued save").toEqual([...INK, "n5"]);
	});

	it("the disk read counts only a frontmatter id line: other mentions of the old id are no carrier", async () => {
		const v = vaultWith();
		const shapes: [string, string][] = [
			["Body line.md", `---\ntags: a\n---\nhandwriting-page-id: ${X}\n`],
			["Code fence.md", `---\ntags: a\n---\n\`\`\`\n---\nhandwriting-page-id: ${X}\n---\n\`\`\`\n`],
			["Other key.md", `---\nother-page-id: ${X}\n---\nThe page\n`],
			["Comment.md", `---\n# handwriting-page-id: ${X}\ntags: a\n---\nThe page\n`],
			["Second block.md", `---\ntags: a\n---\n---\nhandwriting-page-id: ${X}\n---\n`],
			["Nested.md", `---\nmeta:\n  handwriting-page-id: ${X}\n---\nThe page\n`],
		];
		for (const [path, text] of shapes) {
			v.texts.set(path, text);
			v.files.set(path, tfile(path));
			v.listed.add(path);
		}
		const r = session(v);
		const was = oldBytes(r);
		setId(r, N, Y);
		await settle(r);
		oldKept(r, was, "after the move");
		expect.soft(await reads(N), "a note that never carries the old id stopped the copy").toEqual(INK);
	});

	it("the new id already holds the exact bytes the copy would write: nothing is written beside it", async () => {
		const v = vaultWith();
		const raw = JSON.parse(v.fake.files.get(file(X))!) as Record<string, unknown>;
		raw.pageId = Y;
		v.fake.files.set(file(Y), JSON.stringify(raw));
		const r = session(v);
		const was = oldBytes(r);
		const live = r.fake.files.get(file(Y));
		setId(r, N, Y);
		await settle(r);
		oldKept(r, was, "after the move");
		expect.soft(r.fake.files.get(file(Y)), "the new id's live page changed").toBe(live);
		expect.soft(copiesBeside(r, Y), "a copy of bytes the new page already holds was set beside it").toEqual([]);
	});

	it("a second round of the same copy makes no second copy beside the new page", async () => {
		const v = vaultWith(true);
		// The Slides step's last rename fails once, so the round throws after the inline copy and runs again.
		v.fake.failRenameTimes = 1;
		v.fake.failRenameWhen = (from) => from.includes(".slides") && from.endsWith(".tmp");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const r = session(v);
		const was = oldBytes(r);
		setId(r, N, Y);
		await settle(r);
		await settle(r);
		oldKept(r, was, "after both rounds");
		expect.soft(copiesBeside(r, Y), "the old id's ink is not beside the new page exactly once").toEqual([INK]);
	});

	it("the id changes again while the disk read runs: nothing goes to the id it left, and the next id gets the copy", async () => {
		const Z = "page-third-z";
		const v = vaultWith();
		v.texts.set(M, `---\ntags: a\n---\nThe page\n`);
		v.files.set(M, tfile(M));
		v.listed.add(M);
		const r = session(v);
		const was = oldBytes(r);
		let open!: () => void;
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(4000);
		r.readGate = new Promise<void>((resolve) => (open = resolve));
		await vi.advanceTimersByTimeAsync(1500);
		setId(r, N, Z);
		open();
		r.readGate = undefined;
		await settle(r);
		oldKept(r, was, "after the moves");
		expect.soft(r.fake.files.has(file(Y)), "the old id's ink went to the id the note left").toBe(false);
		expect.soft(idsIn(r, file(Z), Z), "the next id's page is not a copy of the old id's ink").toEqual(INK);
		expect.soft(await reads(N), "the note does not read its ink").toEqual(INK);
	});

	it("each note the index cannot read is read once per round, and no indexed note is read", async () => {
		const v = vaultWith();
		const others = ["A.md", "B.md", "C.md"];
		for (const p of [...others, "Indexed.md"]) {
			v.texts.set(p, `---\ntags: a\n---\nThe page\n`);
			v.files.set(p, tfile(p));
			v.listed.add(p);
		}
		v.cached.add("Indexed.md");
		const r = session(v);
		setId(r, N, Y);
		await settle(r);
		expect.soft(Object.fromEntries(r.readCount), "the disk reads per note").toEqual(Object.fromEntries(others.map((p) => [p, 1])));
	});
});

describe("a kept entry's kind across a restart", () => {
	/** The real settingsFrom, run on a bare instance: it reads only its argument. */
	const load = (raw: unknown): Record<string, Record<string, unknown>> =>
		((Object.create(HandwritingPlugin.prototype) as { settingsFrom: (r: unknown) => Record<string, unknown> }).settingsFrom(raw).partDoneFollows ?? {}) as Record<string, Record<string, unknown>>;
	const entry = (kind?: unknown): Record<string, unknown> => ({ held: X, id: Y, rounds: 4, keptLive: false, ...(kind !== undefined ? { kind } : {}) });

	it.each(["move", "copy"])("kind %s is kept by the load and by a save and load after it", (kind) => {
		const first = load({ partDoneFollows: { [N]: entry(kind) } });
		expect.soft(first[N]?.kind, "the load dropped the entry's kind").toBe(kind);
		const again = load(JSON.parse(JSON.stringify({ partDoneFollows: first })));
		expect.soft(again[N]?.kind, "a save and load dropped the entry's kind").toBe(kind);
	});

	it.each([["a word it does not know", "rename"], ["another case", "Move"], ["a number", 1], ["null", null], ["absent", undefined]])("kind %s: the entry is kept with no kind (a copy)", (_label, kind) => {
		const got = load({ partDoneFollows: { [N]: entry(kind) } });
		expect.soft(got[N], "the entry was dropped").toBeDefined();
		expect.soft(got[N] !== undefined && "kind" in got[N], "a kind it does not know was kept").toBe(false);
	});
});

describe("the copy beside a page the new id already had", () => {
	/** The new id's live page: one stroke the old page lacks, and one old stroke missing. */
	const LIVE = ["n1", "n2", "n3", "y1"];

	it.each([
		["left alone", false],
		["drawn on", true],
	])("the note opened under the new id during the wait, on the live page the new id already had, %s: nothing of the old page is added, it is a listed copy beside, and the old file stays", async (_label, drawn) => {
		const v = vaultWith();
		v.fake.files.set(file(Y), inlinePage(Y, LIVE));
		const r = session(v);
		const was = oldBytes(r);
		const live = r.fake.files.get(file(Y));
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(2000);
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.pageIdOf(N), "precondition: the note opened under the new id").toBe(Y);
		expect([...inlineInk.strokes(N).map((s) => s.id)].sort(), "precondition: the note shows the new id's live page").toEqual([...LIVE].sort());
		if (drawn) {
			await vi.advanceTimersByTimeAsync(1000);
			inlineInk.commit(N, stroke("s5", 200));
		}
		await settle(r);
		oldKept(r, was, "after the wait");
		const want = drawn ? [...LIVE, "s5"] : LIVE;
		expect.soft([...(await reads(N))].sort(), "the note does not show the live page's strokes and its own only").toEqual([...want].sort());
		expect.soft(await listedAgainst(r, Y), "the old page is not a listed copy beside the new page").toContainEqual(INK);
		if (!drawn) expect.soft(r.fake.files.get(file(Y)), "the new id's live page changed").toBe(live);
	});

	it("the new id already had its own live page, then the id set back in the same session: the old id's file stays under its name, and the note reads its own ink", async () => {
		const r = session(vaultWith(true));
		const xBefore = r.fake.files.get(file(X));
		setId(r, N, Y);
		await settle(r);
		expect(r.fake.files.get(file(X)), "precondition: after the copy the old id's file is byte-same").toBe(xBefore);
		expect(copiesBeside(r, Y), "precondition: the old id's ink went beside the new id's own page").toEqual([INK]);
		setId(r, N, X);
		await settle(r);
		expect.soft(r.fake.files.get(file(X)), "after the set-back the old id's original file is not under its name, byte-same").toBe(xBefore);
		expect.soft(await reads(N), "the note set back to its own id does not read its own ink").toEqual(INK);
	});

	it("the new id already had its own live page, the note opened and drawn on under it, then the id set back in the same session: the old id's file stays under its name, and the note reads its own ink", async () => {
		const r = session(vaultWith(true));
		const xBefore = r.fake.files.get(file(X));
		setId(r, N, Y);
		await settle(r);
		expect(r.fake.files.get(file(X)), "precondition: after the copy the old id's file is byte-same").toBe(xBefore);
		expect(copiesBeside(r, Y), "precondition: the old id's ink went beside the new id's own page").toEqual([INK]);
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.pageIdOf(N), "precondition: the note opened under the new id").toBe(Y);
		expect(inlineInk.strokes(N).map((s) => s.id), "precondition: the note shows the new id's own page").toEqual(["y1"]);
		inlineInk.commit(N, stroke("s5", 200));
		await settle(r);
		expect([...(idsIn(r, file(Y), Y) ?? [])].sort(), "precondition: the stroke drawn under the new id is saved in its live file").toEqual(["s5", "y1"]);
		setId(r, N, X);
		await settle(r);
		expect.soft(r.fake.files.get(file(X)), "after the set-back the old id's original file is not under its name, byte-same").toBe(xBefore);
		expect.soft(await reads(N), "the note set back to its own id does not read its own ink").toEqual(INK);
	});

	it.each([
		["closed", false],
		["open", true],
	])("the copy became the new id's live file, another device's page then replaced it lacking an old stroke, and the id set back in the same session, the note %s: every old stroke is in a file under a listed name, and the old file stays", async (_label, open) => {
		const r = session(vaultWith());
		const xBefore = r.fake.files.get(file(X));
		setId(r, N, Y);
		await settle(r);
		expect(idsIn(r, file(Y), Y), "precondition: the copy is the new id's live file").toEqual(INK);
		if (open) {
			await inlineInk.ensureLoaded(N);
			expect(inlineInk.pageIdOf(N), "precondition: the note is open under the new id").toBe(Y);
		}
		r.fake.files.set(file(Y), inlinePage(Y, ["n1", "n2", "n3", "y9"]));
		setId(r, N, X);
		await settle(r);
		const held = new Set([
			...(idsIn(r, file(X), X) ?? []),
			...(idsIn(r, file(Y), Y) ?? []),
			...(await listedAgainst(r, X)).flat(),
			...(await listedAgainst(r, Y)).flat(),
		]);
		expect.soft(INK.filter((s) => !held.has(s)), "old strokes in no file under a listed name").toEqual([]);
		expect.soft(r.fake.files.get(file(X)), "the old id's file is not under its name, byte-same").toBe(xBefore);
	});
});

describe("an unindexed note whose first block a YAML parse refuses", () => {
	it.each([
		["a line with no colon", `---\nhandwriting-page-id: ${X}\nthis line has no colon\n---\nThe page\n`],
		["a value with a second colon", `---\nhandwriting-page-id: ${X}\ntitle: a: b\n---\nThe page\n`],
		["a tab-indented line", `---\nhandwriting-page-id: ${X}\nmeta:\n\tkey: 1\n---\nThe page\n`],
		["an unclosed list", `---\nhandwriting-page-id: ${X}\ntags: [journal, notes\n---\nThe page\n`],
		["an unknown escape in double quotes", `---\nhandwriting-page-id: ${X}\ntitle: "a \\q b"\n---\nThe page\n`],
		["a Windows path in double quotes", `---\nhandwriting-page-id: ${X}\nsource: "C:\\Users\\me"\n---\nThe page\n`],
		["an unknown escape in a quoted list item inside brackets", `---\nhandwriting-page-id: ${X}\ntags: ["a \\q b"]\n---\nThe page\n`],
		["a Windows path in a quoted value inside braces", `---\nhandwriting-page-id: ${X}\nmeta: {path: "C:\\Users\\me"}\n---\nThe page\n`],
		["an unknown escape in a block list item", `---\nhandwriting-page-id: ${X}\ntags:\n  - "a \\q b"\n---\nThe page\n`],
		["an unknown escape in a child key's value", `---\nhandwriting-page-id: ${X}\nmeta:\n  path: "a \\q b"\n---\nThe page\n`],
	])("%s: it is no carrier, so the edited note gets a copy and reads it, and the old id's files stay", async (_label, text) => {
		const r = session(vaultWith());
		const was = oldBytes(r);
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(1000);
		arrive(r, M, text, false);
		await settle(r);
		oldKept(r, was, "after the edit's wait");
		expect.soft(idsIn(r, file(Y), Y), "the edited note got no copy of the old id's ink").toEqual(INK);
		expect.soft(await reads(N), "the edited note does not read the old id's ink").toEqual(INK);
	});

	it("header shapes a parse reads (quoted values with valid escapes, lists in both forms, a folded value, comments): the note is a carrier, and nothing is copied", async () => {
		const r = session(vaultWith());
		const was = oldBytes(r);
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(1000);
		const text = `---\ntitle: "A day: notes"\nquote: "say \\"hi\\" in C:\\\\Users \\u00e9 \\x41 \\U0001F600 \\t \\/"\n# a comment\ntags:\n  - journal\n  - 'work'\n  - "a \\"b\\" c"\nkeys:\n- one\n- two\naliases: [one, "two", "a \\"b\\" c"]\nplace: {path: "C:\\\\Users\\\\me"}\ncreated: 2026-11-26T10:00\nhandwriting-page-id: ${X}\nsummary: >\n  folded line\n\n  second line\nmeta:\n  key: 1\n  other: "a: b"\n  path: "C:\\\\Users \\\\ \\x41"\nempty:\n---\nThe page\n`;
		arrive(r, M, text, false);
		await settle(r);
		oldKept(r, was, "after the edit's wait");
		expect.soft(r.fake.files.has(file(Y)), "a note the parse reads did not stop the copy").toBe(false);
		expect.soft(copiesBeside(r, Y), "the old id's ink was set beside the new id").toEqual([]);
	});
});

describe("a later round of the same copy finds a pair's old file as an earlier round copied it", () => {
	/** The first round copies the inline file and stops on the Slides file's rename; the retry is the second round. */
	function slidesFailsOnce(v: Vault): void {
		v.fake.failRenameTimes = 1;
		v.fake.failRenameWhen = (from) => from.includes(".slides") && from.endsWith(".tmp");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
	}

	/** The first round of a copy, stopped on the Slides step: the note then opens under the new id and erases n1. */
	async function firstRoundThenErase(r: Rig): Promise<void> {
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(5500);
		expect(r.fake.failRenameTimes, "precondition: the first round's Slides rename failed").toBe(0);
		expect(idsIn(r, file(Y), Y), "precondition: the first round copied the inline file").toEqual(INK);
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.pageIdOf(N), "precondition: the note opened under the new id").toBe(Y);
		inlineInk.applyRemove(N, ["n1"]);
		await r.store.flush();
		expect(idsIn(r, file(Y), Y), "precondition: the erase is saved under the new id").toEqual(INK.slice(1));
	}

	it("the note open and its erase saved: the second round adds nothing and writes nothing, and the erase stays", async () => {
		const v = vaultWith();
		slidesFailsOnce(v);
		const r = session(v);
		const was = oldBytes(r);
		await firstRoundThenErase(r);
		await settle(r);
		await settle(r);
		oldKept(r, was, "after both rounds");
		expect.soft(await reads(N), "the second round put back the stroke the note erased").toEqual(INK.slice(1));
		expect.soft(idsIn(r, file(Y), Y), "the new id's file holds the stroke the note erased").toEqual(INK.slice(1));
		expect.soft(copiesBeside(r, Y), "the second round wrote a copy beside the new page").toEqual([]);
		expect.soft(idsIn(r, file(slidesSidecarId(Y)), slidesSidecarId(Y)), "the second round did not copy the Slides file").toEqual(DECK);
	});

	it("the note erased under the new id and closed: no stale copy of the old page is set beside it", async () => {
		const v = vaultWith();
		slidesFailsOnce(v);
		const r = session(v);
		const was = oldBytes(r);
		await firstRoundThenErase(r);
		inlineInk.handleDelete(N);
		await settle(r);
		await settle(r);
		oldKept(r, was, "after both rounds");
		expect.soft(copiesBeside(r, Y), "a stale copy of the old page was set beside the page the note erased on").toEqual([]);
		expect.soft(await reads(N), "the note does not keep its erase").toEqual(INK.slice(1));
	});

	it("the Slides pair: the deck erased its stroke under the new id, and the second round writes no stale Slides copy beside it", async () => {
		const r = session(vaultWith());
		const sx = slidesSidecarId(X);
		const sy = slidesSidecarId(Y);
		const was = oldBytes(r);
		const real = r.store.hasQueuedWrite.bind(r.store);
		let once = false;
		vi.spyOn(r.store, "hasQueuedWrite").mockImplementation((id: string) => {
			if (id === sx && !once) {
				once = true;
				return true;
			}
			return real(id);
		});
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		setId(r, N, Y);
		await vi.advanceTimersByTimeAsync(5500);
		expect(once, "precondition: the first round stopped on the Slides step").toBe(true);
		expect(idsIn(r, file(sy), sy), "precondition: the first round copied the Slides file").toEqual(DECK);
		const deck = parsePage(r.fake.files.get(file(sy))!, sy).data;
		r.fake.files.set(file(sy), serializePage({ ...deck, strokes: [] }));
		await settle(r);
		await settle(r);
		oldKept(r, was, "after both rounds");
		expect.soft(idsIn(r, file(sy), sy), "the new id's Slides file holds the stroke the deck erased").toEqual([]);
		expect.soft(copiesBeside(r, sy), "a stale copy of the old Slides page was set beside the new one").toEqual([]);
	});

	it("one stroke erased under the new id, and one late stroke saved under the old id since the copy: the open note takes the late stroke only", async () => {
		const v = vaultWith();
		slidesFailsOnce(v);
		const r = session(v);
		await firstRoundThenErase(r);
		const late = inlinePage(X, [...INK, "n5"]);
		r.fake.files.set(file(X), late);
		await settle(r);
		await settle(r);
		expect.soft(r.fake.files.get(file(X)), "the old id's file is not under its name with the late stroke").toBe(late);
		expect.soft(await reads(N), "the open note does not show the late stroke and only it beside its own").toEqual(["n2", "n3", "n4", "n5"]);
		await r.store.flush();
		expect.soft(idsIn(r, file(Y), Y), "the new id's file does not hold the note's page").toEqual(["n2", "n3", "n4", "n5"]);
	});

	it("the launch after a quit between the rounds, the note closed after its erase: the launch writes no stale copy beside, and copies the Slides file", async () => {
		const v = vaultWith();
		slidesFailsOnce(v);
		const first = session(v);
		const was = oldBytes(first);
		await firstRoundThenErase(first);
		inlineInk.handleDelete(N);
		expect(partDone(first)[N], "precondition: the first round left an entry for the launch").toBeDefined();
		const kept = JSON.parse(JSON.stringify(first.plugin.settings)) as Record<string, unknown>;
		vi.clearAllTimers();
		const r = session(v, kept);
		await settle(r);
		oldKept(r, was, "after the launch");
		expect.soft(copiesBeside(r, Y), "the launch set a stale copy of the old page beside the page the note erased on").toEqual([]);
		expect.soft(idsIn(r, file(Y), Y), "the new id's file lost the note's erase").toEqual(INK.slice(1));
		expect.soft(idsIn(r, file(slidesSidecarId(Y)), slidesSidecarId(Y)), "the launch did not copy the Slides file").toEqual(DECK);
		expect.soft(await reads(N), "the note does not keep its erase").toEqual(INK.slice(1));
	});
});

describe("a kept entry's copied pairs across a restart", () => {
	const load = (raw: unknown): Record<string, Record<string, unknown>> =>
		((Object.create(HandwritingPlugin.prototype) as { settingsFrom: (r: unknown) => Record<string, unknown> }).settingsFrom(raw).partDoneFollows ?? {}) as Record<string, Record<string, unknown>>;
	const entry = (copied?: unknown): Record<string, unknown> => ({ held: X, id: Y, rounds: 1, keptLive: false, kind: "copy", ...(copied !== undefined ? { copied } : {}) });

	it("the stamps of the old files a round copied are kept by the load and by a save and load after it", () => {
		const copied = { [X]: "stamp-a", [slidesSidecarId(X)]: "stamp-b" };
		const first = load({ partDoneFollows: { [N]: entry(copied) } });
		expect.soft(first[N]?.copied, "the load dropped the copied stamps").toEqual(copied);
		const again = load(JSON.parse(JSON.stringify({ partDoneFollows: first })));
		expect.soft(again[N]?.copied, "a save and load dropped the copied stamps").toEqual(copied);
	});

	it.each([
		["a list", ["stamp-a"]],
		["a number stamp", { [X]: 1 }],
		["an id that is no page id", { "../x": "stamp-a" }],
		["null", null],
	])("copied as %s: the entry is kept with no copied pairs", (_label, copied) => {
		const got = load({ partDoneFollows: { [N]: entry(copied) } });
		expect.soft(got[N], "the entry was dropped").toBeDefined();
		expect.soft(got[N] !== undefined && "copied" in got[N], "copied pairs it cannot read were kept").toBe(false);
	});
});
