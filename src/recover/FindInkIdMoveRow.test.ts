// Find orphaned ink after a closed note's id move: the old id's ink file left under its name is a row only while no note carries it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, type PageData, parsePage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { resetForks } from "../persistence/ForkResolution";
import { slidesSidecarId } from "../slides/SlidesSections";
import type { InkStroke } from "../ink/Stroke";
import { findInkLookups } from "./FindInkModal";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, listed, requireFind, rowFor, runFind, type FindInkResult } from "../../test/recover/findHarness";

installFakeWindow();

const N = "Journal/Closed.md";
const Q = "Inbox/Arrived.md";
const X = "page-old-x";
const Y = "page-new-y";
const INK = ["n1", "n2", "n3", "n4"];
const DECK = ["d1"];

// The id-move rig, copied from IdMoveKeepsOldFile.test.ts.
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

type Vault = {
	fake: FakeAdapter;
	texts: Map<string, string>;
	files: Map<string, TFile>;
	listed: Set<string>;
	cached: Set<string>;
};

const tfile = (path: string): TFile => Object.assign(new TFile(), { path, extension: "md", basename: path.slice(path.lastIndexOf("/") + 1, -3) });

/** N carries X, with an ink file and, when `deck`, a Slides file; `liveY` gives Y a live ink file of another device's. */
function vaultWith(deck: boolean, liveY = false): Vault {
	const fake = new FakeAdapter();
	fake.files.set(file(X), inlinePage(X, INK));
	if (deck) fake.files.set(file(slidesSidecarId(X)), slidesPage(X, DECK));
	if (liveY) fake.files.set(file(Y), inlinePage(Y, ["y1"]));
	return { fake, texts: new Map([[N, note(X)]]), files: new Map([[N, tfile(N)]]), listed: new Set([N]), cached: new Set([N]) };
}

function cacheOf(vault: Vault, path: string) {
	if (!vault.cached.has(path) || !vault.texts.has(path)) return null;
	const frontmatter = frontmatterOf(vault.texts.get(path)!);
	const sections = [...(frontmatter !== undefined ? [{ type: "yaml" }] : []), { type: "paragraph" }];
	return frontmatter === undefined ? { sections } : { frontmatter, sections };
}

/** One app session over `vault`, with the settings the plugin starts with and no local storage. */
function session(vault: Vault) {
	const { fake, texts, files, listed: shown } = vault;
	const store = new PageStore({ vault: { adapter: fake } });
	const readNote = async (f: { path: string }): Promise<string> => {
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
		settings: { pageOwners: {}, cameras: {}, partDoneFollows: {} },
		settingsDirty: false,
		settingsTimer: null,
		flushSettings: async () => undefined,
		persistOwners: () => {},
		store,
		app: {
			loadLocalStorage: () => null,
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => (shown.has(p) ? files.get(p)! : null),
				getAbstractFileByPath: (p: string) => (shown.has(p) ? files.get(p)! : null),
				getMarkdownFiles: () => [...shown].map((p) => files.get(p)!),
				getFiles: () => [...shown].map((p) => files.get(p)!),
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

/** A sync rewrites a closed note's id line and the index hears it: the copy-kind id move. */
function setId(r: Rig, path: string, id: string): void {
	r.texts.set(path, note(id));
	r.plugin.checkPageIdentity(path);
}

/** A note arrives, listed and indexed at once. */
function arrive(r: Rig, path: string, text: string): void {
	r.texts.set(path, text);
	r.files.set(path, tfile(path));
	r.listed.add(path);
	r.cached.add(path);
	r.plugin.checkPageIdentity(path);
}

function idsIn(r: Rig, path: string, id: string): string[] | null {
	const t = r.fake.files.get(path);
	return t === undefined ? null : parsePage(t, id).data.strokes.map((s) => s.id);
}

/** The rig's own disk as the vault adapter lists it (findHarness's ListingAdapter list and exists over the same files). */
function listingView(fake: FakeAdapter): ListingAdapter {
	return Object.assign(Object.create(fake) as ListingAdapter, { list: ListingAdapter.prototype.list, exists: ListingAdapter.prototype.exists });
}

/** The list over the rig's disk with the plugin's own lookups, as the command opens it. */
async function find(r: Rig): Promise<FindInkResult> {
	const result = await runFind(listingView(r.fake), r.store.inkFolders(), findInkLookups(r.plugin));
	expect(result.ready, "precondition: the census has run").toBe(true);
	expect(result.unchecked, "precondition: every ink folder was checked").toBe(false);
	return result;
}

/** The id move ran as a copy: the old files under their names byte-same, the new id's live file a copy, the note off the old id. */
function moved(r: Rig, was: Map<string, string>, deck: boolean): void {
	for (const [path, text] of was) expect(r.fake.files.get(path), `precondition: ${path} stays under its name with its bytes`).toBe(text);
	expect(r.fake.files.has(file(Y)), "precondition: the new id has a live ink file").toBe(true);
	if (deck) expect(r.fake.files.has(file(slidesSidecarId(Y))), "precondition: the new id has a live Slides file").toBe(true);
	expect(r.plugin.pageIds.owner(X), "precondition: the moved note let the old id go").toBeUndefined();
	expect(r.plugin.pageIds.owner(Y), "precondition: the moved note owns the new id").toBe(N);
}

function oldFiles(r: Rig, deck: boolean): Map<string, string> {
	const ids = deck ? [X, slidesSidecarId(X)] : [X];
	return new Map(ids.map((id) => [file(id), r.fake.files.get(file(id))!]));
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	for (const p of [N, Q]) inlineInk.handleDelete(p);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetForks();
	vi.restoreAllMocks();
});

describe("Find orphaned ink after a closed note's id move", () => {
	for (const deck of [true, false]) {
		// Cell 1: no other note carries the old id, so its ink file is one row (and its Slides file one slides row when copied).
		it(`FIND-IDMOVE-OLD-ROW (${deck ? "with a Slides file" : "no Slides file"}): the old id's ink file is exactly one row, live, Unknown note, Replace offered${deck ? "; its Slides file is one slides row" : "; no slides row"}`, async () => {
			const mod = await requireFind();
			const r = session(vaultWith(deck));
			const was = oldFiles(r, deck);
			setId(r, N, Y);
			await settle(r);
			moved(r, was, deck);
			expect(idsIn(r, file(Y), Y), "precondition: the new id's page is a copy of the old ink").toEqual(INK);
			const result = await find(r);
			expect(listed(result), "the rows are the old id's files and nothing else").toEqual([...was.keys()].sort());
			const row = rowFor(result, file(X));
			expect(row).toMatchObject({ kind: "live", where: "none-found", pageId: X, notes: [], presentation: false, pdf: false, readable: true, strokes: INK.length, canPutBack: true });
			expect([mod.rowName(row), mod.rowLine(row)], "the row's name and line").toEqual([mod.FIND_INK_RULE_WORDS.unknownNote, `${INK.length} strokes`]);
			expect(mod.rowReason(row), "Replace is offered").toBeNull();
			if (!deck) return;
			const slides = rowFor(result, file(slidesSidecarId(X)));
			expect(slides).toMatchObject({ kind: "live", where: "none-found", pageId: slidesSidecarId(X), notes: [], presentation: true, readable: true, strokes: DECK.length, canPutBack: true });
			expect([mod.rowName(slides), mod.rowLine(slides)], "the slides row's name and line").toEqual([`${mod.FIND_INK_RULE_WORDS.unknownNote} ${mod.FIND_INK_RULE_WORDS.slides}`, "1 stroke"]);
			expect(mod.rowReason(slides), "Replace is offered on the slides row").toBeNull();
		});
	}

	// Cell 2: another indexed note carries the old id after the move, so the old id's files are no row.
	it("FIND-IDMOVE-OLD-CARRIED: the same move, then another indexed note carries the old id: no row for the old id's files", async () => {
		const r = session(vaultWith(true));
		const was = oldFiles(r, true);
		setId(r, N, Y);
		await settle(r);
		moved(r, was, true);
		arrive(r, Q, note(X));
		await settle(r);
		for (const [path, text] of was) expect(r.fake.files.get(path), `precondition: ${path} stays under its name with its bytes`).toBe(text);
		expect(r.plugin.pageIds.owner(X), "precondition: the arrived note owns the old id").toBe(Q);
		const result = await find(r);
		expect(listed(result).filter((p) => was.has(p)), "rows for the old id's files").toEqual([]);
		expect(listed(result), "no row at all: each id's files are carried").toEqual([]);
	});

	for (const liveY of [false, true]) {
		// Cell 3: the new id's live files are on their note's page, never a row.
		it(`FIND-IDMOVE-NEW-NOT-ROW (${liveY ? "the new id already had a live page" : "the new id's page is the copy"}): the new id's live ink and Slides files are no row`, async () => {
			const r = session(vaultWith(true, liveY));
			const was = oldFiles(r, true);
			const yBefore = r.fake.files.get(file(Y));
			setId(r, N, Y);
			await settle(r);
			moved(r, was, true);
			if (liveY) expect(r.fake.files.get(file(Y)), "precondition: the new id's live page stays as it was").toBe(yBefore);
			const result = await find(r);
			const newLive = [file(Y), file(slidesSidecarId(Y))];
			expect(listed(result).filter((p) => newLive.includes(p)), `rows for the new id's live files; rows: ${listed(result).join(", ")}`).toEqual([]);
		});
	}
});
