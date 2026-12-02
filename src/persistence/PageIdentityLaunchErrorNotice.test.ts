// A launch finishing a page id move left part done, where a file step throws: the notice, the kept entry, the open note.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, type PageData, parsePage, serializePage } from "../model/PageData";
import { FakeAdapter } from "./FakeAdapter";
import { PageStore } from "./PageStore";
import { slidesSidecarId } from "../slides/SlidesSections";
import type { InkStroke } from "../ink/Stroke";
import { installFakeWindow } from "../../test/routerHarness";

installFakeWindow();

const N = "Journal/Moved.md";
const X = "page-old-x";
const Y = "page-new-y";
const INK = ["n1", "n2", "n3"];
const DECK = ["d1"];
const ERROR_ROAD = "could not finish the page id move left part done at the last quit";
const NEXT_LAUNCH = "will try again at the next launch";

function stroke(id: string, x: number, page?: number): InkStroke {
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
const tfile = (path: string): TFile => Object.assign(new TFile(), { path, extension: "md", basename: path.slice(path.lastIndexOf("/") + 1, -3) });

type Kind = "copy" | "move";
type Shown = { pageId: string; keptAs: string };

/** The vault at the launch: the note carries Y; X's ink and Slides files; Y's own live files when asked for. */
function vaultWith(liveY: boolean, liveYSlides = false): FakeAdapter {
	const fake = new FakeAdapter();
	fake.files.set(file(X), inlinePage(X, INK));
	fake.files.set(file(slidesSidecarId(X)), slidesPage(X, DECK));
	if (liveY) fake.files.set(file(Y), inlinePage(Y, ["y1"]));
	if (liveYSlides) fake.files.set(file(slidesSidecarId(Y)), slidesPage(Y, ["e1"]));
	return fake;
}

/** A launch over `fake` with the move kept from the last session; the notice hook is wired before the census, as onload does. */
async function launch(fake: FakeAdapter, kind: Kind, opts: { before?: (store: PageStore) => void; open?: boolean } = {}) {
	const texts = new Map<string, string>([[N, note(Y)]]);
	const files = new Map<string, TFile>([[N, tfile(N)]]);
	const store = new PageStore({ vault: { adapter: fake } });
	const shown: Shown[] = [];
	store.onConflict = (pageId, keptAs) => void shown.push({ pageId, keptAs });
	const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
	const readNote = async (f: { path: string }): Promise<string> => {
		const t = texts.get(f.path);
		if (t === undefined) throw new Error(`no note ${f.path}`);
		return t;
	};
	const entry = { held: X, id: Y, rounds: 4, keptLive: false, ...(kind === "move" ? { kind: "move" } : {}) };
	const plugin = Object.assign(Object.create(HandwritingPlugin.prototype) as HandwritingPlugin, {
		pageIdWatchReady: true,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		declaimTimers: new Map<string, number>(),
		declaimedPaths: new Set<string>(),
		resolvingDuplicates: new Set<TFile>(),
		pendingRecycle: new Map(),
		settings: { pageOwners: {}, cameras: {}, partDoneFollows: { [N]: entry } },
		settingsDirty: false,
		settingsTimer: null,
		flushSettings: async () => undefined,
		persistOwners: () => {},
		store,
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => files.get(p) ?? null,
				getAbstractFileByPath: (p: string) => files.get(p) ?? null,
				getMarkdownFiles: () => [...files.values()],
				getFiles: () => [...files.values()],
				read: readNote,
				cachedRead: readNote,
				process: async (f: { path: string }, fn: (data: string) => string) => {
					const after = fn(texts.get(f.path)!);
					texts.set(f.path, after);
					return after;
				},
			},
			metadataCache: {
				getCache: (p: string) => (texts.has(p) ? { frontmatter: { "handwriting-page-id": Y }, sections: [{ type: "yaml" }, { type: "paragraph" }] } : null),
				getFileCache: (f: { path: string }) => (texts.has(f.path) ? { frontmatter: { "handwriting-page-id": Y }, sections: [{ type: "yaml" }, { type: "paragraph" }] } : null),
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
	const was = new Map([X, slidesSidecarId(X)].map((id) => [file(id), fake.files.get(file(id))]));
	const liveWas = new Map([Y, slidesSidecarId(Y)].map((id) => [file(id), fake.files.get(file(id))]));
	opts.before?.(store);
	if (opts.open) {
		await inlineInk.ensureLoaded(N);
		expect(inlineInk.pageIdOf(N), "precondition: the note opened under the new id before the census").toBe(Y);
	}
	plugin.buildPageIdIndex();
	const logged = (words: string): boolean => errors.mock.calls.some((c) => String(c[0]).includes(words));
	return { fake, store, plugin, shown, was, liveWas, logged };
}

type Run = Awaited<ReturnType<typeof launch>>;

async function settle(r: Run): Promise<void> {
	for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
	await r.store.flush();
}

function idsIn(r: Run, path: string, id: string): string[] | null {
	const t = r.fake.files.get(path);
	return t === undefined ? null : parsePage(t, id).data.strokes.map((s) => s.id);
}

/** Each listed copy beside `id`'s live file, by file name. */
function besidePaths(r: Run, id: string): string[] {
	const prefix = `.handwriting/${id}.conflict-`;
	return [...r.fake.files.keys()].filter((k) => k.startsWith(prefix) && k.endsWith(".json")).sort();
}

function copiesBeside(r: Run, id: string): string[][] {
	return besidePaths(r, id).map((p) => idsIn(r, p, id) ?? []);
}

/** The rename a move or a copy of the ink file makes first: the old file itself (a move) or the copy's tmp (a copy). */
const inkStep = (from: string): boolean => !from.includes(".slides") && (from.endsWith(".tmp") || from === file(X));
const slidesStep = (from: string): boolean => from.includes(".slides") && from.endsWith(".tmp");

/** Fails the first `ink` renames of the ink file's step and the first `slides` of the Slides file's copy. */
function failSteps(fake: FakeAdapter, ink: number, slides: number): void {
	let i = ink;
	let s = slides;
	fake.failRenameTimes = ink + slides;
	fake.failRenameWhen = (from) => {
		if (i > 0 && inkStep(from)) return i-- > 0;
		if (s > 0 && slidesStep(from)) return s-- > 0;
		return false;
	};
}

const partDone = (r: Run): Record<string, unknown> => (r.plugin.settings.partDoneFollows ?? {}) as Record<string, unknown>;

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	inlineInk.handleDelete(N);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
});

describe("the launch's finish throws and sets the rest beside the new page", () => {
	it.each([
		{ kind: "copy", notice: "one notice names that copy" },
		{ kind: "move", notice: "no notice, as the launch's move gives none" },
	] as const)("a $kind entry, the new id has its own live page: the old page is one listed copy beside it, $notice, and the live page stays byte-same", async ({ kind }) => {
		const fake = vaultWith(true);
		failSteps(fake, 1, 0);
		const r = await launch(fake, kind);
		await settle(r);
		expect(r.fake.failRenameTimes, "precondition: the launch's ink step threw").toBe(0);
		expect(r.logged(ERROR_ROAD), "precondition: the launch set the rest beside after the throw").toBe(true);
		expect(r.logged(NEXT_LAUNCH), "precondition: the rest was set beside, not left for the next launch").toBe(false);
		const state = JSON.stringify({ shown: r.shown, files: [...r.fake.files.keys()].sort() });
		expect.soft(copiesBeside(r, Y), `the old page is not one listed copy beside the new id's live page: ${state}`).toEqual([INK]);
		const notices = kind === "copy" ? [{ pageId: Y, keptAs: besidePaths(r, Y)[0] }] : [];
		expect.soft(r.shown, `${kind === "copy" ? "not one notice naming the copy beside the new id's live page" : "a notice for a move entry's copy, which the launch's move does not give"}: ${state}`).toEqual(notices);
		expect.soft(r.fake.files.get(file(Y)), "the new id's live page changed").toBe(r.liveWas.get(file(Y)));
		expect.soft(idsIn(r, file(slidesSidecarId(Y)), slidesSidecarId(Y)), "the old Slides page is not the new id's live Slides page").toEqual(DECK);
		if (kind === "copy") for (const [path, text] of r.was) expect.soft(r.fake.files.get(path), `${path} is not under its name with its bytes`).toBe(text);
		expect.soft(partDone(r)[N], "the kept entry outlived the launch").toBeUndefined();
	});

	it("both of the new id's files live, the ink step throws, then the Slides file's copy throws too: the ink copy set beside before that throw still has its one notice, and the entry waits for the next launch", async () => {
		const fake = vaultWith(true, true);
		failSteps(fake, 1, 1);
		const r = await launch(fake, "copy");
		await settle(r);
		expect(r.fake.failRenameTimes, "precondition: both steps threw").toBe(0);
		expect(r.logged(ERROR_ROAD), "precondition: the launch set the rest beside after the first throw").toBe(true);
		expect(r.logged(NEXT_LAUNCH), "precondition: the Slides copy threw again and was left for the next launch").toBe(true);
		const state = JSON.stringify({ shown: r.shown, files: [...r.fake.files.keys()].sort() });
		expect.soft(copiesBeside(r, Y), `the old page is not one listed copy beside the new id's live page: ${state}`).toEqual([INK]);
		expect.soft(copiesBeside(r, slidesSidecarId(Y)), `a Slides copy was left beside: ${state}`).toEqual([]);
		expect.soft(r.shown, `not one notice naming the ink copy, and none for the Slides file: ${state}`).toEqual([{ pageId: Y, keptAs: besidePaths(r, Y)[0] }]);
		for (const [path, text] of r.was) expect.soft(r.fake.files.get(path), `${path} is not under its name with its bytes`).toBe(text);
		expect.soft(partDone(r)[N], "the kept entry did not wait for the next launch").toBeDefined();
	});

	it("both of the new id's files live, the ink copy set beside, then the Slides file's copy throws: each copy has one notice, the ink copy's not shown twice", async () => {
		const fake = vaultWith(true, true);
		failSteps(fake, 0, 1);
		const r = await launch(fake, "copy");
		await settle(r);
		expect(r.fake.failRenameTimes, "precondition: the Slides step threw").toBe(0);
		expect(r.logged(ERROR_ROAD), "precondition: the launch set the rest beside after the throw").toBe(true);
		const state = JSON.stringify({ shown: r.shown, files: [...r.fake.files.keys()].sort() });
		expect.soft(copiesBeside(r, Y), `the old page is not one listed copy beside the new id's live page: ${state}`).toEqual([INK]);
		expect.soft(copiesBeside(r, slidesSidecarId(Y)), `the old deck is not one listed copy beside the new id's live Slides page: ${state}`).toEqual([DECK]);
		expect.soft(r.shown, `not one notice for each copy: ${state}`).toEqual([
			{ pageId: Y, keptAs: besidePaths(r, Y)[0] },
			{ pageId: slidesSidecarId(Y), keptAs: besidePaths(r, slidesSidecarId(Y))[0] },
		]);
		for (const [path, text] of r.was) expect.soft(r.fake.files.get(path), `${path} is not under its name with its bytes`).toBe(text);
		expect.soft(partDone(r)[N], "the kept entry outlived the launch").toBeUndefined();
	});

	it("the new id has its own live page, the ink step throws, and a save under the old Slides id cannot land: the ink copy has its notice, and the entry waits for the next launch", async () => {
		const fake = vaultWith(true);
		failSteps(fake, 1, 0);
		let holding = true;
		const write = fake.write.bind(fake);
		vi.spyOn(fake, "write").mockImplementation(async (p: string, d: string) => {
			if (holding && p.startsWith(file(slidesSidecarId(X)))) throw new Error("slides save held");
			await write(p, d);
		});
		const deck = parsePage(fake.files.get(file(slidesSidecarId(X)))!, slidesSidecarId(X)).data;
		const r = await launch(fake, "copy", { before: (store) => store.schedule(slidesSidecarId(X), { ...deck, strokes: [...deck.strokes, stroke("d2", 140, 1)] }) });
		for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(2000);
		expect(r.fake.failRenameTimes, "precondition: the launch's ink step threw").toBe(0);
		expect(r.logged(ERROR_ROAD), "precondition: the launch set the rest beside after the throw").toBe(true);
		expect(r.store.hasQueuedWrite(slidesSidecarId(X)), "precondition: the save under the old Slides id is still queued").toBe(true);
		const state = JSON.stringify({ shown: r.shown, files: [...r.fake.files.keys()].sort() });
		expect.soft(copiesBeside(r, Y), `the old page is not one listed copy beside the new id's live page: ${state}`).toEqual([INK]);
		expect.soft(r.shown, `not one notice naming the ink copy: ${state}`).toEqual([{ pageId: Y, keptAs: besidePaths(r, Y)[0] }]);
		expect.soft(partDone(r)[N], "the kept entry was dropped while the old Slides file was held").toBeDefined();
		holding = false;
		await r.store.flush();
	});
});

describe("limit: a note already open under the new id", () => {
	it("the new id has no live page, the note open on it before the census, a file step throws: the old page becomes the new id's live page, no notice, and the open note is not read again", async () => {
		const fake = vaultWith(false);
		fake.failRenameTimes = 1;
		fake.failRenameWhen = () => true;
		const r = await launch(fake, "copy", { open: true });
		await settle(r);
		expect(r.fake.failRenameTimes, "precondition: a rename of the launch's finish threw").toBe(0);
		expect(r.logged(ERROR_ROAD), "precondition: the launch set the rest beside after the throw").toBe(true);
		expect.soft(idsIn(r, file(Y), Y), "the old page is not the new id's live page").toEqual(INK);
		expect.soft(r.shown, "a notice was shown with nothing set beside").toEqual([]);
		expect.soft(inlineInk.strokes(N).map((s) => s.id), "the open note was read again on this road").toEqual([]);
	});
});

describe("controls: the same launch where nothing is set beside, or nothing is done", () => {
	it.each(["copy", "move"] as const)("a %s entry, the new id has no live page, the ink step throws: the old page becomes the new id's live page, and no notice", async (kind) => {
		const fake = vaultWith(false);
		fake.failRenameTimes = 1;
		fake.failRenameWhen = () => true;
		const r = await launch(fake, kind);
		await settle(r);
		expect(r.fake.failRenameTimes, "precondition: a rename of the launch's finish threw").toBe(0);
		expect(r.logged(ERROR_ROAD), "precondition: the launch set the rest beside after the throw").toBe(true);
		const state = JSON.stringify({ shown: r.shown, files: [...r.fake.files.keys()].sort() });
		expect.soft(idsIn(r, file(Y), Y), `the old page is not the new id's live page: ${state}`).toEqual(INK);
		expect.soft(copiesBeside(r, Y), `a copy was set beside: ${state}`).toEqual([]);
		expect.soft(r.shown, `a notice was shown with nothing set beside: ${state}`).toEqual([]);
	});

	it("the new id has no live page, no throw: the old page becomes the new id's live page, and no notice", async () => {
		const r = await launch(vaultWith(false), "copy");
		await settle(r);
		expect(r.logged(ERROR_ROAD), "precondition: the launch's finish did not throw").toBe(false);
		expect.soft(idsIn(r, file(Y), Y), "the old page is not the new id's live page").toEqual(INK);
		expect.soft(r.shown, "a notice was shown with nothing set beside").toEqual([]);
		expect.soft(partDone(r)[N], "the kept entry outlived the launch").toBeUndefined();
	});

	it("the new id has its own live page, no throw: the launch's copy sets the old page beside it with one notice naming it, as today", async () => {
		const r = await launch(vaultWith(true), "copy");
		await settle(r);
		expect(r.logged(ERROR_ROAD), "precondition: the launch's finish did not throw").toBe(false);
		expect.soft(copiesBeside(r, Y), "the old page is not one listed copy beside the new id's live page").toEqual([INK]);
		expect.soft(r.shown, "not one notice naming the copy").toEqual([{ pageId: Y, keptAs: besidePaths(r, Y)[0] }]);
	});

	it("the new id has its own live page, the ink step throws twice: nothing is set beside, no notice, and the entry waits for the next launch", async () => {
		const fake = vaultWith(true);
		failSteps(fake, 2, 0);
		const r = await launch(fake, "copy");
		await settle(r);
		expect(r.fake.failRenameTimes, "precondition: the ink step threw twice").toBe(0);
		expect(r.logged(NEXT_LAUNCH), "precondition: the second throw left the entry for the next launch").toBe(true);
		const state = JSON.stringify({ shown: r.shown, files: [...r.fake.files.keys()].sort() });
		expect.soft(copiesBeside(r, Y), `a copy was set beside: ${state}`).toEqual([]);
		expect.soft(r.shown, `a notice was shown with nothing set beside: ${state}`).toEqual([]);
		expect.soft(r.fake.files.get(file(Y)), "the new id's live page changed").toBe(r.liveWas.get(file(Y)));
		for (const [path, text] of r.was) expect.soft(r.fake.files.get(path), `${path} is not under its name with its bytes`).toBe(text);
		expect.soft(partDone(r)[N], "the kept entry did not wait for the next launch").toBeDefined();
	});
});
