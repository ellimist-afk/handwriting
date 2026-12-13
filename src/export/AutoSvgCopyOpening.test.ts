/**
 * Record: a note opened with no pen and no change, on each way its ink file can be read. Which of those ask the page
 * store for a save, and so mark the page owed a copy; then, for the heals that do, whether a copy is written. Real
 * InlineInkStore (the plugin's), real PageStore over FakeAdapter, the store wrapped as the plugin wraps it (saves and
 * reads), the real copier over a vault in memory with its marks counted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import HandwritingPlugin from "../main";
import { inlineInk } from "../inline/InkOverlay";
import type { InlineInkHost } from "../inline/InlineInkStore";
import { PageIdIndex } from "../model/PageIdIndex";
import { emptyPage, serializePage, type PageData } from "../model/PageData";
import { FakeAdapter } from "../persistence/FakeAdapter";
import { PageStore } from "../persistence/PageStore";
import type { InkStroke } from "../ink/Stroke";
import { AutoSvgCopy } from "./AutoSvgCopy";
import { markOwedOnSaves, tellInkReads } from "./AutoSvgCopyHost";

const N = "Opened.md";
const X = "page-opened";
const FILE = `.handwriting/${X}.json`;
const FUTURE_SCHEMA = 9_999;

type FileKind = "inline" | "damaged" | "older layout" | "newer version";

function stroke(id: string, x = 10): InkStroke {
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
	} as InkStroke;
}

function fileBytes(file: FileKind): string {
	if (file === "damaged") return "{ not an ink file";
	const page = emptyPage(X);
	page.surface = (file === "older layout" ? "canvas" : "inline") as PageData["surface"];
	page.strokes = [stroke("p0", 5)];
	return serializePage(page, file === "newer version" ? FUTURE_SCHEMA : undefined);
}

/** One note with an id and its ink file as `file` says; saves asked of the store and marks told the copier, counted. */
function rig(file: FileKind) {
	const fake = new FakeAdapter();
	let throwing = false;
	const read = fake.read.bind(fake);
	fake.read = async (path: string): Promise<string> => {
		if (throwing && path === FILE) {
			throwing = false;
			throw new Error("EBUSY: the ink file is being written");
		}
		return read(path);
	};
	fake.files.set(FILE, fileBytes(file));
	const store = new PageStore({ vault: { adapter: fake } } as never);
	const asked: string[] = [];
	const schedule = store.schedule.bind(store);
	const saveNow = store.saveNow.bind(store);
	store.schedule = (id, data, writer) => {
		asked.push(`schedule ${id}`);
		schedule(id, data, writer);
	};
	store.saveNow = (id, data, writer) => {
		asked.push(`saveNow ${id}`);
		return saveNow(id, data, writer);
	};
	const marks: string[] = [];
	const svgs = new Map<string, string>();
	const copyWrites: string[] = [];
	const keep = async (p: string, t: string): Promise<void> => {
		svgs.set(p, t);
		copyWrites.push(p);
	};
	const copier = new AutoSvgCopy({
		enabled: () => true,
		pathForPageId: (id) => (id === X ? N : null),
		pageIdForPath: (p) => (p === N ? X : null),
		noteExists: (p) => p === N,
		strokes: (p) => (inlineInk.isLoaded(p) ? inlineInk.strokes(p) : null),
		noteInk: (p) => (inlineInk.isLoaded(p) ? inlineInk.strokes(p) : null),
		landedStamp: (id) => store.knownHash.get(id),
		hasQueuedWrite: (id) => store.hasQueuedWrite(id),
		watchPens: () => {},
		pensDown: () => false,
		untilPensUp: async () => {},
		exists: async (p) => svgs.has(p),
		read: async (p) => svgs.get(p)!,
		stat: async (p) => (svgs.has(p) ? { mtime: 1, size: svgs.get(p)!.length } : null),
		create: keep,
		modify: keep,
		loadOwed: () => null,
		saveOwed: () => {},
	});
	const markOwed = copier.markOwed.bind(copier);
	copier.markOwed = (id: string) => {
		marks.push(id);
		markOwed(id);
	};
	markOwedOnSaves(store, copier);
	tellInkReads(store, copier);
	const note = Object.assign(new TFile(), { path: N, extension: "md", basename: "Opened" });
	const cache = (path: string) => (path === N ? { frontmatter: { "handwriting-page-id": X }, sections: [{ type: "yaml" }] } : null);
	const notices: string[] = [];
	const plugin: any = Object.assign(Object.create(HandwritingPlugin.prototype) as object, {
		pageIdWatchReady: false,
		pageIds: new PageIdIndex(),
		ambiguousIds: new Map<string, string[]>(),
		settings: { pageOwners: {}, cameras: {} },
		store,
		app: {
			vault: {
				adapter: fake,
				getFileByPath: (p: string) => (p === N ? note : null),
				getAbstractFileByPath: (p: string) => (p === N ? note : null),
				getMarkdownFiles: () => [note],
				getFiles: () => [note],
			},
			metadataCache: { getCache: (p: string) => cache(p), getFileCache: (f: { path: string }) => cache(f.path) },
		},
	});
	// As the plugin's own host (PluginOnload) hands the inline store's saves to the page store.
	const host: InlineInkHost = {
		readPageId: (path) => plugin.notePageId(path),
		claimId: (path, proposedId) => plugin.claimNotePageId(path, proposedId),
		loadSidecar: (pageId) => store.load(pageId),
		scheduleSidecar: (pageId, page) => store.schedule(pageId, page),
		scheduleSidecarNow: (pageId, page) => store.saveNow(pageId, page),
		sidecarLanded: (page) => store.hasLanded(page),
		notify: (m) => void notices.push(m),
	};
	inlineInk.attachHost(host);
	const drain = async (): Promise<void> => {
		for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(2000);
		await store.flush();
		for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(2000);
	};
	const throwNext = (): void => {
		throwing = true;
	};
	/** The note shown to the copier, then every timer it starts run. */
	const copyAtOpening = async (): Promise<void> => {
		copier.opened(N);
		for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(1000);
		for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(0);
	};
	return { fake, asked, marks, notices, drain, throwNext, bytes: () => fake.files.get(FILE), copier, copyWrites, copyAtOpening };
}

beforeEach(() => {
	vi.stubGlobal("window", globalThis);
	vi.useFakeTimers();
});

afterEach(async () => {
	await vi.advanceTimersByTimeAsync(4000);
	vi.useRealTimers();
	inlineInk.handleDelete(N);
	(inlineInk as unknown as { host: InlineInkHost | null }).host = null;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("record: a note opened with no pen and no change, and the saves its opening asks", () => {
	const plain: Array<{ file: FileKind; name: string }> = [
		{ file: "inline", name: "a readable ink file" },
		{ file: "older layout", name: "a canvas page from an older layout" },
		{ file: "newer version", name: "a page written by a newer version" },
		{ file: "damaged", name: "a damaged ink file" },
	];
	for (const { file, name } of plain) {
		it(`${name}, opened, then opened again: no save asked, nothing marked, the file untouched`, async () => {
			const r = rig(file);
			const before = r.bytes();
			await inlineInk.ensureLoaded(N);
			await r.drain();
			await inlineInk.ensureLoaded(N);
			await r.drain();
			console.log(`[record] ${name}: asked ${JSON.stringify(r.asked)} marked ${JSON.stringify(r.marks)}`);
			expect(r.asked).toEqual([]);
			expect(r.marks).toEqual([]);
			expect(r.bytes()).toBe(before);
		});
	}

	it("the first read throws (a busy disk), then the note is opened again: the heal asks a save of the same ink, and it is marked", async () => {
		const r = rig("inline");
		const before = r.bytes();
		r.throwNext();
		await inlineInk.ensureLoaded(N);
		await r.drain();
		expect(inlineInk.isDamagedLocked(N), "precondition: the thrown read holds the note").toBe(true);
		expect(r.asked, "precondition: nothing asked while held").toEqual([]);
		await inlineInk.ensureLoaded(N);
		await r.drain();
		console.log(`[record] busy first read, reopened: asked ${JSON.stringify(r.asked)} marked ${JSON.stringify(r.marks)} notices ${r.notices.length}`);
		expect(inlineInk.isDamagedLocked(N), "precondition: the reopen's read healed").toBe(false);
		expect(r.asked).toEqual([`schedule ${X}`]);
		expect(r.marks).toEqual([X]);
		console.log(`[record] busy first read, reopened: file bytes same as before: ${r.bytes() === before}`);
	});

	it("a damaged file repaired, then the note opened again: the heal asks a save of the file's own ink, and it is marked", async () => {
		const r = rig("damaged");
		await inlineInk.ensureLoaded(N);
		await r.drain();
		expect(inlineInk.isDamagedLocked(N), "precondition: the damaged file holds the note").toBe(true);
		r.fake.files.set(FILE, fileBytes("inline"));
		const repaired = r.bytes();
		await inlineInk.ensureLoaded(N);
		await r.drain();
		console.log(`[record] damaged then repaired, reopened: asked ${JSON.stringify(r.asked)} marked ${JSON.stringify(r.marks)}`);
		expect(inlineInk.isDamagedLocked(N), "precondition: the reopen's read healed").toBe(false);
		expect(r.asked).toEqual([`schedule ${X}`]);
		expect(r.marks).toEqual([X]);
		console.log(`[record] damaged then repaired, reopened: file bytes same as repaired: ${r.bytes() === repaired}`);
	});
});

describe("a heal that saves the ink it read: a copy only for a change this device made", () => {
	it("the first read throws (a busy disk), nothing drawn, the note opened again: no copy, nothing owed", async () => {
		const r = rig("inline");
		r.throwNext();
		await inlineInk.ensureLoaded(N);
		await r.drain();
		expect(inlineInk.isDamagedLocked(N), "precondition: the thrown read holds the note").toBe(true);
		await inlineInk.ensureLoaded(N);
		await r.drain();
		expect(r.marks, "precondition: the heal asked a save").toEqual([X]);
		await r.copyAtOpening();
		expect(r.copyWrites).toEqual([]);
		expect(r.copier.isOwed(X)).toBe(false);
	});

	it("the same with a stroke drawn while the note was held: one copy, holding that stroke", async () => {
		const r = rig("inline");
		r.throwNext();
		await inlineInk.ensureLoaded(N);
		await r.drain();
		expect(inlineInk.isDamagedLocked(N), "precondition: the thrown read holds the note").toBe(true);
		inlineInk.commit(N, stroke("held", 60));
		await r.drain();
		await inlineInk.ensureLoaded(N);
		await r.drain();
		expect(inlineInk.strokes(N).map((s) => s.id), "precondition: the heal kept the saved ink and the stroke").toEqual(["p0", "held"]);
		await r.copyAtOpening();
		expect(r.copyWrites).toEqual(["Opened.ink.svg"]);
		expect(r.copier.isOwed(X)).toBe(false);
	});

	it("a damaged file repaired, the note opened again: no copy, nothing owed", async () => {
		const r = rig("damaged");
		await inlineInk.ensureLoaded(N);
		await r.drain();
		expect(inlineInk.isDamagedLocked(N), "precondition: the damaged file holds the note").toBe(true);
		r.fake.files.set(FILE, fileBytes("inline"));
		await inlineInk.ensureLoaded(N);
		await r.drain();
		expect(r.marks, "precondition: the heal asked a save").toEqual([X]);
		await r.copyAtOpening();
		expect(r.copyWrites).toEqual([]);
		expect(r.copier.isOwed(X)).toBe(false);
	});
});
