// Find orphaned ink after a closed note moves off an id shaped like a PDF's: the Slides file left under that id.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted((): string[] => []);
vi.mock("obsidian", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return { ...actual, Notice: class { constructor(text: string) { notices.push(text); } } };
});

import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, type PageData, parsePage, serializePage } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import { resetForks } from "../persistence/ForkResolution";
import { isPdfInkId } from "../pdf/PdfIdentity";
import { slidesSidecarId } from "../slides/SlidesSections";
import type { InkStroke } from "../ink/Stroke";
import { findInkLookups } from "./FindInkModal";
import { replaceFromList } from "./ReplaceInkHost";
import { installFakeWindow } from "../../test/routerHarness";
import { ListingAdapter, listed, requireFind, rowFor, runFind, snapshot, type FindInkResult } from "../../test/recover/findHarness";

installFakeWindow();

const N = "Journal/Closed.md";
const Q = "Inbox/Arrived.md";
const X = "pdf-5d1e0c7a9b3f4e2d8c6a1b0f9e7d3c25";
const Y = "page-new-y";
const DECK = ["d1"];
const NOW = Date.UTC(2026, 10, 27, 12);
const FILE_TIME = Date.UTC(2026, 10, 20, 12);

// The id-move rig, copied from FindInkIdMoveRow.test.ts.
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

function slidesPage(id: string, strokeIds: string[]): string {
	const p = { ...emptyPage(slidesSidecarId(id)), surface: "slides", coordSpace: "slide-logical", deck: { width: 960, height: 700 } } as PageData;
	p.strokes = strokeIds.map((s, i) => stroke(s, 40 + 30 * i, 1));
	return serializePage(p);
}

const file = (id: string): string => `.handwriting/${id}.json`;
const note = (id: string): string => `---\nhandwriting-page-id: ${id}\n---\nThe page\n`;
const OLD = file(slidesSidecarId(X));
const NEW = file(slidesSidecarId(Y));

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

/** N carries the PDF-shaped id X; its one ink file is its Slides file under X, last changed on FILE_TIME. */
function vaultWith(): Vault {
	const fake = new FakeAdapter();
	fake.files.set(OLD, slidesPage(X, DECK));
	fake.setMtime(OLD, FILE_TIME);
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

/** The list over the rig's disk with the plugin's own lookups, as the command opens it; `headReads` gets each PDF path read. */
async function find(r: Rig, headReads: string[] = []): Promise<FindInkResult> {
	const look = findInkLookups(r.plugin);
	const result = await runFind(listingView(r.fake), r.store.inkFolders(), {
		...look,
		pdfHeadAt: (path) => {
			headReads.push(path);
			return look.pdfHeadAt(path);
		},
	});
	expect(result.ready, "precondition: the census has run").toBe(true);
	expect(result.unchecked, "precondition: every ink folder was checked").toBe(false);
	return result;
}

/** N moves from X to Y as a copy: the old Slides file stays byte-same, the new id's Slides file is a copy, X is let go. */
async function moveOffPdfId(r: Rig): Promise<string> {
	expect(isPdfInkId(X), "precondition: the old id is shaped like a PDF's").toBe(true);
	expect(isPdfInkId(slidesSidecarId(X)), "precondition: its Slides id is not a PDF ink id").toBe(false);
	expect(r.plugin.pageIds.owner(X), "precondition: the note carries the PDF-shaped id").toBe(N);
	const was = r.fake.files.get(OLD)!;
	setId(r, N, Y);
	await settle(r);
	expect(r.fake.files.get(OLD), "precondition: the old Slides file stays under its name with its bytes").toBe(was);
	expect(idsIn(r, NEW, slidesSidecarId(Y)), "precondition: the new id's Slides file is a copy of the old").toEqual(DECK);
	expect(r.plugin.pageIds.owner(X), "precondition: the moved note let the old id go").toBeUndefined();
	expect(r.plugin.pageIds.owner(Y), "precondition: the moved note owns the new id").toBe(N);
	return was;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
	notices.length = 0;
});

afterEach(() => {
	vi.useRealTimers();
	for (const p of [N, Q]) inlineInk.handleDelete(p);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	resetForks();
	vi.restoreAllMocks();
});

describe("Find orphaned ink: a Slides file left under an id shaped like a PDF's", () => {
	// Cell 1: no note carries the id, so the Slides file is one slides row with its count and day, Replace and Show file.
	it("FIND-PDFID-SLIDES-ROW: one row, Missing note slides, 1 stroke, its day; not a PDF row; Replace offered; Show file opens it", async () => {
		const mod = await requireFind();
		const r = session(vaultWith());
		await moveOffPdfId(r);
		const headReads: string[] = [];
		const result = await find(r, headReads);
		expect(listed(result), "the rows").toEqual([OLD]);
		const row = rowFor(result, OLD);
		expect(row, "the row: a live slides row, no note, not PDF ink").toMatchObject({ kind: "live", where: "none-found", pageId: slidesSidecarId(X), notes: [], presentation: true, pdf: false, pdfPaths: [], pdfGone: false, readable: true, strokes: DECK.length, canPutBack: true });
		expect(headReads, "no PDF path is read").toEqual([]);
		expect([mod.rowName(row), mod.rowLine(row)], "the row's name and line").toEqual([`${mod.FIND_INK_RULE_WORDS.unknownNote} ${mod.FIND_INK_RULE_WORDS.slides}`, "1 stroke"]);
		expect([mod.rowName(row), mod.rowLine(row)], "the row's name and line, as the list's words").toEqual(["Missing note slides", "1 stroke"]);
		expect(mod.rowReason(row), "Replace is offered").toBeNull();
		expect(mod.rowHint(row), "no line under the row").toBeNull();
		const revealed: string[] = [];
		await mod.showFile(row, { isDesktopApp: true, getFullPath: (p) => `/vault/${p}`, reveal: (p) => revealed.push(p), show: () => {}, copy: () => Promise.resolve() });
		expect(revealed, "Show file opens the file").toEqual([`/vault/${OLD}`]);
	});

	// Cell 2: Replace on that row is refused with its words, and nothing is written.
	it("FIND-PDFID-SLIDES-REPLACE: Replace says The note for this presentation's ink was not found. and writes nothing", async () => {
		const r = session(vaultWith());
		const was = await moveOffPdfId(r);
		const copy = r.fake.files.get(NEW)!;
		const row = rowFor(await find(r), OLD);
		const disk = snapshot(r.fake);
		const logAt = r.fake.log.length;
		const texts = [...r.texts];
		const replaced = await replaceFromList(r.plugin, findInkLookups(r.plugin), row);
		await settle(r);
		expect(replaced, "Replace did not replace").toBe(false);
		expect(notices, "the words Replace shows").toEqual(["The note for this presentation's ink was not found."]);
		expect(r.fake.log.slice(logAt), "no vault write, rename or delete").toEqual([]);
		expect(snapshot(r.fake), "every file keeps its time and bytes").toEqual(disk);
		expect(r.fake.files.get(OLD), "the old Slides file is byte-same").toBe(was);
		expect(r.fake.files.get(NEW), "the new id's copy is byte-same").toBe(copy);
		expect([...r.texts], "no note was written").toEqual(texts);
	});

	// Cell 3: another note carries the id after the move, so the Slides file is no row.
	it("FIND-PDFID-SLIDES-CARRIED: another indexed note carries the PDF-shaped id: no row", async () => {
		const r = session(vaultWith());
		const was = await moveOffPdfId(r);
		arrive(r, Q, note(X));
		await settle(r);
		expect(r.fake.files.get(OLD), "precondition: the old Slides file stays under its name with its bytes").toBe(was);
		expect(r.plugin.pageIds.owner(X), "precondition: the arrived note owns the PDF-shaped id").toBe(Q);
		const result = await find(r);
		expect(listed(result), "no row at all").toEqual([]);
	});

	// Cell 4: a save or a wait holds the Slides id, so the file is no row while it holds.
	for (const hold of ["save", "wait"] as const) {
		it(`FIND-PDFID-SLIDES-HELD (${hold === "save" ? "a save is queued for it" : "a part-done follow holds it"}): no row while it holds`, async () => {
			const r = session(vaultWith());
			const was = await moveOffPdfId(r);
			expect(listed(await find(r)), "precondition: before the hold, the Slides file is a row").toEqual([OLD]);
			if (hold === "save") r.store.schedule(slidesSidecarId(X), parsePage(was, slidesSidecarId(X)).data);
			else r.plugin.settings.partDoneFollows[N] = { held: slidesSidecarId(X), id: slidesSidecarId(Y), rounds: 1, keptLive: false, kind: "copy" };
			expect(findInkLookups(r.plugin).pending?.(slidesSidecarId(X)), "precondition: the hold is seen").toBe(hold === "save" ? "busy" : "wait");
			const result = await find(r);
			expect(listed(result), "no row while it holds").toEqual([]);
		});
	}
});
